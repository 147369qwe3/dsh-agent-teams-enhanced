# 已知债务：`briefs-runtime-truth` 账本上的 14 条交付阻断

记录日期：2026-12-16。对应版本：`0.1.30-enhanced.26`。

本文件另含同日第二份记录：`runtime-fingerprint` 账本 4 条 finding 的处置，见文末「附记」。

## 结论

`briefs-runtime-truth` 团队已归档（`.agent-teams/archive/briefs-runtime-truth/`），其交付审计仍报 14 条阻断，且这些阻断**在当前工具集下无法闭合**：闭合每一条都要求在该团队账本内新增 review 或 repair 任务，而归档团队不再接受任何 `agent_teams_*` 操作。本文件把这 14 条如实登记为已知债务，不作为任何现行门禁的一部分。

## 取证方式

阻断清单由 `canDeclareDelivery` 对归档账本重新计算得出，未使用历史摘要：

```js
const team = JSON.parse(fs.readFileSync('.agent-teams/archive/briefs-runtime-truth/team.json', 'utf8'))
const { auditTeamWorkspace } = await import(pathToFileURL('lib/workspace-audit.js').href)
const { canDeclareDelivery } = await import(pathToFileURL('lib/qg-delivery.js').href)
canDeclareDelivery(team, auditTeamWorkspace(team.workspacePath ?? root, team))
```

`team.json` 没有记录 `workspacePath`，因此审计落在插件仓库本身；这与当轮运行时的相对路径一致。结果为 `ok: false`、`blockers.length === 14`。

## 清单

### A. 未闭合的 finding（3 条）

| finding | 来源 | 级别 | 根写任务 |
|---|---|---|---|
| `T3-R1@0086323f…475575` | t3 attempt 1 | medium | t1 |
| `T5-R2-1@d893ebef…f3ceb` | t5 attempt 4 | medium | t4 |
| `T12-1@70297566…49d0c` | t12 attempt 9 | high | t10（经 t13） |

三条的 `requiredFix` 在当前源码里均已成立：`src/persona-briefs.ts:101` 与 `scripts/build-persona-briefs.mjs:230` 都使用 `Object.hasOwn`；`src/scheduler-selection.ts:25` 与 `:58` 是派发与 persona 共用的选择器，`src/scheduler.ts:467-468` 是派发侧的调用点。但 finding 的关闭只认后续评审里精确指向它的 `resolves`，不认源码现状。

### B. 无后继修复（1 条）

- `t2 failed without a follow-up repair`

t2 是失败的验证任务，其后从未登记修复任务，因此这条阻断在账本里没有可用于解除的边。

### C. 当前字节无通过评审（5 条）

覆盖缺口分别落在 t1、t4、t6、t10、t13。判定原文记录的字节漂移示例：

- `scripts/build-persona-briefs.mjs` sha256 `58199d30 → b87541dd`
- `scripts/persona-briefs.test.mjs` sha256 `8f85d957 → 456383b1`
- `src/members.ts` sha256 `adfbbbbd → cf1b9b29`
- `lib/members.js` sha256 `12f24ba9 → 05c37214`

### D. verdict 覆盖的版本已不存在（5 条）

| 任务 | 类型 | 失配原因 |
|---|---|---|
| t7 | review | persona 构建链与 `src/members.ts` 字节被后续修复改写 |
| t9 | verification | 同上 |
| t11 | verification | 评审后 `lib/scheduler-selection.js`、`lib/stall-report.js` 才出现在其评审范围内的 `lib/` |
| t14 | review | `src/members.ts` / `lib/members.js` 在 verdict 之后被改写 |
| t15 | review | 同上 |

`canDeclareDelivery` 对这五条的处置是「重新评审当前字节」，并明确要求不得把本次审计当成答案。

## 为什么不能闭合

