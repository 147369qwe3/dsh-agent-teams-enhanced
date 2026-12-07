# 问题单：delivery 门禁剩余阻塞（2026-12-07，来自机械选型助手项目）

上一份 `docs/handoff-2026-12-06-delivery-cap.md` 讲的是 200 路径上限，那个已经由 `d0f6ea6` 的 `chunkPatterns` 修好了，实测 gaps 0、blockers 24→15。这份是它的后续：**cap 清掉之后，还剩三类门禁会让人卡在「任务全终态、Delivery 仍 blocked」，而且成员按正确流程操作也提交不了。**

证据全部来自一个真实团队 `coupling-p841-851`（19 个任务，4 成员，混合 quality kinds），以及同一宿主上的三个旧团队。

## 一、先说结论

| # | 问题 | 影响 | 我们能做/不能做 |
|---|---|---|---|
| 1 | cancelled 任务的 write evidence 不足，Delivery 永久 blocked | 团队做完活也报不了 GO，只能如实写 blocked | 不能改 `.agent-teams` 制造 GO，需要你们给机制 |
| 2 | 移除成员会让历史 review 立刻失效；`edit_plan` 还会被已移除成员的名字挡住 | 中途换人会连锁作废评审，且计划改不动 | 只能新建任务绕，越绕越脏 |
| 3 | 三处「工具让提交、门禁不让落账」的死结（verify 字段、finding ledger、rerun 超时） | 结论只能写在 output/消息里，任务落 failed 或缩 check | 只能靠 amend_task 绕 |

## 二、问题 1：cancelled 任务的 write evidence

`agent_teams_status` 的原始文本（我们团队归档前的最后状态）：

```
Delivery: blocked (
  t2: cancelled write evidence is not sufficient (Known child activations drained,
      but the runtime cannot prove every shared-workspace and private-worktree writer
      was quiescent; no final snapshot was used to infer no-delta.);
  t7: cancelled quality task has execution history and no write audit;
  t8: cancelled write evidence is not sufficient (...same...);
  t9: cancelled quality task has execution history and no write audit)
```

背景：这几个任务是**被宿主 halt 掉的**（`output: Stopped from the captain chat.`），不是成员失败。触发场景是模型路由切换/会话中断，团队被 halt，所有在跑任务集体 cancel。之后我们 `agent_teams_resume` 接着从磁盘现状干，最终 t16→t17→t18→t19 全部 pass，但 t2/t7/t8/t9 这四条当年被 cancel 的记录永久挡住 Delivery。

`cancelled write audit` 里 `state: "residual-unknown"`，`affected_paths: []`，`reason` 就是上面那句。也就是说：**它不知道有没有人还在写，于是永远不认。**

希望你们考虑的方向（我们不定方案）：

1. 对「已 cancel + 后续有新 attempt 覆盖同一 scope 并验证通过」的情况，允许用**新任务的 evidence 覆盖**旧 cancelled 记录，而不是永久 fail-closed。
2. 或者给一个显式的「归档此 cancelled 记录」API（带理由），让队长在核实磁盘后落一笔账——现在只有 `agent_teams_delete` 整队归档，粒度太粗。
3. 至少让 delivery blocker 的文案区分「阻断交付」和「历史遗留证据缺口」，现在两类混在一起，队长无法向使用者解释哪条是必须处理的。

## 三、问题 2：成员移除的连锁效应

- 归档团队上：7 条 blocker 是 `no passing independent review covers its current attempt and all paths (reviewer reviewer is not an active member)`——移除 reviewer 后，历史上所有 pass 都不再绑定活跃成员。归档场景可接受，但**对还在跑的团队是坑**。
- 我们实测：把 `domain` 成员移除后，`agent_teams_edit_plan` 直接报 `task "t1" assignee "domain" is not an active member`，导致 t15 的依赖改不了，最后只能把 t15 cancel、新建 t19 替代。结果是 DAG 里多一条 cancelled 记录，又反过来加重问题 1。
- 成员名不能复用（`has already been used in team`），我们只能起 `domain-v2`/`impl-v2` 这类名字，团队历史变得难读。

