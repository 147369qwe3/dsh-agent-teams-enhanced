# 归档时要不要把交付审计结论冻结进快照

- 日期：2026-12-09
- 仓库：`D:\dsh开发\agent-teams-plugin`，main，文档提交时的 HEAD 是 `653d9a2`（本文件随后以一次 docs-only 提交并入 main，所以这个 hash 不指自己那一条）
- 性质：产品抉择记录，**没有改代码**。谁都可以推翻，推翻前先读完第 2 节取证。
- 起因：team `stage2-delivery-tails-1207` 归档后，面板不再报 Delivery blocked，而归档摘要里写着 `open work: none — every task reached a terminal status`。这两处都不算错，但放在一起容易被读成"这个团队交付通过了"。第 3 节就是这道缝。

## 1. 现在归档时发生了什么

`agent_teams_delete` 做三件事：把团队目录移到 `<stateRoot>/archive/<teamId>/`、写一份 `summary.md`、清理 worktree 副本（未合并的分支保留）。

- 归档摘要是纯函数，只看 `TeamState`：`src/archive-summary.ts:182` 的 `archiveSummaryMarkdown(team, archivedAt)`。它不读工作区字节，也不做交付审计。
- 写入点：`src/tool-delete.ts:83`（`archiveSummaryMarkdown(archived)`）→ `src/state.ts:1942` 的 `writeArchivedSummary`，落到 `archive/<teamId>/summary.md`。
- 摘要写出失败被吞掉，因为归档本身已经成功：`src/tool-delete.ts:85-86` 的 `.catch(() => undefined)`。

也就是说：**归档动作冻结了任务记录，没有冻结交付判定。**

## 2. 面板为什么不再报红

历史面板走的是和历史视图同一条装配路径，和实时面板不同：

- `src/snapshot.ts:303-309`：`collectArchivedTeamsActivity` 调 `assembleTeamSnapshot` 只传 `{ includeRemoved: true, historic: true }`，**不传 `workspacePath`**。
- `src/snapshot.ts:190`：只有拿到 `workspacePath` 才调 `workspaceAuditor(ctx).audit(...)`。
- `src/snapshot.ts:210-214`：`audit === undefined` 时，整组 `loopState / deliverable / delivery` 都不输出。

结论：**归档团队根本不计算交付阻断**，历史面板因此没有 `delivery.blockers` 可显示。

这个选择本身站得住——归档后工作区可能已经前进很远，分支可能已被删，这时候再拿当前字节去审一个历史团队，审出来的东西回答的是"今天"，不是"当时"。问题在于：**它也没有回答"当时"**，因为没人把当时的结论存下来。

仍然会让卡片带 warning 色调的只剩任务状态：`src/client/ActivityPanel.tsx:315`，`failed` 或 `cancelled` 任一存在即 `warning`。`stage2-delivery-tails-1207` 是 5 条 cancelled + 1 条 failed，那是事实，不是误报。

## 3. 真正的缝：`open work: none` 不等于交付通过

`src/archive-summary.ts:217-221`：所有任务到达终态（`completed | failed | cancelled`）就写 `open work: none — every task reached a terminal status`。`TERMINAL_STATUSES` 在 `:27`。

这句话在摘要里出现的位置是 `## Delivery` 小节的第一行（`:213` 起），所以它读起来像这一节的总结论。它其实只说了"没有待办任务"，没说：

- 交付阻断清没清（`canDeclareDelivery` 的 19 条 blocker）；
- 有没有 escalated（摘要 `:211` 单独有一行 `escalated: yes`，但那是 Overview 小节的附属行，不是 Delivery 小节的判定）；
- 取消写入审计是不是 `residual-unknown`（`src/qg-delivery.ts:254-269` 只收 `audited-no-execution` 和 `residual-unknown` 两种可证明态，`audited-no-delta` / `residual-detected` 一律按未知证据 fail closed）。

一个有 1 条 failed、5 条 cancelled、`escalated: true` 的团队，摘要里照样能得到"open work: none"。这句话技术上没错（终态就是终态），但它出现在 Delivery 小节里，承担的语义超过了它证明的范围。

## 4. 三个选项

### 选项 A：什么都不做，把口径写进文档

- 成本：一次文档改动。
- 做法：在 `summary.md` 的说明行里补一句"本摘要不判定交付；交付结论见 `team.json` 与当时的 tool 结果"。但 `team.json` 里**没有**交付结论，所以这句话实际上是把读者引到一个空处。
- 判断：**不成立**。它没解决"当时到底有没有过"这个问题，只是把责任推掉。

### 选项 B：归档摘要不提"交付"，把这句话挪出 Delivery 小节

