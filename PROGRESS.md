# 任务目标

继续收尾已批准的 `briefs-runtime-truth` AgentTeams 工作：修复 persona brief 与 scheduler 实际派发任务可能错配的问题，完成独立验证与复审，追踪 t8 取消任务审计，并如实处理质量门禁中的历史阻断。

# 已完成

- **阶段收尾（2026-12-16 19:20）**：核对运行态确实装的是 `0.1.30-enhanced.26` —— profile junction 指向 `D:\dsh-data\_agent-teams-candidate\pkg\package`，解析版本一致；宿主进程 18:01:45 / 18:01:59 启动，晚于 17:30 的同步；`lib/stall-report.js`、`lib/members.js` 的 `deliverMemberGuidance`、`lib/tool-send-message.js` 的 `dispatch_failure` 三个 .26 标记均存在。未推的两个提交 `583d0fd`（账本债文档）、`5a41871`（发版同步脚本）已推送到 `origin/main`，`git ls-remote` 核对为 `5a41871a5cf8`。打 annotated tag `v0.1.30-enhanced.26` 并推送；删除探针团队空壳 `.agent-teams/archive/verification-probe-026`（`.agent-teams/` 本就在 .gitignore 中，不进版本库）。仍未闭合的两项：归档账本 14 条阻断（按裁决留作已知债）、stall 未真机触发。
- **`0.1.30-enhanced.26` 已发布到 GitHub（2026-12-16 16:29）**：`package.json` 版本、`README.md` 14 处与 `README_ZH.md` 13 处引用、`release-notes/v0.1.30-enhanced.26.md` 全部对齐（`node scripts/readme-version.mjs` → `match 0.1.30-enhanced.26`）；提交 `b769919 chore(release): 0.1.30-enhanced.26`；`pnpm verify` 在提交态 `EXIT=0`（末尾 `Git artifacts match source and build settings.`）。`main` 与 `fix-model-route-discovery` 两支远端 ref 均为 `b769919`（`git ls-remote` 已核对），本地工作树干净。
- 三处投递缺陷 + stall 口径修正已提交并在提交态下验证绿（2026-12-16 16:17）：`7032de4 fix(delivery,status): …`、`9de7c78 docs(release-notes): guidance 是 steer-only`。`pnpm verify` 输出末尾 `Git artifacts match source and build settings.`，`EXIT=0`；`member-delivery-recovery.test.mjs` + `stall-report.test.mjs` 18/18；`scripts/lifecycle-verify.mjs` 输出 `all lifecycle checks passed`。
- 结论收敛（推翻早前一条自我判断）：guidance **不能**用 queue 回退。`scripts/lifecycle-verify.mjs:1571` 的 blocking 检查守的就是"一条消息不许替已终结的 attempt 起一轮"；改成 steer-only + 把拒绝原文写进 `member.lastDispatchFailure` 后该检查转绿。此前那次 FAIL 的实测是 `deliveries=26/26 unread=1 status=failed`，原因是 queue 回退真的把消息投递了（`deliveredAt` 有值、无 `discardedAt`）。
- 发布形态已同步到 `0.1.30-enhanced.25`（2026-12-16 15:28）：`package.json` 版本、`README.md` 14 处、`README_ZH.md` 13 处引用与 tgz 名全部对齐，新增 `release-notes/v0.1.30-enhanced.25.md`；`node scripts/readme-version.mjs` 输出 `README version references match 0.1.30-enhanced.25`。
- 两条被版本号钉死的测试改成取值/形状断言：`scripts/release-metadata.test.mjs` 从 `package.json` 读 `version`，`scripts/distribution-identity.test.mjs` 断言 `-enhanced.<N>` 形状。此前每抬一次版本都会让这两条必然失败，属于测试绑定了必然变化的值。
- 源码提交：`f5a3599 chore(release): 0.1.30-enhanced.25`（版本、persona briefs、scheduler-selection、投递三修、stall 报告、lib 产物）、`438de05 test+docs(release): 版本断言改成形状/取值，README 与发布说明同步 .25`。完整 `pnpm verify` 在两次提交后各退出 0（末尾 `Git artifacts match source and build settings.`，含 `stall-report`、`member-delivery-recovery`、README 版本检查）。
- `briefs-runtime-truth` 已 `agent_teams_delete` 归档，摘要落在 `.agent-teams/archive/briefs-runtime-truth/summary.md`；归档不改变任何任务终态与审计结论。
- **发版同步写进流程（2026-12-16 17:30）**：查明 `desktop` profile 通过 `link:D:/dsh-data/_agent-teams-candidate/pkg/package` 加载插件，该副本停在 `0.1.30-enhanced.24`（12-14 构建，缺 `lib/persona-briefs.js`、`lib/scheduler-selection.js`、`lib/stall-report.js`），所以 .25/.26 的功能一直没进运行态。新增 `scripts/sync-candidate.mjs`（`pnpm sync:candidate` / `--check` / `--target`，按 `package.json.files` 复制并在目标旁留备份）与 `scripts/sync-candidate.test.mjs`（4 条用例，已进 `pnpm verify` 的 `verify:sync-candidate`）；`CONTRIBUTING.md` 新增「Ship the build into the profile that runs it」一节。已实跑同步：`.24 → .26`，旧副本备份到 `pkg/package.bak-0.1.30-enhanced.24-20261216-173027`，`--check` 输出 `matches 0.1.30-enhanced.26`；重启 DSH 后才会加载。
- **旧账本 14 条阻断已登记为已知债务（2026-12-16 16:53）**：新增 `docs/known-debt-2026-12-16.md`，用 `canDeclareDelivery` 对归档账本重算（3 条未闭合 finding、1 条 t2 无后继修复、5 条当前字节无通过评审 t1/t4/t6/t10/t13、5 条 verdict 版本失配 t7/t9/t11/t14/t15），并写明为何在当前工具集下不可闭合（`src/state.ts:1919 archiveTeamDir()` 只有归档方向，无 `unarchive`/`restoreTeam`/`reviveTeam`）。该账本不参与运行时门禁，归档团队不出现在 `agent_teams_status`。用户选择「写文档登记、不建团」（A 方案）。

