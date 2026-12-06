// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BrowseDirectoryInput, DirectoryListing, StudyCoachApi } from '../../src/shared/ipc';
import { PathPickerHost } from '../../src/renderer/shell/PathPicker';
import { Button } from '../../src/renderer/ui/Button';
import { Dialog } from '../../src/renderer/ui/Dialog';
import {
  requestPaths,
  setPathPickerOpener,
  type PathPickerOutcome
} from '../../src/renderer/shell/path-picker';

const HOME = 'C:\\Users\\lin';
const COURSE = `${HOME}\\课程`;
const SHORTCUTS = [{ name: '主目录', path: HOME, kind: 'directory' as const }];

const ROOTS: DirectoryListing = {
  path: null,
  parent: null,
  entries: [{ name: 'C:\\', path: 'C:\\', kind: 'directory' }],
  shortcuts: SHORTCUTS,
  truncated: false
};

function folder(path: string, parent: string | null, entries: DirectoryListing['entries']): DirectoryListing {
  return { path, parent, entries, shortcuts: SHORTCUTS, truncated: false };
}

const HOME_LISTING = folder(HOME, 'C:\\Users', [
  { name: '课程', path: COURSE, kind: 'directory' },
  { name: 'b.mp4', path: `${HOME}\\b.mp4`, kind: 'file' },
  { name: 'a.mp4', path: `${HOME}\\a.mp4`, kind: 'file' },
  { name: 'notes.txt', path: `${HOME}\\notes.txt`, kind: 'file' }
]);

function installApi(listings: Record<string, DirectoryListing> = { [HOME]: HOME_LISTING }) {
  const browseDirectory = vi.fn(async (input: BrowseDirectoryInput): Promise<DirectoryListing> => {
    if (input.path === null) return ROOTS;
    const listing = listings[input.path];
    if (!listing) throw new Error('无法读取这个文件夹。');
    // The filter is the server's job; the fake answers it so the view can be checked.
    const extensions = input.extensions ?? [];
    return extensions.length === 0
      ? listing
      : {
          ...listing,
          entries: listing.entries.filter(
            (entry) => entry.kind === 'directory' || entry.name.endsWith(`.${extensions[0]}`)
          )
        };
  });
  window.studyCoach = { browseDirectory } as unknown as StudyCoachApi;
  return browseDirectory;
}

/** Opens the dialog; asking is what makes the host render, so it runs in act. */
function ask(request: Parameters<typeof requestPaths>[0]) {
  let pending!: Promise<PathPickerOutcome>;
  act(() => {
    pending = requestPaths(request);
  });
  return pending;
}

/** Opens a picker and waits until the home listing is on screen. */
async function openPicker(request: Parameters<typeof requestPaths>[0]) {
  const pending = ask(request);
  const dialog = await screen.findByRole('dialog', { name: request.title });
  await waitFor(() => expect(screen.getByLabelText('路径')).toHaveValue(HOME));
  return { pending, dialog };
}

function settled(pending: Promise<PathPickerOutcome>) {
  // A request that is still open never settles; race it so the test fails instead of hanging.
  return Promise.race([
    pending,
    new Promise<PathPickerOutcome | 'still-open'>((settle) =>
      setTimeout(() => settle('still-open'), 1500)
    )
  ]);
}

afterEach(() => {
  setPathPickerOpener(null);
  delete window.studyCoach;
  delete window.studyCoachSurface;
});

test('with no dialog mounted a request resolves null, as a cancel would', async () => {
  await expect(requestPaths({ title: '选择', mode: 'directory' })).resolves.toBeNull();
});

