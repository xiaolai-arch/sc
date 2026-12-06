import { app, shell } from 'electron';
import { join, resolve } from 'node:path';
import { connect, type Socket } from 'node:net';
import type { PathEntry } from '../shared/ipc';
import { CONVERSATION_EVENT_CHANNELS, VIDEO_NOTES_CHANNELS, WEB_IPC_CHANNELS } from '../shared/bridge';
import { registerAppActions } from './app-actions';
import { browseDirectory } from './browse';
import { ConversationRunStore } from './butler/conversation-runs';
import { createAppContext, type AppContext } from './context';
import { createIpcRegistry, registerIpcHandlers, serializeError } from './ipc';
import { createContextScheduler } from './scheduler';
import { createElectronNotificationSink } from './tray';
import { startWebServer, type WebChannelResolver, type WebServer } from './web-server';

/** Built web page, relative to the compiled main-process bundle. */
const DEFAULT_WEB_ROOT = resolve(__dirname, '../web');
const DEFAULT_PORT = 5173;

export interface WebModeOptions {
  userDataPath: string;
  /** Default vault location before the user overrides it in settings. */
  defaultVaultPath: string;
  /** Test seams; production uses the values shown. */
  webRoot?: string;
  /** `ASAKI_WEB_PORT`; an occupied port steps to the next one. */
  port?: number;
  /**
   * Opens the page in the default browser once the server listens, and again
   * when something launches the app a second time. Off under automation.
   */
  openBrowser?: boolean;
  /**
   * Loopback port of the launcher's liveness socket (`scripts/start-web.cjs`).
   * The connection stays open for as long as the launcher runs; when it
   * closes the launcher is gone and the server should not outlive it.
   */
  lifelinePort?: number;
}

export interface WebMode {
  origin: string;
  /** Rebuilds every service over the same socket and token (a restore needs it). */
  restart(): Promise<void>;
  /** Stops the scheduler, writes out what is pending, and closes the socket. */
  stop(): Promise<void>;
}

type Session = {
  resolve: WebChannelResolver;
  dispose(): Promise<void>;
};

/** Well-known folders offered as shortcuts by the in-page path picker. */
function browseShortcuts(): PathEntry[] {
  const candidates: Array<[name: string, key: 'home' | 'documents' | 'desktop' | 'downloads']> = [
    ['主目录', 'home'],
    ['文档', 'documents'],
    ['桌面', 'desktop'],
    ['下载', 'downloads']
  ];
  const entries: PathEntry[] = [];
  for (const [name, key] of candidates) {
    try {
      entries.push({ name, path: app.getPath(key), kind: 'directory' });
    } catch {
      // A platform without this known folder simply offers one shortcut less.
    }
  }
  return entries;
}

/** Opens the page in the default browser; a failure has nothing to show it. */
function openPage(origin: string): void {
  void shell.openExternal(origin).catch(() => undefined);
}

/**
 * The app without a window: one local web server over the same services,
 * handler table and scheduler the desktop window runs on. Nothing here
 * touches the desktop shell — no tray, no login item, no global shortcut.
 */
