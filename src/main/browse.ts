import { readdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { BrowseDirectoryInput, DirectoryListing, PathEntry } from '../shared/ipc';

/** Listings are cut here so one huge folder cannot stall the picker. */
export const MAX_BROWSE_ENTRIES = 5000;
/** Longest path accepted; the usual OS limit for one path string. */
const MAX_PATH_LENGTH = 4096;
/** A disconnected network drive can block `stat` for seconds; skip it instead. */
const ROOT_PROBE_TIMEOUT_MS = 1500;
/** Fixed locale so the order is the same on every machine. */
const nameCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'variant' });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Lower-case, dot-free, de-duplicated extensions; an empty list matches every file. */
export function normalizeExtensions(extensions: readonly string[] | undefined): string[] {
  const normalized: string[] = [];
  for (const extension of extensions ?? []) {
    const value = extension.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
    if (value.length > 0 && !normalized.includes(value)) normalized.push(value);
  }
  return normalized;
}

export function matchesExtensions(name: string, extensions: readonly string[]): boolean {
  if (extensions.length === 0) return true;
  const lower = name.toLowerCase();
  return extensions.some((extension) => lower.endsWith(`.${extension}`));
}

function requirePathString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) {
    throw new Error('路径无效。');
  }
  if (value.includes('\0') || !isAbsolute(value)) throw new Error('路径无效。');
  return resolve(value);
}

/** Validates the picker's request and returns it in normalized form. */
export function requireBrowseInput(value: unknown): BrowseDirectoryInput {
  if (!isRecord(value)) throw new Error('路径无效。');
  const requested = value['path'];
  const path =
    requested === null || requested === undefined ? null : requirePathString(requested);
  const extensions = value['extensions'];
  if (extensions !== undefined && !Array.isArray(extensions)) {
    throw new Error('路径无效。');
  }
  const normalized = normalizeExtensions(
    (extensions as unknown[] | undefined)?.filter(
      (entry): entry is string => typeof entry === 'string'
    )
  );
  return {
    path,
    ...(normalized.length > 0 ? { extensions: normalized } : {})
  };
}

function compareNames(a: PathEntry, b: PathEntry): number {
  return nameCollator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** Filesystem roots: every reachable drive on Windows, `/` elsewhere. */
export async function listBrowseRoots(
  platform: NodeJS.Platform = process.platform
): Promise<PathEntry[]> {
  if (platform !== 'win32') return [{ name: '/', path: '/', kind: 'directory' }];
  const probe = async (letter: string): Promise<PathEntry | null> => {
    const root = `${letter}:\\`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reachable = Promise.race([
      stat(root)
        .then((info) => info.isDirectory())
        .catch(() => false),
      new Promise<false>((settle) => {
        timer = setTimeout(() => settle(false), ROOT_PROBE_TIMEOUT_MS);
      })
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    return (await reachable) ? { name: root, path: root, kind: 'directory' } : null;
  };
  const letters = Array.from({ length: 26 }, (_, index) =>
    String.fromCharCode('A'.charCodeAt(0) + index)
  );
  const roots = await Promise.all(letters.map(probe));
  return roots.filter((entry): entry is PathEntry => entry !== null);
}

/**
 * Lists one directory for the in-page path picker: names and kinds only, so
 * the page can let a person browse to a folder without a native dialog.
 */
export async function browseDirectory(
  input: unknown,
  options: {
    /** Well-known folders to offer as shortcuts; only existing directories are kept. */
    shortcuts?: PathEntry[];
    platform?: NodeJS.Platform;
    /** Test seam for the listing size limit. */
    maxEntries?: number;
  } = {}
): Promise<DirectoryListing> {
  const request = requireBrowseInput(input);
  const platform = options.platform ?? process.platform;
  const shortcuts: PathEntry[] = [];
  if (options.shortcuts) {
    const seen = new Set<string>();
    for (const shortcut of options.shortcuts) {
      const key = platform === 'win32' ? shortcut.path.toLowerCase() : shortcut.path;
      if (seen.has(key)) continue;
      seen.add(key);
      const isDirectory = await stat(shortcut.path)
        .then((info) => info.isDirectory())
        .catch(() => false);
      if (isDirectory) shortcuts.push(shortcut);
    }
  }
  if (request.path === null) {
    return { path: null, parent: null, entries: await listBrowseRoots(platform), shortcuts, truncated: false };
  }
  const directory = request.path;
  const maxEntries = options.maxEntries ?? MAX_BROWSE_ENTRIES;
  const dirents = await readdir(directory, { withFileTypes: true }).catch(() => null);
  if (dirents === null) throw new Error('无法读取这个文件夹。');
  const extensions = request.extensions ?? [];
  const directories: PathEntry[] = [];
  const files: PathEntry[] = [];
  for (const dirent of dirents) {
    const entryPath = join(directory, dirent.name);
    let kind: PathEntry['kind'] | null;
    if (dirent.isDirectory()) kind = 'directory';
    else if (dirent.isFile()) kind = 'file';
    else {
      // Symbolic links and junctions carry no kind of their own; resolve them.
      const info = await stat(entryPath).catch(() => null);
      kind = info?.isDirectory() ? 'directory' : info?.isFile() ? 'file' : null;
    }
    if (kind === 'directory') directories.push({ name: dirent.name, path: entryPath, kind });
    else if (kind === 'file' && matchesExtensions(dirent.name, extensions)) {
      files.push({ name: dirent.name, path: entryPath, kind });
    }
  }
  directories.sort(compareNames);
  files.sort(compareNames);
  const entries = [...directories, ...files];
  const parent = dirname(directory) === directory ? null : dirname(directory);
  return {
    path: directory,
    parent,
    entries: entries.slice(0, maxEntries),
    shortcuts,
    truncated: entries.length > maxEntries
  };
}