建议：`remove_member` 时给两个选项——「只移除执行权限、保留历史成员身份」（review 绑定不失效）和「彻底移除」；`edit_plan` 遇到已移除成员名时，允许「清空该 assignee」而不是整批拒绝。

## 四、问题 3：三处「能提交但不让落账」的死结

| 场景 | 现象（原文） | 我们的绕法 |
|---|---|---|
| 质量任务 `verify` 字段为 `null`，但团队开了 `rerunChecks=true` | 带命令提交报 `unknown evidence`；空数组提交报 `commandsRun missing evidence` | `agent_teams_amend_task` 补回 verify 命令，留 1 条 revision |
| review 提交 `verdict=needs_revision` + 结构化 findings | `finding ledger integrity error: finding ledger is missing despite recorded finding history`（反复） | 只能 `status=failed` 收尾，结论写 output + 消息给队长；任务显示 failed，与「评审不通过」语义混淆 |
| verification 任务的 `verify` 里有 `node --test`（22 条负向每条各 spawn 一次 verifier，实测 **133,965 ms**） | 证据本身是对的，但 rerun 超时报 `node --test ... exit=timeout/spawn-failure`，任务无法 completed | 把 verify 缩成两条快命令，慢命令改作 acceptanceResults 证据 |

第 3 条值得单独说：慢验证和「零信任重跑」是天然冲突的。建议允许任务声明 `verify` 的**超时预算**，或允许把耗时检查标为 `evidenceOnly`（只校验证据、不重跑）。

第 2 条的 `finding ledger` 错误尤其要修：报错说「有历史但缺 ledger」，我们无法自检、也不敢动 `.agent-teams`。最后一条 review 只能以 `failed` 结束——这让「评审未通过」和「工具故障」在状态上无法区分。

## 五、两个小的确认项

1. **版本号**：`d0f6ea6` 提交信息写 `release 0.1.30-enhanced.21`，但当前加载的 `package.json` 仍是 `"version": "0.1.30-enhanced.20"`（本机 `D:\dsh-data\.dsh\profiles\desktop\node_modules\@local\dsh-agent-teams-enhanced` → junction 指向本仓库）。如果发布流程要求一致，这里漏了一步。
2. **`lifecycle-verify` 与实现不一致**（旧文档 §7 提过，本次未复核是否已改）：`scripts/lifecycle-verify.mjs:495` 期望 `failed` 任务可 `agent_teams_reassign_task`，而 `src/tools.ts` 对 `TERMINAL_TASK_STATUSES` 直接抛 `failed task t1 is immutable and cannot be reassigned; open a new round instead`。跑全量 verify 会红。

## 六、定位线索

- cap 的根因与修法：`docs/handoff-2026-12-06-delivery-cap.md`（含可复跑的量化脚本，第 3 节）。
- 当前加载的 lib 已含 `chunkPatterns`：`lib/workspace-audit.js:30-33`（切片）、`:47-48`（分别切 paths 与 patterns）；上限常量在 `lib/artifacts.js:44` `MAX_EXPANDED_ARTIFACTS = 200`。
- fail-closed 判定：`src/qg-delivery.ts` 里 `audit.gaps` 非空即拒绝；`deliveryArtifactPaths()` 在 `src/qg-delivery.ts`（只增不减的集合来源）。
- 我们的团队状态可复核：`D:\jxiexuanxingzhushou\.agent-teams\archive\coupling-p841-851\`（含 team.json 与 summary.md），19 任务、4 成员、quality gates on、`rerun_checks=true`、`rerun_cwd=mechanical-selection-agent`。

## 七、边界

- 我们这边**不改插件仓库**（除本节文档与上一份 handoff），也不 push。
- 我们不会为了 GO 手改 `.agent-teams`；这三类问题我们如实报 blocked。
- 需要更多原始输出可以问我们，`coupling-p841-851` 的完整 task output 和三次门禁报错都还在。
