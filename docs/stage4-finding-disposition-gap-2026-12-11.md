# 阶段四三条 finding 的处置缺口（2026-12-11 只读核对 + 记录）

本文只做一件事：把「修复已发生、账本仍未关闭」这三条 finding 的现状写清楚，并说明正式关闭需要什么。
**本文不写入任何 resolved 事件，也不改历史账本**——理由见第 3 节。

## 1. 三条 finding 的当前状态

| finding | 严重度 | 被指位置 | 账本记录 | 后续链条 |
| --- | --- | --- | --- | --- |
| `T8-HARNESS-EXEC-CONDITIONS-001` | high | `docs/stage-4-plan-2026-12-10.md:70` | `.agent-teams/archive/stage4-finalization/finding-dispositions.jsonl:1`（`action=observed`，task `t8`） | `t9` 修复、`t11` 二次修复、`t12` 独立复验 3/3 通过 |
| `T10-HARNESS-IDENTITY-MATCH-001` | medium | `docs/stage-4-plan-2026-12-10.md:71` | 同文件 `:2`（`action=observed`，task `t10`） | `t11` 修复、`t12` 独立复验 3/3 通过 |
| `M3-T8-COVERAGE-ANOMALY-001` | medium | `docs/stage-4-regression-evidence.md:7,20-29` | `.agent-teams/archive/stage-4-private-engineering/finding-dispositions.jsonl:13`（`seq=5`、`ledgerSeq=13`、`action=observed`，task `t9`） | `stage4-t8-formal-close` 的 `t2` 改文档、`t4` review pass、`t5` integration 均完成，但该链**明确只关闭自身范围** |

三条的 `revision`（正式关闭时必须逐字引用）：

- `T8-HARNESS-EXEC-CONDITIONS-001`：`f1929cf2e0b089a459571535a977a41e99886d0cf0a78c24e4da1ff96ce2015b`
- `T10-HARNESS-IDENTITY-MATCH-001`：`e18e008087b9221369823961bf85cf1706583176b29ee87af0d29192c48e3d49`
- `M3-T8-COVERAGE-ANOMALY-001`：`51fc5e22c01d58fd92c43b2b2f228d5fd160794e48f4c668f3d3ebd0043d0ad5`

## 2. 为什么修复了却仍是 `observed`

账本只在 review 用 `findings[].resolves`（`{taskId, attempt, findingId, revision}`）明确关闭某条 revision 时写入 `resolved`。
上表中三处的后续任务把**任务**跑完了，但没有把 `resolves` 绑回原 finding 的精确 revision，于是账本只停在最早的 `observed` 事件上。

这不是机制问题：**同一个账本里 `M1-COV-DENOM-001` 与 M2 的三项 finding 都有 `resolved` 记录**（`stage-4-private-engineering/finding-dispositions.jsonl` 第 2–12 行）。所以三条属于**漏绑**，而不是“这套账本关不掉”。

## 3. 为什么不直接补 `resolved`

`docs/stage-1-requirements.md:71`：旧 finding 只有在后续有效且 binding 正确的 review 用明确事件引用其精确 revision、并留下验证证据后，才可从 unresolved 集合移除；漏报、改内容、复用 ID 都不构成解决。
`docs/stage-1-requirements.md:125`：旧记录原样读取，未处置一律视为未处置并阻断；**不得伪造 actor、时间、attempt、finding revision 或批准事件**。

按这两条，手工往归档账本里追加 `resolved` 属于伪造批准事件，因此本文只记录缺口。账本可读、可审计，但**状态仍是未关闭**。

## 4. 正式关闭的两条合法路径

- **路径 A（需要新团队）**：新建 review 任务，`reviewedTaskId` 指向对应实现任务，`findings[].resolves` 引用第 1 节列出的 `findingId` + `revision` + 原 attempt，附复验命令与结果；评审人不得是实现者或写入者。三条各需一次，或合并为一次覆盖三条 revision 的 review。
- **路径 B（人工例外）**：由人明确认定“修复与复验证据已足够，账本保持 `observed` 是可接受的历史状态”，并记在本文件。它**不改变账本**，只是让后续读者知道这是决定过的例外，不是遗忘。

两条之外没有第三种合法写法。

## 5. 同批查到的生成器缺陷（已修）

`.agent-teams/archive` 下 16 份 summary 里有 **12 份声称存在 `finding-dispositions.jsonl`（“canonical finding ledger … authoritative”），而该文件并不存在**。
根因：`lib/archive-summary.js:171`（源 `src/archive-summary.ts:201`）无条件输出这一行，而“Finding disposition history”段落本身是有条件的（`:245`）。

已做：
- 生成器改为仅在 `team.findingLedgerHead !== undefined` 时输出该行（该字段恰好在账本有提交事件时才有值），重建 `lib/`。
- 新增回归测试 `scripts/archive-summary.test.mjs`：无账本的团队不得声称有账本。
- 5 个近期归档按修复后的生成器重出，diff **只有被删掉的那一行**：`stage4-readonly-audit`、`stage4-readonly-audit-r4`、`stage4-t8-evidence-fix`、`stage4-t8-evidence-review`、`stage4-t8-formal-close`。

未做（需单独决定）：另外 7 份较早归档重出时还会带上旧措辞差异（例如 `c-stage-e2e-1207` 的 `- open work: none — every task reached a terminal status` 是当前生成器已不再输出的旧句子），重出等于改写历史文本，因此保持原样，其“声称有账本”一行仍在。

## 6. 范围声明

本轮只做了：读归档、读生成器、改生成器与测试、重出 5 份归档 summary、本文，以及把 `docs/stage-4-plan-2026-12-10.md:71-72` 的“14 条记录”口径改成代码实际的 10–11 条。

2026-12-11 16:16 已补跑完整运行：候选包 sha256 `3a95cf45c110ecef53417c2df3e45bb4ea9a982cb0e4321ebcb9ee3d28aabc9c` 的 `result.json` 为 `passed: true`，`runs` 11 条全部通过（Windows、Node `v24.16.0`、Harness `0.2.1-rc.2`）；运行条件、逐条清单与未覆盖面见 `docs/stage-4-plan-2026-12-10.md:72`。补跑证明的是**当前候选**在**这一次环境**下 10–11 条可复现；它不改变归档当时声明超出证据这一事实，也不构成这三条 finding 的关闭依据 —— 关闭仍需 `docs/stage-1-requirements.md:71,125` 的合法 review，而新团队无法引用已归档团队的 finding：`lib/qg-create-completion.js:295-300` 要求 `resolves.taskId` 属于本团队任务、`attempt` 与目标一致、finding 出现在本团队 `findingHistory`/`findings` 中，`:314-316` 又限定 withdraw/supersede 只作用于本任务自身历史，因此「新开一个 review 团队去关旧团队 finding」这条路在代码层面走不通。

未做：未关闭任何 finding、未改历史账本、未改版本号。