- t6 修复普通对象原型键误命中：生成器模板与生成物使用 `Object.hasOwn(BRIEFS_BY_KIND, kind)`；回归测试覆盖 `toString` / `constructor` 及 persona 的无清单提示。
- t7（独立正式复审，attempt 5）曾对 t6 版本给出 pass；该 verdict 早于 t10，不能代替对后续字节的复审。
- t9 对 t6 版本的 typecheck、build、persona 专项测试（6/6）与 `pnpm verify` 均曾退出 0；当时有条件性 skip，未逐项调查。它不代表当前字节的验证。
- t10（implementation，attempt 7）实际修改 t8 声明的五个路径，增加 kind 规范化/原型键 hardening、`__proto__` 测试并同步文档；按合同 supersedes t8。
- t11（independent verification，attempt 2）曾对 t10 版本完成声明的验证；后来 t13 又修改源码与编译产物，因此 t11 verdict 不覆盖当前字节。t13 前后 `lib/` 对比使用 t11 的 207 个 `reviewedArtifacts` SHA-256 快照。
- t12（正式独立复审，attempt 9）对 t10 版本给出 needs_revision，记录 high finding T12-1：persona 按首个非终态任务选 brief，而 scheduler 派发首个符合依赖/资格条件的 ready task，可能造成 kind 错配。
- t13（repair，attempt 1）已完成 T12-1：`src/scheduler-selection.ts` 提供共享的 `selectOwnedOpenTask`、`selectNextReadyTask`、`selectTaskForMemberPersona`；scheduler 复用 open-task 选择，persona 优先按已 claim/in-progress 的实际派发任务选择，未找到时才使用同一 ready-task selector。更新 `docs/member-briefs.md`，回归测试覆盖前序依赖阻塞的 verification task 与后续 ready requirements task，并验证 claim 后 persona 仍选同一 task。
- t13 的五条合同验证均已实跑并通过：`node scripts/build-persona-briefs.mjs --check`、`pnpm typecheck`、`pnpm build`、`node --test scripts/persona-briefs.test.mjs`（7/7）和 `pnpm verify`（退出 0，输出末尾 `all checks passed` 及 `Git artifacts match source and build settings.`）。未做真实成员 spawn 或 Web UI 测试；它们不在 t13 合同命令中。完整 `pnpm verify` 输出未另行统计条件性 skip 数量。
- 对 t13 前后构建产物按路径规范化后的 SHA-256 比较：t11 基线 207 个 `lib/` 文件，当前 209 个；恰有五项差异：`lib/members.js`、`lib/scheduler.js`、`lib/scheduler-selection.js`、`lib/types/scheduler-selection.d.ts`、`lib/git-artifact-stamp.json`。其余基线文件均存在且摘要一致。修订后的 t13 scope 明确包含这五个产物。
- t8 的取消写入审计由 t10 对其五条具体路径的真实改动覆盖；取消时 writer cohort 是否静止仍无法追溯证明，原记录保留 residual-unknown，不将它改写为已证明安全。
- t2 是 failed verification。源码审计确认不能重派失败终态；repair 要求来自 write-kind task 且具备真实 finding lineage。t8 已取消且无 `sourceFindingIds`，不构成合法 t2 后续。后来对目标测试的通过结果只作为补充观察，不改变 t2 终态，也不伪造 repair 关系。

