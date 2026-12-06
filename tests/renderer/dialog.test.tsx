// @vitest-environment jsdom
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button } from '../../src/renderer/ui/Button';
import { Dialog } from '../../src/renderer/ui/Dialog';
import { Input } from '../../src/renderer/ui/Input';

function Stacked() {
  const [upper, setUpper] = useState(false);
  return (
    <>
      <Dialog
        open
        onClose={() => undefined}
        title="下层"
        footer={<Button onClick={() => setUpper(true)}>打开上层</Button>}
      >
        <Input aria-label="下层输入" />
        <Button>下层末尾</Button>
      </Dialog>
      {upper ? (
        <Dialog
          open
          onClose={() => setUpper(false)}
          title="上层"
          layerClassName="z-[60]"
          footer={<Button>上层末尾</Button>}
        >
          <Input aria-label="上层输入" />
        </Dialog>
      ) : null}
    </>
  );
}

const overlayOf = (name: string) =>
  screen.getByRole('dialog', { name }).parentElement as HTMLElement;

afterEach(() => {
  document.body.style.overflow = '';
});

test('a single dialog closes on Escape and keeps Tab inside', async () => {
  const onClose = vi.fn();
  render(
    <Dialog open onClose={onClose} title="只有一个">
      <Input aria-label="输入" />
      <Button>末尾</Button>
    </Dialog>
  );

  // The dialog focuses its first control on open; Tab from the last wraps to it.
  expect(screen.getByLabelText('输入')).toHaveFocus();
  await userEvent.click(screen.getByRole('button', { name: '末尾' }));
  await userEvent.tab();
  expect(screen.getByLabelText('输入')).toHaveFocus();

  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(overlayOf('只有一个').className).toContain('z-50');
});

test('with two dialogs only the upper one answers the keyboard', async () => {
  render(<Stacked />);
  await userEvent.click(screen.getByRole('button', { name: '打开上层' }));

  // The later dialog is given the higher layer, so it is the one on screen.
  expect(overlayOf('上层').className).toContain('z-[60]');

  // Tab cycles inside the upper dialog instead of being pulled into the lower one.
  await userEvent.click(screen.getByRole('button', { name: '上层末尾' }));
  await userEvent.tab();
  expect(screen.getByLabelText('上层输入')).toHaveFocus();

  // One Escape closes the picker-sized dialog only.
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: '上层' })).not.toBeInTheDocument();
  expect(screen.getByRole('dialog', { name: '下层' })).toBeInTheDocument();
  // The page behind stays scrolled-locked while a dialog is still open.
  expect(document.body.style.overflow).toBe('hidden');
});
