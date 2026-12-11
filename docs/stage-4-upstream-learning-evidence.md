# 阶段四 M2：上游重叠点只读核对

核对日期：2026-12-10

范围：上游 #345、#301、`handoffProgress`（2048 字符边界）及 #356 批读历史；对照本仓库现有实现与回归。此文档是资料与代码对照，不改产品实现，也不把上游方案视为移植依据。

## 证据口径

- **上游陈述**：来自所列 GitHub issue/PR 页面或上游 release notes。PR 作者描述的复现、测试和运行结果属于其报告；本次没有独立重跑上游提交，不能当成本仓库或本次运行结果。
- **本地事实**：来自当前工作树的源文件、测试和本地依赖类型声明；测试文件采用临时状态目录与假 Agent/context 的地方，不等同于真实 Harness E2E。
- **推断**：依据两边可见机制作出的适用性判断，均单独标示，不作上游官方声明。
- **M2 编写阶段的原始抓取记录**：当时匿名提取曾遇 quota exhausted，故 #345、#301 等正文未能在该阶段重抓；本文当时依据已取得的一手页面记录并保留 URL，没有用搜索摘要补缺。**本次独立复核**另行读到 PR #372 与 #369 页面正文、#356 issue 和其所链 fork commit；PR #372 的 `.patch` 提取返回 HTTP 422。各条目的可核验状态在对应小节说明。

## 逐项结论

### 1. #345：guidance 唤醒期间保留原 attempt

**上游来源与证据状态**

