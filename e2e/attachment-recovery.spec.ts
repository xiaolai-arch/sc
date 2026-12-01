import { expect, test } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { StudyCoachApi } from '../src/shared/ipc';
import type { ConversationMessage } from '../src/shared/conversations';
import { createIsolatedEnvironment, FRESH_MACHINE_MAIN_PATH, launchStudyCoach } from './support/launch';

async function launchIsolated() {
  const environment = await createIsolatedEnvironment();
  const home = join(environment.root, 'home');
  const roaming = join(environment.root, 'roaming');
  const local = join(environment.root, 'local');
  await Promise.all([home, roaming, local].map((dir) => mkdir(dir, { recursive: true })));
  const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows';
  const launched = await launchStudyCoach(environment, {
    entryPath: FRESH_MACHINE_MAIN_PATH,
    extraEnv: {
      STUDY_COACH_E2E_DOCUMENTS_DIR: home,
      HOME: home,
      USERPROFILE: home,
      APPDATA: roaming,
      LOCALAPPDATA: local,
      PATH: `${systemRoot}\\System32;${systemRoot}`,
      Path: `${systemRoot}\\System32;${systemRoot}`
    }
  });
  const actualUserData = await launched.app.evaluate(({ app }) => app.getPath('userData'));
  const actualVault = await launched.page.evaluate(async () =>
    (await (window as unknown as { studyCoach: StudyCoachApi }).studyCoach.getSettings()).vaultPath
  );
  expect(resolve(actualUserData)).toBe(resolve(environment.userData));
  expect(resolve(actualVault)).toBe(resolve(environment.vault));
  await launched.app.evaluate(({ session }) => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      callback({ cancel: !/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(details.url) });
    });
  });
  return launched;
}

test('delayed creation keeps attachments on their original turn and stores only metadata', async () => {
  const launched = await launchIsolated();
  const { app, page, environment } = launched;
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1200, 800));
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect(page.getByRole('button', { name: '新对话', exact: true })).toBeVisible();
    await app.evaluate(({ ipcMain }) => {
      const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, (...args: unknown[]) => Promise<unknown>>;
      const create = 'study-coach:conversations:create';
      const stream = 'study-coach:butler:stream';
      const originalCreate = handlers.get(create)!;
      const originalStream = handlers.get(stream)!;
      const qa = { entered: false, release: undefined as (() => void) | undefined, streams: [] as unknown[] };
      Reflect.set(globalThis, 'attachmentQa', qa);
      ipcMain.removeHandler(create);
      ipcMain.handle(create, async (...args) => {
        if (!qa.entered) {
          qa.entered = true;
          await new Promise<void>((done) => { qa.release = done; });
        }
        return originalCreate(...args);
      });
      ipcMain.removeHandler(stream);
      ipcMain.handle(stream, async (...args) => {
        qa.streams.push(args[1]);
        return originalStream(...args);
      });
    });
    await page.getByLabel('选择附件').setInputFiles({ name: 'source.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic-private-body') });
    await expect(page.getByRole('button', { name: '移除附件 source.txt' })).toBeVisible();
    await page.getByLabel('向阿咲提问').fill('original attachment turn');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'attachmentQa').entered)).toBe(true);
    await page.getByRole('button', { name: '新对话', exact: true }).click();
    await expect(page.getByRole('button', { name: '移除附件 source.txt' })).toHaveCount(0);
    await page.getByLabel('向阿咲提问').fill('separate turn');
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled();
    await app.evaluate(() => Reflect.get(globalThis, 'attachmentQa').release());
    await expect(page.getByText(/正在发送，完成后/)).toHaveCount(0, { timeout: 30_000 });
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(async () => page.evaluate(async () => {
      const api = (window as unknown as { studyCoach: StudyCoachApi }).studyCoach;
      const list = await api.listConversations();
      const conversations = await Promise.all(list.map((item) => api.getConversation(item.id)));
      return conversations.filter((item) => item?.messages.some((message) => message.text === 'original attachment turn' || message.text === 'separate turn')).length;
    }), { timeout: 30_000 }).toBe(2);
    const conversations = await page.evaluate(async () => {
      const api = (window as unknown as { studyCoach: StudyCoachApi }).studyCoach;
      return Promise.all((await api.listConversations()).map((item) => api.getConversation(item.id)));
    });
    const first = conversations.find((item) => item?.messages.some((message) => message.text === 'original attachment turn'))!;
    const second = conversations.find((item) => item?.messages.some((message) => message.text === 'separate turn'))!;
    expect(first?.messages.find((message) => message.text === 'original attachment turn')?.attachments).toEqual([
      { name: 'source.txt', mediaType: 'text/plain', size: 22, kind: 'text' }
    ]);
    expect(second?.messages.find((message) => message.text === 'separate turn')?.attachments ?? []).toEqual([]);
    const stored = await readFile(join(environment.userData, 'conversations', `${first!.id}.json`), 'utf8');
    expect(stored).toContain('source.txt');
    expect(stored).not.toContain('synthetic-private-body');
    await page.evaluate(async (id) => {
      const api = (window as unknown as { studyCoach: StudyCoachApi }).studyCoach;
      await api.appendConversationMessage(id, {
        id: 'metadata-injection', role: 'user', text: 'only metadata', createdAt: new Date().toISOString(),
        attachments: [{ name: 'safe.txt', mediaType: 'text/plain', size: 3, kind: 'text', data: 'do-not-persist-body', path: 'do-not-persist-path' }]
      } as unknown as ConversationMessage);
    }, first!.id);
    const afterInjection = await readFile(join(environment.userData, 'conversations', `${first!.id}.json`), 'utf8');
    expect(afterInjection).toContain('safe.txt');
    expect(afterInjection).not.toContain('do-not-persist-body');
    expect(afterInjection).not.toContain('do-not-persist-path');
    await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'attachmentQa').streams.length)).toBeGreaterThanOrEqual(2);
    const streams = await app.evaluate(() => Reflect.get(globalThis, 'attachmentQa').streams as Array<{ input: { message: string; attachments?: Array<{ name: string; data: string }> } }>);
    const original = streams.find((entry) => entry.input.message === 'original attachment turn');
    const separate = streams.find((entry) => entry.input.message === 'separate turn');
    expect(original?.input.attachments?.[0]).toMatchObject({ name: 'source.txt', data: 'synthetic-private-body' });
    expect(separate?.input.attachments ?? []).toEqual([]);
    await page.getByRole('button', { name: /original attachment turn/ }).click();
    await expect(page.getByText('source.txt', { exact: true })).toBeVisible();
  } finally {
    await launched.close();
  }
});

