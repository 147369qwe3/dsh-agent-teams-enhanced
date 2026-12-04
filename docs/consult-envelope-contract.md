# Consult 信封契约（Slice C）

本文规定 Enhanced Teams 的 consult 信封（bounded consult envelope）：它如何声明一次有界协作、哪些输入被允许、何时必须终止，以及终止理由落在哪里。本文写的是**当前已实现**的行为；未实现的边界集中在第 9 节，不假装已经存在。

## 1. 术语与基线

- **信封（envelope）**：附加在一个任务上的显式契约，声明这次协作的输入引用、输出形状、预算和终止谓词。
- **引用（reference）**：`taskId` 或 `taskId:attempt` 形式的字符串，指向团队内的任务。只有被引用的任务的结果可以当作证据。
- **预算（budget）**：`maxTurns` 必填，`deadline`/`tokenBudget`/`costBudget` 可选。`maxTurns` 限制该任务可以消耗的 attempt 数。
- **终止（termination）**：信封失效时必须落到确定终态，而不是静默跳过。
- **trace**：终止或派发的持久记录，写在团队目录的 `consult-trace.jsonl`。

基线行为不变：没有信封的任务完全沿用既有调度、依赖展开、质量门禁与审计逻辑。信封只对声明了它的任务生效。

## 2. 信封结构

以下字段全部在 `src/types.ts` 的 `ConsultEnvelope` 中定义，由 `src/state.ts` 的 `isConsultEnvelope` 校验。校验不通过时整个信封无效。

| 字段 | 类型 | 必填 | 校验 |
| --- | --- | --- | --- |
| `version` | `string` | 是 | 必须严格等于 `'0.1.0'` |
| `references` | `string[]` | 是 | 非空数组，每个元素为非空字符串；`taskId` 或 `taskId:attempt`，attempt 必须是非负安全整数 |
| `outputSchema` | `object` | 是 | 非 `null` 的普通对象（record），内容不做结构校验，原样传给成员 |
| `allowedTools` | `string[]` | 否 | 若存在必须是非空字符串数组；实际允许集 = 本字段 ∪ 四个团队协议工具（`claim_task`/`update_task`/`send_message`/`status`） |
| `budget.maxTurns` | `number` | 是 | 非负安全整数 |
| `budget.deadline` | `string` | 否 | 若存在必须是可解析时间；不可解析在派发时判为 `invalidEnvelope` |
| `budget.tokenBudget` | `number` | 否 | 若存在必须是非负有限数 |
| `budget.costBudget` | `number` | 否 | 若存在必须是非负有限数 |
| `cancel.reason` | `string` | 否 | `cancel` 存在时必填且非空 |
| `cancel.predicate` | `string` | 否 | `cancel` 存在时必填且非空 |
| `trace` | `object` | 是 | record，`reasonCode` 非空字符串；`parentSession`/`childAttempt`/`profileDigest`/`toolDigest` 若存在必须是非空字符串 |

`consultEnvelope` 落在 `TeamTask` 上，与 `toolPolicy`、`capabilitySnapshot` 同级。`isTeamTask` 在读取 `team.json` 时会再次校验它，因此手工改坏的信封会让整个团队在重载时被判为损坏——这是有意为之，不是漏洞。

## 3. 入口与持久化

创建入口是 `agent_teams_create_task` 的可选参数 `consult_envelope`。

1. 工具参数在 schema 层是一个宽松对象（`type: 'object'`，不约束内部结构），因为宿主 schema 语言表达不了嵌套形状；真正的把关点是 `requireConsultEnvelope`（`src/tools.ts`）。
2. 校验发生在任务写入之前。非法信封直接抛错，`team.json` 逐字节不变，不会出现半写记录。
3. 校验通过后，信封原样写入 `TeamTask.consultEnvelope`，并随 `writeTeam` 落盘。

修改入口是 `agent_teams_edit_plan` 的 `update_task`：

