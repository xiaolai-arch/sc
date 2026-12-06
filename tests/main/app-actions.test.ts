import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  registerAppActions,
  type AppActionHost,
  type PickerOptions
} from '../../src/main/app-actions';
import { APP_IPC_CHANNELS, VIDEO_NOTES_CHANNELS } from '../../src/shared/bridge';
import type { SettingsService } from '../../src/main/settings/settings-service';

type Listener = (event: unknown, ...args: unknown[]) => unknown;

function recorder() {
  const listeners = new Map<string, Listener>();
  return {
    handle: (channel: string, listener: Listener) => {
      listeners.set(channel, listener);
    },
    call: (channel: string, ...args: unknown[]) => listeners.get(channel)!({}, ...args)
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** A machine with data (the source) and a second, fresh one (the target). */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'asaki-app-actions-'));
  const userData = join(root, 'user-data');
  const vault = join(root, 'vault');
  await mkdir(join(vault, 'workspaces', 'kaoyan'), { recursive: true });
  await writeFile(join(vault, 'workspaces', 'kaoyan', 'workspace.md'), 'vault-data', 'utf8');
  await mkdir(join(userData, 'conversations'), { recursive: true });
  await writeFile(join(userData, 'conversations', 'c1.json'), '{"id":"c1"}', 'utf8');
  await writeFile(
    join(userData, 'state.json'),
    '{"onboarded":true,"settings":{"displayName":"小林"}}',
    'utf8'
  );
  await writeFile(join(userData, 'usage.json'), '[]', 'utf8');

  const fresh = join(root, 'fresh');
  await mkdir(join(fresh, 'user-data'), { recursive: true });
  await mkdir(join(fresh, 'vault'), { recursive: true });

  return {
    root,
    userData,
    vault,
    destination: join(root, 'exports'),
    freshUserData: join(fresh, 'user-data'),
    freshVault: join(fresh, 'vault'),
    cleanup: () => rm(root, { recursive: true, force: true })
  };
}

function harness(picks: string[]) {
  const ipc = recorder();
  const settings = {
    update: vi.fn(async () => ({ backup: {} })),
    get: vi.fn(async () => ({ backup: {} }))
  };
  const host: AppActionHost = {
    pickPaths: vi.fn(async (_options: PickerOptions) => picks),
    getPaths: vi.fn(),
    adoptRestoredState: vi.fn(async () => undefined),
    restart: vi.fn(),
    openPath: vi.fn(async () => '')
  };
  registerAppActions(ipc, host, settings as unknown as SettingsService);
  return { ipc, settings, host };
}

let current: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  current = await fixture();
});
afterEach(async () => {
  await current.cleanup();
});

test('desktop export: the native dialog picks the folder, then the bookkeeping runs', async () => {
  const { ipc, settings, host } = harness([current.destination]);
  vi.mocked(host.getPaths).mockResolvedValue({
    vaultPath: current.vault,
    userDataPath: current.userData
  });

  const result = (await ipc.call(APP_IPC_CHANNELS.exportBackup)) as { path: string };

  expect(vi.mocked(host.pickPaths)).toHaveBeenCalledWith({
    title: '选择备份保存位置',
    properties: ['openDirectory', 'createDirectory']
  });
  expect(result.path.startsWith(current.destination)).toBe(true);
  expect(await exists(join(result.path, 'vault', 'workspaces', 'kaoyan', 'workspace.md'))).toBe(true);
  expect(await exists(join(result.path, 'secrets'))).toBe(false);
  expect(settings.update).toHaveBeenCalledWith(
    expect.objectContaining({ backup: expect.objectContaining({ lastBackupOutcome: 'ok' }) })
  );
});

test('web export: the request already names the folder, so no dialog is asked', async () => {
  const { ipc, host } = harness([]);
  vi.mocked(host.getPaths).mockResolvedValue({
    vaultPath: current.vault,
    userDataPath: current.userData
  });

  const result = (await ipc.call(APP_IPC_CHANNELS.exportBackup, {
    targetDir: current.destination
  })) as { path: string; copied: Record<string, boolean> };

  expect(host.pickPaths).not.toHaveBeenCalled();
  expect(result.copied).toEqual({ vault: true, conversations: true, state: true, usage: true });
  expect(result.path.startsWith(current.destination)).toBe(true);
});

test('a cancelled export is null and records nothing', async () => {
  const { ipc, settings } = harness([]);

  expect(await ipc.call(APP_IPC_CHANNELS.exportBackup)).toBeNull();
  expect(settings.update).not.toHaveBeenCalled();
});

test('a non-absolute folder in the request is refused before anything is touched', async () => {
  const { ipc, host } = harness([current.destination]);
  vi.mocked(host.getPaths).mockResolvedValue({
    vaultPath: current.vault,
    userDataPath: current.userData
  });

  await expect(ipc.call(APP_IPC_CHANNELS.exportBackup, { targetDir: 'relative' })).rejects.toThrow(
    '路径无效。'
  );
  await expect(ipc.call(APP_IPC_CHANNELS.exportBackup, 'C:\\backups')).rejects.toThrow(
    '路径无效。'
  );
  expect(host.pickPaths).not.toHaveBeenCalled();
});

test('a failed export records the failure and only surfaces a sanitized message', async () => {
  const { ipc, settings, host } = harness([current.destination]);
  vi.mocked(host.getPaths).mockRejectedValue(new Error('sk-abcdefghijklmnop blew up'));

  await expect(ipc.call(APP_IPC_CHANNELS.exportBackup)).rejects.toThrow(/\[redacted\]/);
  await expect(ipc.call(APP_IPC_CHANNELS.exportBackup)).rejects.not.toThrow('sk-abc');
  expect(settings.update).toHaveBeenCalledWith(
    expect.objectContaining({ backup: expect.objectContaining({ lastBackupOutcome: 'failed' }) })
  );
});