test('selected synthetic filenames use safe Unicode metadata through real IPC', async () => {
  const launched = await launchIsolated();
  const { page, environment } = launched;
  try {
    const longName = `${'😀'.repeat(160)}.txt`;
    const boundary = `${'a'.repeat(119)}😀.txt`;
    const expected = `${'😀'.repeat(155)}….txt`;
    await page.getByLabel('选择附件').evaluate((input, { name, boundaryName }) => {
      const files = new DataTransfer();
      files.items.add(new File(['private first'], 'notes\\draft.txt', { type: 'text/plain' }));
      files.items.add(new File(['private second'], name, { type: 'text/plain' }));
      files.items.add(new File(['private third'], boundaryName, { type: 'text/plain' }));
      (input as HTMLInputElement).files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, { name: longName, boundaryName: boundary });
    await expect(page.getByRole('button', { name: '移除附件 notes_draft.txt' })).toBeVisible();
    await expect(page.getByRole('button', { name: `移除附件 ${expected}` })).toBeVisible();
    await page.getByLabel('向阿咲提问').fill('E2E_FILENAME_ECHO_ONLY');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(async () => page.evaluate(async () => {
      const api = (window as unknown as { studyCoach: StudyCoachApi }).studyCoach;
      const conversations = await Promise.all((await api.listConversations()).map((item) => api.getConversation(item.id)));
      return conversations.find((item) => item?.messages.some((message) => message.text === 'E2E_FILENAME_ECHO_ONLY')) ?? null;
    }), { timeout: 30_000 }).not.toBeNull();
    const saved = await page.evaluate(async () => {
      const api = (window as unknown as { studyCoach: StudyCoachApi }).studyCoach;
      const conversations = await Promise.all((await api.listConversations()).map((item) => api.getConversation(item.id)));
      return conversations.find((item) => item?.messages.some((message) => message.text === 'E2E_FILENAME_ECHO_ONLY'))!;
    });
    expect(saved.messages.find((message) => message.text === 'E2E_FILENAME_ECHO_ONLY')?.attachments?.map((item) => item.name))
      .toEqual(['notes_draft.txt', expected, boundary]);
    await expect.poll(async () => page.evaluate(async () => {
      const api = (window as unknown as { studyCoach: StudyCoachApi }).studyCoach;
      const conversations = await Promise.all((await api.listConversations()).map((item) => api.getConversation(item.id)));
      return conversations.flatMap((item) => item?.messages ?? []).filter((message) => message.role === 'assistant').map((message) => message.text).join('\n');
    }), { timeout: 30_000 }).toContain(`[文件附件：${boundary}]`);
    const assistant = await page.evaluate(async (id) => {
      const api = (window as unknown as { studyCoach: StudyCoachApi }).studyCoach;
      return (await api.getConversation(id))!.messages.filter((message) => message.role === 'assistant').map((message) => message.text).join('\n');
    }, saved.id);
    expect(assistant).toContain(`[文件附件：${expected}]`);
    expect(assistant).toContain('[文件附件：notes_draft.txt]');
    const disk = await readFile(join(environment.userData, 'conversations', `${saved.id}.json`), 'utf8');
    expect(disk).not.toContain('private first');
    expect(disk).not.toContain('private second');
    expect(disk).not.toContain('private third');
    await expect(page.evaluate(async (id) => {
      const api = (window as unknown as { studyCoach: StudyCoachApi }).studyCoach;
      await api.appendConversationMessage(id, {
        id: 'path-injection', role: 'user', text: 'x', createdAt: 'now',
        attachments: [{ name: 'C:\\private\\secret.txt', mediaType: 'text/plain', size: 1, kind: 'text' }]
      });
    }, saved.id)).rejects.toThrow(/消息附件/);
  } finally {
    await launched.close();
  }
});

test('real IPC error recheck clears its stale banner and long recovery remains usable at narrow width', async ({}, testInfo) => {
  const launched = await launchIsolated();
  const { app, page } = launched;
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(480, 800));
    await page.setViewportSize({ width: 480, height: 800 });
    await expect(page.getByLabel('向阿咲提问')).toBeVisible();
    await app.evaluate(({ ipcMain }) => {
      const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, (...args: unknown[]) => Promise<unknown>>;
      const append = 'study-coach:conversations:append-message';
      const get = 'study-coach:conversations:get';
      const originalAppend = handlers.get(append)!;
      const originalGet = handlers.get(get)!;
      let failRead = false;
      let used = false;
      ipcMain.removeHandler(append);
      ipcMain.handle(append, async (...args) => {
        if (!used) {
          used = true;
          await originalAppend(...args);
          failRead = true;
          throw new Error('TEST INJECTION: response lost after write');
        }
        return originalAppend(...args);
      });
      ipcMain.removeHandler(get);
      ipcMain.handle(get, async (...args) => {
        if (failRead) {
          failRead = false;
          throw new Error('TEST INJECTION: read unavailable');
        }
        return originalGet(...args);
      });
    });
    const longText = '这是一段测试恢复布局的内容。'.repeat(220);
    await page.getByLabel('选择附件').setInputFiles({ name: 'recovery.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic-recovery') });
    await expect(page.getByRole('button', { name: '移除附件 recovery.txt' })).toBeVisible();
    await page.getByLabel('向阿咲提问').fill(longText);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.getByText('无法确认消息是否已保存，请先检查原对话再恢复重试。')).toBeVisible();
    const message = page.getByLabel('待恢复的消息内容');
    await expect(message).toHaveText(longText);
    const box = await page.getByRole('button', { name: '重新核对原消息' }).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y + box!.height).toBeLessThanOrEqual(800);
    await page.screenshot({ path: testInfo.outputPath('narrow-recovery.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '重新核对原消息' }).click();
    await expect(page.getByText(/原消息已保存，但本次没有启动回复/)).toBeVisible();
    await expect(page.getByText('无法确认消息是否已保存，请先检查原对话再恢复重试。')).toHaveCount(0);
    await expect(page.getByText('附件：recovery.txt')).toBeVisible();
    await expect(message).toHaveText(longText);
    await page.screenshot({ path: testInfo.outputPath('narrow-rechecked.png'), animations: 'disabled' });
  } finally {
    await launched.close();
  }
});