4. `consult_envelope` 传对象＝整体替换；传 `clear_consult_envelope: true`＝摘除信封，同时清掉 `tokensConsumed` 与 `usageBaselineEvents`（重新变回无界任务，旧的用量不再属于任何预算）。两者同时出现时以 `consult_envelope` 为准。
5. 只在任务**仍 pending 且从未开始**时可改：`updatePlanBatch` 的 `update_task` 分支本来就要求 `status === 'pending' && attempt === 0 && reassigning !== true`。这是刻意复用而不是另开口子——咨询跑过之后再放宽它能读什么，等于追溯修改已判定回合所依据的证据。
6. `amend_task` 不接受信封：它面向质量契约，且对 `kind=work` 任务会被拒；把信封塞进去会让一条“改验收标准”的路径顺手改掉证据边界。

尚未开始（staged）团队是唯一能连续改两次信封的窗口：一旦批准，任务会被立刻派发，第二次修改会被 `has already started` 挡下。

## 4. 上下文过滤

信封声明“引用之外不算证据”。当前实现的覆盖面：

| 输入通道 | 状态 | 行为 |
| --- | --- | --- |
| 依赖结果（assignment prompt） | 已接入 | `src/scheduler.ts` 在构造 ticket 时按 `consultReferenceIds` 过滤 `dependencyOutputs`，未被引用的祖先结果不会进入提示词 |
| 提示词声明 | 已接入 | 信封段插在 “Completed dependency results” **之前**，先告诉成员证据边界，再给证据；无法提供结果的引用会列进 “Not available yet”，避免成员凭空编造 |
| 邮箱消息 | 已接入 | `src/mailbox.ts` 的 step 准入路径与调度器的 receipt-less 兜底路径都调用 `filterConsultMessages`；**只 ack 收窄后的集合**，被挡邮件保持未读（不 `discard`、不标 `readAt`），因此后续无界回合仍能读到它们 |
| 压缩摘要 | 未实现 | 摘要保留 `verdict` 并标注 drift 的规则尚未落地 |
| 工具参数 / 工具结果 | 已接入（拒绝即过滤） | `src/consult-runtime.ts` 在成员 agent scope 上装 `tools.guard()`；允许集外的调用被拒，于是既拿不到参数也不产生结果。拒绝写一条 `toolDenied` trace。边界由调度器按 attempt 发布到进程内状态，空闲/回滚时撤回 |

工具通道的三条实现约束：

1. `ToolGuard` 是同步的，不能读 `team.json`，所以调度器在派发前把允许集写进 `src/consult-runtime.ts` 的进程内 `Map`，并按 `agentId` 加 `taskId` 双重校验后才撤回（防止迟到的清理误删新 attempt 的边界）。
2. guard 只能收窄：宿主在 `tools/pre-execute` 之后按单调序评估 guard，因此本插件不会放宽成员原有的工具限制。
3. 信封没写 `allowedTools` 时**不装任何工具边界**——工具通道保持原状，信封仍约束 turns、证据与邮件。这样声明是可选的，不会让一个只想限预算的信封意外锁死工具面。

`agent_teams_status` 的读信视图同样按信封收窄：`member_inboxes` 报的是收窄后的条数，被挡下的部分单列 `held_back`。否则 `status` 会提供一个成员根本读不到的邮件计数，operator 据此判断“它在等消息”就会判断错。

未接线的“压缩摘要”在 `agent_teams_status` 中**不会**被报告为已生效，本文也不把它算作已完成。

## 5. 预算与取消谓词

派发闸门是 `consultDispatchGate`（`src/consult.ts`），在 ticket 构造时、`beginTaskAttempt` 之前执行。它返回五个稳定码：

| `reasonCode` | 触发条件 |
| --- | --- |
| `normal` | 允许开始本回合 |
| `invalidEnvelope` | `version` 不是 `0.1.0`；已消耗 turn/token 数不是非负整数；`deadline` 不可解析 |
| `turnExceeded` | `已消耗 turns >= budget.maxTurns` |
| `tokenExceeded` | `已消耗 tokens > budget.tokenBudget` |
| `deadlineExceeded` | `now > Date.parse(deadline)` |

判定顺序是 version → turns → tokens → deadline；“已消耗”取自 `consultConsumptionOf(task)`：

