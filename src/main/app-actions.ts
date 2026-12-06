import { isAbsolute } from 'node:path';
import type { BackupResult, RestoreResult } from '../shared/ipc';
import { APP_IPC_CHANNELS, VIDEO_NOTES_CHANNELS } from '../shared/bridge';
import { handleExportBackup, handleRestoreBackup } from './backup';
import { inspectAutoBackupDirectory } from './backup-auto';
import { recordBackupFailure, recordBackupSuccess } from './backup-state';
import { serializeError, type IpcMainLike } from './ipc';
import type { SettingsService } from './settings/settings-service';
import { VIDEO_EXTENSIONS } from './video-notes/media';

export type PickerProperty =
  | 'openFile'
  | 'openDirectory'
  | 'createDirectory'
  | 'multiSelections';

export interface PickerOptions {
  title: string;
  properties: PickerProperty[];
  filters?: Array<{ name: string; extensions: string[] }>;
}

/** Longest path accepted; the usual OS limit for one path string. */
const MAX_PATH_LENGTH = 4096;

/**
 * What the platform contributes around the actions that touch the user's
 * machine: Electron's dialogs and shell on the desktop, the local web server's
 * own behaviour in web mode.
 */
export interface AppActionHost {
  /**
   * Asks for paths with a native dialog; empty when the user cancels. The
   * local web server is never asked: its page picks paths in the browser and
   * the request already carries them.
   */
  pickPaths(options: PickerOptions): Promise<string[]>;
  getPaths(): Promise<{ vaultPath: string; userDataPath: string }>;
  /**
   * A restore on a machine without settings adopts the backup's `state.json`.
   * The store must re-read it before the page learns the restore succeeded;
   * otherwise a later settings write would overwrite the adopted file.
   */
  adoptRestoredState(): Promise<void>;
  /** Relaunches so a restore takes effect. */
  restart(): void | Promise<void>;
  /** Opens a file or folder with the system's default app; '' on success. */
  openPath(path: string): Promise<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requirePath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    value.includes('\0') ||
    !isAbsolute(value)
  ) {
    throw new Error('路径无效。');
  }
  return value;
}

/**
 * `undefined`, or the absolute path the web page already picked. The desktop
 * passes nothing and gets a native dialog; the web request names the folder.
 */
function requestedPath(value: unknown, key: 'targetDir' | 'sourceDir'): string | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new Error('路径无效。');
  const path = value[key];
  return path === undefined ? null : requirePath(path);
}

async function pickOne(
  host: AppActionHost,
  options: PickerOptions,
  preselected: string | null
): Promise<string | null> {
  if (preselected !== null) return preselected;
  return (await host.pickPaths(options))[0] ?? null;
}

async function safe<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    // Same sanitized envelope as the regular IPC handlers.
    throw new Error(serializeError(error).message);
  }
}

/**
 * Registers the actions that live outside the handler table because they need
 * the platform: backups, the pickers and the shell. Both surfaces register
 * this one table — the Electron window and the local web server — so the two
 * cannot drift apart in validation or bookkeeping.
 */
export function registerAppActions(
  ipcMain: IpcMainLike,
  host: AppActionHost,
  settings: SettingsService
): void {
  ipcMain.handle(APP_IPC_CHANNELS.exportBackup, (_event, value) =>
    safe(async () => {
      const targetDir = requestedPath(value, 'targetDir');
      try {
        const result = await handleExportBackup({
          pickDirectory: () =>
            pickOne(
              host,
              { title: '选择备份保存位置', properties: ['openDirectory', 'createDirectory'] },
              targetDir
            ),
          getPaths: () => host.getPaths()
        });
        // The backup folder exists on disk, so the export itself succeeded
        // even if this status write fails; the user still sees the real
        // destination.
        if (result !== null) {
          await recordBackupSuccess(settings, result).catch(() => undefined);
        }
        return result;
      } catch (error) {
        // Best-effort: the user-facing failure matters more than the flag,
        // and a failed status write must not mask the export's error.
        await recordBackupFailure(settings).catch(() => undefined);
        throw error;
      }
    })
  );

  ipcMain.handle(APP_IPC_CHANNELS.restoreBackup, (_event, value) =>
    safe(async () => {
      const sourceDir = requestedPath(value, 'sourceDir');
      const result = await handleRestoreBackup({
        pickDirectory: () =>
          pickOne(host, { title: '选择 ASAKI 备份文件夹', properties: ['openDirectory'] }, sourceDir),
        getPaths: () => host.getPaths()
      });
      // The adoption wrote state.json behind the store's back. The running
      // process must see the adopted settings before the renderer learns the
      // restore succeeded; order matters: reload first, return second.
      if (result !== null && result.restored.state) {
        await host.adoptRestoredState();
      }
      return result;
    })
  );

  ipcMain.handle(APP_IPC_CHANNELS.restartApp, () => host.restart());

  ipcMain.handle(APP_IPC_CHANNELS.chooseBackupDirectory, () =>
    safe(() =>
      pickOne(host, {
        title: '选择自动备份文件夹',
        properties: ['openDirectory', 'createDirectory']
      }, null)
    )
  );

  // The settings card's in-app directory-validity line (item 66 P2-2): a
  // request/response stat, not a notification — item 52 ruled out new
  // notification channels, and this adds none.
  ipcMain.handle(APP_IPC_CHANNELS.statBackupDirectory, (_event, value) =>
    safe(async () => inspectAutoBackupDirectory(requirePath(value)))
  );

  ipcMain.handle(APP_IPC_CHANNELS.pickVideoFiles, () =>
    safe(async () => {
      const paths = await host.pickPaths({
        title: '选择课程视频',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '视频', extensions: VIDEO_EXTENSIONS.map((extension) => extension.slice(1)) },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      return paths.length > 0 ? paths : null;
    })
  );

  ipcMain.handle(APP_IPC_CHANNELS.pickOutputDirectory, () =>
    safe(() =>
      pickOne(host, {
        title: '选择笔记输出文件夹',
        properties: ['openDirectory', 'createDirectory']
      }, null)
    )
  );

  ipcMain.handle(VIDEO_NOTES_CHANNELS.pickVideoFolder, () =>
    safe(() =>
      pickOne(host, { title: '选择课程视频文件夹', properties: ['openDirectory'] }, null)
    )
  );

  ipcMain.handle(APP_IPC_CHANNELS.openPath, (_event, value) =>
    // Deliberately not `requirePath`: this opens what the app itself produced
    // (a lesson's HTML, PDF or report), and has always taken any non-empty
    // string of a sane length.
    safe(() => {
      if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_PATH_LENGTH) {
        throw new Error('路径无效。');
      }
      return host.openPath(value);
    })
  );
}