- [PR #345（原始请求路径为 issues/345）](https://github.com/NanmiCoder/dsh-agent-teams/issues/345) 的一手页面将编号解析为 PR，作者描述的竞态是：成员仍拥有 `in_progress` 任务时，guidance 使 Harness 返回 idle；异步 idle handler 尚未完成，随后到达的 `running` 事件会清掉已记录的 attempt ID；captain 再次 poll 时，调度器把任务当作需要恢复，重复派发。
- PR 作者报告在 AgentTeams `0.1.29`、macOS 15.7.9 arm64、Node `24.11.1`、真实 headless Harness CLI 与 scripted model adapter 上测试：暂停 idle handler 的目录读取后，修复前 3/3 重复派发，修复后 3/3 单次派发并保留原 ID；CLI 重启场景每个 host 恢复一次。作者还报告 `pnpm typecheck`、`pnpm build`、`pnpm verify` 通过。以上是 PR 作者报告，非本次复现。
- M2 编写阶段的原始匿名抓取曾因提取额度耗尽，未能在该阶段重取 PR 正文；本文当时依据已取得的一手页面记录撰写。本次 t13 独立复核已能读取 PR #345 正文（HTTP 200）。作者报告的运行结果未在本地重跑。

**本地对应证据**

- [`src/scheduler.ts`](../src/scheduler.ts#L776-L809) 在 idle 时将当前 `attemptId` 记入进程内 `parkedAttempts`；注释明确说明 guidance 可能唤醒成员但不替换 parked attempt，故不在 running 边清掉 marker（805–806 行）。
- [`scripts/attempt-retention.test.mjs`](../scripts/attempt-retention.test.mjs#L155-L188) 的 R1 覆盖 idle → running → Agent handle dispose → kick，断言 attempt 仍为 1、ID 仍为 `attempt-A`、dispatch 为 0；R2 覆盖另一种 idle/running 顺序。它以真实临时 `team.json`/邮箱文件加假 context/Agent 驱动 scheduler，不是宿主级测试（测试夹具见 18–20、39–58、65–91 行）。[`docs/attempt-retention.md`](attempt-retention.md#L23-L49) 记录本地根因与修复说明；它是仓库说明，不是上游一手证据。

**判断：值得学习（竞态顺序与可观察断言）；实现不移植。** 上游报告提示要把事件到达顺序和 handle dispose 纳入回归。本地已覆盖这一类行为，不应重复移植代码。若需要补强真实宿主证据，可在现有 Harness runtime 验证路径中评估是否能确定性地触发该竞态；本地单测目前不能证明真实 Harness 的竞态已被重演。

### 2. #301：成员带着未完成任务 idle 时通知 captain

**上游来源与证据状态**

- [PR #301（原始请求路径为 issues/301）](https://github.com/NanmiCoder/dsh-agent-teams/issues/301) 页面指向 PR；上游描述的行为是：成员带有 open attempt 进入 idle 后，将该成员、任务和 attempt 作为稳定身份通知 captain；用邮箱历史去重，跨重复 idle/kick 和进程重启不重复；通知失败或 captain 离线时保留待处理消息，不自动改派、不改变调度器或 UI。PR 作者报告其有 10 项测试、故障前 8 项失败、6 个 mutation 失败，并披露 cold-recovery 后通知投递失败的情形未覆盖，以及没有真实 provider/Desktop UI 测试。该结果为作者报告。
- M2 编写阶段的原始匿名抓取曾因提取额度耗尽，未能在该阶段重取 PR 正文；本文当时依据已取得的一手页面记录撰写。本次 t13 独立复核已能读取 PR #301 正文（HTTP 200）。上文测试和运行结果均为 PR 作者报告，未在本地重跑；不对页面之后的改动作断言。

**本地对应证据**

- [`src/scheduler.ts`](../src/scheduler.ts#L668-L733) 的 `notifyParkedAttempt` 在锁内确认仍是同一 idle/open attempt、非 reassigning 后，以 `(memberId, taskId, attemptId)` 构造稳定消息 ID；先读 durable captain mailbox 去重，再在锁外 steer。接收成功标记 delivered，失败释放 delivery claim，消息仍可待处理。idle 同步路径在 kick member 后调用通知（811–817 行）。
- [`scripts/attempt-retention.test.mjs`](../scripts/attempt-retention.test.mjs#L190-L244) 覆盖重复 kick 只通知一次、重复 idle 不重复、attempt 改变可发新通知；R7/R8 排除终态和 reassigning（260–289 行）；R9/R9b 覆盖成功交付和 steer 失败后仍在 pending mailbox（291–329 行）。
- 本地实现确实将通知放在持久邮箱，并用稳定 ID 按 mailbox 历史去重（`src/scheduler.ts:672-676,694-705`）。但现有测试没有直接重建 scheduler 后再次触发同一通知、并断言它仍被邮箱历史去重；R6 的“cold recovery”验证的是 attempt 冷恢复/派工一次，不是 #301 的跨重启通知去重（[`scripts/attempt-retention.test.mjs`](../scripts/attempt-retention.test.mjs#L246-L258)）。

**判断：值得学习（补齐跨 scheduler 重建的通知去重测试）；不移植通知实现。** 本地实现与上游所述持久去重机制已基本一致，重复搬运没有价值。上游对重启维度的明确测试及失败投递边界值得作为测试核对点；当前本地证据只证明稳定 ID 和邮件箱去重代码存在、以及重复 kick/idle 与失败 steer 的覆盖，不证明重建 scheduler 后同一通知只会有一条。

### 3. `handoffProgress`：2048 字符交接进度

**上游来源与证据状态**

- [AgentTeams v0.1.32 release notes](https://raw.githubusercontent.com/NanmiCoder/dsh-agent-teams/main/release-notes/v0.1.32.md) 将该项描述为：活跃任务跨成员改派时保留有界（2,048 字符）worker `handoffProgress`，能跨 drain retry，并只发给目标 successor；链接 [issue #365](https://github.com/NanmiCoder/dsh-agent-teams/issues/365)、[PR #369](https://github.com/NanmiCoder/dsh-agent-teams/pull/369) 和 [PR #372](https://github.com/NanmiCoder/dsh-agent-teams/pull/372)。本次取得的 PR #369 一手页面进一步称：输出是 outgoing worker 通过 `agent_teams_update_task` 显式保存的最新进度；上限为 2,048 个 UTF-16 code units，截断需保留 surrogate pair；停止旧 worker 失败后重试仍保留；successor 写出自己的 output 后清除继承进度；再次改派只交付当前 outgoing worker 保存的进度。作者将自动识别 context pressure、自动退休 worker、压缩 conversation history 明确排除在该 PR 范围之外。
- **PR #372 页面正文已读；其 `.patch` 完整 diff 提取本次返回 HTTP 422，且未独立运行该 PR 或其报告的测试。** PR owner NanmiCoder 在 2026-12-01 的正文称该 PR “Consolidates three audited and hardened fixes”，即整合三部分：① #369/#365 的活跃 member-to-member reassignment handoff，保留最多 2,048 字符的 prior partial `output` 为 `handoffProgress`，跨失败 drain retry，`invalidateTaskAttempt` 或 successor output 更新时清除，并仅交付目标 successor；② 从 #351 拣取 active fallback route reporting，使用 `effectiveMemberRoute`，包括 status/create/snapshot/member route，丢弃 stale primary `reasoningEffort`；③ 整合 #319 的 delegation-depth advisory、作用域化 refusal 说明和 `claim_task` schema cleanup，保留 runtime 向后兼容。PR 正文列出第②部分的 `scripts/active-route-reporting.test.mjs` / `pnpm verify:active-route-reporting`，第③部分的 `scripts/member-delegation-depth.test.mjs` / `pnpm verify:member-delegation-depth`，并报告以下四个 Harness 测试通过：`scripts/harness-runtime-platform.test.mjs`、`scripts/harness-model-case.test.mjs`、`scripts/harness-complex-case.test.mjs`、`scripts/harness-benchmark-scope.test.mjs`。其合并提交为 [`125b9c1265c6fceb94fe049de6611560494a60f1`](https://github.com/NanmiCoder/dsh-agent-teams/commit/125b9c1265c6fceb94fe049de6611560494a60f1)。关于 #369 的独立页面，作者称运行 `node scripts/lifecycle-verify.mjs`（无 flag、`--modern-harness`、`--delivery-harness` 三种模式各 140 checks 全过）；这些都是上游作者/PR 页面报告，不是本次验证结果。PR #372 对 `prior partial output` / `handoffProgress` 的描述，与 #369 对 outgoing worker 经 `agent_teams_update_task` 显式记录的最新 progress note 的说明，属于各自页面的原文摘要；尚未核实两者的精确字段映射，保持 **unknown**。本地 `captain handoff brief`（`handoff` 的 `done/remaining/pitfalls`）和 member-owned `progress_note` 是两个独立本地机制；不能据相近用途或 2048 上限推断与任一上游字段一一对应。

**本地对应证据**

- 本地不是同名字段。 [`src/tool-reassign-task.ts`](../src/tool-reassign-task.ts#L19-L40) 提供由 captain 明确填写的结构化 `handoff` brief（`done/remaining/pitfalls`），总长最多 2048；普通无 brief 的后续改派会清除此 brief（83–101 行及 [`scripts/handoff-envelope.test.mjs`](../scripts/handoff-envelope.test.mjs#L59-L109)）。
- 另有 member-owned `progress_note`：[`src/state.ts`](../src/state.ts#L321-L375) 限制单条 2048，并拒绝超长内容，而不是截断；[`src/state.ts`](../src/state.ts#L378-L421) 将其作为带 author、time、attempt/attemptId 的追加式 trail 保存，单 task 最多 20 条且满额拒绝追加（同文件 324–334、394–410 行）。
- [`src/tool-reassign-task.ts`](../src/tool-reassign-task.ts#L26-L26) 明确写明 bare reassignment 清除 handoff brief、但不清 progress notes；输出会向新成员暴露最新 note（53–73 行）。[`scripts/member-progress-notes.test.mjs`](../scripts/member-progress-notes.test.mjs#L135-L160) 验证空值/超长拒绝和 2048 边界；162–234 行验证 successor assignment 标注旧 attempt 并要求核实；236–254 行验证 notes 在 reassignment 后保留、captain takeover 可见。[`scripts/progress-notes-tails.test.mjs`](../scripts/progress-notes-tails.test.mjs#L47-L68) 验证 20 条上限时拒绝而不淘汰旧记录。

**判断：不将上游交接进度生命周期移植到本地 brief 或 progress trail；局部交接边界值得保留为对照。** #372 所述 `handoffProgress`（prior partial output）与 #369 所述显式 worker progress note 是各自页面中的不同表述，具体字段映射尚未核实；本地则将“当前改派 brief”与“可审计的历史进度 trail”分开。后者保留来源与 attempt，并拒绝超限而不静默截断。将 successor 输出后清除继承进度的规则直接套在本地 trail 上，会改变已测试的历史保留合同。目前没有证据显示本地 trail 已造成具体问题；无需因用途相似或长度相同而调整实现。

### 4. #356：大日志读取与批量/有界读取

**上游来源与证据状态**

- [Issue #356](https://github.com/NanmiCoder/dsh-agent-teams/issues/356) 的一手正文标题为 “Unbounded session-log reads (ownEvents) stall the host and spike memory”。作者称上游 `lib/harness-compat.js:199-200` 对 `ownEvents()` 读取整个 session log，并以其一条 62 MB / 约 46k events session 为例，报告 RSS 从约 174 MB 升至 1.4 GB 后回落、event loop 最长停顿 188 秒；作者称 bounded reads 为几十毫秒量级，并建议用 `snapshotEvents(from,toExclusive)` 分段处理 recent/seed/targeted scans。
- **作者报告的数值与影响仅是 issue 作者在其环境中的测量，不是本地事实或 DSH 官方承诺。** 本次独立复核已读取 [Issue #356 页面正文](https://github.com/NanmiCoder/dsh-agent-teams/issues/356)：作者称一条 62 MB / 约 46k events session 上 RSS 从 174 MB 升至 1.4 GB 后回落至 167 MB，event-loop stall 最高 188 秒；同一日志的 bounded read 为几十毫秒。Issue 链接到 [LoveDoLove fork commit `22a21b4`](https://github.com/LoveDoLove-Forked-Projects/dsh-agent-teams/commit/22a21b4309f428768f3dc9c642ba4556b6df6d20)，本次独立复核读到该 commit 页面及其可见 diff，其中 `findOwnSessionEvent` 通过 `snapshotEvents` 按 256 条分段扫描，并调整 mailbox 用途；它是 fork 的 commit，不代表已合并进 NanmiCoder 上游。这里原先“提取额度耗尽”的说法仅适用于 M2 编写阶段的抓取记录，不代表本次无法访问。

**本地对应证据**

- [`src/harness-compat.ts`](../src/harness-compat.ts#L359-L366) 当前 `sessionOwnEvents` 对现代 host 调用整个 `ownEvents()`；旧 host 对完整 `events` 做 `slice(seedLength)`。没有 `snapshotEvents` 分页或边界参数。
- 使用点包括 [`src/mailbox.ts`](../src/mailbox.ts#L194-L201) 从会话事件末尾向前寻找当前 turn/step 边界；[`src/members.ts`](../src/members.ts#L657)、[`src/members.ts`](../src/members.ts#L869)、[`src/members.ts`](../src/members.ts#L1184) 将全部 own events 交给 `foldSubagentDescriptor`；[`src/scheduler.ts`](../src/scheduler.ts#L792-L803) 取完整事件列表并按 baseline 累加 consult usage。
- 已安装的本地 `@deepseek-ai/dsh-session` 类型声明同时将 `snapshotEvents(fromSeq?, toSeqExclusive?)` 与 `ownEvents()` 标为 deprecated；对 `ownEvents()` 的说明称现有逻辑可暂留，但禁止新增调用（[`node_modules/@deepseek-ai/dsh-session/lib/types/index.d.ts`](../node_modules/@deepseek-ai/dsh-session/lib/types/index.d.ts#L215-L231)）。因此不能据此把 `snapshotEvents()` 当作受支持替代；类型声明也不证明所有支持中的 host 版本都实现兼容的有界读取接口。
- [`scripts/harness-compat-tdd.mjs`](../scripts/harness-compat-tdd.mjs#L253-L267) 验证未知 session log 合同要显式失败、legacy 排除 inherited prefix、modern `ownEvents` receiver 正确；没有有界读取测试。`scripts/consult-budget.test.mjs` 对 usage 的测试也没有验证批读或读取量。仓库没有本地大日志 RSS/延迟基准；不能从上游 issue 数字推算本地性能。

**判断：值得学习有界读取的方向；不直接复制 fork patch。** 本地确有多处全量 `ownEvents()` 入口，且当前依赖也将 `ownEvents()` 标为 deprecated，但同一声明禁止新增使用被标 deprecated 的 `snapshotEvents()`，所以不能据此直接切换 API。应先核实适用于支持中 host 版本的受支持有界读取接口，再检查 mailbox 边界查找能否遇到目标后停止，以及 descriptor folding 是否可由有限范围/索引获得所需结果。usage 计算需要完整覆盖 watermark 之后的新事件，改成分段读取须先证明不会漏算或重复计算。具体可用性、host 兼容面、性能收益均待本地 profiling 和测试；本任务不改代码，也不将 fork 的 256 条批次视为已验证参数。

## 总结与限制

| 材料 | 判断 | 当前差额 / 后续证据需求 |
|---|---|---|
| #345 | 值得学习：重演事件竞态与 handle dispose 顺序；本地实现不移植 | 本地已有定向测试，但以假 Agent/context 驱动；现有真实 Harness E2E 是否覆盖该精确竞态未知 |
| #301 | 值得学习：明确测 scheduler 重建后的 durable 去重；本地实现不移植 | 本地代码按稳定 ID 查 durable mailbox；现有 R1–R9b 未直接证明跨 scheduler 重建通知去重 |
| `handoffProgress` | 不将上游生命周期移植到本地 brief / progress trail；字段映射为 unknown | #372 页面称 bounded prior partial `output`；#369 页面称显式 worker progress note。两者与本地 captain `handoff` brief / member `progress_note` 的精确映射未核实；本地没有相关缺陷证据。#372 页面正文已读，`.patch` 返回 HTTP 422，未独立运行其验证 |
| #356 | 值得学习有界读取的方向；不复制 fork patch | 本地存在全量读取调用；无本地大日志性能基线，且不同调用有不同语义需求 |

本报告中的“值得学习”是后续验证/设计方向，不是新增需求承诺；“不采纳”也不意味着上游实现无效，只表示当前本地合同和已取得证据不足以支持照搬。未找到的资料、未运行的测试和未经本地量测的性能均保持未知。