- turns＝`task.attempt ?? 0`，即该任务**已经**开始的 attempt 数。因此 `maxTurns: 2` 允许第 0 与第 1 次派发，第 2 次被拒。
- tokens＝`task.tokensConsumed`。**未测量过就是缺省**，此时不进入判定，而不是当成 0——把“没量过”读成“花了 0”会让第一次超支发生在预算之外。量过 0 与没量过在类型上可以区分。

token 记账方式（`src/harness-compat.ts` 的 `sumAssistantUsage` + `src/scheduler.ts` 的 idle 边）：

- 宿主每个 `assistant/message` 事件带 `usage`；优先取 `totalTokens`，否则 `inputTokens + outputTokens`。
- 采样发生在成员 `idle` 边：从上次水位（进程内 `Map`）读到本次结束，累加进 `task.tokensConsumed` 并落盘。**持久化在任务上**，因为“重启就归零的预算不是预算”。
- 水位是进程内的。首个 idle 边只采纳当前事件长度、不采样，因此一次进程重启最多丢一次测量，好过把成员整段历史记到当前 attempt 上。
- 只有 `sample.tokens > 0` 且该成员此刻确实持有带信封的活动任务时才计费；只改 token 也会触发 `writeTeam`（`dirty` 标记），不会被“状态没变”提前 return 吞掉。

`budget.costBudget` 在**声明期**就被拒绝（`requireConsultEnvelope`）：宿主暴露 token 用量但不提供任何按 provider 的定价，成本上限无法执行。一条测不了的预算比没有更糟——它会看起来像有界。

预算与取消的比较语义（`evaluateConsultBudget` / `evaluateConsultCancel`）：

- turns 用 `>=`，tokens 与 cost 用 `>`。
- 没有声明上限的维度永远不触发。
- `evaluateConsultCancel` 只处理 `unrecoverableError` / `requestedUnhandledTool` / `driftDetected` / `authorUnknown`；turn/token/cost 归预算函数，不重复触发。
- 没有 `cancel.predicate` 时默认谓词是 `unrecoverableError === true || requestedUnhandledTool === true`。

## 6. 派发终止语义

闸门拒绝时不允许“跳过并等待”：

1. 任务置为 `status: 'failed'`，`output` 写明 `consult envelope refused (<reasonCode>): <detail>`。
2. 清空 `attemptId`，成员回到 `idle`，`writeTeam` 落盘。
3. 追加一条 `reasonCode` 为拒绝码的 trace 行。
4. 记一条 `ctx.logger.warn`。

这样做的理由：任务留在 `pending` 会被调度器反复重试，而重试永远过不了闸门；团队成员看到的是“没有可运行任务”，operator 拿不到原因。

允许开始时，派发成功后追加一条 `reasonCode: 'normal'` 的 trace 行，`childAttempt` 记录本次 attempt id，`parentSession` 记录发起派发的 Captain 会话 id。

## 7. trace

trace 写在 `<stateRoot>/<teamId>/consult-trace.jsonl`，一行一个 JSON 对象。

| 字段 | 说明 |
| --- | --- |
| `event` | 固定 `'consult-trace'` |
| `teamId` | 团队 id |
| `taskId` | 任务 id |
| `attempt` | 该次尝试序号 |
| `reasonCode` | 派发结论（`normal` / `invalidEnvelope` / `turnExceeded` / `tokenExceeded` / `deadlineExceeded`）或运行期过滤结论（`contextFiltered` / `toolDenied`） |
| `at` | Unix epoch 毫秒 |
| `detail` | 可选，人读的原因说明（如被挡下的邮件条数、被拒的工具名） |
| `parentSession` | 可选，发起方会话 |
| `childAttempt` | 可选，本次 attempt id |
| `profileDigest` / `toolDigest` | 可选，profile 与工具面指纹 |

为什么不用 `appendTeamEvent`：本宿主的 `KNOWN_SESSION_EVENT_TYPES` 只登记了 62 个类型，其中没有任何 `agent-teams/*`。未登记类型的事件 append 会被静默丢弃——实测 265 个会话文件、285 MB 里搜不到一条 `agent-teams/task-created`。所以 trace 落文件，不落会话事件。

