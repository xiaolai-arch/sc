// @vitest-environment jsdom
import type { StudyCoachApi } from '../../src/shared/ipc';
import { APP_IPC_CHANNELS } from '../../src/shared/bridge';
import { setPathPickerOpener, type PathPickerRequest } from '../../src/renderer/shell/path-picker';
import { createWebApi } from '../../web/real-api';

const TOKEN = 'c'.repeat(64);

type Stream = InstanceType<typeof FakeEventSource>;

/** Just enough of EventSource: the page's handlers, fired by the test. */
class FakeEventSource {
  static latest: FakeEventSource | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public readonly url: string) {
    FakeEventSource.latest = this;
  }
}

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

type Call = { url: string; init: RequestInit };

function install(options: { reply?: (url: string, init: RequestInit) => Response } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const call = { url: String(url), init: init ?? {} };
      calls.push(call);
      return options.reply
        ? options.reply(call.url, call.init)
        : response(200, { value: 'ok' });
    })
  );
  window.__ASAKI_TOKEN__ = TOKEN;
  const reload = vi.fn();
  const api = createWebApi({ reload });
  const stream = FakeEventSource.latest!;
  const open = () => stream.onopen?.();
  const body = (index: number) =>
    JSON.parse(String(calls[index]!.init.body)) as {
      channel: string;
      args: unknown[];
      clientId: string;
    };
  return { api, stream, open, calls, body, reload };
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete window.__ASAKI_TOKEN__;
  setPathPickerOpener(null);
});

test('one event stream per page, authorised by the token in the URL', () => {
  install();
  const url = new URL(FakeEventSource.latest!.url, 'http://127.0.0.1:5173');
  expect(url.pathname).toBe('/api/events');
  expect(url.searchParams.get('token')).toBe(TOKEN);
  expect(url.searchParams.get('id')).toMatch(/^[a-f0-9-]{36}$/);
});

