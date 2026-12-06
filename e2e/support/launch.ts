import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createServer } from 'node:net';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const PROJECT_ROOT = resolve(__dirname, '..', '..');
export const FAKE_CLI_PATH = join(PROJECT_ROOT, 'e2e', 'fixtures', 'fake-codex.mjs');
/** Wrapper entry that redirects Documents before the real app entry runs. */
export const FRESH_MACHINE_MAIN_PATH = join(
  PROJECT_ROOT,
  'e2e',
  'fixtures',
  'fresh-machine-main.cjs'
);
/** A bare Chromium window standing in for the user's browser tab. */
export const BROWSER_MAIN_PATH = join(PROJECT_ROOT, 'e2e', 'fixtures', 'browser-main.cjs');
/** `npm run start:web` without the build: the launcher the web mode ships with. */
export const START_WEB_LAUNCHER_PATH = join(PROJECT_ROOT, 'scripts', 'start-web.cjs');

/**
 * Windows cannot execute a `.mjs` file directly, so the fixture gets a `.cmd`
 * shim that starts it with the Node binary running Playwright.
 */
async function fakeCliCommand(root: string): Promise<string> {
  await chmod(FAKE_CLI_PATH, 0o755).catch(() => undefined);
  if (process.platform !== 'win32') return FAKE_CLI_PATH;
  const shim = join(root, 'fake-codex.cmd');
  await writeFile(shim, `@echo off\r\n"${process.execPath}" "${FAKE_CLI_PATH}" %*\r\n`, {
    encoding: 'utf8'
  });
  return shim;
}

export type IsolatedEnvironment = {
  root: string;
  userData: string;
  vault: string;
  cleanup(): Promise<void>;
};

/**
 * Creates a throwaway userData directory and vault. The pre-seeded state points
 * the local CLI provider at the fake fixture and skips the first-run dialog so
 * existing e2e flows start in the workspace; onboarding has its own renderer
 * test. A `freshMachine` environment writes no state.json at all, so the app
 * opens on the first-run dialog — the first-run restore path launches this way.
 */
export async function createIsolatedEnvironment(
  options: { freshMachine?: boolean } = {}
): Promise<IsolatedEnvironment> {
  const root = await mkdtemp(join(tmpdir(), 'study-coach-e2e-'));
  const userData = join(root, 'user-data');
  const vault = join(root, 'vault');
  await mkdir(userData, { recursive: true });
  const command = await fakeCliCommand(root);
  if (options.freshMachine) {
    return {
      root,
      userData,
      vault,
      cleanup: () => rm(root, { recursive: true, force: true })
    };
  }
  await writeFile(
    join(userData, 'state.json'),
    `${JSON.stringify(
      {
        onboarded: true,
        settings: {
          vaultPath: vault,
          provider: { kind: 'local-cli', agent: 'codex', command }
        }
      },
      null,
      2
    )}\n`,
    { encoding: 'utf8', mode: 0o600 }
  );

  return {
    root,
    userData,
    vault,
    cleanup: () => rm(root, { recursive: true, force: true })
  };
}

/** Environment for the app process; credentials are deliberately stripped. */
function childEnvironment(userData: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key === 'ELECTRON_RUN_AS_NODE') continue;
    if (/(?:API_KEY|TOKEN|SECRET|PASSWORD)$/i.test(key)) continue;
    env[key] = value;
  }
  return {
    ...env,
    STUDY_COACH_USER_DATA_DIR: userData,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
  };
}

export type LaunchedStudyCoach = {
  app: ElectronApplication;
  page: Page;
  environment: IsolatedEnvironment;
  close(): Promise<void>;
};

export async function launchStudyCoach(
  precreated?: IsolatedEnvironment,
  options: { entryPath?: string; extraEnv?: Record<string, string> } = {}
): Promise<LaunchedStudyCoach> {
  // A spec that seeds vault files before launch passes its environment in;
  // everyone else gets a fresh one created here.
  const environment = precreated ?? (await createIsolatedEnvironment());
  const linuxFlags = process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [];
  const entry = options.entryPath ?? PROJECT_ROOT;
  const app = await electron.launch({
    args: [...linuxFlags, entry],
    cwd: PROJECT_ROOT,
    env: { ...childEnvironment(environment.userData), ...(options.extraEnv ?? {}) },
    timeout: 60_000
  });
  const page = await app.firstWindow({ timeout: 60_000 });
  await page.waitForLoadState('domcontentloaded');

  return {
    app,
    page,
    environment,
    async close() {
      await app.close().catch(() => undefined);
      await environment.cleanup();
    }
  };
}