# 当前正在做

- **“团队显示 running 但没人干活”现在会被直接点名（2026-12-16 14:26）**：新增 `src/stall-report.ts`（纯函数 `describeStalls`）并在 `agent_teams_status` 里输出 `stall` 字段，同时把每条 stalled 写进 `delivery.warnings`。判定口径：依赖未完成的 pending 任务不算 stall（本来就该等）；无 assignee、assignee=captain（只有队长当轮认领才开工）、assignee 不是活跃成员、成员有 `lastDispatchFailure` 四类算 stalled；成员尚未有会话 / 已就绪未派发算 waiting。配套：`TeamMember.lastDispatchFailure {at, reason}`（`src/types.ts`），`deliverMemberWakeDetailed()` 把 host 拒绝原文带出来（`src/members.ts`），`src/tools.ts` 在 retry/失败分支写该字段、送达或 spawn 成功后清空。
- **别的工作区那次停滞是另一种原因（不是同一个投递缺陷）**：`D:\jxiexuanxingzhushou\.agent-teams\mechanical-selection-a1` 实测（14:14）：`t5`（requirements，assignee=captain）曾长时间 pending —— 队长自己持有的任务必须当轮 `claim` 并动手，它当时只在报告；`t6` 之后变为 in_progress（attempt 6, assignee=captain）；`t7/t8` 因依赖 `t6`/`t7` 未完成而正确停着；`verify`/`review` 成员 `id` 为空（尚未 spawn，下一次派发才会起会话）。metrics 里 `gaps=["session_unavailable"]` 说明确有一个成员会话不可用，但不是这次 pending 的原因。
- 投递缺陷三修已落盘、通过全部验证并**已进入运行态**（见「已完成」阶段收尾条）：重启后宿主加载的是 `0.1.30-enhanced.26`，新逻辑接管派发。本轮没有为新逻辑建团队任务，也没有对现行账本做新的 review/repair。
- **t15 已完成并通过（2026-12-16 13:40）**：`reviewer-close` attempt 4，verdict=pass，binding t13 attempt 1 / 12 artifact，三条 finding 的精确 `resolves` 均被 host 接受。交付账本即刻变化：**T12-1 已由这批 resolves 正式关闭**（finding history 8 事件，resolved 5），阻断从 9 条降到 6 条。
- **阻断是 14 条，不是 6 条（2026-12-16 15:55，t3 只读复算）**：用 `lib/workspace-audit.js auditTeamWorkspace` + `lib/qg-delivery.js canDeclareDelivery` 对归档 `team.json` 复算，得到 5 条 verdict 失配（t7/t9/t11/t14/t15，实证如 `lib/members.js` 12f24ba9→5125ac17）、5 条无覆盖当前字节的通过评审（t1/t4/t6/t10/t13）、3 条未闭合 finding（T3-R1、T5-R2-1、T12-1）、1 条 t2 failed 无跟进。性质：① T3-R1、T5-R2-1 卡的不是"修复不存在"（requiredFix 在 `scripts/build-persona-briefs.mjs:228-231`、`src/persona-briefs.ts:99-102`、`scripts/persona-briefs.test.mjs:145-157` 全部成立），而是 `src/qg-findings.ts:87-124` 的 `resolutionTargetsWrite` 要求解析链里含"点名它的 repair"：根写是 t1 / t4，t15 判的链是 t13→t10，够不到。② t1、t4、t6 缺覆盖当前字节的通过复审。③ `t2 failed without a follow-up repair`，无合法 lineage。T12-1 只在 t15 判定时刻闭合，verdict 失配后复算又变 unresolved。
- 已用 `findingRecords` 实测：给一个"复审 t4 并对 T3-R1/T5-R2-1 带 resolves"的模拟任务，在 **permissive 回调**下记录归零；真实回调下这两条仍拦，因为模拟任务的字节覆盖不真实。结论：**复审 t1 与 t4 各一次可以合法关闭这两条并同时清掉 t1/t4 的覆盖阻断，复审 t6 一次清掉最后一条覆盖阻断**；t2 仍需人工裁决。