test('web restore: the request names the backup, and adopted settings are reloaded', async () => {
  const source = harness([]);
  vi.mocked(source.host.getPaths).mockResolvedValue({
    vaultPath: current.vault,
    userDataPath: current.userData
  });
  const backup = (await source.ipc.call(APP_IPC_CHANNELS.exportBackup, {
    targetDir: current.destination
  })) as { path: string };

  // A fresh machine has no state.json of its own, so the backup's is adopted.
  const target = harness([]);
  vi.mocked(target.host.getPaths).mockResolvedValue({
    vaultPath: current.freshVault,
    userDataPath: current.freshUserData
  });

  const result = (await target.ipc.call(APP_IPC_CHANNELS.restoreBackup, {
    sourceDir: backup.path
  })) as { path: string; safetyPath: string; restored: Record<string, boolean> };

  expect(target.host.pickPaths).not.toHaveBeenCalled();
  expect(result.path).toBe(backup.path);
  expect(result.restored.state).toBe(true);
  expect(await exists(join(current.freshVault, 'workspaces', 'kaoyan', 'workspace.md'))).toBe(true);
  expect(await exists(join(result.safetyPath))).toBe(true);
  expect(await readFile(join(current.freshUserData, 'state.json'), 'utf8')).toContain('小林');
  // Order matters: the store re-reads the adopted file before the page learns.
  expect(target.host.adoptRestoredState).toHaveBeenCalledTimes(1);
});

test('a machine with its own settings keeps them, so there is nothing to re-read', async () => {
  const source = harness([]);
  vi.mocked(source.host.getPaths).mockResolvedValue({
    vaultPath: current.vault,
    userDataPath: current.userData
  });
  const backup = (await source.ipc.call(APP_IPC_CHANNELS.exportBackup, {
    targetDir: current.destination
  })) as { path: string };

  // Restoring over the very machine the backup came from: state stays as is.
  const same = harness([]);
  vi.mocked(same.host.getPaths).mockResolvedValue({
    vaultPath: current.vault,
    userDataPath: current.userData
  });
  const result = (await same.ipc.call(APP_IPC_CHANNELS.restoreBackup, {
    sourceDir: backup.path
  })) as { restored: Record<string, boolean> };

  expect(result.restored.state).toBe(false);
  expect(same.host.adoptRestoredState).not.toHaveBeenCalled();
});

test('a cancelled restore is null and re-reads nothing', async () => {
  const { ipc, host } = harness([]);
  vi.mocked(host.getPaths).mockResolvedValue({
    vaultPath: current.vault,
    userDataPath: current.userData
  });

  expect(await ipc.call(APP_IPC_CHANNELS.restoreBackup)).toBeNull();
  expect(host.adoptRestoredState).not.toHaveBeenCalled();
});

test('restart and openPath hand straight to the platform', async () => {
  const { ipc, host } = harness([]);

  await ipc.call(APP_IPC_CHANNELS.restartApp);
  expect(host.restart).toHaveBeenCalledTimes(1);

  await expect(ipc.call(APP_IPC_CHANNELS.openPath, '')).rejects.toThrow('路径无效。');
  await ipc.call(APP_IPC_CHANNELS.openPath, 'C:\\notes\\lesson.html');
  expect(host.openPath).toHaveBeenCalledWith('C:\\notes\\lesson.html');
});

test('the directory stat accepts only an absolute path', async () => {
  const { ipc } = harness([]);

  expect(await ipc.call(APP_IPC_CHANNELS.statBackupDirectory, current.vault)).toEqual({
    exists: true,
    isDirectory: true
  });
  expect(
    await ipc.call(APP_IPC_CHANNELS.statBackupDirectory, join(current.root, 'missing'))
  ).toEqual({ exists: false, isDirectory: false });
  await expect(ipc.call(APP_IPC_CHANNELS.statBackupDirectory, 'relative')).rejects.toThrow(
    '路径无效。'
  );
});

test('native pickers: a cancel reads as null, the video filter covers every format', async () => {
  const cancelled = harness([]);
  expect(await cancelled.ipc.call(APP_IPC_CHANNELS.pickVideoFiles)).toBeNull();
  expect(await cancelled.ipc.call(APP_IPC_CHANNELS.pickOutputDirectory)).toBeNull();
  expect(await cancelled.ipc.call(VIDEO_NOTES_CHANNELS.pickVideoFolder)).toBeNull();
  expect(await cancelled.ipc.call(APP_IPC_CHANNELS.chooseBackupDirectory)).toBeNull();

  const picked = harness(['D:\\course\\01.mp4', 'D:\\course\\02.mp4']);
  expect(await picked.ipc.call(APP_IPC_CHANNELS.pickVideoFiles)).toEqual([
    'D:\\course\\01.mp4',
    'D:\\course\\02.mp4'
  ]);
  const options = vi.mocked(picked.host.pickPaths).mock.calls[0]![0];
  expect(options.properties).toEqual(['openFile', 'multiSelections']);
  expect(options.filters?.[0]?.extensions).toEqual(
    expect.arrayContaining(['mp4', 'mkv', 'mov', 'rmvb'])
  );
  expect(options.filters?.[1]).toEqual({ name: '所有文件', extensions: ['*'] });
  // The single-folder pickers return the folder itself, not a list.
  expect(await picked.ipc.call(APP_IPC_CHANNELS.chooseBackupDirectory)).toBe('D:\\course\\01.mp4');
  expect(vi.mocked(picked.host.pickPaths).mock.calls[1]![0]).toMatchObject({
    title: '选择自动备份文件夹',
    properties: ['openDirectory', 'createDirectory']
  });
});