test('a call waits for the stream, then names the channel, its arguments and the page', async () => {
  const { api, open, calls, body } = install();

  let settled = false;
  const pending = api.listConversations().then((value) => {
    settled = true;
    return value;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(settled).toBe(false);
  expect(calls).toHaveLength(0);

  open();
  await pending;

  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe('/api/invoke');
  expect(calls[0]!.init.method).toBe('POST');
  expect(calls[0]!.init.headers).toEqual({
    'Content-Type': 'application/json',
    'X-ASAKI-Token': TOKEN
  });
  expect(body(0)).toEqual({
    channel: 'study-coach:conversations:list',
    args: [],
    clientId: expect.stringMatching(/^[a-f0-9-]{36}$/)
  });
});

test('every call comes from the same page id, and events fan out by channel', async () => {
  const { api, open, body, stream } = install();
  open();
  const opened = vi.fn();
  const changed = vi.fn();
  api.onConversationOpened(opened);
  api.onConversationChanged(changed);

  await api.getBootstrap();
  await api.listWorkspaces();
  expect(body(0)!.clientId).toBe(body(1)!.clientId);

  stream.onmessage?.({
    data: JSON.stringify({ channel: 'study-coach:conversations:changed', payload: { conversationId: 'c1' } })
  });
  stream.onmessage?.({
    data: JSON.stringify({ channel: 'study-coach:conversations:open', payload: { conversationId: 'c1' } })
  });
  stream.onmessage?.({
    data: JSON.stringify({ channel: 'study-coach:conversations:changed', payload: 'not-a-record' })
  });
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledWith('c1');
  expect(opened).toHaveBeenCalledWith('c1');
});

test("the server's own error message is what the page sees", async () => {
  const { api, open } = install({
    reply: () => response(501, { error: '这个操作在本地 Web 版中不可用，请使用桌面版。' })
  });
  open();

  await expect(api.openPath('C:\\notes')).rejects.toThrow('本地 Web 版中不可用');
});

test('a reply without a message falls back to a generic one', async () => {
  const { api, open } = install({ reply: () => new Response('', { status: 500 }) });
  open();

  await expect(api.openPath('C:\\notes')).rejects.toThrow('本地服务请求失败');
});

test('a page whose stream never opens does not hang on calls', async () => {
  const { api, stream, calls } = install();

  const pending = api.getBootstrap();
  stream.onerror?.();
  await expect(pending).rejects.toThrow('本地服务连接失败');
  expect(calls).toHaveLength(0);
});

test('after a first connection a dropped stream is not a failure: the browser reconnects', async () => {
  const { api, open, stream, calls } = install();
  open();
  stream.onerror?.();

  await expect(api.getBootstrap()).resolves.toBe('ok');
  expect(calls).toHaveLength(1);
});

test('picking paths happens in the page; nothing is sent to the server', async () => {
  const { api, open, calls } = install();
  open();
  const requests: PathPickerRequest[] = [];
  setPathPickerOpener(async (request) => {
    requests.push(request);
    return ['D:\\course\\01-集合.mp4', 'D:\\course\\02-函数.mp4'];
  });

  expect(await api.pickVideoFolder?.()).toBe('D:\\course\\01-集合.mp4');
  expect(await api.pickOutputDirectory?.()).toBe('D:\\course\\01-集合.mp4');
  expect(await api.chooseBackupDirectory?.()).toBe('D:\\course\\01-集合.mp4');
  expect(await api.pickVideoFiles()).toEqual(['D:\\course\\01-集合.mp4', 'D:\\course\\02-函数.mp4']);
  expect(calls).toHaveLength(0);

  expect(requests.map((request) => [request.mode, request.title, request.multiple])).toEqual([
    ['directory', '选择课程视频文件夹', undefined],
    ['directory', '选择笔记输出文件夹', undefined],
    ['directory', '选择自动备份文件夹', undefined],
    ['files', '选择课程视频', true]
  ]);
  expect(requests[3]!.extensions).toEqual(expect.arrayContaining(['mp4', 'mkv', 'mov', 'rmvb']));
  expect(requests[3]!.extensions).not.toContain('.mp4');
});

test('destinations may be folders that do not exist yet; sources and video folders may not', async () => {
  const { api, open } = install();
  open();
  const requests: PathPickerRequest[] = [];
  setPathPickerOpener(async (request) => {
    requests.push(request);
    return ['D:\\new-folder'];
  });

  await api.exportBackup?.();
  await api.chooseBackupDirectory?.();
  await api.pickOutputDirectory?.();
  await api.pickVideoFolder?.();
  await api.restoreBackup?.();

  expect(requests.map((request) => [request.title, request.create === true])).toEqual([
    ['选择备份保存位置', true],
    ['选择自动备份文件夹', true],
    ['选择笔记输出文件夹', true],
    ['选择课程视频文件夹', false],
    ['选择 ASAKI 备份文件夹', false]
  ]);
});

test('a cancelled picker reads as null and sends nothing', async () => {
  const { api, open, calls } = install();
  open();
  setPathPickerOpener(async () => null);

  expect(await api.pickVideoFiles()).toBeNull();
  expect(await api.exportBackup?.()).toBeNull();
  expect(await api.restoreBackup?.()).toBeNull();
  expect(calls).toHaveLength(0);
});

test('export names the picked folder in the request and returns the result', async () => {
  const result = { path: 'D:\\backups\\study-coach-backup-2026-12-06-1040', copied: { vault: true } };
  const { api, open, body } = install({ reply: () => response(200, { value: result }) });
  open();
  setPathPickerOpener(async (request) => (request.mode === 'directory' ? ['D:\\backups'] : null));

  expect(await api.exportBackup?.()).toEqual(result);
  expect(body(0)).toEqual({
    channel: APP_IPC_CHANNELS.exportBackup,
    args: [{ targetDir: 'D:\\backups' }],
    clientId: expect.any(String)
  });

  expect(await api.restoreBackup?.()).toEqual(result);
  expect(body(1)).toEqual({
    channel: APP_IPC_CHANNELS.restoreBackup,
    args: [{ sourceDir: 'D:\\backups' }],
    clientId: expect.any(String)
  });
});

test('restart reloads the page once the server has rebuilt', async () => {
  const { api, open, body, calls, reload } = install();
  open();

  await api.restartApp?.();

  expect(body(0)!.channel).toBe(APP_IPC_CHANNELS.restartApp);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(calls).toHaveLength(1);
});

test('a restart that fails leaves the page alone so the error can be read', async () => {
  const { api, open, reload } = install({
    reply: () => response(500, { error: '本地服务正在停止。' })
  });
  open();

  await expect(api.restartApp?.()).rejects.toThrow('本地服务正在停止。');
  expect(reload).not.toHaveBeenCalled();
});

test('the rest of the bridge is untouched: a normal call keeps its channel', async () => {
  const { api, open, body } = install();
  open();

  await api.updateSettings({ displayName: '小林' });

  expect(body(0)).toEqual({
    channel: 'study-coach:settings:update',
    args: [{ displayName: '小林' }],
    clientId: expect.any(String)
  });
  const _type: StudyCoachApi = api;
  void _type;
});