- **t14 已拿到正式复审结论（2026-12-16 13:18）：verdict = pass**，由 `reviewer-r2` attempt 7 提交，绑定 t13 attempt 1、12 个 artifact。T12-1 判定已解决：`src/scheduler-selection.ts:25-48` 为 scheduler 与 persona 共用选择规则，`:58-60` 优先已有 open owned task，`src/scheduler.ts:453-479` 实际用它派发；`scripts/persona-briefs.test.mjs:88-110` 覆盖 blocked verification + ready requirements；`docs/member-briefs.md:16` 已纠正。复审者声明未运行验证命令、未做真实 spawn/Web UI 验证（边界已记录）。
- 交付账本现状：阻断从 14 条降到 7 条，任务 9 完成 / 4 失败 / 1 取消。剩余阻断不是"代码没做"，而是账本语义：三条历史 finding（T3-R1、T5-R2-1、T12-1）只接受 review 携带精确 `resolves{taskId,attempt,findingId,revision}` 才关闭，pass 本身不关闭；t2 是失败验证且没有后继 repair 记录其 id。团队已进入 `Closing`（全部任务终态但交付仍 blocked）。

- **已查明 t14 长期不领取的根因（2026-12-16 13:12）**：派发到"已 spawn 但会话已被处置"的成员时 `deliverToMember` 抛错被吞成 `logger.warn` 并返回 false，调度随即把任务回滚为 pending，只让 `attempt` 自增。证据：单次 `agent_teams_status` 就让 t14 从 attempt 4 变成 5 而状态仍是 pending；成员记录里 `spawnError` 为空（说明不是首次 spawn 失败，而是既有会话投递失败）；同一 kick 里邮箱投递也全部失败，`inbox/reviewer-fresh.jsonl` 里 24 条 captain 消息 `deliveredAt` 全为空。这同时解释了"每发一次催办反而更糟"：`kickMember` 先投邮箱、投完就 `return`，任务永远轮不到派发（`src/scheduler.ts:435-451`）。
- 处置：① 清掉我自己发给 reviewer-fresh 的 24 条未投递催办（备份在 `%TEMP%\reviewer-fresh.inbox.bak.jsonl`）；② 因团队已达 8 人上限，移除已无待办任务的 `implementer`，新增成员 `reviewer-r2`（gpt/gpt-6-luna, reasoning max）；③ 把 t14 改派给它（attempt 7）。**结果：t14 立即变为 claimed，`reviewer-r2` 状态 working/running，attempt_id `2fdb7042-75ed-4d56-9d10-dd785d7599cb`。** 新成员走 spawn 路径（`src/tools.ts:116-142`）才是可用的投递方式。
- 最新 AgentTeams delivery audit 仍为 blocked。它还列出 t3/T3-R1、t5/T5-R2-1 与 t12/T12-1 三条 finding 未决；但 t7 finding history 有 t3/t5 的精确 `resolves` 事件，审计摘要与历史记录表面矛盾，需要在 t14 后再核对最新 finding ledger / delivery 结果。不能仅凭旧摘要宣称已关闭或已通过。
- 状态板还列出 t1、t4、t6、t7、t9、t10、t11 等 verdict 对部分当前字节已过时；t14 只复审 t13 范围，是否能恢复完整交付状态要看后续 gate 报告，不能扩大 t14 范围或替代它的结论。
- t2 failed verification without follow-up repair 仍是独立阻断；目前没有合法、非造假的 lineage 修复方式。
- **t15（收尾复审 round 3）已真正开工（2026-12-16 13:36）**：由新成员 `reviewer-close` 持有，status = claimed、attempt 4、attempt_id `0ef8728c-e34a-4a97-aa06-3afa43c31e75`，新会话 `3db507d8-deb3-43a4-bb7e-303b4c411a27` 于 13:36:48 创建；`agent_teams_status` 显示 reviewer-close working/running、t15 in_progress。它逐条核实 T3-R1 / T5-R2-1 / T12-1 的 requiredFix 并按账本要求带 `resolves{taskId,attempt,findingId,revision}` 关闭。
- **"没人在工作"的根因已用外部证据钉死**：`session_bridge_find(sessionId=dfed97cc-…)` 返回 **offline** —— 已 spawn 成员的 child 会话被处置后，`src/tools.ts:99` 仍按 `member.id !== ''` 走热投递 `deliverToMember`（`src/members.ts:1134-1151`），抛错在 `src/tools.ts:144-155` 只被写成 `ctx.logger.warn` 并返回 false；且 `recordSpawnError` 在 `src/tools.ts:83` 因 `failed.id !== ''` 直接跳过，**这类失败没有任何可见诊断**。调度随即把任务回滚为 pending，只让 attempt 自增。纯函数复算（`./lib/scheduler-selection.js` 对 team.json）显示 t15 的 `pendingWriteDependencies=[]`、`reviewEligibilityError=undefined`、`reviewBlocker=undefined`、`selectNextReadyTask` 返回 t15 —— 选择器认为可派，所以"没人动"只可能死在投递，不是选择或资格。
- 处置：移除空闲的 `verifier-gpt2` 腾出第 8 席 → 新增 `reviewer-close`（`member.id === ''` 走真实 spawn 路径 `src/tools.ts:116-142`）→ 改派 t15。仅"改派给已存在成员"无效，因为那仍走热投递。
- **三处投递缺陷已修（2026-12-16 14:03，用户 m07381 明确要求）**：
  - ① 离线/已处置会话叫不醒且失败静音：`src/members.ts` 新增 `attemptMemberDelivery()`（返回 `{ok, stale}`）与 `isUnusableSessionError()`（认 `SubagentError.code === 'NOT_RESUMABLE' | 'NOT_CONTINUABLE'`，以及文本 `cannot be resumed` / `not continuable` / `does not accept follow-up input` / `no such subagent|session`）；`deliverMemberWake()` 现返回 `'delivered' | 'stale' | 'retry'`，steer 失败且非 stale 时再试一次 queue。`src/tools.ts` 热投递分支据此分流：`delivered`→true；`retry`→false 并保留原 attempt 能力（瞬时限流不换会话）；`stale`→清空 `member.id`、`recordRetiredMemberIds`、落盘后在同一锁内走 spawn 路径起新会话，失败原因写进 `spawnError`/warn，不再只留在日志里。另给三处早退（非成员 / 正在退役 / attempt 已被取代）补了具名 warn。
  - ② 指导性消息不再偷偷开新一轮，但失败不再静音：`dispatchMember` 增加第 8 参数 `style: 'dispatch' | 'guidance' = 'dispatch'`，`src/tool-send-message.ts` 传 `'guidance'`；guidance 分支调用 `deliverMemberGuidance()`，**只发 steer、绝不 queue**（queue 会替一个已终结的 attempt 起一轮，正是 `scripts/lifecycle-verify.mjs:1571` 那条 blocking 检查守的线），失败时把 host 拒绝原文写进 `member.lastDispatchFailure` 落盘并返回 false，成员在下次派发时才被唤醒。`src/tools-types.ts:111` 签名同步，`src/tool-send-message.ts:18` 的描述同步改成"只有已在跑的步骤才 `wake`，否则 `mailbox` + 记录 `dispatch_failure`"。
  - ③ `reassign_task` 的"不唤醒"经核对不是独立缺陷：它确实调 `scheduler.kickMember`，唤醒失败的原因就是 ①。修 ① 之后改派即能真正开工（本轮实测：改派给新成员 -> claimed -> 新会话 running）。
  - ④ 顺带修掉 t2 审计指出的 stall 报告问题（同一批提交）：`src/stall-report.ts` 改用 `pendingWriteDependencies` 判断依赖（failed/cancelled 仅当有 completed repair 覆盖才算忽略），删掉手抄的 `TERMINAL` 口径；无 assignee 与 assignee=captain 两类降为 `waiting` 并改措辞（派发侧是 `ready.find(t => t.assignee === undefined)` 回落、captain 任务需本回合认领）；`src/tool-status.ts:289-294` 不再把 stall 重复推进 `delivery.warnings`；`src/tools-profile.ts` 改用 `import { type StallReport }` 替换手抄类型。
  - 证据：`pnpm typecheck`=0、`pnpm build`=0、`scripts/member-delivery-recovery.test.mjs` + `scripts/stall-report.test.mjs` 合计 18/18、`node scripts/lifecycle-verify.mjs` 输出 `all lifecycle checks passed`（guidance 那条 FAIL 是判据冲突：queue 回退让 guidance 真起了 turn，改成 steer-only 后转绿）。**一次孤立的 `pnpm verify` `exit=1` 已定位：`scripts/git-artifacts.mjs:37` 的 "Git artifacts are stale or modified" —— 它比的是已提交字节，未提交的 src/lib 改动必然触发，提交后再跑即恢复。**

