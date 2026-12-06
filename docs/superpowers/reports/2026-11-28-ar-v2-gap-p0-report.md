# AR v2 P0 缺口批 · 交付报告（item 74）

- 分支 `xiaolai/ar-v2-gap-p0`，基线 master `e5b3aeb`；**未推 origin，未开 PR**。
- 首个交付代码顶端：`7e13821`（三个交付提交，见下表）。其后是复核轮次的修正：
  `5f601ed`（goalId 不抹）、`1850ffc` + `4a53ab5`（幂等键带日期、`created` 谎报、
  第四情形用例）、`42d6211`（`createdNew` 改由类型强制）。**最新五门禁跑在
  `cdb60e5`（= `42d6211` + 移除误入的探针文件）之上**，且在工作区被并发会话改动期间
  **另起隔离 worktree 跑**（数字见「五门禁」节）。
- 范围：验收 24（journal 恢复幂等）、27（`commit_plan` 领域查重）、29（设置页两句文案）。
  **验收 28（ContextBuilder 数据边界）不在本批，仍为红灯，归下一批**（需新建
  `src/main/runtime/context-builder.ts`，独立一批）。

## 提交

| 提交 | 内容 | 触面 |
|---|---|---|
| `4626c75` | journal 恢复幂等（验收 24） | `src/main/runtime/run-journal.ts`、`tests/main/runtime/contracts.test.ts` |
| `9cfd4f4` | `commit_plan` 领域查重（验收 27） | `src/main/runtime/plan-tools.ts`、`src/main/runtime/tool-gateway.ts`、`src/main/butler/tools.ts`、`tests/main/runtime/plan-idempotency.test.ts`（新）、`tests/main/runtime/acceptance-parity.test.ts` |
| `7e13821` | 设置页两句数据去向文案（验收 29） | `src/renderer/settings/SettingsPage.tsx`、`tests/renderer/settings.test.tsx` |
| `5f601ed` | 复核裁定 A：`goalId` 不被对拍归一化抹掉 | `tests/main/runtime/acceptance-parity.test.ts` |
| `1850ffc` | 复核阻断：幂等键带日期（`runtime:<runId>:<due>`） | `src/main/runtime/plan-tools.ts`、`tests/main/runtime/plan-idempotency.test.ts` |
| `4a53ab5` | 复核追加：`created` 只数新建（`createdNew`）+ 第四情形用例 | `src/shared/workspace.ts`、`src/main/workspace/create-workspace-service.ts`、`src/main/runtime/plan-tools.ts`、`web/mock-api.ts`、`tests/`（含新服务层用例） |

## 先红后绿（原文）

**入线基线的实况（先说清，别误解成「既有的 24/27/29 红灯转绿」）**：入线时 master 上
**根本没有**验收 24/27/29 的测试（`git show master:tests/...` 对三条验收号命中数均为 0）。
任务书说的「入线时 24/27/28/29 为红灯」指 spec 把它们记作已知缺口；**测试层面的红灯
要在本批先写出来才有**。所以三条都是：写用例 → 跑出红 → 修 → 跑出绿。28 本批不碰、
也没有测试，仍为 spec 记载的已知红灯。

### 验收 24 —— 红

```
 FAIL  tests/main/runtime/contracts.test.ts > 验收 24：journal 恢复幂等——二次 recover() 返回空、末行 seq 不再增长、以 run.interrupted 结尾不再追加
AssertionError: expected [ 'run-hung' ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "run-hung",
+ ]

 ❯ tests/main/runtime/contracts.test.ts:457:37
    455|     // 第二次：返回空数组，且文件末行 seq 不再增长（关键断言——只断言「返回空」
    456|     // 会漏掉「仍然重复追加」的实现：那条实现会继续 append 一条 seq=3）。
    457|     expect(await journal.recover()).toEqual([]);

 Test Files  1 failed (1)
      Tests  1 failed | 17 skipped (18)
```

### 验收 24 —— 绿（修后）

```
 Test Files  1 passed (1)
      Tests  1 passed | 17 skipped (18)
```

