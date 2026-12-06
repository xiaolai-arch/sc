import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_DISPLAY_NAME } from '../src/main/settings/defaults';
import {
  PROJECT_ROOT,
  START_WEB_LAUNCHER_PATH,
  createIsolatedEnvironment,
  freePort,
  launchWebStudyCoach,
  waitForWebServer,
  waitForWebServerGone,
  webModeEnvironment,
  type IsolatedEnvironment,
  type LaunchedWebStudyCoach
} from './support/launch';

const electronPath = createRequire(__filename)('electron') as string;

/** What the page exposes to scripts; the e2e build does not see the renderer's types. */
type WebWindow = Window & {
  studyCoach?: { getBootstrap(): Promise<{ needsOnboarding: boolean }> };
  studyCoachPrototype?: unknown;
  studyCoachSurface?: string;
};

/** Home greeting; the 称呼 comes from the same default the app ships with. */
const HOME_GREETING = new RegExp(
  `^(早上好|中午好|下午好|晚上好|夜深了)，${DEFAULT_DISPLAY_NAME}。$`
);

test.describe('ASAKI local web', () => {
  test('the page is the app: a chat turn streams over the local server and survives a reload', async () => {
    const launched: LaunchedWebStudyCoach = await launchWebStudyCoach();
    const { page, environment, origin } = launched;

    try {
      // The first load happened before anything could listen for its output,
      // so the flow starts from a reload with the listeners in place.
      const consoleErrors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      page.on('pageerror', (error) => consoleErrors.push(error.message));

      await test.step('loads as the web surface under a strict content policy', async () => {
        await page.reload();
        await page.waitForLoadState('domcontentloaded');
        await expect(page.getByText(HOME_GREETING)).toBeVisible({ timeout: 30_000 });

        const surface = await page.evaluate(() => {
          const view = window as unknown as WebWindow;
          return { surface: view.studyCoachSurface, prototype: Boolean(view.studyCoachPrototype) };
        });
        expect(surface).toEqual({ surface: 'web', prototype: false });

        const response = await page.request.get(`${origin}/`);
        const policy = response.headers()['content-security-policy'] ?? '';
        expect(policy).toContain("default-src 'self'");
        expect(policy).toContain("frame-ancestors 'none'");
        // The one inline script is the token; it is allowed by nonce only.
        const html = await response.text();
        expect(html.match(/<script/g)).toHaveLength(2);
        expect(html).toMatch(/<script nonce="[^"]+">window\.__ASAKI_TOKEN__=/);
      });

      await test.step('a chat turn streams through the page event stream', async () => {
        await page.getByRole('button', { name: '新对话' }).click();
        await page.getByLabel('向阿咲提问').fill('我想考研');
        await page.getByRole('button', { name: '发送' }).click();

        const thinking = page.getByRole('button', { name: /思考/ }).first();
        await expect(thinking).toBeVisible({ timeout: 30_000 });
        await thinking.click();
        await expect(page.getByText(/我先创建考研项目/)).toBeVisible();
        await expect(page.getByText(/已创建项目「考研」/).last()).toBeVisible({
          timeout: 30_000
        });
        await page.getByRole('button', { name: '打开项目：考研' }).click();
        await expect(page.getByRole('heading', { name: '考研', exact: true })).toBeVisible();
      });

      await test.step('the same data is on disk and comes back after a reload', async () => {
        const workspaces = await readdir(join(environment.vault, 'workspaces'));
        expect(workspaces.length).toBeGreaterThan(0);

        await page.reload();
        await page.waitForLoadState('domcontentloaded');
        await expect(page.getByText(HOME_GREETING)).toBeVisible({ timeout: 30_000 });
        await page.getByRole('button', { name: '考研', exact: true }).click();
        await page.getByRole('button', { name: /我想考研/ }).click();
        await expect(page.getByText(/已创建项目「考研」/).last()).toBeVisible({
          timeout: 30_000
        });
      });

      expect(consoleErrors).toEqual([]);
    } finally {
      await launched.close();
    }
  });

  test('backup and restore work in the page, and a restore restarts the server in place', async () => {
    const launched: LaunchedWebStudyCoach = await launchWebStudyCoach();
    const { page, environment } = launched;

    try {
      page.on('dialog', (dialog) => void dialog.accept());
      const exports = join(environment.root, 'exports');

      await test.step('picks a backup folder in the page and the backup lands on disk', async () => {
        await page.getByRole('button', { name: '打开设置' }).click();
        // The web server has no login item to offer, so the card is not shown.
        await expect(page.getByText('开机自启')).toHaveCount(0);
        await page.getByRole('button', { name: '导出备份…' }).click();

        const dialog = page.getByRole('dialog', { name: '选择备份保存位置' });
        await expect(dialog).toBeVisible();
        // The listing starts at the home folder; wait until it has arrived.
        await expect(dialog.getByLabel('路径')).not.toHaveValue('', { timeout: 15_000 });
        // The destination does not exist yet, like a new folder in a native
        // dialog; the export that follows creates it.
        await dialog.getByLabel('路径').fill(exports);
        await dialog.getByLabel('路径').press('Enter');
        await expect(dialog.getByText('这个文件夹还不存在，选择后会创建它。')).toBeVisible();
        await dialog.getByRole('button', { name: '选择此文件夹' }).click();

        await expect(page.getByText(/已导出到/)).toBeVisible({ timeout: 30_000 });
        const folders = await readdir(exports);
        const backup = folders.find((name) => name.startsWith('study-coach-backup-'));
        expect(backup).toBeTruthy();
        expect((await readdir(join(exports, backup!))).sort()).toEqual(
          expect.arrayContaining(['README.txt', 'state.json', 'vault'])
        );
      });

      await test.step('restores from that folder and restarts without losing the address', async () => {
        const backup = join(
          exports,
          (await readdir(exports)).find((name) => name.startsWith('study-coach-backup-'))!
        );
        await page.getByRole('button', { name: '从备份恢复…' }).click();
        const dialog = page.getByRole('dialog', { name: '选择 ASAKI 备份文件夹' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByLabel('路径')).not.toHaveValue('', { timeout: 15_000 });
        await dialog.getByLabel('路径').fill(backup);
        await dialog.getByLabel('路径').press('Enter');
        // The backup's own files prove the listing is of that folder.
        await expect(dialog.getByRole('button', { name: 'README.txt' })).toBeVisible();
        await dialog.getByRole('button', { name: '选择此文件夹' }).click();
        await expect(page.getByText('恢复完成，重启后生效。')).toBeVisible({ timeout: 30_000 });

        // The reload is the page's own doing once the server has rebuilt.
        await page.getByRole('button', { name: '立即重启' }).click();
        await page.waitForLoadState('domcontentloaded');
        await expect(page.getByText(HOME_GREETING)).toBeVisible({ timeout: 30_000 });
        const bootstrap = await page.evaluate(async () => {
          const view = window as unknown as WebWindow;
          return view.studyCoach!.getBootstrap();
        });
        expect(bootstrap.needsOnboarding).toBe(false);
      });
    } finally {
      await launched.close();
    }
  });

  test('one process per data folder, and no server outlives its launcher', async () => {
    test.setTimeout(120_000);

    await test.step('a second server on the same data folder steps aside', async () => {
      const launched: LaunchedWebStudyCoach = await launchWebStudyCoach();
      const { environment, origin, server } = launched;
      try {
        const second = spawn(electronPath, [PROJECT_ROOT], {
          cwd: PROJECT_ROOT,
          env: webModeEnvironment(environment.userData, {
            vault: environment.vault,
            extraEnv: { ASAKI_WEB_PORT: String(await freePort()) }
          }),
          stdio: 'pipe'
        });
        let output = '';
        second.stdout.on('data', (chunk: Buffer) => (output += String(chunk)));
        second.stderr.on('data', (chunk: Buffer) => (output += String(chunk)));
        const code = await new Promise<number | null>((settle) => second.once('exit', settle));

        expect(code).toBe(0);
        expect(output).toContain('没有启动');
        // The first keeps the data and the page.
        expect(server.process().exitCode).toBeNull();
        expect((await fetch(`${origin}/`)).status).toBe(200);
      } finally {
        await launched.close();
      }
    });

    await test.step('killing the launcher takes the server with it', async () => {
      const environment: IsolatedEnvironment = await createIsolatedEnvironment();
      const port = await freePort();
      const origin = `http://127.0.0.1:${port}`;
      const launcher = spawn(process.execPath, [START_WEB_LAUNCHER_PATH], {
        cwd: PROJECT_ROOT,
        env: webModeEnvironment(environment.userData, { vault: environment.vault, port }),
        stdio: 'ignore'
      });
      try {
        await waitForWebServer(origin);
        // A forced kill: the launcher gets no chance to pass anything on.
        launcher.kill();
        await waitForWebServerGone(origin);
      } finally {
        launcher.kill();
        await environment.cleanup();
      }
    });
  });
});
