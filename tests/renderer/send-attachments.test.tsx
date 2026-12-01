// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Workspace } from '../../src/renderer/shell/Workspace';
import { createMockApi } from '../../web/mock-api';
import { homeGreeting } from '../../src/shared/greeting';

function setup() {
  localStorage.clear();
  const api = createMockApi(localStorage, { streamPace: 0.05 });
  window.studyCoach = api;
  window.studyCoachPrototype = { reset: vi.fn() };
  render(<Workspace hasApiKey={false} onRefresh={vi.fn()} />);
  return api;
}

async function attach(name = 'original.png') {
  await userEvent.upload(screen.getByLabelText('选择附件'), new File(['image'], name, { type: 'image/png' }));
  await screen.findByRole('button', { name: `移除附件 ${name}` });
}

async function send(text: string) {
  await userEvent.type(screen.getByLabelText('向阿咲提问'), text);
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
}

async function ready() {
  await screen.findByText(homeGreeting('xiaolai', new Date()));
}

test.each(['新对话', '考研'])('delayed create followed by %s never carries the sent file into the next draft', async (destination) => {
  const api = setup();
  await ready();
  const original = api.createConversation.bind(api);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const create = vi.spyOn(api, 'createConversation').mockImplementationOnce(async (input) => { await gate; return original(input); });
  await attach();
  await send('message A');
  await waitFor(() => expect(create).toHaveBeenCalled());
  await userEvent.click(screen.getByRole('button', { name: destination }));
  expect(screen.queryByRole('button', { name: '移除附件 original.png' })).not.toBeInTheDocument();
  await act(async () => { release(); });
  await waitFor(() => expect(screen.queryByText(/正在发送，完成后/)).not.toBeInTheDocument());
  await send('message B');
  await waitFor(async () => {
    const list = await api.listConversations();
    expect(list).toHaveLength(2);
    const records = await Promise.all(list.map((item) => api.getConversation(item.id)));
    const first = records.flatMap((item) => item?.messages ?? []).find((item) => item.text === 'message A');
    const second = records.flatMap((item) => item?.messages ?? []).find((item) => item.text === 'message B');
    expect(first?.attachments?.map((item) => item.name)).toEqual(['original.png']);
    expect(second?.attachments ?? []).toEqual([]);
  });
});