1. 归档即目录搬迁：`src/state.ts:1919 archiveTeamDir()` 把团队目录移入 `<stateRoot>/archive/<teamId>/` 并写 `summary.md`，由 `src/tool-delete.ts:78` 触发。源码里没有任何反向入口（`unarchive`、`restoreTeam`、`reviveTeam` 均无命中）。
2. 团队操作全部以 `readTeam(stateRoot, teamId)` 为前提，归档后该路径不存在，任何加任务、改合同、复审的调用都无法落到这个账本上。
3. 唯一的物理办法是把归档目录搬回 `.agent-teams/` 再继续，这属于直接改写协调状态，为协调协议所禁止；即便搬回，成员子会话已离线，仍需重启宿主并重新派遣。

## 对当前版本的影响

不影响。该账本不参与任何运行时门禁：`agent_teams_status` 不列出归档团队，`docs/archive-audit-freeze-2026-12-09.md` 已确立「归档摘要不评估交付」的边界。14 条阻断只在显式审计归档目录时出现，属于历史结论。

## 若要重新取得结论

只能在新账本上对**当前字节**重新评审，覆盖 persona 构建链、成员投递、scheduler 与 persona 的选择器三块；新账本产生的是新结论，与上表 14 条不存在替代关系，上表仍按历史事实保留。

---

# 附记：`runtime-fingerprint` 账本 4 条 finding 的处置

记录日期：2026-12-16（同日补记）。对应版本：`0.1.30-enhanced.27`。团队已归档于 `.agent-teams/archive/runtime-fingerprint/`。

## 取证方式

处置依据是该账本自己的 `finding-dispositions.jsonl`（8 行事件），不是事后回忆：每个 finding 的原文、`requiredFix`、以及是否有 `resolves` 边都在文件里可查。归档团队不再接受 `agent_teams_*` 操作，因此缺 `resolves` 边的条目只能登记，不能补记。

## 三条处置

### F1（blocker，t2 attempt 1）：跑链窗口内 stamp 被外部写成 `.26`

现象：`lib/git-artifact-stamp.json` 的 `version` 被改成 `0.1.30-enhanced.26`，其余字段（`source`/`output`/`builtAt`）与跑前一致，`verify:git-artifact` 因此 exit 1。

处置：不改代码。守卫本身工作正常（版本不符即红）。已由 t9 attempt 2 记 `resolved`，`resolves` 指向 `t2` attempt 1。教训固化进流程：**演示 mismatch 只能在临时树做，不碰真实 stamp**。

### F2（medium，t2 attempt 1）：mtime 与 `builtAt` 的对应关系被 build 复位破坏

现象：为复位被撞坏的 stamp 跑过一次 build，`lib/*.js` 的 mtime 被刷新，随后 stamp 被手写回原字节；五个文件字节 hash 5/5 等于跑前快照，但 mtime 不再能与 `builtAt` 对上。

处置：不改代码；同源证据的口径从 mtime 改为摘要比对（`stamp.source`/`stamp.output` 等于 `verifyGitArtifacts()` 的计算值）。已由 t9 attempt 2 记 `resolved`。

### `readme-utf8-corruption`（high，t9）：`.27` 抬升把两份 README 写坏

现象：`README_ZH.md` 186 个 U+FFFD、73 行受影响、行数 234→172；`README.md` 13 个 U+FFFD、10 行受影响。两份均非合法 UTF-8，`readme-version` 只比对版本串所以没红。

处置：`53f187a` 用 `git checkout HEAD --` 恢复后用 node `fs` 以 utf8 只替换版本串与徽章，最小 diff（各 1/1 行）；t10 终审 pass 并实测 UTF-8 合法、U+FFFD = 0、`README_ZH.md` 回到 234 行。本轮追加了守卫：`scripts/readme-version.mjs` 的 `decodeUtf8Strict()` 用 `TextDecoder('utf-8',{fatal:true})` 解码并断言无 U+FFFD，CLI 读取处已改用它，`scripts/readme-version.test.mjs` 加了坏字节用例，`readme-version` 12/12。

账本状态：该 finding 只有 `observed`，**没有 `resolves` 边**；归档后无法补，故按已知债务登记于此。

### 已关闭的一条，一并记明