- 成本：一次 `src/archive-summary.ts` 改动 + 一条测试（`scripts/archive-summary.test.mjs:75` 现在断言 `/open work: none/u`）。
- 做法：`open work` 一行改成中性的"任务全部到达终态"，并且不放在 Delivery 小节；Delivery 小节只保留可核对的计数（tasks / kinds / verdicts / changed paths）。
- 收益：消掉"终态 = 交付通过"这个误读。风险最低，改动面最小。
- 代价：还是没回答"当时交付过没过"。
- **状态：已实施（同一分支上的 `archive summary:` 提交）。** 落点：`src/archive-summary.ts:214-219` 的 Delivery 小节只剩四个计数，并留了注释说明交付判定交给 `canDeclareDelivery`、本摘要不评估；终态声明挪到 `## Tasks` 表后，措辞改成 `task status: every task reached a terminal status (completed, failed or cancelled); a terminal status is not a delivery verdict`。空团队不再出现任何 open work 字样。测试 `scripts/archive-summary.test.mjs` 新增一条「终态集合是任务状态、不是交付判定」（断言 Delivery 切片里没有任何 open work / terminal status 字样），并把空团队那条从 `assert.match(/open work: none/)` 改成 `assert.doesNotMatch(/open work/)`。变异验证：`lib/archive-summary.js` 换回旧版后这两条都挂。

### 选项 C：归档时跑一次审计，把结论冻结进快照

- 成本：`src/tool-delete.ts` 在归档前调 `workspaceAuditor(ctx).audit(workspace, archived)`，把 `canDeclareDelivery` 的结果写进快照；归档摘要加一小节"归档时交付判定：blocked / 19 条阻断（时间点 X）"。
- 前提条件（必须说清，不然就是个假承诺）：
  1. 审计要读工作区字节，归档时工作区必须还在原位。人在另一个目录归档、或者 `git worktree` 已被移走，审计会返回 `incomplete`（`src/workspace-audit-service.ts:62`、`:71`），这时候**不能**把 incomplete 当 pass 写进快照，只能记"未审"。
  2. 审计是异步排队 + worker 执行（`src/workspace-audit-service.ts:61-80`），会给删除动作加一次最坏情况下的等待。删除是低频操作，可以接受，但要写进工具结果。
  3. 冻结的是二进制快照，不是新的真相来源：读的时候必须知道这是"归档时刻的判定"，之后工作区再变与它无关。
- 收益：真正回答"当时过没过"，而且是在字节还存在的时候回答。
- 风险：审计器在归档路径上成了新的失败点。`incomplete` 必须落到"未审"，任何"审计失败就当作通过"的实现都是回到今天这个坑。

## 5. 倾向

**B 已做（见选项 B 末尾的状态行），C 等有真实需求再立项。** 理由：

1. B 修的是确凿的误读，一条测试就能钉住，不需要任何新机制。
2. C 的价值取决于"事后要不要回答当时的交付结论"。目前唯一一次需要回答这个问题的场景（`stage2-delivery-tails-1207`），答案是靠 git 历史 + `docs/team-delivery-stage2-delivery-tails-1207-2026-12-08.md` 的快照回答的，不需要 C。
3. C 一旦做，`incomplete` 的处置会被反复讨论——"审计没跑完所以没结论"和"审计跑了、结论是 blocked"在面板上长得一样，很容易又被读成通过。那需要另一次设计，不该跟 B 挤在同一个提交里。

**不建议 A**：它看起来最便宜，实际是让读者去 `team.json` 找一个不存在的字段。

## 6. 触发 C 的条件

以下任一条成立，就值得把 C 从"待立项"翻成"做"：

- 出现第二次"归档后需要回答当时交付结论"的真实场景，且 git + 文档快照回答不了；
- 归档被要求作为合规证据（那时"派生摘要 + 事后推算"不够，必须有当时的判定）；
- 有人开始依赖 `summary.md` 的 Delivery 小节做放行决定。

## 7. 未验证

- 本轮**没有**实跑归档 + 审计的完整链路（需要一个真的活动团队），所以 C 里的等待时间没有实测数字，只有代码路径。
- `workspaceAuditor` 对已归档路径的行为没有实测：归档后再调审计会走 `clone` 出来的 team，但 `workspacePath` 指向的仍是原工作区，所以只要工作区没动，理论上能审。这一点**只有代码阅读，没有跑过**。
- `src/client/ActivityPanel.tsx:315` 的 `warning` 是 CSS class 语义，实际颜色没有在浏览器里对照验证；这里引用的是代码里 `data-state` 的取值，不是截图。