test('failed creation preserves the original project and files while a later draft remains editable', async () => {
  const api = setup();
  await ready();
  let reject!: (error: Error) => void;
  const create = vi.spyOn(api, 'createConversation').mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  await attach();
  await send('failed draft');
  await waitFor(() => expect(create).toHaveBeenCalled());
  await userEvent.click(screen.getByRole('button', { name: '考研' }));
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'other draft');
  await act(async () => { reject(new Error('create failed')); });
  await screen.findByText(/上一条消息未发送/);
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('other draft');
  expect(screen.getByText(/附件：original.png/)).toBeInTheDocument();
  await userEvent.clear(screen.getByLabelText('向阿咲提问'));
  await userEvent.click(screen.getByRole('button', { name: '恢复到原对话' }));
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('failed draft');
  expect(screen.getByRole('button', { name: '移除附件 original.png' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(async () => {
    const list = await api.listConversations();
    expect(list).toHaveLength(1);
    const record = await api.getConversation(list[0]!.id);
    expect(record?.workspaceId).not.toBe('kaoyan');
    expect(record?.messages[0]?.attachments?.[0]?.name).toBe('original.png');
  });
});

test('an append that stored its message before reporting an error is not submitted twice', async () => {
  const api = setup();
  await ready();
  const original = api.appendConversationMessage.bind(api);
  vi.spyOn(api, 'appendConversationMessage').mockImplementationOnce(async (id, message) => {
    await original(id, message);
    throw new Error('reply lost');
  });
  await attach();
  await send('stored once');
  await waitFor(async () => {
    const list = await api.listConversations();
    expect(list).toHaveLength(1);
    expect((await api.getConversation(list[0]!.id))?.messages.filter((item) => item.text === 'stored once')).toHaveLength(1);
  });
  await waitFor(() => expect(screen.queryByText(/正在发送，完成后/)).not.toBeInTheDocument());
  expect(screen.queryByText(/上一条消息未发送/)).not.toBeInTheDocument();
});

test('an uncheckable append reports uncertainty and retains its attachment', async () => {
  const api = setup();
  await ready();
  vi.spyOn(api, 'appendConversationMessage').mockImplementationOnce(async () => {
    vi.spyOn(api, 'getConversation').mockRejectedValueOnce(new Error('read failed'));
    throw new Error('append failed');
  });
  await attach();
  await send('uncertain');
  expect(await screen.findByText(/无法确认上一条消息是否已保存/)).toHaveTextContent('以免重复发送');
  expect(screen.getByText(/附件：original.png/)).toBeInTheDocument();
  vi.spyOn(api, 'getConversation').mockRejectedValueOnce(new Error('still offline'));
  await userEvent.click(screen.getByRole('button', { name: '重新核对原消息' }));
  await screen.findByText(/无法核对原对话/);
  expect(screen.queryByRole('button', { name: '恢复到原对话' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '重新核对原消息' }));
  await screen.findByText(/无法排除迟到的写入/);
  expect(screen.queryByRole('button', { name: '恢复到原对话' })).not.toBeInTheDocument();
  expect(screen.getByText(/附件：original.png/)).toBeInTheDocument();
});

test('a stored message with a failed read requires an explicit copy confirmation and never retries automatically', async () => {
  const api = setup();
  await ready();
  const original = api.appendConversationMessage.bind(api);
  const append = vi.spyOn(api, 'appendConversationMessage').mockImplementationOnce(async (id, message) => {
    await original(id, message);
    vi.spyOn(api, 'getConversation').mockRejectedValueOnce(new Error('read failed'));
    throw new Error('reply lost');
  });
  await attach();
  await send('saved but uncertain');
  await screen.findByText(/无法确认上一条消息是否已保存/);
  expect(screen.queryByRole('button', { name: '恢复到原对话' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '重新核对原消息' }));
  await screen.findByText(/原消息已保存，但本次没有启动回复/);
  expect(screen.queryByText('无法确认消息是否已保存，请先检查原对话再恢复重试。')).not.toBeInTheDocument();
  expect(append).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole('button', { name: '恢复到原项目新草稿' }));
  expect(screen.getByRole('button', { name: '确认另存，发送可能重复' })).toBeInTheDocument();
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('');
  await userEvent.click(screen.getByRole('button', { name: '确认另存，发送可能重复' }));
  await waitFor(() => expect(screen.getByLabelText('向阿咲提问')).toHaveValue('saved but uncertain'));
  expect(screen.getByRole('button', { name: '移除附件 original.png' })).toBeInTheDocument();
  expect(screen.getByText(/此草稿是可能已保存消息的副本/)).toBeInTheDocument();
  expect(append).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(append).toHaveBeenCalledTimes(2));
  const records = await Promise.all((await api.listConversations()).map((item) => api.getConversation(item.id)));
  expect(records.flatMap((item) => item?.messages ?? []).filter((item) => item.text === 'saved but uncertain')).toHaveLength(2);
});

test('a successful recheck preserves a newer unrelated action error', async () => {
  const api = setup();
  await ready();
  const original = api.appendConversationMessage.bind(api);
  vi.spyOn(api, 'appendConversationMessage').mockImplementationOnce(async (id, message) => {
    await original(id, message);
    vi.spyOn(api, 'getConversation').mockRejectedValueOnce(new Error('read failed'));
    throw new Error('reply lost');
  });
  await attach();
  await send('uncertain original');
  await screen.findByText(/无法确认上一条消息是否已保存/);
  await userEvent.click(screen.getByRole('button', { name: '新对话' }));
  vi.spyOn(api, 'createConversation').mockRejectedValueOnce(new Error('独立的创建错误'));
  await send('other failure');
  await screen.findByText('独立的创建错误');
  await userEvent.click(screen.getByRole('button', { name: '重新核对原消息' }));
  await screen.findByText(/原消息已保存，但本次没有启动回复/);
  expect(screen.getByText('独立的创建错误')).toBeInTheDocument();
});