`build-version-guard-not-enforced`（blocker，t3 attempt 1）判为**误报**：当前 `scripts/git-artifacts.mjs:54-59` 显式比较 `saved.version` 与 `package.json.version`，`%TEMP%` 副本改坏 stamp 版本后 `node scripts/git-artifacts.mjs` 退出 1。旧结论只跑了 `verify:git-artifact`、未跑整链。已由 t8 attempt 1 记 `resolved`。

## 为什么不开新一轮评审（已拍板：不重开）

机制在插件源码里写死，不是策略选择：

- `findingRecords(team, …)` 只遍历 `team.tasks`（`src/qg-findings.ts:127`）；`src/qg-findings.ts:163-172` 要求**同团内**存在 `completed && kind=review && verdict=pass`、且声明精确 `taskId/attempt/findingId/revision` 并通过 `resolutionTargetsWrite()` 的任务，才算闭合。**跨团不认。**
- 该团队已由 `agent_teams_delete` 归档到 `.agent-teams/archive/runtime-fingerprint/`；它的 `escalated` 是自身账本状态，任何新动作都改不了它。
- 因此「给 `readme-utf8-corruption` 补一条 `resolves` 边」在机制上不可能，「让旧账本转绿」这个用途不存在。

4 条 finding 的实际状态：`F1`、`F2`、`build-version-guard-not-enforced` 三条均已有 `resolves` 边（t9 attempt 2 闭合）；仅 `readme-utf8-corruption` 无边 —— 它由 t9 自己报出，同团内自评无法闭合自己。

**结论（2026-12-16 23:43，使用者选定方案 A）**：不重开评审轮，本条按已知债务登记，不再追溯。

同时划清证据边界：重开一轮唯一还能拿到的价值是「独立方对当前字节的只读复核」，这个证据本文件**不声称具备**。守卫红灯的实测（`%TEMP%` 副本在 `README.md` 末尾追加 `EF BF BD` → 真实 CLI 打印 `README encoding check failed: README.md contains 1 U+FFFD replacement character(s)` 并 exit 1）是主控自证，未经第三方复核；真实树 `node scripts/readme-version.mjs` exit 0、打印 `README version references match 0.1.30-enhanced.27`。

---

# 追加 2026-12-17：失败实现任务留下的评审任务会把整张计划锁死

团队：`doctor-build-commit`（已归档到 `.agent-teams/archive/`）。触发场景：一个 `kind=implementation` 任务（t7）在成员模型侧遇到 provider 403 `insufficient balance` 而失败，插件按规则自动为它配了一条评审任务（t8，`reviewedTaskId=t7`）。

## 现象

1. **失败的实现任务不可重派**：`agent_teams_reassign_task` 返回 `failed task t7 is immutable and cannot be reassigned; open a new round instead`。正确路径是新建一轮并带 `supersedes`（本轮建了 t9 实现 + t10 评审，两者都正常完成）。
2. **t8 变成不可执行的孤儿**：它的 `reviewedTaskId` 锁在失败的 t7 上，`reviewedTaskId` 没有编辑入口，因此 t8 永远无法开始，`canDeclareDelivery` 报 `t8: review must not depend on failed task "t7"`。
3. **更严重：此后任何 `edit_plan` 都被整体拒绝**。即使编辑内容与 t8 无关（例如只把 t4 的依赖从 `t2,t6,t8` 改成 `t6,t10,t11`），返回的仍是 `t8: review must not depend on failed task "t7"`；尝试给 t8 补依赖（`t7,t9`、单 `t9`）分别得到 `review must not depend on failed task` 与 `review must depend on reviewed task t7 (directly or transitively)`。两条约束互斥，**t8 没有任何合法状态可达到**。
4. 运行中的团队又禁止删除任务（`a running team only permits update_task edits to pending, never-started tasks`），所以唯一出路是归档整团重开。

## 与已记录死锁的关系

