import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, shell } from 'electron';
import { join } from 'node:path';
import { registerAppActions, type AppActionHost } from './app-actions';
import { createAppContext } from './context';
import { ConversationRunStore } from './butler/conversation-runs';
import {
  APP_EVENT_CHANNELS,
  CONVERSATION_EVENT_CHANNELS,
  VIDEO_NOTES_CHANNELS,
  registerIpcHandlers,
  serializeError
} from './ipc';
import { applyLaunchAtLogin } from './login-item';
import { assembleRuntime } from './runtime/assembly';
import { LegacyEngine } from './runtime/legacy-engine';
import { RunJournal } from './runtime/run-journal';
import { registerAppShortcuts } from './shortcuts';
import { createContextScheduler, planFirstEmptyWorkspace } from './scheduler';
import { DEFAULT_VAULT_DIRECTORY } from './settings/defaults';
import { createElectronNotificationSink, createElectronTray, isTaskForDay } from './tray';
import { formatLocalDate } from '../shared/date';
import {
  DEFAULT_WINDOW_STATE,
  readWindowState,
  writeWindowState,
  writeWindowStateSync,
  type WindowState
} from './window-state';

// Local development/e2e isolation hook. Normal launches keep a stable data
// folder across product renames so conversations, settings and credentials
// are not lost.
const userDataOverride = process.env['STUDY_COACH_USER_DATA_DIR']?.trim();
if (userDataOverride) {
  app.setPath('userData', userDataOverride);
} else {
  app.setPath('userData', join(app.getPath('appData'), 'study-coach'));
}

// The same app without its window: `npm run start:web` sets the variable,
// a packaged build answers to `--web`. Either way the page is the product.
const webMode = process.env['ASAKI_WEB_MODE'] === '1' || app.commandLine.hasSwitch('web');

// One process per data folder. Two of them — two windows, or the window and
// the local web server — would write the same vault, conversations and
// settings behind each other's back. The loser says why and quits at once;
// the one already running brings itself forward (see `second-instance`
// below), which is the feedback a launch without a terminal can give.
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) {
  console.error(
    'ASAKI 没有启动：另一个 ASAKI（桌面版或本地 Web 服务）正在使用同一份数据，请先退出它。'
  );
  app.quit();
}
// The launched-again app asks the running one to come forward: the window
// shows itself. The web server registers its own listener (it has no window
// to show, so it opens its page instead).
app.on('second-instance', () => {
  if (webMode) return;
  showWindow();
});

if (process.platform === 'win32') {
  // Keep notifications and the taskbar grouped under the same identity as the
  // Start Menu shortcut created by the NSIS installer (appId in
  // electron-builder.yml). Without this Windows may drop toast notifications.
  app.setAppUserModelId('com.studycoach.desktop');
}

let mainWindow: BrowserWindow | null = null;
// Restored once at startup; later windows (e.g. after the last one closes)
// start from the same placement instead of resetting to the default size.
let initialWindowState: WindowState = { ...DEFAULT_WINDOW_STATE };

function windowStateFile(): string {
  return join(app.getPath('userData'), 'window-state.json');
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: initialWindowState.width,
    height: initialWindowState.height,
    ...(initialWindowState.x !== undefined && initialWindowState.y !== undefined
      ? { x: initialWindowState.x, y: initialWindowState.y }
      : {}),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js')
    }
  });
  if (initialWindowState.maximized) window.maximize();

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const snapshot = (): WindowState => {
    const bounds = window.getNormalBounds();
    return {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      maximized: window.isMaximized()
    };
  };
  const saveNow = () => {
    try {
      writeWindowStateSync(windowStateFile(), snapshot());
    } catch (error) {
      console.warn('ASAKI window state save failed:', serializeError(error).message);
    }
  };
  const scheduleSave = () => {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      initialWindowState = snapshot();
      void writeWindowState(windowStateFile(), initialWindowState).catch((error: unknown) => {
        console.warn('ASAKI window state save failed:', serializeError(error).message);
      });
    }, 400);
  };
  window.on('resize', scheduleSave);
  window.on('move', scheduleSave);
  window.on('close', () => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (window.isDestroyed()) return;
    initialWindowState = snapshot();
    saveNow();
  });

  window.on('ready-to-show', () => {
    window.show();
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });

  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  const loading = rendererUrl
    ? window.loadURL(rendererUrl)
    : window.loadFile(join(__dirname, '../renderer/index.html'));
  void loading.catch((error: unknown) => {
    console.error('ASAKI renderer failed to load:', serializeError(error).message);
  });

  mainWindow = window;
  return window;
}

function showWindow(): void {
  if (mainWindow === null) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function openConversation(conversationId: string): void {
  showWindow();
  const send = () => {
    if (mainWindow === null) return;
    mainWindow.webContents.send(CONVERSATION_EVENT_CHANNELS.open, { conversationId });
  };
  if (mainWindow?.webContents.isLoading()) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(send, 300);
    });
  } else {
    send();
  }
}

