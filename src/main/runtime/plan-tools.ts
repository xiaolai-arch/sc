import { formatLocalDate, isLocalDate } from '../../shared/date';
import { busyDayMinutes } from '../planning';
import { ToolInputError, type ButlerToolContext } from '../butler/tools';
import type { GatewayToolEntry } from './tool-gateway';

/**
 * `plan_workspace` 拆分（spec P0 / 默认决定 3）：只读预览（零写盘）与写入提交
 * 两个新工具。旧 `plan_workspace` 本体不动（那归 item 66），这里不复用其执行
 * 体——预览的读取半段按当前实现重写，提交按预览结果建任务，并且必须把
 * `plan.date` 作为 `due` 传给 createTask（QA item 66 P1-1 的根因不复制）。
 */

/** Mirrors the un-exported helpers in butler/tools.ts (kept byte-identical there). */
function optionalString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new ToolInputError(`参数 ${key} 必须是字符串。`);
  }
  return value;
}

function optionalNumber(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ToolInputError(`参数 ${key} 必须是非负数字。`);
  }
  return value;
}

function requiredString(input: Record<string, unknown>, key: string): string {
  const value = optionalString(input, key);
  if (value === undefined || value.trim() === '') {
    throw new ToolInputError(`缺少参数 ${key}。`);
  }
  return value;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Aborted');
  error.name = 'AbortError';
  throw error;
}

/** One task row a commit may write; matches `WorkspacePlanTask`. */
interface CommitTaskInput {
  title: string;
  subject: string;
  durationMin: number;
  acceptance: string;
}

export function buildPlanPreviewTool(): GatewayToolEntry {
  return {
    name: 'plan_preview',
    level: 'query',
    description:
      '用项目 planner 生成一份今日/本周计划预览（只读，不写入任何任务）。适合用户说「帮我排计划」时先给用户看；用户确认后再用 commit_plan 写入。',
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string', description: '项目 ID；省略时使用当前项目' },
        date: { type: 'string', description: '计划日期 YYYY-MM-DD，省略为今天' },
        availableMinutes: { type: 'number', minimum: 1, description: '今天可用总分钟数' }
      },
      additionalProperties: false
    },
    async execute(input: Record<string, unknown>, context: ButlerToolContext): Promise<unknown> {
      // Read-only by contract: everything below only reads (planner reads the
      // workspace snapshot; availability read is best-effort). No createTask.
      const workspaceId = optionalString(input, 'workspaceId') ?? context.workspaceId;
      if (!workspaceId) {
        throw new ToolInputError('缺少 workspaceId：请先创建或选择项目。');
      }
      if (!context.planner) {
        throw new ToolInputError('当前没有可用的计划生成器。');
      }
      const date = optionalString(input, 'date');
      const availableMinutes = optionalNumber(input, 'availableMinutes');
      // The plan's day is resolved once and handed to both the busy-day read
      // and the planner, so the two can never disagree across a midnight
      // millisecond boundary when the caller omitted the date (same shape as
      // the legacy tool; the day comes from the run's unified `now`).
      const planDate = date ?? formatLocalDate(context.now());
      const weekAvailabilityMinutes =
        availableMinutes === undefined && context.weekAvailability
          ? await busyDayMinutes(context.weekAvailability, planDate)
          : undefined;
      const plan = await context.planner.plan({
        workspaceId,
        date: planDate,
        ...(availableMinutes !== undefined ? { availableMinutes } : {}),
        ...(weekAvailabilityMinutes !== undefined ? { weekAvailabilityMinutes } : {}),
        ...(context.signal ? { signal: context.signal } : {})
      });
      throwIfAborted(context.signal);
      return {
        workspaceId,
        date: plan.date,
        generatedBy: plan.generatedBy,
        availableMinutes: plan.availableMinutes,
        availableMinutesSource: plan.availableMinutesSource,
        tasks: plan.tasks
      };
    }
  };
}