读取端 `readConsultTrace` 会跳过坏行而不是抛错：崩溃留下的半行不应让读取方整体失败。

运行期过滤写 trace 是**尽力而为**：写失败只 `ctx.logger.warn`，既不改写准入结论，也不会因此放行被挡的邮件或工具调用。

`consult-trace.jsonl` 与 `tool-policy-rejections.jsonl` 都按 `AUDIT_FILE_ROTATE_BYTES`（512 KB）轮转一代：追加会让文件超过上限时，先把现有文件改名为 `<name>.1` 再写新行。理由：这两个文件只被追加、插件从不回读尾部，无界增长只浪费磁盘并拖慢 `status` 的读取；保留一代足够回答“刚发生了什么”。轮转失败（只读挂载等）被吞掉，写入继续。

## 8. 正负样例

合法信封：

```json
{
  "version": "0.1.0",
  "references": ["t1", "t2:0"],
  "outputSchema": { "summary": { "type": "string" } },
  "allowedTools": ["read_file", "glob"],
  "budget": { "maxTurns": 2, "deadline": "2030-01-01T00:00:00Z", "tokenBudget": 5000 },
  "cancel": { "reason": "member crashed", "predicate": "unrecoverableError" },
  "trace": { "reasonCode": "normal", "parentSession": "captain-session-1" }
}
```

必然被拒的三种：

1. 缺 `references`、`outputSchema` 或 `budget.maxTurns` 之一 → `create_task` 抛 `consult_envelope is not a valid consult envelope`，任务不创建。
2. `version` 不是 `0.1.0` → 同上；若信封是从旧版本 `team.json` 读到的，`isTeamTask` 会把团队判为损坏。
3. `deadline` 写成无法解析的字符串 → 信封本身能落盘（`isConsultEnvelope` 只校验类型），但派发时被 `consultDispatchGate` 判为 `invalidEnvelope`，任务随即失败并留 trace。
4. `allowedTools` 写成非数组、或含空白字符串 → `isConsultEnvelope` 直接判无效，`create_task` 抛错，任务不创建。

## 9. 未覆盖清单

以下为已知缺口，任何一条都不应被描述为“已完成”：

- 压缩摘要的 drift 标注未实现，且在**本机**没有可实现的接口。宿主确实声明了压缩事件——`@deepseek-ai/dsh-session` 的 `KNOWN_SESSION_EVENT_TYPES` 含 `compaction/start`、`compaction/summary`、`compaction/end`、`compaction/prune`，`compaction/summary` 的载荷带 `shadowedSeqs`/`shadowedRange`/`summary`（见 `@deepseek-ai/dsh-api-session-controller` 的 `SessionEventMap` 声明）——但实测**不产生**：`D:\dsh-data\.dsh\sessions` 下 7 个会话目录、本工作区会话目录（265 文件）全文搜 `compaction/summary` 命中 0，本机压缩走的是外部压缩代理（billion-context），不经宿主这套事件。插件侧没有读取该代理摘要的接口，因此这一行不是“待接线”，而是“在当前宿主实现下无法接线”。若将来换成宿主原生压缩，`compaction/summary` 的 `shadowedSeqs` 就是判断“保留摘要引用了哪些被压缩任务”的现成依据。
- 工具通道的拒绝是“调用被拒”，不是“参数/结果被改写”：`filterConsultToolCalls` 仍只有纯函数与单测，没有接到 `tools/post-execute` 或 `projectContent`。也就是说，允许集内的调用，其参数与结果对成员完全可见——收窄靠的是“不让它调用”，而不是“调用了但遮住内容”。
- token 用量只在成员 `idle` 边采样：一个从不回到 idle 的成员在被终止前不会计费；进程重启会丢一次测量。这是有意的取舍，但它意味着预算不是硬实时配额。
- cost 完全没有度量依据（无定价数据），因此只做声明期拒绝，不参与运行时判定。
- 真正的 `handoff`（原子撤销 attempt 并恢复）按路线第 5 条后置，尚未开始。