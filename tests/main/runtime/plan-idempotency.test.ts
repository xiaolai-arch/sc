import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ButlerToolContext } from '../../../src/main/butler/tools';
import { createWorkspaceService } from '../../../src/main/workspace/create-workspace-service';
import { tasksDir } from '../../../src/main/workspace/paths';
import { buildCommitPlanTool } from '../../../src/main/runtime/plan-tools';
import type { WorkspaceService } from '../../../src/shared/workspace';

/**
 * 验收 27（v2 第三节）：`commit_plan` 走领域查重。
 *
 * 断言方式按 spec：**直接调 `commit_plan` 的执行体两次**（绕过网关的 per-run
 * 去重，模拟「第一次成功后崩溃、同一 runId 重试」），数磁盘上的任务文件——
 * 该计划项只有一条任务。查重机制在 `create-workspace-service.ts:521-530`：
 * `createTask` 只有带 `planId` + `planItemId` 才查重，命中即返回已有任务；
 * `commit_plan` 原先不传这两个字段，所以重试会重复建任务。
 */

const NOW = new Date(2026, 10, 28, 8, 0, 0); // 2026-11-28 08:00 local —— 假时钟
const now = (): Date => new Date(NOW);
const TODAY = '2026-11-28';

const COMMIT_ARGS = {
  date: TODAY,
  tasks: [
    { title: '读一篇外刊', subject: '英语', durationMin: 10, acceptance: '读完' },
    { title: '整理生词', subject: '英语', durationMin: 5, acceptance: '收录 10 个' }
  ]
};

interface Fixture {
  root: string;
  service: WorkspaceService;
  workspaceId: string;
  dispose(): Promise<void>;
}

async function makeFixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'asaki-runtime-plan-idem-'));
  const service = createWorkspaceService(root, { seed: false });
  const workspace = await service.createWorkspace({
    name: '英语',
    kind: 'study',
    goal: '流利读外刊',
    description: ''
  });
  return {
    root,
    service,
    workspaceId: workspace.id,
    async dispose(): Promise<void> {
      await rm(root, { recursive: true, force: true });
    }
  };
}

function contextFor(fixture: Fixture, runId: string): ButlerToolContext {
  return {
    workspace: fixture.service,
    workspaceId: fixture.workspaceId,
    runId,
    now
  };
}

interface CommitResult {
  workspaceId: string;
  date: string;
  /** 真正写入磁盘的条数（命中领域查重的不计）。 */
  created: number;
  /** 命中领域查重、沿用已有任务的条数。 */
  reused: number;
  tasks: Array<{ id: string; title: string }>;
}

test('验收 27：同一 runId 的 commit_plan 执行体调两次同参 → 磁盘上该计划项只有一条任务', async () => {
  const fixture = await makeFixture();
  try {
    const commit = buildCommitPlanTool();
    const args = { workspaceId: fixture.workspaceId, ...COMMIT_ARGS };

    // 第一次提交（成功）：两条都是新建。
    const first = (await commit.execute(args, contextFor(fixture, 'run-crash'))) as CommitResult;
    expect(first.created).toBe(2);
    expect(first.reused).toBe(0);

    // 模拟崩溃后的重试：同一 runId、同一参数，直接再调执行体（不经网关去重）。
    const second = (await commit.execute(args, contextFor(fixture, 'run-crash'))) as CommitResult;

    // 领域层命中 planId + planItemId（+ 标题）查重：返回已有任务，而不是新建。
    expect(second.tasks.map((task) => task.id)).toEqual(first.tasks.map((task) => task.id));
    // 并且如实报告「一条没新建」——不然模型会对用户说「已创建 2 个任务」而磁盘没动。
    expect(second.created).toBe(0);
    expect(second.reused).toBe(2);

    const snapshot = await fixture.service.getWorkspaceSnapshot(fixture.workspaceId);
    expect(snapshot.tasks).toHaveLength(2);
    const files = (await readdir(tasksDir(fixture.root, fixture.workspaceId))).filter((name) =>
      name.endsWith('.md')
    );
    expect(files).toEqual([`${TODAY}.md`]);
  } finally {
    await fixture.dispose();
  }
});

test('验收 27 负例：不同 runId 的同一计划仍是两次独立提交（幂等键按运行分层，不是按内容）', async () => {
  const fixture = await makeFixture();
  try {
    const commit = buildCommitPlanTool();
    const args = { workspaceId: fixture.workspaceId, ...COMMIT_ARGS };
    await commit.execute(args, contextFor(fixture, 'run-a'));
    await commit.execute(args, contextFor(fixture, 'run-b'));
    const snapshot = await fixture.service.getWorkspaceSnapshot(fixture.workspaceId);
    expect(snapshot.tasks).toHaveLength(4);
  } finally {
    await fixture.dispose();
  }
});

/**
 * 「帮我排这周」的正常路径：同一次运行里逐日提交**同样题目**的计划。
 *
 * 领域查重是全 workspace 跨日期查找（`create-workspace-service.ts` 注释：
 * 「The duplicate may live on another date」），所以幂等键只要不含日期，第二天
 * 就会命中第一天那条、直接 return——任务丢失，而 commit_plan 的返回值还照报
 * `created: N`。这是复核 2/4 判的阻断，红就红在这里。
 */
