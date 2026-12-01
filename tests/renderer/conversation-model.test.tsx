// @vitest-environment jsdom
import { homeGreeting } from '../../src/shared/greeting';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { sendPrompt } from './send-prompt';
import { Workspace } from '../../src/renderer/shell/Workspace';
import { createMockApi } from '../../web/mock-api';

function setup() {
  localStorage.clear();
  const api = createMockApi(localStorage, { streamPace: 0.05 });
  window.studyCoach = api;
  window.studyCoachPrototype = { reset: vi.fn() };
  render(<Workspace hasApiKey={false} onRefresh={vi.fn()} />);
  return api;
}

async function sendFirstMessage() {
  await screen.findByText(homeGreeting('xiaolai', new Date()));
  await sendPrompt('帮我排一下今天的优先级');
  await screen.findAllByText(/我先按截止时间和精力排/);
}

test('stages a draft model and persists it before the first message', async () => {
  const api = setup();
  const create = vi.spyOn(api, 'createConversation');
  const globalProvider = (await api.getSettings()).provider;
  await screen.findByText(homeGreeting('xiaolai', new Date()));
  await userEvent.click(screen.getByRole('button', { name: '设置本对话模型' }));
  await userEvent.type(screen.getByLabelText('模型'), 'draft-model');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(await api.listConversations()).toHaveLength(0);
  expect(screen.getByRole('button', { name: '设置本对话模型' })).toHaveTextContent('draft-model');
  await sendPrompt('帮我排一下今天的优先级');
  await screen.findAllByText(/我先按截止时间和精力排/);
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ model: 'draft-model' }));
  const summary = (await api.listConversations())[0]!;
  expect((await api.getConversation(summary.id))?.model).toBe('draft-model');
  expect((await api.getSettings()).provider).toEqual(globalProvider);
});

test('keeps the draft dialog open when its model is too long', async () => {
  const api = setup();
  await screen.findByText(homeGreeting('xiaolai', new Date()));
  await userEvent.click(screen.getByRole('button', { name: '设置本对话模型' }));
  await userEvent.type(screen.getByLabelText('模型'), 'x'.repeat(121));
  await userEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(screen.getByRole('alert')).toHaveTextContent('对话模型过长');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(await api.listConversations()).toHaveLength(0);
});

test('a new draft resets a staged model without creating a conversation', async () => {
  const api = setup();
  await screen.findByText(homeGreeting('xiaolai', new Date()));
  await userEvent.click(screen.getByRole('button', { name: '设置本对话模型' }));
  await userEvent.type(screen.getByLabelText('模型'), 'discard-me');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));
  await userEvent.click(screen.getByRole('button', { name: '新对话' }));
  expect(screen.getByRole('button', { name: '设置本对话模型' })).not.toHaveTextContent('discard-me');
  expect(await api.listConversations()).toHaveLength(0);
});

test('sets, shows and clears a per-conversation model', async () => {
  const api = setup();
  await sendFirstMessage();

  await userEvent.click(screen.getByRole('button', { name: '设置本对话模型' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(screen.getByText('本对话模型')).toBeInTheDocument();
  expect(screen.getByLabelText('模型')).toHaveValue('');
  expect(screen.getByPlaceholderText(/跟随全局/)).toBeInTheDocument();

  await userEvent.type(screen.getByLabelText('模型'), 'gpt-x');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByRole('button', { name: '设置本对话模型' })).toHaveTextContent('gpt-x');

  const summary = (await api.listConversations())[0]!;
  expect((await api.getConversation(summary.id))?.model).toBe('gpt-x');

  await userEvent.click(screen.getByRole('button', { name: '设置本对话模型' }));
  await userEvent.clear(screen.getByLabelText('模型'));
  await userEvent.click(screen.getByRole('button', { name: '保存' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect((await api.getConversation(summary.id))?.model).toBeUndefined();
  expect(screen.getByRole('button', { name: '设置本对话模型' })).not.toHaveTextContent(
    'gpt-x'
  );
});

test('keeps the dialog and input when saving fails', async () => {
  const api = setup();
  await sendFirstMessage();
  const spy = vi
    .spyOn(api, 'setConversationModel')
    .mockRejectedValueOnce(new Error('保存失败'));

  await userEvent.click(screen.getByRole('button', { name: '设置本对话模型' }));
  await userEvent.type(screen.getByLabelText('模型'), 'bad-model');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));

  expect(await screen.findByText('保存失败')).toBeInTheDocument();
  expect(screen.getByLabelText('模型')).toHaveValue('bad-model');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  spy.mockRestore();
});

test('offers the models discovered in the local CLI config', async () => {
  localStorage.clear();
  const api = createMockApi(localStorage, { streamPace: 0.05 });
  await api.updateSettings({
    provider: { kind: 'local-cli', agent: 'codex', command: 'codex' }
  });
  window.studyCoach = api;
  window.studyCoachPrototype = { reset: vi.fn() };
  render(<Workspace hasApiKey={false} onRefresh={vi.fn()} />);
  await sendFirstMessage();

  await userEvent.click(screen.getByRole('button', { name: '设置本对话模型' }));
  const select = await screen.findByRole('combobox', { name: '模型' });
  // The global label names the CLI's own default instead of a bare agent name.
  await waitFor(() =>
    expect(select).toHaveTextContent('跟随全局（继承 CLI 默认（codex/gpt-6.1-sol））')
  );
  await userEvent.click(select);
  const option = await screen.findByRole('option', { name: /GPT-6.1 Mini/ });
  await userEvent.click(option);
  await userEvent.click(screen.getByRole('button', { name: '保存' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const summary = (await api.listConversations())[0]!;
  expect((await api.getConversation(summary.id))?.model).toBe('codex/gpt-6.1-mini');
});

test('shows the override only for its own conversation', async () => {
  setup();
  await sendFirstMessage();

  await userEvent.click(screen.getByRole('button', { name: '设置本对话模型' }));
  await userEvent.type(screen.getByLabelText('模型'), 'model-a');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  await userEvent.click(screen.getByRole('button', { name: '新对话' }));
  expect(screen.getByRole('button', { name: '设置本对话模型' })).not.toHaveTextContent('model-a');
  await userEvent.click(screen.getByRole('button', { name: '设置本对话模型' }));
  await userEvent.type(screen.getByLabelText('模型'), 'draft-b');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));

  const sidebar = screen.getAllByRole('complementary')[0]!;
  await userEvent.click(
    within(sidebar).getByRole('button', { name: /帮我排一下今天的优先级/ })
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '设置本对话模型' })).toHaveTextContent(
      'model-a'
    )
  );
});