/** A loopback port nothing is listening on right now. */
export async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await new Promise<number>((settle, fail) => {
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => settle((probe.address() as { port: number }).port));
  });
  await new Promise<void>((settle) => probe.close(() => settle()));
  return port;
}

/** Environment of a web-mode app process; credentials are stripped like the window's. */
export function webModeEnvironment(
  userData: string,
  options: { vault?: string; port?: number; extraEnv?: Record<string, string> } = {}
): Record<string, string> {
  return {
    ...childEnvironment(userData),
    ASAKI_WEB_MODE: '1',
    // Nothing may open the machine's real browser from a test run.
    ASAKI_WEB_NO_OPEN: '1',
    ...(options.vault ? { ASAKI_WEB_VAULT_DIR: options.vault } : {}),
    ...(options.port !== undefined ? { ASAKI_WEB_PORT: String(options.port) } : {}),
    ...(options.extraEnv ?? {})
  };
}

/** Resolves once the server answers with the page it serves. */
export async function waitForWebServer(origin: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(`${origin}/`, { signal: AbortSignal.timeout(2000) });
      const html = await response.text();
      if (response.ok && html.includes('__ASAKI_TOKEN__')) return;
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) throw new Error(`本地 Web 服务没有在 ${timeoutMs}ms 内启动：${origin}`);
    await new Promise((settle) => setTimeout(settle, 250));
  }
}

/** Resolves once the server stops answering; fails if it outlives `timeoutMs`. */
export async function waitForWebServerGone(origin: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await fetch(`${origin}/`, { signal: AbortSignal.timeout(2000) });
    } catch {
      return;
    }
    if (Date.now() > deadline) throw new Error(`本地 Web 服务没有在 ${timeoutMs}ms 内退出：${origin}`);
    await new Promise((settle) => setTimeout(settle, 250));
  }
}

export type LaunchedWebStudyCoach = {
  origin: string;
  port: number;
  /** The app process itself, running without a window. */
  server: ElectronApplication;
  /** A browser window showing the page the server serves. */
  page: Page;
  environment: IsolatedEnvironment;
  close(): Promise<void>;
};

/**
 * Starts the app the way `npm run start:web` does — no window, one local
 * server — and opens its page in a plain Chromium window for the spec.
 */
export async function launchWebStudyCoach(
  precreated?: IsolatedEnvironment,
  options: { extraEnv?: Record<string, string> } = {}
): Promise<LaunchedWebStudyCoach> {
  const environment = precreated ?? (await createIsolatedEnvironment());
  const port = await freePort();
  const linuxFlags = process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [];
  const server = await electron.launch({
    args: [...linuxFlags, PROJECT_ROOT],
    cwd: PROJECT_ROOT,
    env: webModeEnvironment(environment.userData, {
      vault: environment.vault,
      port,
      ...(options.extraEnv ? { extraEnv: options.extraEnv } : {})
    }),
    timeout: 60_000
  });
  const origin = `http://127.0.0.1:${port}`;
  const browserData = join(environment.root, 'browser-data');
  let browser: ElectronApplication | null = null;
  try {
    await waitForWebServer(origin);
    await mkdir(browserData, { recursive: true });
    browser = await electron.launch({
      args: [...linuxFlags, BROWSER_MAIN_PATH],
      cwd: PROJECT_ROOT,
      env: { ...childEnvironment(browserData), ASAKI_E2E_PAGE_URL: origin },
      timeout: 60_000
    });
    const page = await browser.firstWindow({ timeout: 60_000 });
    await page.waitForLoadState('domcontentloaded');
    return {
      origin,
      port,
      server,
      page,
      environment,
      async close() {
        await browser?.close().catch(() => undefined);
        // `close` asks the app to quit, which is the flush-then-exit path.
        await server.close().catch(() => undefined);
        await environment.cleanup();
      }
    };
  } catch (error) {
    await browser?.close().catch(() => undefined);
    await server.close().catch(() => undefined);
    await environment.cleanup();
    throw error;
  }
}
