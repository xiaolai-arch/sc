import type { BackupResult, RestoreResult, StudyCoachApi } from '../src/shared/ipc';
import { APP_IPC_CHANNELS, createStudyCoachBridge, type Invoke } from '../src/shared/bridge';
import { VIDEO_EXTENSIONS } from '../src/shared/video-notes';
import { requestPaths } from '../src/renderer/shell/path-picker';

/**
 * `window.studyCoach` for the page the local web server serves: the shared
 * bridge over HTTP (one request per call, one event stream per page).
 */
export function createWebApi(options: { reload?: () => void } = {}): StudyCoachApi {
  const reload = options.reload ?? (() => window.location.reload());
  const token = window.__ASAKI_TOKEN__!;
  const id = crypto.randomUUID();
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const events = new EventSource(`/api/events?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`);
  let opened = false;
  const ready = new Promise<void>((resolve, reject) => {
    events.onopen = () => {
      opened = true;
      resolve();
    };
    // After a first success the browser reconnects on its own, so a dropped
    // stream is not a failure; only a page that never connected is.
    events.onerror = () => {
      if (!opened) reject(new Error('本地服务连接失败'));
    };
  });
  events.onmessage = (message) => {
    const { channel, payload } = JSON.parse(message.data) as { channel: string; payload: unknown };
    listeners.get(channel)?.forEach((listener) => listener(payload));
  };

  const invoke: Invoke = async (channel, ...args) => {
    await ready;
    const response = await fetch('/api/invoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ASAKI-Token': token },
      body: JSON.stringify({ channel, args, clientId: id })
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || '本地服务请求失败');
    }
    return ((await response.json()) as { value: unknown }).value;
  };

  const bridge = createStudyCoachBridge(
    invoke,
    (channel, listener) => {
      let group = listeners.get(channel);
      if (!group) {
        group = new Set();
        listeners.set(channel, group);
      }
      group.add(listener);
      return () => group?.delete(listener);
    }
  );

  // The server has no native dialog to open: these paths are picked in the
  // page, and the request that follows already names them. `create` mirrors
  // the native dialog's "新建文件夹": the destination may not exist yet.
  const pickDirectory = async (title: string, options: { create?: boolean } = {}) =>
    (
      await requestPaths({
        title,
        mode: 'directory',
        ...(options.create ? { create: true } : {})
      })
    )?.[0] ?? null;

  return {
    ...bridge,
    pickVideoFolder: () => pickDirectory('选择课程视频文件夹'),
    pickOutputDirectory: () => pickDirectory('选择笔记输出文件夹', { create: true }),
    chooseBackupDirectory: () => pickDirectory('选择自动备份文件夹', { create: true }),
    pickVideoFiles: () =>
      requestPaths({
        title: '选择课程视频',
        mode: 'files',
        extensions: VIDEO_EXTENSIONS.map((extension) => extension.slice(1)),
        multiple: true
      }),
    async exportBackup(): Promise<BackupResult | null> {
      const targetDir = await pickDirectory('选择备份保存位置', { create: true });
      return targetDir === null
        ? null
        : ((await invoke(APP_IPC_CHANNELS.exportBackup, { targetDir })) as BackupResult);
    },
    async restoreBackup(): Promise<RestoreResult | null> {
      const sourceDir = await pickDirectory('选择 ASAKI 备份文件夹');
      return sourceDir === null
        ? null
        : ((await invoke(APP_IPC_CHANNELS.restoreBackup, { sourceDir })) as RestoreResult);
    },
    async restartApp(): Promise<void> {
      // The server rebuilds its services in place, under the same address and
      // token; the page only has to load the rebuilt state.
      await invoke(APP_IPC_CHANNELS.restartApp);
      reload();
    }
  };
}
