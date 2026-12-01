// @vitest-environment jsdom
import { homeGreeting } from '../../src/shared/greeting';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

test('a pending creation cannot steal another project or split a second message', async () => {
  const api = setup();
  const originalCreate = api.createConversation.bind(api);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const create = vi.spyOn(api, 'createConversation').mockImplementation(async (input) => {
    await gate;
    return originalCreate(input);
  });
  await screen.findByText(homeGreeting('xiaolai', new Date()));
  await userEvent.click(screen.getByRole('button', { name: '设置本对话模型' }));
  await userEvent.type(screen.getByLabelText('模型'), 'model-a');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'first message');
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('button', { name: '设置本对话模型' })).toBeDisabled();
  expect(screen.getByText(/正在发送，完成后/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '考研' }));
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'second message');
  expect(screen.getByRole('button', { name: '发送' })).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText('向阿咲提问'), { key: 'Enter', code: 'Enter' });
  expect(create).toHaveBeenCalledTimes(1);
  await act(async () => { release(); });
  await waitFor(async () => expect((await api.listConversations()).length).toBe(1));
  await waitFor(() => expect(screen.queryByText(/正在发送，完成后/)).not.toBeInTheDocument());
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('second message');
  expect(screen.queryAllByText('first message').some((node) => node.tagName === 'P')).toBe(false);
  expect(screen.getByRole('button', { name: '设置本对话模型' })).not.toHaveTextContent('model-a');
  const first = await api.getConversation((await api.listConversations())[0]!.id);
  expect(first?.model).toBe('model-a');
  expect(first?.workspaceId).not.toBe('kaoyan');
  expect(first?.messages.some((message) => message.text === 'first message')).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(async () => expect((await api.listConversations()).length).toBe(2));
  const conversations = await Promise.all((await api.listConversations()).map((item) => api.getConversation(item.id)));
  const second = conversations.find((item) => item?.messages.some((message) => message.text === 'second message'));
  expect(second?.workspaceId).toBe('kaoyan');
  expect(second?.model).toBeUndefined();
});

test('a new draft during delayed creation remains selected', async () => {
  const api = setup();
  const originalCreate = api.createConversation.bind(api);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const create = vi.spyOn(api, 'createConversation').mockImplementation(async (input) => {
    await gate;
    return originalCreate(input);
  });
  await screen.findByText(homeGreeting('xiaolai', new Date()));
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'first delayed');
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(create).toHaveBeenCalled());
  await userEvent.click(screen.getByRole('button', { name: '新对话' }));
  await act(async () => { release(); });
  await waitFor(async () => expect(await api.listConversations()).toHaveLength(1));
  expect(screen.queryAllByText('first delayed').some((node) => node.tagName === 'P')).toBe(false);
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('');
});

test('holds a second message until the first conversation is created', async () => {
  const api = setup();
  const originalCreate = api.createConversation.bind(api);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const create = vi.spyOn(api, 'createConversation').mockImplementation(async (input) => {
    await gate;
    return originalCreate(input);
  });
  await screen.findByText(homeGreeting('xiaolai', new Date()));
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'first message');
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'second message');
  fireEvent.keyDown(screen.getByLabelText('向阿咲提问'), { key: 'Enter', code: 'Enter' });
  expect(create).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('second message');
  await act(async () => { release(); });
  await waitFor(() => expect(screen.queryByText(/正在发送，完成后/)).not.toBeInTheDocument());
  await waitFor(() => expect(screen.queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument());
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(async () => {
    const list = await api.listConversations();
    expect(list).toHaveLength(1);
    const conversation = await api.getConversation(list[0]!.id);
    expect(conversation?.messages.filter((message) => message.role === 'user').map((message) => message.text)).toEqual(['first message', 'second message']);
  });
});

test('a failed delayed creation keeps both the failed message and later draft', async () => {
  const api = setup();
  let reject!: (error: Error) => void;
  vi.spyOn(api, 'createConversation').mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  await screen.findByText(homeGreeting('xiaolai', new Date()));
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'first failed');
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await screen.findByText(/正在发送，完成后/);
  await userEvent.click(screen.getByRole('button', { name: '考研' }));
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'second draft');
  await act(async () => { reject(new Error('failed')); });
  await screen.findByText(/上一条消息未发送/);
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('second draft');
  expect(screen.getByText('first failed')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '恢复到原对话' })).toBeDisabled();
  await userEvent.clear(screen.getByLabelText('向阿咲提问'));
  await userEvent.click(screen.getByRole('button', { name: '恢复到原对话' }));
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('first failed');
  expect(await api.listConversations()).toHaveLength(0);
});

test.each(['新对话', '考研'])('switching to %s during a delayed budget check does not select the old send', async (destination) => {
  const api = setup();
  await screen.findByText(homeGreeting('xiaolai', new Date()));
  const usage = await api.getUsageSummary(1);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const budget = vi.spyOn(api, 'getUsageSummary').mockImplementationOnce(async () => { await gate; return usage; });
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'budget delayed');
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(budget).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: '设置本对话模型' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: destination }));
  await act(async () => { release(); });
  await waitFor(async () => expect((await api.listConversations()).length).toBe(1));
  expect(screen.queryAllByText('budget delayed').some((node) => node.tagName === 'P')).toBe(false);
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('');
  expect(budget).toHaveBeenCalledTimes(1);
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