test('a copied uncertain message keeps its original verification target if creating the copy fails', async () => {
  const api = setup();
  await ready();
  const original = api.appendConversationMessage.bind(api);
  vi.spyOn(api, 'appendConversationMessage').mockImplementationOnce(async (id, message) => {
    await original(id, message);
    vi.spyOn(api, 'getConversation').mockRejectedValueOnce(new Error('read failed'));
    throw new Error('reply lost');
  });
  await attach();
  await send('copy failure');
  await screen.findByText(/无法确认上一条消息是否已保存/);
  await userEvent.click(screen.getByRole('button', { name: '恢复到原项目新草稿' }));
  await userEvent.click(screen.getByRole('button', { name: '确认另存，发送可能重复' }));
  await waitFor(() => expect(screen.getByLabelText('向阿咲提问')).toHaveValue('copy failure'));
  vi.spyOn(api, 'createConversation').mockRejectedValueOnce(new Error('creation failed'));
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await screen.findByText(/无法确认上一条消息是否已保存/);
  await userEvent.click(screen.getByRole('button', { name: '重新核对原消息' }));
  expect(await screen.findByText(/原消息已保存，但本次没有启动回复/)).toBeInTheDocument();
  expect(screen.getByText(/附件：original.png/)).toBeInTheDocument();
});

test('a delayed recheck cannot overwrite a newer draft', async () => {
  const api = setup();
  await ready();
  vi.spyOn(api, 'appendConversationMessage').mockImplementationOnce(async () => {
    vi.spyOn(api, 'getConversation').mockRejectedValueOnce(new Error('read failed'));
    throw new Error('append failed');
  });
  await attach();
  await send('uncertain delayed');
  await screen.findByText(/无法确认上一条消息是否已保存/);
  const read = api.getConversation.bind(api);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  vi.spyOn(api, 'getConversation').mockImplementationOnce(async (id) => { await gate; return read(id); });
  await userEvent.click(screen.getByRole('button', { name: '重新核对原消息' }));
  await screen.findByRole('button', { name: '正在核对…' });
  await userEvent.click(screen.getByRole('button', { name: '新对话' }));
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'new draft');
  await act(async () => { release(); });
  await screen.findByText(/无法排除迟到的写入/);
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('new draft');
  expect(screen.getByText(/附件：original.png/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '恢复到原项目新草稿' })).toBeDisabled();
});

