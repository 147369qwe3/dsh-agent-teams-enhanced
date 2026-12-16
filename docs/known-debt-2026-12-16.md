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
