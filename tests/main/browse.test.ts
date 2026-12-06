import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import {
  browseDirectory,
  listBrowseRoots,
  matchesExtensions,
  normalizeExtensions,
  requireBrowseInput
} from '../../src/main/browse';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'asaki-browse-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test('normalizes extensions: lower-case, no dot, no duplicates', () => {
  expect(normalizeExtensions(['.MP4', 'mkv', 'Mp4', '', '  ', '.m4v.'])).toEqual([
    'mp4',
    'mkv',
    'm4v'
  ]);
  expect(normalizeExtensions(undefined)).toEqual([]);
});

test('an empty extension list matches every file', () => {
  expect(matchesExtensions('notes.txt', [])).toBe(true);
  expect(matchesExtensions('Lecture.MP4', ['mp4'])).toBe(true);
  expect(matchesExtensions('lecture.mp4.part', ['mp4'])).toBe(false);
});

test('the picker request must name an absolute path or the roots', () => {
  expect(requireBrowseInput({ path: null })).toEqual({ path: null });
  expect(requireBrowseInput({})).toEqual({ path: null });
  expect(() => requireBrowseInput({ path: 'relative/notes' })).toThrow('路径无效。');
  expect(() => requireBrowseInput({ path: 'a\0b:\\folder' })).toThrow('路径无效。');
  expect(() => requireBrowseInput({ path: 'x'.repeat(5000) })).toThrow('路径无效。');
  expect(() => requireBrowseInput('C:\\')).toThrow('路径无效。');
  expect(() => requireBrowseInput({ path: null, extensions: 'mp4' })).toThrow('路径无效。');
  expect(requireBrowseInput({ path: null, extensions: [42, '.MP4', 'mp4'] })).toEqual({
    path: null,
    extensions: ['mp4']
  });
});

test('lists directories first, then files, names sorted with numbers in order', async () => {
  const folder = join(root, 'notes');
  await mkdir(join(folder, 'B-folder'), { recursive: true });
  await mkdir(join(folder, 'A-folder'), { recursive: true });
  await writeFile(join(folder, 'b.txt'), 'x', 'utf8');
  await writeFile(join(folder, '10.txt'), 'x', 'utf8');
  await writeFile(join(folder, '2.txt'), 'x', 'utf8');

  const listing = await browseDirectory({ path: folder });

  expect(listing.path).toBe(folder);
  expect(listing.parent).toBe(root);
  expect(listing.truncated).toBe(false);
  expect(listing.entries.map((entry) => `${entry.kind}:${entry.name}`)).toEqual([
    'directory:A-folder',
    'directory:B-folder',
    'file:2.txt',
    'file:10.txt',
    'file:b.txt'
  ]);
  expect(listing.entries.every((entry) => entry.path === join(folder, entry.name))).toBe(true);
});

test('a filesystem root has no parent', async () => {
  const listing = await browseDirectory({ path: parse(root).root });
  expect(listing.parent).toBeNull();
  expect(listing.path).toBe(parse(root).root);
});

test('an extension filter keeps every folder and only the matching files', async () => {
  const folder = join(root, 'videos');
  await mkdir(join(folder, 'sub'), { recursive: true });
  await writeFile(join(folder, 'Lecture.MP4'), 'x', 'utf8');
  await writeFile(join(folder, 'notes.txt'), 'x', 'utf8');
  await writeFile(join(folder, 'clip.mkv'), 'x', 'utf8');

  const listing = await browseDirectory({ path: folder, extensions: ['.mp4', 'MKV'] });

  // Folders always come first; names order without regard to case.
  expect(listing.entries.map((entry) => entry.name)).toEqual(['sub', 'clip.mkv', 'Lecture.MP4']);
});

test('shortcuts keep only existing, distinct directories', async () => {
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(root, 'a-file'), 'x', 'utf8');

  const listing = await browseDirectory(
    { path: root },
    {
      shortcuts: [
        { name: '主目录', path: home, kind: 'directory' },
        { name: '别名', path: home, kind: 'directory' },
        { name: '不存在', path: join(root, 'missing'), kind: 'directory' },
        { name: '文件', path: join(root, 'a-file'), kind: 'file' }
      ]
    }
  );

  expect(listing.shortcuts).toEqual([{ name: '主目录', path: home, kind: 'directory' }]);
});

test('a missing or unreadable folder is a plain error, never an empty listing', async () => {
  await expect(browseDirectory({ path: join(root, 'nope') })).rejects.toThrow(
    '无法读取这个文件夹。'
  );
});

test('a huge folder is cut at the limit and says so', async () => {
  const folder = join(root, 'many');
  await mkdir(folder, { recursive: true });
  for (let index = 0; index < 7; index += 1) {
    await writeFile(join(folder, `file-${index}.txt`), 'x', 'utf8');
  }

  const listing = await browseDirectory({ path: folder }, { maxEntries: 3 });

  expect(listing.entries).toHaveLength(3);
  expect(listing.truncated).toBe(true);
});

test('the roots answer carries drives on Windows and / elsewhere', async () => {
  const posix = await listBrowseRoots('linux');
  expect(posix).toEqual([{ name: '/', path: '/', kind: 'directory' }]);

  const windows = await listBrowseRoots('win32');
  expect(windows.length).toBeGreaterThan(0);
  expect(windows.every((entry) => /^[A-Z]:\\$/.test(entry.path))).toBe(true);
  // The drive this test runs on is among them.
  expect(windows.some((entry) => entry.path === parse(root).root.toUpperCase())).toBe(true);
});

test.skipIf(process.platform === 'win32')(
  'a symbolic link to a folder is listed as that folder',
  async () => {
    const real = join(root, 'real');
    await mkdir(real, { recursive: true });
    await symlink(real, join(root, 'link'), 'dir');

    const listing = await browseDirectory({ path: root });

    expect(listing.entries.map((entry) => `${entry.kind}:${entry.name}`)).toEqual([
      'directory:link',
      'directory:real'
    ]);
  }
);
