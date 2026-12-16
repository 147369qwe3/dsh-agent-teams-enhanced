# 已知债务：`briefs-runtime-truth` 账本上的 14 条交付阻断

记录日期：2026-12-16。对应版本：`0.1.30-enhanced.26`。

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