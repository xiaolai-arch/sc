import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { DirectoryListing, PathEntry } from '../../shared/ipc';
import { friendlyErrorMessage } from '../../shared/errors';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { FileIcon, FolderIcon } from '../ui/icons';
import { Input } from '../ui/Input';
import { pressable } from '../ui/styles';
import {
  setPathPickerOpener,
  type PathPickerOutcome,
  type PathPickerRequest
} from './path-picker';

const ROW_CLASS =
  'flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-[14px] text-[#1d1d1f] dark:text-[#f5f5f7]';
const MUTED_TEXT = 'text-[13px] text-gray-500 dark:text-[#a1a1a6]';

/**
 * The local web page's stand-in for a native folder dialog. The server lists
 * one folder at a time (`browseDirectory`, names only); clicking a folder
 * opens it, and the open folder is what "选择此文件夹" returns.
 */
function PathPickerDialog({
  request,
  onClose
}: {
  request: PathPickerRequest;
  onClose: (result: PathPickerOutcome) => void;
}) {
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  // A typed destination that does not exist yet, when the request allows one.
  const [newFolder, setNewFolder] = useState<string | null>(null);
  // A listing that resolves after the person moved on (or closed the dialog)
  // must not overwrite what they are looking at now.
  const generation = useRef(0);
  // True once the person edits the path field while a listing is on its way;
  // that answer may change the list, but not what they typed.
  const typedRef = useRef(false);
  const filesMode = request.mode === 'files';
  const extensions = request.extensions;
  const canCreate = request.create === true;

  const load = useCallback(
    async (
      path: string | null,
      options: {
        // Runs only while this listing is still the latest one, so a slow
        // answer can never pull the dialog away from what the person did since.
        followUp?: (
          listing: DirectoryListing
        ) => Promise<DirectoryListing | null> | undefined;
        // Part of the dialog's own opening: it never claims the path field.
        automatic?: boolean;
      } = {}
    ): Promise<DirectoryListing | null> => {
      const api = window.studyCoach;
      if (!api?.browseDirectory) {
        setError('当前环境不支持浏览本机文件夹。');
        setLoading(false);
        return null;
      }
      const current = ++generation.current;
      // A navigation the person asked for (a typed path, a clicked folder)
      // takes over the field; the opening sequence does not.
      if (!options.automatic) typedRef.current = false;
      setLoading(true);
      setError(null);
      setNewFolder(null);
      try {
        const next = await api.browseDirectory({
          path,
          ...(extensions && extensions.length > 0 ? { extensions: [...extensions] } : {})
        });
        if (current !== generation.current) return null;
        setListing(next);
        if (!typedRef.current) setDraft(next.path ?? '');
        // Another folder holds other files; a selection cannot carry over.
        setSelected([]);
        return options.followUp ? (options.followUp(next) ?? null) : next;
      } catch (cause) {
        if (current === generation.current) {
          // A destination may be a folder that does not exist yet; the
          // operation that follows the pick creates it. Anything else is an
          // error, and the listing on screen stays so the person can go on.
          if (canCreate && path !== null) setNewFolder(path);
          else setError(friendlyErrorMessage(cause, '无法读取这个文件夹。'));
        }
        return null;
      } finally {
        if (current === generation.current) setLoading(false);
      }
    },
    [extensions, canCreate]
  );

  useEffect(() => {
    // Someone who started navigating before this effect ran (typing at the
    // first frame) owns the dialog; the opening must not take it from them.
    if (generation.current !== 0) return undefined;
    // Opens on the home folder; a machine without one stays at its roots.
    void load(null, {
      automatic: true,
      followUp: (roots) => {
        const home = roots.shortcuts[0];
        return home ? load(home.path, { automatic: true }) : undefined;
      }
    });
    return () => {
      generation.current += 1;
    };
  }, [request, load]);

  // What confirming returns in directory mode: a typed folder that does not
  // exist yet, when the request allows one, otherwise the folder that is open.
  const folderAnswer =
    newFolder ?? (typeof listing?.path === 'string' ? listing.path : null);

  function choose(entry: PathEntry) {
    if (entry.kind === 'directory') {
      void load(entry.path);
      return;
    }
    if (!filesMode) return;
    setSelected((current) => {
      if (current.includes(entry.path)) {
        return current.filter((path) => path !== entry.path);
      }
      return request.multiple === false ? [entry.path] : [...current, entry.path];
    });
  }

  function confirm() {
    if (loading) return;
    if (filesMode) {
      if (selected.length > 0) onClose(selected);
      return;
    }
    if (folderAnswer !== null) onClose([folderAnswer]);
  }

  function onListKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
    );
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index === -1) return;
    event.preventDefault();
    const next =
      event.key === 'ArrowDown'
        ? (index + 1) % buttons.length
        : event.key === 'ArrowUp'
          ? (index - 1 + buttons.length) % buttons.length
          : event.key === 'Home'
            ? 0
            : buttons.length - 1;
    buttons[next]?.focus();
  }

  const summary = filesMode
    ? selected.length > 0
      ? `已选 ${selected.length} 个文件`
      : '点击文件以选择'
    : (folderAnswer ?? '请选择一个磁盘或文件夹');

  return (
    <Dialog
      open
      onClose={() => onClose(null)}
      title={request.title}
      widthClassName="max-w-2xl"
      // Often opened from inside another dialog (视频转课件, the first-run
      // restore), which would otherwise cover the picker it asked for.
      layerClassName="z-[60]"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 truncate text-[12px] leading-5 text-gray-500 dark:text-[#8e8e93]">
            {summary}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => onClose(null)}>
              取消
            </Button>
            <Button
              size="sm"
              onClick={confirm}
              disabled={loading || (filesMode ? selected.length === 0 : !folderAnswer)}
            >
              {filesMode
                ? selected.length > 0
                  ? `选择（${selected.length}）`
                  : '选择'
                : '选择此文件夹'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        {(listing?.shortcuts ?? []).length > 0 ? (
          <div className="flex flex-wrap items-center gap-2" aria-label="快捷位置">
            {listing!.shortcuts.map((shortcut) => (
              <button
                key={shortcut.path}
                type="button"
                onClick={() => void load(shortcut.path)}
                className={`rounded-full bg-[#f5f5f7] px-3 py-1.5 text-[13px] font-medium text-black dark:bg-[#242426] dark:text-[#f5f5f7] ${pressable}`}
              >
                {shortcut.name}
              </button>
            ))}
          </div>
        ) : null}

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0"
            disabled={!listing?.parent}
            onClick={() => {
              if (listing?.parent) void load(listing.parent);
            }}
          >
            上级
          </Button>
          <Input
            aria-label="路径"
            value={draft}
            onChange={(event) => {
              typedRef.current = true;
              setDraft(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              const target = draft.trim();
              if (target) void load(target);
            }}
            spellCheck={false}
            autoComplete="off"
          />
        </div>

        {error ? (
          <p role="alert" className="text-[13px] leading-5 text-[#d70015] dark:text-[#ff6961]">
            {error}
          </p>
        ) : null}
        {newFolder ? (
          <p role="status" className={`leading-5 ${MUTED_TEXT}`}>
            这个文件夹还不存在，选择后会创建它。
          </p>
        ) : null}

        <div
          role="group"
          aria-label="文件夹内容"
          onKeyDown={onListKeyDown}
          className="h-[42vh] min-h-[220px] overflow-y-auto rounded-xl bg-[#f5f5f7] p-1 dark:bg-white/[0.06]"
        >
          {loading ? (
            <p role="status" className={`px-3 py-3 ${MUTED_TEXT}`}>
              正在读取…
            </p>
          ) : listing && listing.entries.length === 0 ? (
            <p className={`px-3 py-3 ${MUTED_TEXT}`}>
              {filesMode ? '这个文件夹里没有符合条件的文件。' : '这个文件夹是空的。'}
            </p>
          ) : null}
          {listing
            ? listing.entries.map((entry) => {
                const picked = selected.includes(entry.path);
                return (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => choose(entry)}
                    aria-pressed={filesMode && entry.kind === 'file' ? picked : undefined}
                    className={`${ROW_CLASS} ${pressable} ${
                      picked ? 'bg-[#0071e3]/10' : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    {entry.kind === 'directory' ? (
                      <FolderIcon className="h-4 w-4 shrink-0 text-[#0071e3] dark:text-[#4da3ff]" />
                    ) : (
                      <FileIcon className="h-4 w-4 shrink-0 text-[#8e8e93]" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  </button>
                );
              })
            : null}
          {listing?.truncated ? (
            <p className={`px-3 py-3 ${MUTED_TEXT}`}>
              内容太多，只显示了一部分。可以直接输入路径，或进入更具体的文件夹。
            </p>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

/**
 * Mounts the dialog for the local web page and routes `requestPaths` to it.
 * Renders nothing until a picker is asked for.
 */
export function PathPickerHost() {
  const [current, setCurrent] = useState<{ id: number; request: PathPickerRequest } | null>(
    null
  );
  const nextId = useRef(0);
  const settleRef = useRef<((result: PathPickerOutcome) => void) | null>(null);

  useEffect(() => {
    setPathPickerOpener((next) => {
      // One dialog at a time; a request that arrives while one is open counts
      // as cancelled rather than queueing up behind it.
      if (settleRef.current) return Promise.resolve(null);
      return new Promise<PathPickerOutcome>((settle) => {
        settleRef.current = settle;
        // A fresh key gives every dialog its own state: nothing of the
        // previous pick (its path, its selection) can leak into this one.
        nextId.current += 1;
        setCurrent({ id: nextId.current, request: next });
      });
    });
    return () => {
      setPathPickerOpener(null);
      // Unmounting with a dialog open must not leave its caller waiting.
      settleRef.current?.(null);
      settleRef.current = null;
    };
  }, []);

  function close(result: PathPickerOutcome) {
    const settle = settleRef.current;
    settleRef.current = null;
    settle?.(result);
    setCurrent(null);
  }

  return current ? (
    <PathPickerDialog key={current.id} request={current.request} onClose={close} />
  ) : null;
}