test('directory mode opens on the home folder; entering a folder makes it the answer', async () => {
  const browseDirectory = installApi({
    [HOME]: HOME_LISTING,
    [COURSE]: folder(COURSE, HOME, [])
  });
  render(<PathPickerHost />);

  const { pending } = await openPicker({ title: '选择备份保存位置', mode: 'directory' });
  expect(browseDirectory).toHaveBeenCalledWith({ path: null });

  await userEvent.click(screen.getByRole('button', { name: '课程' }));
  expect(await screen.findByText('这个文件夹是空的。')).toBeInTheDocument();
  expect(screen.getByLabelText('路径')).toHaveValue(COURSE);

  await userEvent.click(screen.getByRole('button', { name: '选择此文件夹' }));
  expect(await settled(pending)).toEqual([COURSE]);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('Escape cancels and resolves null', async () => {
  installApi();
  render(<PathPickerHost />);

  const { pending } = await openPicker({ title: '选择自动备份文件夹', mode: 'directory' });
  await userEvent.keyboard('{Escape}');

  expect(await settled(pending)).toBeNull();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

test('a request that arrives while a dialog is open is cancelled, not queued', async () => {
  installApi();
  render(<PathPickerHost />);

  const { pending } = await openPicker({ title: '第一个', mode: 'directory' });
  await expect(ask({ title: '第二个', mode: 'directory' })).resolves.toBeNull();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);

  await userEvent.click(screen.getByRole('button', { name: '选择此文件夹' }));
  expect(await settled(pending)).toEqual([HOME]);
});

test('unmounting the host settles an open request with null', async () => {
  installApi();
  const view = render(<PathPickerHost />);
  const { pending } = await openPicker({ title: '选择', mode: 'directory' });

  view.unmount();

  expect(await settled(pending)).toBeNull();
});

test('the path field navigates on Enter, and 上级 goes back', async () => {
  const browseDirectory = installApi({ [HOME]: HOME_LISTING, [COURSE]: folder(COURSE, HOME, []) });
  render(<PathPickerHost />);
  const { pending } = await openPicker({ title: '选择', mode: 'directory' });

  browseDirectory.mockClear();
  const field = screen.getByLabelText('路径');
  await userEvent.clear(field);
  await userEvent.type(field, `${COURSE}{Enter}`);
  await waitFor(() => expect(field).toHaveValue(COURSE));
  expect(browseDirectory).toHaveBeenCalledWith({ path: COURSE });

  await userEvent.click(screen.getByRole('button', { name: '上级' }));
  await waitFor(() => expect(field).toHaveValue(HOME));

  await userEvent.keyboard('{Escape}');
  expect(await settled(pending)).toBeNull();
});

test('a path that cannot be read keeps the listing and explains why', async () => {
  installApi();
  render(<PathPickerHost />);
  const { pending } = await openPicker({ title: '选择', mode: 'directory' });

  const field = screen.getByLabelText('路径');
  await userEvent.clear(field);
  await userEvent.type(field, 'C:\\ nowhere{Enter}');

  expect(await screen.findByRole('alert')).toHaveTextContent('无法读取这个文件夹。');
  expect(screen.getByRole('button', { name: '课程' })).toBeInTheDocument();
  expect(field).toHaveValue('C:\\ nowhere');

  await userEvent.keyboard('{Escape}');
  expect(await settled(pending)).toBeNull();
});

test('files mode lists only matching files and returns the ones picked', async () => {
  const browseDirectory = installApi();
  render(<PathPickerHost />);
  const { pending } = await openPicker({
    title: '选择课程视频',
    mode: 'files',
    extensions: ['mp4'],
    multiple: true
  });
  expect(browseDirectory).toHaveBeenCalledWith({ path: HOME, extensions: ['mp4'] });

  // Folders stay browsable; the non-matching file is gone.
  expect(screen.getByRole('button', { name: '课程' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'notes.txt' })).not.toBeInTheDocument();
  const confirm = screen.getByRole('button', { name: '选择' });
  expect(confirm).toBeDisabled();

  const first = screen.getByRole('button', { name: 'a.mp4' });
  const second = screen.getByRole('button', { name: 'b.mp4' });
  await userEvent.click(first);
  await userEvent.click(second);
  expect(first).toHaveAttribute('aria-pressed', 'true');
  expect(second).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: '选择（2）' })).toBeEnabled();

  // Clicking again takes a file back out.
  await userEvent.click(first);
  expect(first).toHaveAttribute('aria-pressed', 'false');
  await userEvent.click(screen.getByRole('button', { name: '选择（1）' }));

  expect(await settled(pending)).toEqual([`${HOME}\\b.mp4`]);
});

