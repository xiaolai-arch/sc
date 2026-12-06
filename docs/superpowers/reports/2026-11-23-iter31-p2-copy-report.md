# iter31 P2 文案统一（G5 + G7）报告

- 分支：`xiaolai/iter31-p2-copy`　HEAD：`17c1a19e2516af68f9207d9dcdf5496c06cd07be`（基于 master `e0533ba`，未推送 origin）
- 改动：4 个文件，+130/−3（`src/main/backup.ts`、`src/renderer/settings/SettingsPage.tsx`、`tests/main/backup.test.ts`、`tests/renderer/settings-backup.test.tsx`）

## 五道门禁（实跑）

| 门禁 | 结果 |
| --- | --- |
| 1. `npm run typecheck` | exit 0 |
| 2. `npm run typecheck:e2e` | exit 0 |
| 3. `npx vitest run --maxWorkers=4` | exit 0；201 个测试文件全过，2033 passed + 2 skipped |
| 4. `npm run build` | exit 0 |
| 5. `npm run test:e2e` | exit 0；24 个 e2e 全过（41.9s） |

## merge-tree

`git merge-tree --write-tree master xiaolai/iter31-p2-copy` → exit 0，干净合并 tree `30ed8b6f94de86f05008176bef676a39214f3be2`，无冲突。

## G5 逐条对照（逐字符核对方式：脚本从 spec 表格单元提取 backtick 原句，与源码做 byte 级比对，全部 PASS）

### 1. 设置页备份卡说明（SettingsPage.tsx:1462）— 已改

- **spec 原文**（spec :178）：`备份包含项目、记录、对话、设置和用量的副本。恢复会覆盖项目、记录和对话；当前设置与 API Key 保持不变。`
- **改前**：`备份包含项目、记录、对话、设置和用量，不包含 API Key。恢复会覆盖项目、记录和对话；当前设置与 API Key 保持不变。`
- **改后**：`备份包含项目、记录、对话、设置和用量的副本。恢复会覆盖项目、记录和对话；当前设置与 API Key 保持不变。`
- 差异仅第一句「设置和用量，不包含 API Key。」→「设置和用量的副本。」；第二句改前已一致。
- 逐字符核对：spec 原句 occurrences=1，旧句 occurrences=0。✓

### 2. README.txt 恢复提示（src/main/backup.ts；spec 指向 backup.ts:152-153）— 无需改

- **spec 原文**（spec :179）：`也可以手动将 vault/ 放回原 vault 路径；state.json 和 usage.json 可放回应用数据目录。`（处方注明「保留原文」）
- **改前 = 改后**：现状已与 spec 原句逐字符一致，未改动。occurrences=1。✓
- 该节另一行 `恢复提示：在「设置 → 数据与备份 → 从备份恢复…」选择本文件夹，可恢复 vault、对话和用量；当前设置与 API Key 保持不变。` 同按「保留原文」原样保留，逐字符核对未变。
- 说明：任务简报写「README.md 约 :153」；仓库根 README.md 的 :153 是 `npm run build`，全文无任何备份/恢复文案。spec G5 第二行指向的是**备份包内生成的 README.txt**（backup.ts），本条按 spec 处理后者；README.md 未动（也无相应测试）。

### 3. 恢复确认框（SettingsPage.tsx:667）— 无需改

- **spec 处方**（spec :180）：保留现有句子，补一句 `新机器上没有设置时，备份里的设置会一起还原。`（P3 落地后）
- **改前 = 改后**：P3 已把补句加在「…当前设置和 API Key 保持不变。」之后、「继续？」之前；脚本核对补句与 spec 原句逐字符一致且位置正确。未改动（现有 renderer 测试已锁定整句）。

### 4. 「换机」三行（SettingsPage.tsx，P3 交付）— 未动（评审阻断 3）

- 第三行保持 P3 版原句逐字符不变：`恢复会带回项目、记录、对话和用量；新机器上没有设置时，备份里的设置会一起还原，API Key 需要重新填写（它从未进入备份）。`（spec :155，occurrences=1）✓

## G7：README.txt 计数行

- **spec 处方**（spec :182 / 验收 15）：`本次备份包含 <N> 个文件，约 <X> MB。`，N/X 与本次实际复制一致。
- **改前**：README.txt 无此行。
- **改后**：「包含项」清单之后、「不包含」之前新增该行；N/X 从**刚复制完成的备份目录实测**（README.txt 自己不计数——它在统计之后才写入）；MB 按 1 MB=1024×1024、保留一位小数、整数不带小数。
- **我数出来的真实数量**（测试锁死）：
  - 标准 fixture：4 个文件（workspace.md、c1.json、state.json、usage.json）共 41 字节 → `本次备份包含 4 个文件，约 0 MB。`
  - 加 1.5 MiB 大文件：5 个文件共 1,572,905 字节 → `本次备份包含 5 个文件，约 1.5 MB。`
  - 全部源缺失：0 个文件 → `本次备份包含 0 个文件，约 0 MB。`
- 现有断言（backup.test.ts 的 toContain，spec :81-89 指认）全部保持通过。

## 验收 16：导出成功提示第二行

- **改前**：只有第一行 `已导出到 <path>`。
- **改后**：第一行不变；第二行按 `BackupResult.copied` 实际布尔生成 `包含：项目、记录、对话、设置、用量`（vault 同时承载项目与记录 → 两个名词），缺项自动省略（如只有 vault+state → `包含：项目、记录、设置`），全部缺失则无第二行。以独立 <p> 渲染为真正的第二行。

## 四入口一致性（验收 18）

- API Key 从未进备份：换机三行「它从未进入备份」+ README.txt「不包含：API Key、secrets/ 或任何凭据。」；其余入口无相反说法。
- 新机器无设置时还原设置：换机三行与确认框同一句「新机器上没有设置时，备份里的设置会一起还原」；设置卡说明与 README.txt 按 spec 处方保持沉默——无第二种说法。
- 旧机器有设置时不覆盖：设置卡说明、README.txt、确认框均为「当前设置（与）API Key 保持不变」同一口径。
- 停止条件检查：五条文案均与实现能力相符，未发现「文案承诺代码没做的事」，无需停止上报。

## 测试

- renderer（settings-backup.test.tsx）：新卡片说明逐字断言（更新既有用例）；成功提示第二行全量断言；新增「缺项自动省略」用例。换机三行、确认框由既有 P3 用例锁定，仍通过。
- main（backup.test.ts）：计数行三态断言（4/0 MB、5/1.5 MB、0/0 MB）；既有 README toContain 断言保持。
- 仓库根 README.md：无备份文案、无相关测试，不涉及。

## 偏离及说明

1. 简报写「验收 12–18」，但 spec 里 12–14 属 P1（简报同时要求 P1 不做，且无 P1 机制时 12–14 无法成立）→ 按 spec 的 P2 分组实现验收 15–18。
2. 简报第 2 条「README.md 约 :153」与仓库不符（该行是 `npm run build`）→ 按 spec 处理备份包内 README.txt，README.md 未动。
3. 验收 16 第二行 spec 只给生成规则未给措辞 → 采用与备份卡名词同源的「包含：项目、记录、对话、设置、用量」。
4. 其余：无偏离；G5 三处与 G7 均按 spec 原句/处方执行。未触碰 P0 状态行/年龄行、P3 采纳逻辑与 `restored.state`、P1/P4。