function openQuickCapture(): void {
  showWindow();
  const send = () => {
    if (mainWindow === null) return;
    mainWindow.webContents.send(APP_EVENT_CHANNELS.quickCapture);
  };
  if (mainWindow?.webContents.isLoading()) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(send, 300);
    });
  } else {
    send();
  }
}

/** Opens a page the tray offers directly (review, settings). */
function openSection(target: 'review' | 'settings'): void {
  showWindow();
  const send = () => {
    if (mainWindow === null) return;
    mainWindow.webContents.send(APP_EVENT_CHANNELS.navigate, { target });
  };
  if (mainWindow?.webContents.isLoading()) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(send, 300);
    });
  } else {
    send();
  }
}

app.whenReady().then(async () => {
  // P2 打包自测引导（item 61 批次 3/5，验收 11 手测通道）。原注「P3 正式装配
  // 时移除」已被两件事推翻：① P4 生产装配（下方 assembleRuntime）与该 env
  // 钩子互不干扰（正常启动永不进入，仍是最小可逆）；② F6（2026-11-28 架构
  // 审计裁定）要求 P2 打包证据补档——证据 JSON 必须经本通道实跑产出。钩子
  // 与 src/main/runtime/pi-selftest.ts 保留，移除与否留给 sc-review 在证据
  // 归档后裁定。另见 pi-fake-model.ts 的 ESM 惰性加载修（自测通道在打包产物
  // 里曾因静态导入 pi-ai 直接起不来）。
  if (process.env['ASAKI_RUNTIME_PI_SELFTEST'] === '1') {
    const { runPiSelfTest } = await import('./runtime/pi-selftest');
    await runPiSelfTest();
    return;
  }
  if (!primaryInstance) return;
  if (webMode) {
    // The page replaces the window; everything below is the desktop shell.
    const { startWebMode } = await import('./web-mode');
    const requestedPort = Number(process.env['ASAKI_WEB_PORT']);
    await startWebMode({
      userDataPath: app.getPath('userData'),
      defaultVaultPath:
        process.env['ASAKI_WEB_VAULT_DIR'] ||
        join(app.getPath('documents'), DEFAULT_VAULT_DIRECTORY),
      port:
        Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535
          ? requestedPort
          : undefined,
      openBrowser: process.env['ASAKI_WEB_NO_OPEN'] !== '1',
      lifelinePort: Number(process.env['ASAKI_WEB_LAUNCHER_PORT']) || undefined
    });
    return;
  }
  const context = await createAppContext({
    userDataPath: app.getPath('userData'),
    defaultVaultPath: join(app.getPath('documents'), DEFAULT_VAULT_DIRECTORY),
    onSettingsUpdated: (next) => {
      applyLaunchAtLogin(app, next.launchAtLogin);
    },
    // A check-in conversation the main process just written must reach the
    // renderer's sidebar; this is the `changed` channel's only emitter.
    onConversationChanged: (conversationId) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(CONVERSATION_EVENT_CHANNELS.changed, { conversationId });
        }
      }
    }
  });
  // Re-apply the stored preference so a state file edited outside the app (or
  // an OS reset) converges on the next launch.
  applyLaunchAtLogin(app, (await context.settings.get()).launchAtLogin);
  const runStore = new ConversationRunStore({
    filePath: join(app.getPath('userData'), 'conversation-runs.json')
  });
  registerIpcHandlers(context.api, ipcMain, { runs: runStore });

  // Agent Runtime 生产装配（spec P4「对照期」边界，item 61 P4 批）。
  //
  // 装配对象只有 Legacy 一个引擎（显式 engineId='legacy'；Fake 不进生产），
  // 且**聊天路径本批不切换**：`context.api.stream`（ipc.ts → ButlerService.stream）
  // 继续走 Legacy 直执行，本装配的 RunController 目前不承接受理聊天请求——
  // 它的引擎集合是对照期的回滚底座，切流是下一个迭代的显式决定。硬边界
  // （本批不变）：生产服务引擎不切换、Legacy 禁默认引擎、Fake 不进生产。
  //   - 启动 fail-fast：assembleRuntime 内 registerButlerTools + assertButlerConfirmTools
  //     已强制（P3 装配批），漏注册/标级漂移直接拒绝启动。
  //   - Journal：每 run 一文件 JSONL，落 userData/data/runtime-runs（默认决定 2）。
  //   - 崩溃恢复沿用 ConversationRunStore 先例：启动扫一遍残留活跃运行标记中断。
  const runtimeJournal = new RunJournal({
    dirPath: join(app.getPath('userData'), 'data', 'runtime-runs')
  });
  assembleRuntime({
    journal: runtimeJournal,
    engines: { legacy: new LegacyEngine({ butler: context.butler }) }
  });
  void runtimeJournal.recover().catch((error: unknown) => {
    console.warn('ASAKI runtime journal recovery failed:', serializeError(error).message);
  });

  initialWindowState = await readWindowState(
    windowStateFile(),
    screen.getAllDisplays().map((display) => display.workArea)
  );
  createWindow();

  // Native dialogs and the shell for the actions the handler table cannot do
  // alone (backups, pickers, opening a produced file). The local web server
  // registers the same table with its own host.
  const desktopActions: AppActionHost = {
    async pickPaths({ title, properties, filters }) {
      const options = { title, properties, ...(filters ? { filters } : {}) };
      const selection = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
      return selection.canceled ? [] : selection.filePaths;
    },
    getPaths: async () => {
      const current = await context.settings.get();
      return { vaultPath: current.vaultPath, userDataPath: app.getPath('userData') };
    },
    adoptRestoredState: async () => {
      await context.state.reloadFromDisk();
    },
    restart: () => {
      app.relaunch();
      app.quit();
    },
    openPath: (path) => shell.openPath(path)
  };
  registerAppActions(ipcMain, desktopActions, context.settings);

  // Push throttled queue snapshots to every open window.
  const unsubscribeJobs = context.videoJobs.onChanged((jobs) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(VIDEO_NOTES_CHANNELS.jobsChanged, jobs);
      }
    }
  });

  const shortcuts = registerAppShortcuts(globalShortcut, [
    { accelerator: 'CommandOrControl+Shift+Space', run: openQuickCapture }
  ]);
  for (const accelerator of shortcuts.failed) {
    console.warn(`ASAKI shortcut unavailable: ${accelerator}`);
  }
  app.on('will-quit', () => shortcuts.dispose());
  let scheduler: ReturnType<typeof createContextScheduler> | null = null;
  let trayController: { destroy(): void } | null = null;

  try {
    const notify = await createElectronNotificationSink((notification) => {
      if (notification.conversationId) {
        openConversation(notification.conversationId);
      } else {
        showWindow();
      }
    });
    scheduler = createContextScheduler({
      context,
      notify,
      deliveryLogPath: join(app.getPath('userData'), 'scheduler-delivered.json'),
      onError: (error) => {
        console.error('ASAKI scheduler error:', serializeError(error).message);
      }
    });
    scheduler.start();

    const { controller } = await createElectronTray({
      getTasks: async () => {
        const workspaces = await context.api.listWorkspaces();
        const snapshots = await Promise.all(
          workspaces.map((workspace) => context.api.getWorkspaceSnapshot(workspace.id))
        );
        const today = formatLocalDate(new Date());
        return snapshots
          .flatMap((snapshot) => snapshot.tasks)
          .filter((task) => isTaskForDay(task, today));
      },
      getSettings: () => context.settings.get(),
      actions: {
        onOpen: showWindow,
        onQuickCapture: openQuickCapture,
        onGeneratePlan: () => {
          void planFirstEmptyWorkspace(context)
            .then((planned) => {
              if (planned) return;
              const date = formatLocalDate(new Date());
              notify({
                key: `tray-plan-${date}`,
                kind: 'morning-plan',
                date,
                scheduledTime: '',
                title: 'ASAKI',
                body: '每个项目都已有任务，没有生成新计划。可以在「今日安排」里调整。'
              });
            })
            .catch((error: unknown) => {
              console.error('ASAKI tray plan failed:', serializeError(error).message);
            });
        },
        onEveningReview: () => openSection('review'),
        onOpenSettings: () => openSection('settings'),
        onQuit: () => app.quit()
      }
    });
    trayController = controller;
    controller.start();
  } catch (error) {
    // Background services are optional; the window and IPC stay usable.
    console.error('ASAKI background services failed:', serializeError(error).message);
  }

  app.on('before-quit', () => {
    scheduler?.stop();
    trayController?.destroy();
    scheduler = null;
    trayController = null;
    unsubscribeJobs();
    // Abort the running video job and persist it as interrupted before the
    // process goes away; the job list offers "继续" on the next launch.
    void context.videoJobs.interruptRunning().catch(() => undefined);
    // Write any debounced run snapshot now; a turn that ended in the last
    // 200ms would otherwise be lost and look completed instead of interrupted.
    void runStore.flush().catch(() => undefined);
    // The focus snapshot's quit-time write (iter33 P2b①): a running session
    // settles against the wall clock here, so the next launch restores the
    // pre-exit remaining time. Same fire-and-forget shape as runStore.flush —
    // the write is a small queued atomic replace that outlives the teardown.
    void context.focusSnapshots.flushForQuit().catch(() => undefined);
    // Stops the vault search watcher; the app is already quitting, so this is
    // fire-and-forget (the resources are released with the process anyway).
    void context.dispose().catch(() => undefined);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      showWindow();
    }
  });
}).catch((error: unknown) => {
  // Only the sanitized message is logged; API keys never reach this path.
  console.error('ASAKI failed to start:', serializeError(error).message);
  app.quit();
});

app.on('window-all-closed', () => {
  // Keep the scheduler alive in the tray so proactive check-ins can arrive.
  // Quitting is explicit through the tray menu.
});