test.each(['deleted', 'unreadable'])('a %s original conversation can be recovered to a new draft in its original project', async (failure) => {
  const api = setup();
  await ready();
  await userEvent.click(screen.getByRole('button', { name: '考研' }));
  const create = vi.spyOn(api, 'createConversation');
  vi.spyOn(api, 'appendConversationMessage').mockRejectedValueOnce(new Error('append failed'));
  await attach();
  await send('recover old');
  await screen.findByText(/上一条消息未发送/);
  const id = (await create.mock.results[0]!.value).id;
  await userEvent.click(screen.getByRole('button', { name: '新对话' }));
  if (failure === 'deleted') await api.deleteConversation(id);
  else vi.spyOn(api, 'getConversation').mockRejectedValueOnce(new Error('unreadable'));
  await userEvent.click(screen.getByRole('button', { name: '恢复到原对话' }));
  await screen.findByText(/原对话不存在或无法读取/);
  expect(screen.getByText(/附件：original.png/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '恢复到原项目新草稿' }));
  await waitFor(() => expect(screen.getByLabelText('向阿咲提问')).toHaveValue('recover old'));
  expect(screen.getByRole('button', { name: '移除附件 original.png' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(async () => {
    const records = await Promise.all((await api.listConversations()).map((item) => api.getConversation(item.id)));
    const recovered = records.find((item) => item?.messages.some((message) => message.text === 'recover old'));
    expect(recovered?.workspaceId).toBe('kaoyan');
    expect(recovered?.messages.find((message) => message.text === 'recover old')?.attachments?.[0]?.name).toBe('original.png');
  });
});

test('multiple failed snapshots can be skipped and restored without dropping their files', async () => {
  const api = setup();
  await ready();
  vi.spyOn(api, 'createConversation').mockRejectedValueOnce(new Error('first failed')).mockRejectedValueOnce(new Error('second failed'));
  await attach('first.png');
  await send('first failure');
  await screen.findByText(/待处理 1 项/);
  await attach('second.png');
  await send('second failure');
  await screen.findByText(/待处理 2 项/);
  expect(screen.getByText('first failure')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '跳过，查看下一项' }));
  expect(screen.getByText('second failure')).toBeInTheDocument();
  expect(screen.getByText(/附件：second.png/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '恢复到原对话' }));
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('second failure');
  expect(screen.getByRole('button', { name: '移除附件 second.png' })).toBeInTheDocument();
  expect(screen.getByText('first failure')).toBeInTheDocument();
  expect(screen.getByText(/附件：first.png/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '丢弃此项' }));
  expect(screen.getByText(/丢弃后无法从此队列恢复/)).toBeInTheDocument();
  expect(screen.getByText(/附件：first.png/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '确认丢弃此项文字和附件' }));
  expect(screen.queryByText(/附件：first.png/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '移除附件 second.png' })).toBeInTheDocument();
});

test('navigating away from recovered content returns its edited text and files to the original queue', async () => {
  const api = setup();
  await ready();
  vi.spyOn(api, 'createConversation').mockRejectedValueOnce(new Error('failed'));
  await attach();
  await send('recover and navigate');
  await screen.findByText(/上一条消息未发送/);
  await userEvent.click(screen.getByRole('button', { name: '恢复到原对话' }));
  await userEvent.type(screen.getByLabelText('向阿咲提问'), ' updated');
  await userEvent.click(screen.getByRole('button', { name: '考研' }));
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('');
  expect(screen.queryByRole('button', { name: '移除附件 original.png' })).not.toBeInTheDocument();
  expect(screen.getByText('recover and navigate updated')).toBeInTheDocument();
  expect(screen.getByText(/附件：original.png/)).toBeInTheDocument();
  await send('other project');
  await waitFor(async () => {
    const list = await api.listConversations();
    expect(list).toHaveLength(1);
    const conversation = await api.getConversation(list[0]!.id);
    expect(conversation?.workspaceId).toBe('kaoyan');
    expect(conversation?.messages.find((item) => item.text === 'other project')?.attachments ?? []).toEqual([]);
  });
});