test('single selection replaces the previous file', async () => {
  installApi();
  render(<PathPickerHost />);
  const { pending } = await openPicker({ title: '选择', mode: 'files', multiple: false });

  await userEvent.click(screen.getByRole('button', { name: 'a.mp4' }));
  await userEvent.click(screen.getByRole('button', { name: 'b.mp4' }));
  expect(screen.getByRole('button', { name: '选择（1）' })).toBeEnabled();
  await userEvent.click(screen.getByRole('button', { name: '选择（1）' }));

  expect(await settled(pending)).toEqual([`${HOME}\\b.mp4`]);
});

test('arrow keys move between the rows', async () => {
  installApi();
  render(<PathPickerHost />);
  await openPicker({ title: '选择', mode: 'files' });

  const rows = screen.getAllByRole('button', { name: /课程|a\.mp4|b\.mp4|notes\.txt/ });
  rows[0]!.focus();
  await userEvent.keyboard('{ArrowDown}');
  expect(document.activeElement).toHaveTextContent('b.mp4');
  await userEvent.keyboard('{End}');
  expect(document.activeElement).toHaveTextContent('notes.txt');
  await userEvent.keyboard('{ArrowUp}{ArrowUp}{Home}');
  expect(document.activeElement).toHaveTextContent('课程');
});

test('a machine without a home folder starts at the drives', async () => {
  const browseDirectory = installApi();
  browseDirectory.mockImplementation(async (input) => {
    if (input.path === null) return { ...ROOTS, shortcuts: [] };
    if (input.path === 'C:\\') return folder('C:\\', null, []);
    throw new Error('无法读取这个文件夹。');
  });
  render(<PathPickerHost />);

  const pending = ask({ title: '选择', mode: 'directory' });
  await screen.findByRole('dialog');
  const drive = await screen.findByRole('button', { name: 'C:\\' });
  // Nothing is open yet, so there is nothing to confirm.
  expect(screen.getByRole('button', { name: '选择此文件夹' })).toBeDisabled();

  await userEvent.click(drive);
  const confirm = await screen.findByRole('button', { name: '选择此文件夹' });
  await waitFor(() => expect(confirm).toBeEnabled());
  // A drive has no parent to go up to.
  expect(screen.getByRole('button', { name: '上级' })).toBeDisabled();

  await userEvent.click(confirm);
  expect(await settled(pending)).toEqual(['C:\\']);
});

test('typing while the opening listing is still on its way keeps what was typed', async () => {
  const browseDirectory = installApi({ [HOME]: HOME_LISTING, [COURSE]: folder(COURSE, HOME, []) });
  // The roots answer at once; the home listing is the slow one.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const answer = browseDirectory.getMockImplementation()!;
  browseDirectory.mockImplementation(async (input: BrowseDirectoryInput) => {
    if (input.path === HOME) await gate;
    return answer(input);
  });
  render(<PathPickerHost />);
  const pending = ask({ title: '选择', mode: 'directory' });
  const field = await screen.findByLabelText('路径');
  expect(field).toHaveValue('');

  await userEvent.type(field, COURSE);
  release();
  // The home listing lands in the list…
  await screen.findByRole('button', { name: '课程' });
  // …but does not take the field away from what was typed.
  expect(field).toHaveValue(COURSE);

  await userEvent.type(field, '{Enter}');
  await waitFor(() => expect(screen.getByText('这个文件夹是空的。')).toBeInTheDocument());
  await userEvent.click(screen.getByRole('button', { name: '选择此文件夹' }));
  expect(await settled(pending)).toEqual([COURSE]);
});