test('验收 27 阻断回归：同 run 两天同标题 → 两天各一条（不是合并成一条）', async () => {
  const fixture = await makeFixture();
  try {
    const commit = buildCommitPlanTool();
    const oneTask = (date: string): Record<string, unknown> => ({
      workspaceId: fixture.workspaceId,
      date,
      tasks: [{ title: '读一篇外刊', subject: '英语', durationMin: 10, acceptance: '读完' }]
    });

    // 28/29/30 三天，同 runId、同标题、同 planItemId（每天的第 1 件）。
    await commit.execute(oneTask('2026-11-28'), contextFor(fixture, 'run-week'));
    await commit.execute(oneTask('2026-11-29'), contextFor(fixture, 'run-week'));
    await commit.execute(oneTask('2026-11-30'), contextFor(fixture, 'run-week'));

    const snapshot = await fixture.service.getWorkspaceSnapshot(fixture.workspaceId);
    // 三天各一条——不是被第一天那条吞掉。
    expect(snapshot.tasks).toHaveLength(3);
    expect(
      snapshot.tasks.map((task) => task.due).sort()
    ).toEqual(['2026-11-28', '2026-11-29', '2026-11-30']);
    const files = (await readdir(tasksDir(fixture.root, fixture.workspaceId)))
      .filter((name) => name.endsWith('.md'))
      .sort();
    expect(files).toEqual(['2026-11-28.md', '2026-11-29.md', '2026-11-30.md']);
  } finally {
    await fixture.dispose();
  }
});

/**
 * 反向锁：标题参与同一性（`createTask` 的查重判据含 `title`），所以同 run 同日
 * **不同标题**是两件不同的事，不能被幂等键合并掉——多题目的计划必须完整落盘。
 */
/**
 * 第四种情形（sc-lead 点名）：**建 → 把任务改期到另一天 → 同参重试 → 仍只有一条**。
 *
 * 领域查重的跨日期查找本来就是为这件事写的（服务注释「The duplicate may live on
 * another date (rescheduled, …)」）。键带日期后：任务改期后，其 `planId` 里刻的
 * 仍是**原计划日期**；只要重试带的还是原参数（原日期），就仍命中、不建第二条。
 *
 * **这条今天必过，但它是在给将来的改动上锁**：`updateWorkspaceTask` 当前完全不碰
 * `planId`（本文件据此断言改期后 planId 不变）。谁哪天在改期时按新日期重写 planId，
 * 改期后的重试就会建出第二条——**那时这条用例必红**（红法见 plan-tools.ts 注释）。
 */
test('验收 27 第四情形：建 → 改期到另一天 → 同参重试 → 仍只有一条', async () => {
  const fixture = await makeFixture();
  try {
    const commit = buildCommitPlanTool();
    const args = {
      workspaceId: fixture.workspaceId,
      date: TODAY,
      tasks: [{ title: '读一篇外刊', subject: '英语', durationMin: 10, acceptance: '读完' }]
    };
    const first = (await commit.execute(args, contextFor(fixture, 'run-resched'))) as CommitResult;
    expect(first.created).toBe(1);
    const taskId = first.tasks[0]!.id;

    // 用户把任务改到明天。改期不改计划出处：planId 仍是原计划日期那一天。
    const before = (await fixture.service.getWorkspaceSnapshot(fixture.workspaceId)).tasks.find(
      (task) => task.id === taskId
    )!;
    await fixture.service.updateWorkspaceTask({ taskId, due: '2026-11-29' });
    const rescheduled = (await fixture.service.getWorkspaceSnapshot(fixture.workspaceId)).tasks.find(
      (task) => task.id === taskId
    )!;
    expect(rescheduled.due).toBe('2026-11-29');
    // planId 是「计划出处的原始身份，不是当前日期的投影」——改期不许动它。
    expect(rescheduled.planId).toBe(before.planId);
    expect(rescheduled.planId).toBe(`runtime:run-resched:${TODAY}`);

    // 同 run、同原参数重试：命中（跨日期查找），一条也不新建。
    const retry = (await commit.execute(args, contextFor(fixture, 'run-resched'))) as CommitResult;
    expect(retry.created).toBe(0);
    expect(retry.reused).toBe(1);
    expect(retry.tasks[0]!.id).toBe(taskId);

    // 磁盘上仍只有那一条，且还停在改期后的日期（改期是就地改 due，不搬文件）。
    const snapshot = await fixture.service.getWorkspaceSnapshot(fixture.workspaceId);
    expect(snapshot.tasks).toHaveLength(1);
    expect(snapshot.tasks[0]).toMatchObject({ id: taskId, due: '2026-11-29' });
    const files = (await readdir(tasksDir(fixture.root, fixture.workspaceId))).filter((name) =>
      name.endsWith('.md')
    );
    expect(files).toEqual([`${TODAY}.md`]);
  } finally {
    await fixture.dispose();
  }
});

test('验收 27 反向：同 run 同日不同标题 → 两条都在（多题目计划不被合并）', async () => {
  const fixture = await makeFixture();
  try {
    const commit = buildCommitPlanTool();
    const args = {
      workspaceId: fixture.workspaceId,
      date: TODAY,
      tasks: [
        { title: '读一篇外刊', subject: '英语', durationMin: 10, acceptance: '读完' },
        { title: '整理生词', subject: '英语', durationMin: 5, acceptance: '收录 10 个' }
      ]
    };
    const first = (await commit.execute(args, contextFor(fixture, 'run-multi'))) as CommitResult;
    expect(first.created).toBe(2);
    const snapshot = await fixture.service.getWorkspaceSnapshot(fixture.workspaceId);
    expect(snapshot.tasks).toHaveLength(2);
    expect(snapshot.tasks.map((task) => task.title).sort()).toEqual(
      ['整理生词', '读一篇外刊'].sort()
    );
  } finally {
    await fixture.dispose();
  }
});