test('failed append after first creation restores text and attachment to the created conversation', async () => {
  const api = setup();
  await ready();
  vi.spyOn(api, 'appendConversationMessage').mockRejectedValueOnce(new Error('append failed'));
  await attach();
  await send('unsent first');
  await screen.findByText(/上一条消息未发送/);
  expect(screen.queryByRole('button', { name: '移除附件 original.png' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '恢复到原对话' }));
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('unsent first');
  expect(screen.getByRole('button', { name: '移除附件 original.png' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(async () => {
    const list = await api.listConversations();
    expect(list).toHaveLength(1);
    const record = await api.getConversation(list[0]!.id);
    const users = record!.messages.filter((item) => item.role === 'user');
    expect(users).toHaveLength(1);
    expect(users[0]?.attachments?.[0]?.name).toBe('original.png');
  });
});

test('successful delayed append stays in its existing conversation after navigation', async () => {
  const api = setup();
  await ready();
  await send('seed A');
  await waitFor(async () => {
    const list = await api.listConversations();
    expect(list).toHaveLength(1);
    expect((await api.getConversation(list[0]!.id))?.messages.some((item) => item.role === 'assistant')).toBe(true);
  });
  await waitFor(() => expect(screen.queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument());
  const id = (await api.listConversations())[0]!.id;
  const original = api.appendConversationMessage.bind(api);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const append = vi.spyOn(api, 'appendConversationMessage').mockImplementationOnce(async (target, message) => { await gate; return original(target, message); });
  await attach();
  await send('delayed append');
  await waitFor(() => expect(append).toHaveBeenCalled());
  await userEvent.click(screen.getByRole('button', { name: '新对话' }));
  expect(screen.queryByRole('button', { name: '移除附件 original.png' })).not.toBeInTheDocument();
  await act(async () => { release(); });
  await waitFor(() => expect(screen.queryByText(/正在发送，完成后/)).not.toBeInTheDocument());
  const record = await api.getConversation(id);
  expect(record?.messages.find((item) => item.text === 'delayed append')?.attachments?.[0]?.name).toBe('original.png');
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('');
  expect(screen.queryByRole('button', { name: '移除附件 original.png' })).not.toBeInTheDocument();
});

test('failed delayed append after switching conversations keeps the original snapshot separate and restores it to its owner', async () => {
  const api = setup();
  await ready();
  await send('conversation A');
  await waitFor(async () => {
    const list = await api.listConversations();
    expect(list.length).toBeGreaterThan(0);
    expect((await api.getConversation(list[0]!.id))?.messages.some((item) => item.role === 'assistant')).toBe(true);
  });
  await waitFor(() => expect(screen.queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument());
  const a = (await api.listConversations())[0]!;
  await userEvent.click(screen.getByRole('button', { name: '新对话' }));
  await send('conversation B');
  await waitFor(async () => {
    const list = await api.listConversations();
    expect(list.length).toBeGreaterThan(0);
    expect((await api.getConversation(list[0]!.id))?.messages.some((item) => item.role === 'assistant')).toBe(true);
  });
  await waitFor(() => expect(screen.queryByRole('button', { name: '停止生成' })).not.toBeInTheDocument());
  const sidebar = screen.getAllByRole('complementary')[0]!;
  await userEvent.click(within(sidebar).getByRole('button', { name: /conversation A/ }));
  await screen.findByText('conversation A', { selector: 'p' });
  let reject!: (error: Error) => void;
  const append = vi.spyOn(api, 'appendConversationMessage').mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  await attach();
  await send('failed A');
  await waitFor(() => expect(append).toHaveBeenCalled());
  await userEvent.click(within(sidebar).getByRole('button', { name: /conversation B/ }));
  await screen.findByText('conversation B', { selector: 'p' });
  await userEvent.type(screen.getByLabelText('向阿咲提问'), 'new B draft');
  await act(async () => { reject(new Error('append failed')); });
  await screen.findByText(/上一条消息未发送/);
  expect(screen.getByLabelText('向阿咲提问')).toHaveValue('new B draft');
  expect(screen.queryByRole('button', { name: '移除附件 original.png' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '恢复到原对话' })).toBeDisabled();
  await userEvent.clear(screen.getByLabelText('向阿咲提问'));
  const newerFiles = Array.from({ length: 6 }, (_, index) => new File(['image'], `new-${index}.png`, { type: 'image/png' }));
  await userEvent.upload(screen.getByLabelText('选择附件'), newerFiles);
  await screen.findByRole('button', { name: '移除附件 new-5.png' });
  expect(screen.getByRole('button', { name: '恢复到原对话' })).toBeDisabled();
  expect(screen.getByText(/附件：original.png/)).toBeInTheDocument();
  for (const file of newerFiles) await userEvent.click(screen.getByRole('button', { name: `移除附件 ${file.name}` }));
  await userEvent.click(screen.getByRole('button', { name: '恢复到原对话' }));
  await waitFor(() => expect(screen.getByLabelText('向阿咲提问')).toHaveValue('failed A'));
  expect(screen.getByRole('button', { name: '移除附件 original.png' })).toBeInTheDocument();
  expect(screen.getByText('conversation A', { selector: 'p' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(async () => expect((await api.getConversation(a.id))?.messages.find((item) => item.text === 'failed A')?.attachments?.[0]?.name).toBe('original.png'));
});
