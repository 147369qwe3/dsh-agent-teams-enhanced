# 工作交接

## 目标

修掉 AgentTeams 质量门禁两处会卡死流程的缺陷：验证任务因自己声明的 write-style `outOfScope` 被拒绝派发；终态死链上从未开工的 review/verification 永久 pending、锁住 `edit_plan`。代码已落地并推送，剩下的是「重启宿主后按真机核对」。

## 现在到哪了

- 代码、回归、文档、构建、候选包同步、提交与推送全部完成：`5b32cf2`（修复）、`efcb1e8`（`PROGRESS.md`）。工作区干净，候选包 297 文件 `byte-identical`。
- 关键落点：`src/tools-guards.ts:55-84`、`src/qg-review-chain.ts:313`、`src/tool-update-task.ts:277-311`；新回归 `scripts/quality-gates-orphan-convergence.test.mjs`（7 例）。
- 明细与决策已在 `PROGRESS.md` 与两个 commit 里，这里不复述。
- 卡点：宿主重启这一步必须由使用者做；重启前所有「真机派发」结论都是未验证。

## 试过什么

- 让旧的 running 团队直接改成员模型 → 被拒（`a running team only permits update_task edits to pending, never-started tasks`）→ 改为「移除同名成员→用新路由重建→`reassign_task` 交回任务」才成功；下次改成员模型照这个走，别指望 `edit_plan`。
- 用 `amend_task` 传空数组清空 `outOfScope` → 静默没生效（只改了 objective/acceptance/verify）→ 换成非空且与被判定产物不相交的路径（本次用了 `reports/`）才真的改掉；清空列表别用空数组。
- 想用 t2 自己那条 write-style `outOfScope` 当「修复后能派发」的活证据 → 宿主加载的仍是修复前的插件（`0.1.30-enhanced.27`，2026-12-17 构建），派发时直接报 `verdict scope excluded or conflicting: src/tools-guards.ts` → 放弃真机证明，改契约让它能开工，真机证据留到重启后；这条失败本身就是缺陷复现，值得记住。
- 在 PowerShell 里 `pnpm verify | Select-Object` 看退出码 → 偶发假 `EXIT=1`（管道截断）→ 落盘复跑才准；以后验退出码先写日志再判。
- 派发失败时以为任务在跑 → 实际成员行上记着 `dispatch refused: ...`，任务仍是 pending → 以后先看成员行的 `dispatch` 字段，别数 attempt。

## 关键决策

- 自动收敛同时覆盖 review 与 verification（使用者明确要求「评审和验证一起处理，不要只做评审」），不是只做 review。
- 扫描挂在 `update_task` 终态更新与自动跟随后、`writeTeam` 之前，一次写入；只取消 pending、attempt 0、非 reassigning，且判定/核验链已被终态事实判死的任务；不碰运行中/已尝试/修复待做或已完成/上游仍运行；不自动改下游依赖。
- 继承路径只按 `inScope` 校验，任务自身 `inScope`/`outOfScope` 冲突照旧拒绝；不动既有的冲突拒绝语义。
- 团队结束即归档（`.agent-teams\archive\verdict-gate-fixes\`），不为了补一条账本边重开。

## 证据与数字

- `pnpm ship` exit 0：`pnpm build` + `pnpm verify` + `sync-candidate`（297 文件）；`sync-candidate --check` 输出 `byte-identical`。
- `pnpm verify:quality-gates`：190 测试 / 187 通过 / 3 跳过 / 0 失败；新回归 7/7；既有范围测试 22/22。
- 独立验证者把 HEAD 的旧 `lib` 解包到临时目录跑同样用例，两缺陷都复现（抛 `excluded or conflicting`、claim 被拒、孤儿仍 pending），说明测试不是贴着新代码写的。
- 取证包 `[evt 4166]` 记录的运行期限制、`[evt 3942]` 的「不属于任何活动团队」都是过程噪音，不是遗留缺陷。
- 构建时间戳与提交：HEAD 为 `efcb1e8`；`lib/source-commit.txt` 随构建更新，重启后应以 `agent_teams_doctor` 输出为准。

## 你的偏好

- 中文大白话，结论前置；不复述规则、不贴大段代码或测试输出。
- 改动类任务会要求「先只读核查，再出计划」；计划阶段停在暂存、由你在 Web 上批准，我不在计划那一轮自己批。
- 独立审查要只读取证、不改文件，逐条带文件行号或报告字段。
- 大段纯文字吞吐交给免费模型（`tools\fish.mjs`，sensenova），不要在主对话硬读。
- 中文写作按 `humanizer-zh`：保留事实与确定程度，只在要求时写回，只改散文正文。
- 不为了稳就上付费模型；先把指令写对。
- 任务量大时你自己看着决定要不要组队，不必每次都问。

## 下一步

1. **重启 DSH**，然后跑 `agent_teams_doctor`：看到 `buildCommit` 与 `gitCommit` 都不为 `unknown` 且与 `efcb1e8` 一致，算成；若 `buildCommit` 为空说明宿主没加载新字节，先查 `node scripts/sync-candidate.mjs --check`。
2. 真机验缺陷一：建一条 verification 任务，`outOfScope` 写成覆盖被验证实现改过的目录（例如 `src/`），派发时应能领取 attempt；报 `verdict scope excluded or conflicting` 就是没生效。
3. 真机验缺陷二：造一个失败的 implementation，其后的 pending review 与 verification 应自动变 `cancelled`，出现一条队长通知，`edit_plan` 随后能改下游依赖；注意事件本身可能看不见（下条）。
4. 可选清理：`src/tools-guards.ts:66` 在无 `outOfScope` 时恒假的分支可删；`agent-teams/task-updated` 不在本机 `KNOWN_SESSION_EVENT_TYPES`（`lib/events.js:35` 会静默丢弃），要么接受「靠持久化+通知可见」，要么改类型；两件都**未验证**影响面。
5. 若使用者要求继续扩展：自动收敛目前只覆盖 `update_task` 终态路径，成员运行错误回调、consult 拒绝、`stop` 路径要再补一轮，改动点是 `src/qg-review-chain.ts` 的调用方，不是扫描函数本身。

## 起手命令

读 HANDOFF.md，先跟你核对现状和计划，我确认后再开工