修法只有一处判据：`last?.type === 'run.finished' || last?.type === 'run.interrupted'`。
`readRun`/`append`/撕尾容忍与「恢复不续跑」语义未动。判据只看文件末行，所以同一实例
二次调用与重启后再调用两种情形由同一实现覆盖（用例两种都锁了）。

### 验收 27 —— 红

```
 FAIL  tests/main/runtime/plan-idempotency.test.ts > 验收 27：同一 runId 的 commit_plan 执行体调两次同参 → 磁盘上该计划项只有一条任务
AssertionError: expected [ 't-9b24c66f', 't-1735280c' ] to deeply equal [ 't-2d5f2397', 't-0bd0d507' ]

- Expected
+ Received

  [
-   "t-2d5f2397",
-   "t-0bd0d507",
+   "t-9b24c66f",
+   "t-1735280c",
  ]

 ❯ tests/main/runtime/plan-idempotency.test.ts:88:49
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 1 passed (2)
```

### 验收 27 —— 绿（修后）

```
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

### 验收 29 —— 红（③⑤ 在无文案时天然为空断言，故只有 ①②④ 转绿）

```
   × 验收 29①：anthropic provider 时高级面板展开可见第一句数据去向文案
   × 验收 29②：openai-compatible provider 时可见第一句数据去向文案
   × 验收 29④：local-cli + nativeTools=true 时可见第二句数据去向文案
TestingLibraryElementError: Unable to find an element with the text: 使用该模型时，对话内容与所选项目的片段会发送到其服务方.
TestingLibraryElementError: Unable to find an element with the text: 该模式允许 CLI 自行读写本库与联网，不受片段边界约束.
      Tests  3 failed | 28 passed (31)
```

### 验收 29 —— 绿（修后）

```
 Test Files  1 passed (1)
      Tests  31 passed (31)
```

### 复核修正（sc-lead 裁定 A）：goalId 不许被归一化抹掉 —— 改前红

原先的归一化把 `goalId` 也抹了。只去掉那一处（即直接逐字比 vault），场景一如实
现形——Pi 的任务多一行 `goalId`，Legacy 没有：

```
 FAIL  tests/main/runtime/acceptance-parity.test.ts > 对拍·场景一（排计划·满日）：Legacy 与 Pi 的最终 vault 逐字段一致，且只排 1 件 ≤10 分钟
AssertionError: expected { …(3) } to deeply equal { …(3) }

@@ -27,10 +27,11 @@
      status: pending
      due: '2026-11-28'
      created: '<TS>'
      updated: '<TS>'
+     goalId: $1-<ID>

 ❯ expectPlanVaultParity tests/main/runtime/acceptance-parity.test.ts:377:20
    377|   expect(pi.vault).toEqual(legacy.vault);
 Test Files  1 failed (1)
      Tests  1 failed | 4 skipped (5)
```

### 复核修正 —— 改后绿

```
 Test Files  1 passed (1)
      Tests  4 passed | 1 skipped (5)
```

### 复核 2/4 阻断（`planId` 不含日期）—— 改前红

探针：同 runId、同标题「读一篇外刊」、同 `planItemId: '1'`，due 依次 28/29/30，
三天各调一次 `commit_plan` 执行体 → **磁盘上只有 1 条**。

```
 FAIL  tests/main/runtime/plan-idempotency.test.ts > 验收 27 阻断回归：同 run 两天同标题 → 两天各一条（不是合并成一条）
AssertionError: expected [ { id: 't-b8e053ca', …(13) } ] to have a length of 3 but got 1

- Expected
+ Received

- 3
+ 1

 ❯ tests/main/runtime/plan-idempotency.test.ts:140:28
    140|     expect(snapshot.tasks).toHaveLength(3);
 Test Files  1 failed (1)
      Tests  1 failed | 3 passed (4)
```

### 复核 2/4 阻断 —— 改后绿

修法：`planId = runtime:<runId>:<due>`（键带日期）。

```
 Test Files  1 passed (1)
      Tests  4 passed (4)