export function buildCommitPlanTool(): GatewayToolEntry {
  return {
    name: 'commit_plan',
    level: 'confirm',
    description:
      '把 plan_preview 生成的计划写入项目（按预览的任务清单逐条创建任务，任务的到期日即计划日期）。仅在用户看过预览并确认后调用。',
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string', description: '项目 ID；省略时使用当前项目' },
        date: { type: 'string', description: '计划日期 YYYY-MM-DD（与 plan_preview 返回的 date 一致）' },
        tasks: {
          type: 'array',
          description: 'plan_preview 返回的 tasks，逐条原样传入',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              subject: { type: 'string' },
              durationMin: { type: 'number' },
              acceptance: { type: 'string' }
            },
            required: ['title', 'subject', 'durationMin', 'acceptance'],
            additionalProperties: false
          }
        }
      },
      required: ['date', 'tasks'],
      additionalProperties: false
    },
    async execute(input: Record<string, unknown>, context: ButlerToolContext): Promise<unknown> {
      const workspaceId = optionalString(input, 'workspaceId') ?? context.workspaceId;
      if (!workspaceId) {
        throw new ToolInputError('缺少 workspaceId：请先创建或选择项目。');
      }
      // QA item 66 P1-1 的根因不复制：计划的日期必须原样成为任务的 due。
      const due = requiredString(input, 'date');
      if (!isLocalDate(due)) {
        throw new ToolInputError('参数 date 必须是 YYYY-MM-DD。');
      }
      const rawTasks = input['tasks'];
      if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
        throw new ToolInputError('参数 tasks 必须是非空数组。');
      }
      const tasks: CommitTaskInput[] = rawTasks.map((entry, index) => {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
          throw new ToolInputError(`参数 tasks[${index}] 必须是对象。`);
        }
        const row = entry as Record<string, unknown>;
        const title = requiredString(row, 'title');
        const subject = requiredString(row, 'subject');
        const durationMin = optionalNumber(row, 'durationMin');
        if (durationMin === undefined || durationMin < 1) {
          throw new ToolInputError(`参数 tasks[${index}].durationMin 必须是正数。`);
        }
        const acceptance = requiredString(row, 'acceptance');
        return { title, subject, durationMin, acceptance };
      });
      // 幂等键（验收 27）：同一次运行的重试必须命中领域层查重，而不是重复建
      // 任务。键写进 `planId = runtime:<runId>:<due>`、`planItemId = 任务序号`——
      // `create-workspace-service.ts` 的 `createTask` 只有两字段都带才查重，
      // 命中即返回已有任务（判据是该 planId + planItemId + 标题）。
      //
      // **键必须带日期**：那条查重是**全 workspace 跨日期**查找（服务注释：
      // 「The duplicate may live on another date」）。键若只有 runId，同一次运行
      // 里逐日提交同样的题目时，第二天会命中第一天那条、直接 return——任务丢失，
      // 而本工具还照报 `created: N`。「帮我排这周」是正常路径，不是重试边界。
      //
      // 分层（写清，别日后当 bug 修）：网关 per-run 去重管「同 run 同参不重复
      // 执行」，本键管「同 run 里那条写入已经被提交、重试不该再建一条」——
      // 崩溃重试、撤销后重来都落在这一层。跨运行不幂等（同内容两个 run 各建
      // 各的），触发点与形态见 spec「commit_plan 幂等键」。
      //
      // 实测语义（旧注释两处方向写反，按实测改正）：同 run **同日改标题** → 建
      // 出第二条；同 run **改日期同标题** → 是另一天的一件事，各建各的。
      //
      // **改期时不许动 planId**——它是计划出处的原始身份，不是当前日期的投影。
      // 服务那句「The duplicate may live on another date (rescheduled, …)」说明
      // 跨日期查找本来就是为「改期后重试」设计的：任务改期后 planId 里仍刻着
      // 原计划日期，只要重试带的还是原日期就能命中。若哪天有人在
      // `updateWorkspaceTask` 里顺手把 planId 按新日期重写，这道保护立刻断掉、
      // 改期后的重试会建出第二条。
      //
      // 以上每条都有用例支撑（`tests/main/runtime/plan-idempotency.test.ts`）：
      // 同日重试 →「同一 runId……调两次同参」；逐日排计划 →「同 run 两天同标题」；
      // 多题目不合并 →「同 run 同日不同标题」；改期后重试 →「建→改期→同参重试」。
      // 后者的红法：把 planId 拼成不含 `due`，或让 `updateWorkspaceTask` 改写
      // planId，该用例必红。
      const planId =
        context.runId !== undefined ? `runtime:${context.runId}:${due}` : undefined;
      // 「新建」只数真正写入的记录：`createTask` 命中领域查重时返回已有任务且
      // `createdNew === false`。若照样把它计进 `created`，模型就会对用户说「已
      // 创建 2 个任务」而磁盘一条没动——与「失败不说成功」是同一条原则的镜像。
      const results: unknown[] = [];
      let reused = 0;
      for (const [index, task] of tasks.entries()) {
        throwIfAborted(context.signal);
        const result = await context.workspace.createTask({
          workspaceId,
          title: task.title,
          subject: task.subject,
          durationMin: task.durationMin,
          acceptance: task.acceptance,
          due,
          ...(planId !== undefined ? { planId } : {}),
          ...(planId !== undefined ? { planItemId: String(index + 1) } : {})
        });
        results.push(result);
        if (result.createdNew === false) reused += 1;
      }
      throwIfAborted(context.signal);
      return {
        workspaceId,
        date: due,
        // 新建条数（真实写入）与沿用条数（命中领域查重、磁盘未动）分开报。
        created: results.length - reused,
        reused,
        tasks: results
      };
    }
  };
}