test('a destination picker accepts a folder that does not exist yet, and says it will create it', async () => {
  installApi();
  render(<PathPickerHost />);
  const { pending } = await openPicker({
    title: '选择备份保存位置',
    mode: 'directory',
    create: true
  });

  const field = screen.getByLabelText('路径');
  await userEvent.clear(field);
  await userEvent.type(field, 'D:\\backups\\今天{Enter}');

  expect(await screen.findByText('这个文件夹还不存在，选择后会创建它。')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(field).toHaveValue('D:\\backups\\今天');

  await userEvent.click(screen.getByRole('button', { name: '选择此文件夹' }));
  expect(await settled(pending)).toEqual(['D:\\backups\\今天']);
});

test('a source picker still refuses a folder that does not exist', async () => {
  installApi();
  render(<PathPickerHost />);
  const { pending } = await openPicker({ title: '选择 ASAKI 备份文件夹', mode: 'directory' });

  const field = screen.getByLabelText('路径');
  await userEvent.clear(field);
  await userEvent.type(field, 'D:\\backups\\今天{Enter}');

  expect(await screen.findByRole('alert')).toHaveTextContent('无法读取这个文件夹。');
  expect(screen.queryByText(/选择后会创建它/)).not.toBeInTheDocument();

  await userEvent.keyboard('{Escape}');
  expect(await settled(pending)).toBeNull();
});

test('a slow first answer cannot pull the dialog away from a path typed meanwhile', async () => {
  const browseDirectory = installApi({ [HOME]: HOME_LISTING, [COURSE]: folder(COURSE, HOME, []) });
  // The roots answer is held back until the test lets it go.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const answer = browseDirectory.getMockImplementation()!;
  browseDirectory.mockImplementation(async (input: BrowseDirectoryInput) => {
    if (input.path === null) await gate;
    return answer(input);
  });
  render(<PathPickerHost />);
  const pending = ask({ title: '选择', mode: 'directory' });
  await screen.findByRole('dialog');

  const field = screen.getByLabelText('路径');
  await userEvent.type(field, `${COURSE}{Enter}`);
  await waitFor(() => expect(field).toHaveValue(COURSE));

  release();
  await waitFor(() => expect(browseDirectory.mock.calls.some((call) => call[0].path === null)).toBe(true));
  // The late roots answer must not send the dialog on to the home folder.
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(field).toHaveValue(COURSE);
  expect(screen.getByText('这个文件夹是空的。')).toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: '选择此文件夹' }));
  expect(await settled(pending)).toEqual([COURSE]);
});

test('a second dialog starts clean: no path, selection or pending answer carries over', async () => {
  installApi();
  render(<PathPickerHost />);
  const first = await openPicker({ title: '第一次', mode: 'files' });
  await userEvent.click(screen.getByRole('button', { name: 'a.mp4' }));
  await userEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(await settled(first.pending)).toBeNull();

  const { pending } = await openPicker({ title: '第二次', mode: 'files' });
  expect(screen.getByRole('button', { name: 'a.mp4' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: '选择' })).toBeDisabled();
  expect(screen.getByLabelText('路径')).toHaveValue(HOME);

  await userEvent.keyboard('{Escape}');
  expect(await settled(pending)).toBeNull();
});

test('the picker sits above the dialog that asked for it, and closes alone', async () => {
  installApi();
  render(
    <>
      <Dialog open onClose={() => undefined} title="视频转课件">
        <Button>选择视频…</Button>
      </Dialog>
      <PathPickerHost />
    </>
  );

  await openPicker({ title: '选择课程视频', mode: 'files' });
  const overlay = screen.getByRole('dialog', { name: '选择课程视频' }).parentElement as HTMLElement;
  expect(overlay.className).toContain('z-[60]');

  await userEvent.keyboard('{Escape}');
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: '选择课程视频' })).not.toBeInTheDocument()
  );
  expect(screen.getByRole('dialog', { name: '视频转课件' })).toBeInTheDocument();
});

test('a page without the listing channel says so instead of failing silently', async () => {
  window.studyCoach = {} as unknown as StudyCoachApi;
  render(<PathPickerHost />);

  const pending = ask({ title: '选择', mode: 'directory' });
  expect(await screen.findByRole('alert')).toHaveTextContent('当前环境不支持浏览本机文件夹。');

  await userEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(await settled(pending)).toBeNull();
});