`fix-2026-12-07-gate-deadlocks.md` 处理的是评审链/依赖图的另两类死锁；本条是新的一种：**失败态实现 + 自动配对评审**。共同点是账本进入「所有合法转移都被拒绝」的状态。

## 影响

只影响账本，不影响插件运行时代码：本轮的实际交付（`buildCommit` 与 sidecar）不依赖 t8，`pnpm verify` 953 用例全绿，结论由 t6/t10 两条通过的评审支撑。代价是这张计划无法再编辑，t2/t4 也只能连同整团一起放弃。

## 若要修（未做）

候选修法：`edit_plan` 的校验应当按被编辑的任务局部校验，而不是把整张图当作待提交的新契约；另外允许「评审对象已失败」时把评审任务自动转成 `superseded`/`cancelled`，而不是让它永久 pending。

---

# 追加 2026-12-18：孤悬评审/核验自动收敛已补上；上文两处措辞按现状更正

范围：`verdict-gate-fixes` 团队 t1（实现、回归测试、`package.json`、本文件）。上文原文保留不动，这里只追加。

## 改了什么

1. **孤悬的 pending 评审/核验自动取消**：`agent_teams_update_task` 的终态更新在自动跟进图（`applyQualityFollowUp`）落定之后、写盘之前扫描整队，把「`pending`、`attempt 0`、非 `reassigning`、判定/核验链已被终态事实判死（依赖 failed/cancelled 任务且链上无进行中或已完成的修复/复审、作者谱系不完整等）」的 `review`/`verification` 置为 `cancelled`，同时写入结构化 `autoCancelReason`（`code`/`reason`/`blockedBy`/`at`）与说明性 `output`，给队长发一条邮箱通知，并在队长会话追加 `agent-teams/task-updated` 事件（每取消一条一条）。运行中、已尝试、正在 reassign、上游仍活、已被修复/复审覆盖的任务不动；**不自动改写下游依赖**，下游由队长随后用 `edit_plan` 改。
2. **验证任务的 write-style `outOfScope` 不再否决继承的判定路径**：`startVerdictBinding` 的纳入范围只算判定对象（继承的被判定写入链）；任务自身 `inScope` 与 `outOfScope` 冲突照旧拒绝（`scripts/quality-gates-verdict-scope.test.mjs:292` 仍通过）。

## 对上文两处措辞的更正（原文保留）

- 第 1 条引用的 reassign 报错是当时那轮运行的转述。现在代码里的措辞是 `failed task t7 is already finished and its record is immutable; reassign cannot retry it. Open a new repair/review round for the work instead.`（并提示孤悬 pending 评审会在下一次终态更新时自动取消）。结论「失败任务不可重派、应开新一轮」不变。
- 第 4 条「唯一出路是归档整团重开」当时说重了：除归档外，实际还存在一条 `update_task` 逃生——队长可直接把那条永远开不了工的 `pending`、`attempt 0` 评审/核验用 `update_task` 置为 `cancelled`，随后 `edit_plan` 就能改下游依赖。所以「唯一出路」应更正为「当时可手动 `update_task` 取消孤悬任务，或归档整团重开」。本次在此基础上补了自动收敛：失败/拒绝终态落盘的同一事务里就会取消这些永远开不了工的评审/核验，无需队长手动操作。新回归测试用一个「旧代码失败后留下的账本状态」夹具复现了锁死：`edit_plan` 被 `review must not depend on failed task "A"` 拒绝；同一夹具在新代码上先经 `update_task` 终态失败自动取消孤悬任务，随后两次 `update_task` 下游依赖成功。

## 证据与边界

- 新增回归测试 `scripts/quality-gates-orphan-convergence.test.mjs`（7 用例），已挂进 `verify:quality-gates`；`pnpm build` 与 `pnpm verify:quality-gates` 通过（详情见本轮任务报告）。
- 只自动取消「`pending` + `attempt 0` + 非 `reassigning`」的 `review`/`verification`。本版扫描落点在 `update_task` 的终态更新；成员运行错误回调等不经 `update_task` 的失败路径留待后续，若需要覆盖全部路径应再补一轮。