```

补的三条用例（本次漏网的原因就是缺第 1 条）：
1. 「同 run 两天同标题 → 两天各一条」（28/29/30 三天 → 3 条、3 个文件）；
2. 保留原「同 run 同日同参两次 → 只有一条」（去重目标不变）；
3. 反向「同 run 同日不同标题 → 两条都在」（标题参与同一性，多题目计划不被合并）。

### 复核追加三条（sc-lead）：第四情形、`created` 谎报、注释依据

**① 第四种情形用例：建 → 改期到另一天 → 同参重试 → 仍只有一条**
（`plan-idempotency.test.ts`「验收 27 第四情形」）。跨日期查找本来就是为改期后重试
设计的：任务改期后 `planId` 里仍刻着**原计划日期**，重试带原参数就仍命中。用例同时
断言改期不动 `planId`（`runtime:run-resched:2026-11-28` 保持不变）。
**它怎么才会红**：把 `planId` 拼成不含 `due`，或让 `updateWorkspaceTask` 在改期时按
新日期重写 `planId` —— 两条任取其一，此用例必红。对应的「不许动 planId」约定写在
`plan-tools.ts` 的注释里（用例 + 注释缺一不可：只有用例没有注释，后人不知道为什么
不能改；只有注释没有用例，改了也不会红）。

**② `created` 谎报已修（sc-lead 裁定：显式标志，由写盘那段设置）**

原实现 `created: created.length` 在重试时照样是 2——`createTask` 命中领域去重后
返回已有任务，照样被 push 进数组，于是模型会对用户说「已创建 2 个任务」而磁盘一条
没动。这是「失败不说成功」的镜像，不是小事。

- **做法**：`CreateTaskResult`（`src/shared/workspace.ts`）= `WorkspaceTask` +
  必填 `createdNew: boolean`；`WorkspaceService.createTask` 的返回类型改成它。
  **`createdNew` 只由写盘那段代码设置，调用方不推断**（不比较 id、不看时间戳、
  不猜返回形状）——推断在正确时会掩盖错误：哪天服务层改成「命中时也返回新 id」，
  调用方照样编译、测试照样绿，谎报会悄悄回来。
- **设置该标志的 file:line**：`src/main/workspace/create-workspace-service.ts`
  - 写盘段落 `await runExclusively(async (): Promise<boolean> => {` —— 三条 return
    路径各自 `return false` / `return false` / `return true`，外层
    `const createdNew = await runExclusively(...)` 直接接住结果
    （**②同日命中**、**③跨日命中** 两条是不同分支，各写各的；**①新建写入** 在
    `writeFileAtomic` 之后 `return true`）
  - 末尾 `return { ...toWorkspaceTask(saved, workspaceId), createdNew }`
  三条 return 路径**逐条显式表态**（②③ 原本合并成一个 `saved = here ?? … ?? record`
  的三元式，已拆成两个独立 return）。web mock（`web/mock-api.ts` 的 `createTask`）
  同步：命中 → `createdNew: false`，新建 → `true`。
- **处置从「加注释」升级为「类型层强制」**（sc-review 建议、sc-lead 认可）：原方案靠
  「变量给默认值 + 注释说明三条路径都要赋值」，而**没有任何测试能证明覆盖完整**。
  现改为**无哨兵默认值 + 写盘闭包声明返回 `Promise<boolean>`**——「每条 return 路径
  都必须表态」由类型系统执行：漏标一条会写成裸 `return;`，在 `Promise<boolean>`
  里就是 `TS2322`，编译期报错。
- **守门生效的实测证据**（不是口头声明）：把 ② 同日命中分支的 `return false;` 改成
  `return;` →
  `src/main/workspace/create-workspace-service.ts(547,13): error TS2322: Type 'undefined' is not assignable to type 'boolean'.`
  把 ③ 跨日命中分支同样改成 `return;` →
  `(552,13): error TS2322: Type 'undefined' is not assignable to type 'boolean'.`
  两处都还原后 `npm run typecheck` 退出 0。（`cp` 备份还原，未用 `git checkout --`。）
- **一个与 sc-review 提案不同的实现选择（必须说清）**：提案的
  `let createdNew: boolean | undefined; … createdNew: createdNew === true` **实测
  不生效**——`=== true` 恰好把 `undefined` 收敛成 `false`，抹掉了未赋值状态；删掉
  `:543` 后 `npm run typecheck` 仍退出 0（已实测）。同理「变量给默认值」也照样过。
  所以不能用「闭包外变量」形态；改用「闭包返回 `Promise<boolean>`」，未赋值分支
  本身就不合法。另：若保留 `=== true` 而只把变量类型改成 `boolean | undefined`，
  则**三条都赋值时也报错**（实测 TS2322），守卫会变成噪音。以上四组对照都跑过。
- **`commit_plan` 的返回**：`created` 只计新建，另报 `reused`（沿用条数）。
  重试场景断言 `created === 0 && reused === 2`；新建场景 `created === 2 && reused === 0`。
- **逐路径验证（两道防线）**：
  1. **运行时**：`tests/main/workspace-service.test.ts`「createTask 的 createdNew
     覆盖新建 / 同日命中 / 跨日命中三条路径」——③ 用 `startAt` 让任务归档在 11-28、
     再以 12-01 归档重提，必须回落到全 workspace 查找。实测该用例真能红：临时删掉
     ③ 那段跨日分支后，`expected true to be false` 立刻失败。
  2. **编译期（更早）**：删掉 ② 或 ③ 的 `return false;` 任一处，`tsc` 直接
     `TS2322` 拒绝编译（原文见上「守门生效的实测证据」）。
  两者都用 `cp` 备份还原，未用 `git checkout --`。

**③ 注释给依据**：`plan-tools.ts` 的注释已点名支撑它的用例（同日重试 / 逐日排计划 /
多题目不合并 / 改期后重试四条），并写明每条**怎么才会红**——尤其第四情形那句
「把 planId 拼成不含 `due`，或让 updateWorkspaceTask 改写 planId，该用例必红」。
理由：一条今天必过的用例，后人无法判断它是否还活着；写明红法等于给了检验它的方法。

## 幂等键设计结论（sc-lead 硬要求）

**选「明确分层」，不共用一套键。** 两层的职责与边界：

1. **网关 per-run 去重**（`tool-gateway.ts` 的 `dedupKey`）：管「**同 run 同参不重复
   执行**」。键是 `runId + 工具名 + 参数 + 项目范围`，只在调用已 `tool.committed` 后才
   入表（失败不入表 → 同参重试放行）。它拦的是「模型在一轮里把同一个调用发两遍」。
2. **领域查重**（`create-workspace-service.ts` 的 `planId + planItemId` 命中即返回已有
   任务）：管「**同 run 里那条写入已落盘、崩溃重试不该再建一条**」。键来自
   `planId = runtime:<runId>:<due>` + `planItemId = 任务序号`，判据还含标题。

**为什么分层而不是共用一套键**：两层面对的事件不同。网关那层的状态在内存里、run 结束
就 `purgeRun` 掉，**进程崩溃后它什么都不剩**——而 item 71 的 F2 正是「部分写入后重试
重复建任务」，那一步重试发生在进程重启后，网关层已没有可用的去重记忆。能跨崩溃存活的
只有落盘数据，所以第二道防线必须是领域层、且键能由落盘数据自己推出。反过来，让网关
承担跨运行/跨崩溃去重就要在网关引入第二份持久化，违背「去重是 per-run 语义」的现规范。

**两条前提更正（复核 2/4 判阻断后补，原说法作废）**：

- **`runId` 键不带日期是缺陷，不是边界**。那句查重是全 workspace **跨日期**查找
  （服务注释自证「The duplicate may live on another date」），键只有 runId 时，
  同一次运行里逐日提交同样题目——即「帮我排这周」的正常路径——第 2、3 天会命中
  第 1 天那条直接 return：**任务丢失，而 `commit_plan` 照报 `created: N`**。
  已改为 `runtime:<runId>:<due>`，日期进入键；`planId` 取的是本次提交的 `due`
  （即 `plan.date`）。同 run 同日的重试照样命中（去重目标不变）。
- **「跨运行不幂等、触发点未出现」已过期**：spec「commit_plan 幂等键」挂的
  触发点③（renderer 运行重试/重放入口）**已经在代码里**——`Workspace.tsx` 的
  `retryTurnRef`（`:981-990`）与「重试发送」按钮（`:1734-1747`）。**本批范围不变**
  （仍只做 per-run），但这条事实要据实交给 sc-spec 折回，别再说「触发点未出现」。

**已知边界的更正后表述**：键用 runId + 日期，不是内容派生，所以
(a) **跨运行不幂等**：同内容两个 run 各建各的（用例负例已锁这行为，见下）——
且**重试入口已在代码里**（见上），因此这是需要尽快排期的欠账，不是理论边界；
(b) 同 run 同日**改标题**再提交 → **建第二条**（标题参与同一性，实测如此；旧注释
写反，已按实测改正）；(c) 同 run **改日期同标题** = 另一天的另一件事，各建各的
（键带日期后的正确行为）。

## 与 spec 的偏差 / 需要 sc-spec 折回的点

1. **`ButlerToolContext` 新增可选 `runId`**（`src/main/butler/tools.ts`），由网关在
   执行前显式注入（`{ ...options.butler, runId }`，以会话 runId 为准，工具不能自己
   声称属于另一次运行）。Legacy 路径无运行身份 ⇒ 不传键、行为不变。这比 spec 原写的
   「约 5 行」多了一处类型面，但与 spec 白名单一致（`src/main/runtime/` 侧为主，
   `butler/tools.ts` 属 item 61 已裁定的存量触面）。
2. **对拍测试的 vault 归一化只抹内部幂等身份 `planId` / `planItemId`**：验收 27 让
   Pi 的 `commit_plan` 创建的任务带这两个键，Legacy 的 `plan_workspace` 无运行身份、
   不带。**`goalId` 不抹**——它是用户可见的（`ProjectSections.tsx:799` 渲染「目标：…」
   小标签）。sc-lead 裁定原文已写进归一化函数上方注释：「此处只允许抹内部幂等身份，
   任何用户可见字段都不许抹——抹掉等于给对拍开永久盲区。」
   场景一的 vault 对拍因此改为：先由 `expectPlanVaultParity` **硬断言**这处差异确如
   预期（Pi 任务的 `goalId` 等于 `workspace.goalId`、Legacy 的任务没有 `goalId`，
   在 `getWorkspaceSnapshot` 读数上断言、不经过归一化），再只摘掉任务文件里的
   `goalId` 那一行逐字比其余全部内容。另有独立用例
   「对拍·场景一：目标句柄……Pi 有、Legacy 没有」把这两条断言单独钉死。
   **这条要 sc-spec 在「对拍口径」里记一笔。**

   **复核 4/4 补：`withoutTaskGoalId` 的规则有两半，两半各有一条能红的变异。**
   该函数的规则是「只摘 `goalId` 这一个键」+「只摘 `tasks/` 下的文件」；原先 5 条
   对拍用例对**两半都不敏感**——放宽正则或去掉路径守卫，它们全绿。现补单元用例
   「守门：withoutTaskGoalId 只摘 tasks/ 下的 goalId 行」，两处变异实测均红：
   - **变异 A**（正则放宽成 `(?:goalId|cue)`，连带摘掉 `cue` 行）：
     ```
     AssertionError: expected '…' to contain 'cue: 晚饭后'
      ❯ tests/main/runtime/acceptance-parity.test.ts:406:57
     Test Files  1 failed (1)
          Tests  1 failed | 5 skipped (6)
     ```
   - **变异 B**（删掉路径守卫，改成所有文件都摘）：
     ```
     AssertionError: expected '…' to be '…' // workspace.md 的 goalId 被摘
      ❯ tests/main/runtime/acceptance-parity.test.ts:409:50
         409|   expect(out['workspaces/english/workspace.md']).toBe(workspaceText);
     Test Files  1 failed (1)
          Tests  1 failed | 5 skipped (6)
     ```
   两处都用 `cp` 备份还原，还原后 5 passed | 1 skipped。**只杀一个方向的 mutant
   等于只锁半个规则**，所以两半各留一条红。
   同时按复核意见：两处 `expect(legacy.goalIds).toEqual([undefined])` 加了第二参数
   说明（「若产品裁定 Legacy 也补 goalId（B 方案），改这两条断言；这是设计变更，
   不是 bug」），并在 `expectPlanVaultParity` 里**删掉恒真断言**
   `expect(pi.goalIds).toHaveLength(legacy.goalIds.length)`——两边长度必然相等
   （同一条 `snapshot.tasks.map`），它想表达的「任务条数一样」已由
   `expect(pi.tasks).toEqual(legacy.tasks)` 覆盖，留着只会虚高断言数。
3. **`createTask` 的返回类型从 `WorkspaceTask` 扩为 `CreateTaskResult`**（+必填
   `createdNew`），这是契约面改动：`src/shared/workspace.ts` 的接口、真实服务与
   web mock 都同步了，四个测试里的假实现补齐返回值。**这条要 sc-spec 在契约节记
   一笔**——它不为持久化，只为「谁有权说这条是不是新建」归位到写盘那一层。
4. **spec 的红灯标记本批未改**（按任务书硬要求 1）：24/27/29 由红转绿、28 仍红，
   留给 sc-spec 下一笔折回统一改。

## 已知边界：Legacy 的计划任务缺目标标签（goalId）——不是本批引入

`create-workspace-service.ts` 的 `createTask` 在 `planId` + `planItemId` 齐备时会自动
补 `goalId`（任务继承项目目标）。**Legacy 的 `plan_workspace` 从不传 `planId`，所以
它建的计划任务没有 `goalId`**，界面上也就不显示「目标：…」标签（`ProjectSections.tsx`
的渲染条件要求 `task.goalId === workspace.goalId`）。

- **这是 1.3.0 起就有的行为，不是 item 74 引入的**：本批只是让 Pi 侧的 `commit_plan`
  带上了 `planId`/`planItemId`，于是 Pi 的任务开始带 `goalId`——差异因此变得可观测，
  但 Legacy 侧一直如此。
- 与 spec「已定 8 / 决策 1」的「Legacy（不圈定）与 Pi（圈定）数据面不同，有意设计、
  按各自口径断言」是同一口径：贴近用户的那一处差异现在有断言锁着，不再靠注释。
- 是否给 Legacy 补 `goalId` 属于**产品/一致性决策**（改动会触两点：`plan_workspace`
  得接受运行身份，或另造一条补句柄的路径），**本批不做**，留待需要时单独裁定。

## 五门禁（提交后实跑，逐字）

> 复核 4/4 这一轮跑在**当前工作区**（并发会话已清走，`node_modules` 先核过：
> `typescript@7.0.2`、`.bin/{tsc,vitest,electron-vite,playwright}` 都在；按纪律用
> `npm run` / `./node_modules/.bin/<tool>`，不直接 `npx <tool>`）。上一轮隔离
> worktree 的原因与数字见 git 历史里的报告版本。

| 门禁 | 结果 |
|---|---|
| `npm run typecheck` | 退出 0（node + web 两段 tsc 无输出） |
| `npm run typecheck:e2e` | 退出 0 |
| `./node_modules/.bin/vitest run --maxWorkers=4` | `Test Files  227 passed | 1 skipped (228)` / `Tests  2507 passed | 4 skipped (2511)` |
| `npm run build` | 退出 0（`✓ built in 241ms`） |
| `npm run test:e2e` | `35 passed (1.0m)` |

**一次并发负载下的既有 flake（不是本批引入，记录在此免得下次误判）**：
`--maxWorkers=4` 首次全量跑时 `tests/main/runtime/contracts.test.ts > start 校验…`
报 `Error: ENOTEMPTY: directory not empty, rmdir '…asaki-runtime-contracts-BHvNmQ'`
——Windows 上测试收尾的 `rm(dir, {recursive:true})` 与该 run 被取消后仍在补写
journal 的 `appendFile` 发生竞态。单跑该文件 3/3 全绿、全量重跑亦绿；该文件本批
未改动。属既有 flake，与 item 74 无关。

## 仍为红灯

- **验收 28（ContextBuilder 数据边界）仍为红灯，归下一批。** 本批未写该测试、未建
  `context-builder.ts`；spec 记载的缺口原样保留。
- 其余门禁全绿（含此前已知的 24/27/29 对应项——本批新增的测试已转绿，无其它红）。