export async function startWebMode(options: WebModeOptions): Promise<WebMode> {
  const openBrowser = options.openBrowser ?? true;
  let session: Session | null = null;
  let restarting: Promise<void> | null = null;
  let stopped: Promise<void> | null = null;
  // False until the first session exists: the socket listens before the
  // services do, and a request arriving in that gap must not be mistaken for
  // a failed restart and start a second set of them.
  let booted = false;

  const server = await startWebServer({
    port: options.port ?? DEFAULT_PORT,
    root: options.webRoot ?? DEFAULT_WEB_ROOT,
    // While a restart rebuilds the services nothing can be served yet; saying
    // so is more useful than a bare "not available".
    resolve: (channel) => {
      if (!session) {
        // A restart that failed leaves nothing to serve; the next request
        // tries the rebuild again.
        if (booted && !restarting && !stopped) void restart();
        return () => Promise.reject(new Error('本地服务正在重启，请稍后刷新页面。'));
      }
      return session.resolve(channel);
    }
  });

  async function createSession(): Promise<Session> {
    const context: AppContext = await createAppContext({
      userDataPath: options.userDataPath,
      defaultVaultPath: options.defaultVaultPath,
      // A check-in conversation the scheduler just wrote must reach the open
      // page's sidebar; this is the `changed` channel's only emitter.
      onConversationChanged: (conversationId) => {
        server.broadcast(CONVERSATION_EVENT_CHANNELS.changed, { conversationId });
      }
    });
    const runStore = new ConversationRunStore({
      filePath: join(options.userDataPath, 'conversation-runs.json')
    });
    const registry = createIpcRegistry();
    registerIpcHandlers(context.api, registry.ipcMain, { runs: runStore });
    registerAppActions(
      registry.ipcMain,
      {
        // The page picks paths in the browser (the in-page folder browser);
        // a request already names its folder by the time it gets here.
        pickPaths: async () => [],
        getPaths: async () => {
          const current = await context.settings.get();
          return { vaultPath: current.vaultPath, userDataPath: options.userDataPath };
        },
        adoptRestoredState: async () => {
          // Kept for symmetry with the desktop; the restart below rebuilds
          // every store from disk anyway.
          await context.state.reloadFromDisk();
        },
        restart: () => restart(),
        openPath: (path) => shell.openPath(path)
      },
      context.settings
    );
    registry.ipcMain.handle(WEB_IPC_CHANNELS.browse, (_event, value) =>
      browseDirectory(value, { shortcuts: browseShortcuts() })
    );
    const unsubscribeJobs = context.videoJobs.onChanged((jobs) => {
      server.broadcast(VIDEO_NOTES_CHANNELS.jobsChanged, jobs);
    });
    // Reminders and check-ins keep their desktop schedule. The toast is the
    // OS notification, so it arrives with no page open; clicking it opens one.
    const scheduler = createContextScheduler({
      context,
      notify: await createElectronNotificationSink(() => openPage(server.origin)),
      deliveryLogPath: join(options.userDataPath, 'scheduler-delivered.json'),
      onError: (error) => {
        console.error('ASAKI scheduler error:', serializeError(error).message);
      }
    });
    scheduler.start();
    return {
      resolve: registry.resolve,
      async dispose() {
        scheduler.stop();
        unsubscribeJobs();
        // The desktop window's quit-time writes, awaited in order: a running
        // lesson is persisted as interrupted, a turn that ended a moment ago
        // is flushed, and only then do the services go away.
        await context.videoJobs.interruptRunning().catch(() => undefined);
        await runStore.flush().catch(() => undefined);
        await context.focusSnapshots.flushForQuit().catch(() => undefined);
        await context.dispose().catch(() => undefined);
      }
    };
  }

  async function restart(): Promise<void> {
    if (stopped) throw new Error('本地服务正在停止。');
    if (!restarting) {
      restarting = (async () => {
        const previous = session;
        session = null;
        try {
          await previous?.dispose();
          session = await createSession();
        } catch (error) {
          console.error('ASAKI 本地 Web 重启失败:', serializeError(error).message);
        }
      })().finally(() => {
        restarting = null;
      });
    }
    return restarting;
  }

  session = await createSession();
  booted = true;
  console.log(`ASAKI 本地 Web：${server.origin}`);
  console.log('按 Ctrl+C 停止服务。');
  if (openBrowser) openPage(server.origin);

  function stop(): Promise<void> {
    if (!stopped) {
      stopped = (async () => {
        // A restart already under way owns the stores until it finishes.
        await restarting;
        const current = session;
        session = null;
        try {
          await current?.dispose();
        } finally {
          await server.close();
        }
        process.off('SIGINT', quit);
        process.off('SIGTERM', quit);
        if (lifeline) {
          lifeline.off('close', quit);
          lifeline.destroy();
          lifeline = null;
        }
      })();
    }
    return stopped;
  }

  // Ctrl+C must flush like the tray's quit, not kill the process: Electron
  // and its launcher share the terminal's console, so both see the signal.
  const quit = () => void app.quit();
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
  let lifeline: Socket | null = null;
  if (options.lifelinePort !== undefined) {
    // The single-instance lock makes an orphaned server expensive: it keeps
    // the port and the data, and every later start quits with "already
    // running". A launcher that was killed or crashed cannot deliver Ctrl+C,
    // so its closed socket stands in for it. (Not stdin: Electron's main
    // process reads a piped stdin as ended at once.)
    lifeline = connect(options.lifelinePort, '127.0.0.1');
    lifeline.on('error', () => undefined);
    lifeline.on('close', quit);
  }
  // `app.quit()` returns to the event loop before its exit; holding it once
  // lets the stop above finish writing first. A second Ctrl+C keeps waiting.
  let quitAllowed = false;
  app.on('before-quit', (event) => {
    if (quitAllowed) return;
    event.preventDefault();
    void stop().finally(() => {
      quitAllowed = true;
      app.quit();
    });
  });
  // Launched again — a second `npm run start:web`, or the packaged app while
  // the server runs. There is no window to raise, so the page is raised.
  app.on('second-instance', () => {
    if (openBrowser) openPage(server.origin);
  });

  return { origin: server.origin, restart, stop };
}