# 下一步

1. `.26` 已推送；用户已于 16:24 刷新过页面。插件宿主代码仍在进程启动时加载，**要看到新行为仍需整机重启 DSH**；重启前不要用"已修"去解释现有团队行为。
2. 账本债按用户裁决留作已知债（14 条阻断，见「卡点与待确认」），本版不声明交付通过；要清债需复审 t1、t4、t6 各一次并重新绑定 5 条 verdict 失配任务，t2 需人工裁决。
2. 账本债仍按性质分三类待办（复审 t1、复审 t4 可同时关 T3-R1/T5-R2-1 与两条覆盖阻断；复审 t6 清最后一条覆盖阻断；t2 需人工裁决）。是否继续做由用户定。
3. 按最新可核验状态再次刷新本文件。仅当硬阻断清除且独立评审覆盖当前字节时，才报告交付通过。

# 关键决策与理由

- 不把对取消快照重新哈希一致等同于取消时 writer cohort 静止；t8 由 t10 实际重写全部五个路径覆盖，不追认 t8 原尝试已安全结束。
- 不为消除 t2 的门禁提示伪造 finding 或 repair 关系：t2 是 failed verification，repair 需真实 write-task 来源及 finding；t8 缺必要 finding lineage。
- 不用 t7 / t9 对 t6 版本的结果替代 t10 的独立复核与验证；t12 又在 t10 当前范围内发现 T12-1，t13 已按该 finding 实施修复，需等 t14 独立判断。
- t13 的生成 stamp 变化是 `pnpm build` 所需产物之一，已通过 t11 的 lib 快照核对并加入精确 scope；不把它从 `changedPaths` 中隐藏。
- t3/t5 的历史 `resolves` 事件与当前 delivery audit 摘要不一致；最终状态以重新核对 ledger 和 gate 为准。

# 卡点与待确认

- t15（independent review attempt 4）由 `reviewer-close` 执行中；captain 是 t13 作者，不替 reviewer 作出 verdict。
- 投递缺陷已修并合入源码/文档，但**运行中的宿主仍是旧构建**：DSH 主进程启动于 10:34–10:57，本轮构建产物时间 14:40:47，刷新页面只重载 UI，不重载宿主插件；要看到新行为必须整机重启 DSH。生效前现行团队行为仍按旧构建解释。
- 交付审计仍 blocked，按 t3 复算是 **14 条**阻断（此前本文件写的 6 条低估了）。要变绿需要复审 t1、t4（各一次，可同时关掉 T3-R1 / T5-R2-1 与自身覆盖阻断）、复审 t6（关掉最后一条覆盖阻断），并把 5 条 verdict 失配任务重新绑定到当前字节；t2 无合法 lineage 修复路径，需人工裁决。本轮没有跑这些复审，也不宣称审计已通过。
- t2 failed verification 缺合法 follow-up repair lineage；现有证据不能建立不造假的 repair 链。
- t3/T3-R1、t5/T5-R2-1 在 t7 finding history 中有精确 resolves 证据，但当前 delivery audit 仍列未决；需复核其完整事件与最新审计。
- t8 原 cancellation 的 writer 静止状态无法追溯证明，即使 t10 已按门禁覆盖写入范围，原取消记录仍保留 residual-unknown。

# 涉及文件

- `src/members.ts`
- `src/tools.ts`
- `src/tool-send-message.ts`
- `src/tools-types.ts`
- `scripts/member-delivery-recovery.test.mjs`
- `package.json`（新增 `verify:member-delivery-recovery` 并接入 `verify` 链）
- `src/scheduler.ts`
- `src/scheduler-selection.ts`
- `src/persona-briefs.ts`
- `scripts/build-persona-briefs.mjs`
- `scripts/persona-briefs.test.mjs`
- `docs/member-briefs.md`
- `lib/members.js`
- `lib/scheduler.js`
- `lib/scheduler-selection.js`
- `lib/types/scheduler-selection.d.ts`
- `README.md`
- `README_ZH.md`
- `release-notes/v0.1.30-enhanced.25.md`
- `scripts/release-metadata.test.mjs`
- `scripts/distribution-identity.test.mjs`
- `lib/git-artifact-stamp.json`
- `src/qg-follow-up.ts`
- `src/qg-create-completion.ts`
- `src/qg-review-chain.ts`
- `src/qg-delivery.ts`
- `.agent-teams/briefs-runtime-truth/team.json`（只读审计）
- `PROGRESS.md`
