# Agent 编排开源项目对照：怎样让 Agent Teams 更值得托付

调研日期：2026-12-05  
范围：只读比较 DSH Agent Teams 插件与 OpenHands、LangGraph、CrewAI、AutoGen 的官方公开资料；不是全 GitHub 市场普查，不改插件实现。外部页面按本次访问时可见内容记录，未显示更新日期的资料不推断发布日期。

## 结论先说

当前插件并不缺一个“Superagent/总控 Agent”。它已经有 Captain 动态拆 DAG、持久任务与 attempt、失败后的 repair/review、多级证据门禁、可选 worktree 与主树复验、团队归档和有界 consult。多数被比较项目提供的是**更底层的图执行原语、可嵌入的 agent runtime，或面向人的控制台**；它们有些在暂停恢复、运行隔离、过程可观察性上更值得参考，但不能直接替代插件现有的质量交付链。

**差异不在“有没有多 Agent 编排”，而在可靠性重心。** 这个插件在任务合同、独立审查、证据绑定和合并后复验上，已经比多数通用框架的默认抽象更贴近“交付可核验”；但在 OS 级执行隔离、长时间离线后的自主恢复、跨进程并发，以及风险动作的确认策略上还不够硬。换句话说，不必追着别人的 agent 模式重写，值得补的是运行边界和失败时仍可解释、可恢复的保障。

如果目标是“更放心地把任务从规划到收尾交给队长”，优先补的不应是更多 agent/角色，而是把信任闭环做扎实：

1. **收尾必须交代所有未决事项。** 现有门禁会挡住未解决的 high/blocker finding，但 completion 代码允许低/中 severity 的未解决 finding 跟着 `pass` 完成；交付判定应要求每条 finding 有明确 disposition（修复、接受风险、延期/阻断），并列进最终摘要。
2. **把掉线/重启恢复变成可验证的生命周期。** 当前调度事件驱动，队长恢复或查询状态后才做冷恢复；同一团队文件锁仅限单进程。借鉴图运行时的 checkpoint/retry 思路，设计宿主重启、成员中断、重复派发、重试副作用的故障矩阵，并保证恢复不把同一副作用悄悄执行两次。
3. **让权限边界和自主度成为显式策略。** 工具策略只控制工具可见性，worktree 隔离工作目录但不是 OS 沙箱。借鉴 OpenHands 的 confirmation policy / Docker runtime 区分，设计“可自动做什么、什么操作必须暂停或由人确认”的风险档位；若宿主没有真正的执行隔离接口，就明确标成软边界，不宣传成硬沙箱。
4. **把过程 trace 与交付证据分开。** OpenTelemetry/结构化日志适合解释 agent 做过什么；它们本身不证明产物正确，也不是不可篡改审计。保留现有机器门禁，把操作轨迹、证据绑定和最终结论分层呈现。

这几项中，第一项是最小且最直接的近期增量；第二、三项需要先做边界设计和故障测试，不建议直接大改执行架构。

## 当前插件基线：已经有的，不要重复造

本地基线按当前工作区文档和源码核对：

- Captain 按目标动态规划；DAG 只在上游 `completed` 后解锁下游，可并发派发互不依赖的 ready tasks；每次 attempt 有唯一 ID，改派先撤销旧 attempt，避免迟到结果覆盖新结果。见 [`docs/usage.md`](usage.md#L43-L45)、[`docs/quality-gates.md`](quality-gates.md#L28-L36)。
- 质量 kind 有结构化合同、验证命令、验收证据、独立 review、repair/下一轮 review；status 会报告门禁计数、coverage、交付 blockers/warnings 与归档提醒。质量门禁是现有强项，不是新方向。见 [`docs/usage.md`](usage.md#L43-L45)、[`docs/quality-gates.md`](quality-gates.md#L89-L107)。
- worktree 可选；落地会合并成员分支并在主工作区重跑已完成的 verification，失败回滚合并。见 [`docs/worktree-design.md`](worktree-design.md#L3-L17)、[`docs/worktree-design.md`](worktree-design.md#L72-L80)。
- bounded consult 已有任务引用白名单、输出 schema、turn/token/deadline 预算、可选 allowed tools 和 trace；但 token 预算不是硬实时额度，压缩摘要 drift 与原子 handoff 尚未实现。见 [`docs/consult-envelope-contract.md`](consult-envelope-contract.md#L5-L13)、[`docs/consult-envelope-contract.md`](consult-envelope-contract.md#L51-L71)、[`docs/consult-envelope-contract.md`](consult-envelope-contract.md#L167-L175)。
- 归档保留完整任务图、邮箱与交付摘要；运行时的重要限制是：队长离线时不会常驻轮询恢复成员；同一团队的文件状态只在当前进程内串行化；成员仍可拥有宿主完整工具集，工具策略并非 OS 隔离。见 [`docs/usage.md`](usage.md#L18-L20)、[`docs/usage.md`](usage.md#L31-L45)、[`docs/usage.md`](usage.md#L151-L161)。

### 一个可直接落地的门禁细节

`src/qg-create-completion.ts:340-350` 在 review/requirements 完成时要求 `verdict=pass`，并只拒绝仍未解决的 high/blocker findings。`src/qg-delivery.ts:244-355` 的交付计算检查任务终态、独立 review、证据/范围覆盖、审计缺口等；它没有逐条要求所有未解决 finding 必须被处置。因此，“finding 数为零”不应被当前契约误读为交付前提；但如果目标是放心托付，最终交付应明确列出未决低/中项，不能让它们消失在 `pass` 后面。这个收尾方向与前一轮插件研究已有的“四段式交付 + 异常去向”一致，不是新建一套门禁；见 [`docs/research-2026-12-04.md`](research-2026-12-04.md#L93-L104)。

## 开源项目对照

| 项目与层级 | 官方资料确认的机制 | 对 Agent Teams 的启发 | 不可外推的边界 |
|---|---|---|---|
| **OpenHands / Agent Canvas**：自托管控制台与多种 agent backend | 当前仓库 README 展示 Agent Canvas 1.49.0 示例，支持本地/远程/云端 backend 和自动化；无 sandbox 模式会让 agent-server 直接访问安装机文件系统，Docker conversation runtime 可让每个对话使用独立容器/Agent Server/tools。[当前仓库 README](https://github.com/OpenHands/OpenHands)；SDK 另有可配置 AlwaysConfirm/NeverConfirm/ConfirmRisky、暂停恢复、conversation persistence 与 tracing。[Security](https://docs.openhands.dev/sdk/guides/security.md)、[Pause/resume](https://docs.openhands.dev/sdk/guides/convo-pause-and-resume.md)、[Persistence](https://docs.openhands.dev/sdk/guides/convo-persistence.md)、[Observability](https://docs.openhands.dev/sdk/guides/observability.md)。自定义 Stop hooks 可以让 lint/test 失败阻止运行完成。[Hooks](https://docs.openhands.dev/openhands/usage/customization/hooks.md) | 把“确认策略”“执行隔离”“可暂停/恢复”“完成前项目级检查”当作不同的控制面，不要揉成一个 agent prompt。为不可逆动作设置明确的暂停/确认规则；对写代码成员尽量用真正容器/执行器边界，而不是只依赖 worktree。 | 目前产品 README 与 SDK 文档不是同一抽象层；SDK 文档未证明 Agent Canvas 当前默认确认策略。README 的 Docker 对话隔离不能推出外层服务、共享挂载目录也被隔离。旧 Runtime Architecture 页面明确标记 legacy，不能据它推当前默认。未核实 K8s 的具体安全默认值，也不把 hooks 当独立代码正确性证明。 |
| **LangGraph**：低层 stateful graph runtime | 以 state、nodes、edges、conditional routing 与动态 fan-out 组成图；interrupt 可暂停并在 checkpointer/thread_id 上恢复；内存 saver 重启会丢状态，持久后端需部署配置。Retry 是 at-least-once 语义，节点可能重跑，副作用要由应用保证幂等。[Overview](https://docs.langchain.com/oss/python/langgraph/overview)、[Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)、[Interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts)、[Fault tolerance](https://docs.langchain.com/oss/python/langgraph/fault-tolerance) | 借鉴可恢复工作流的“检查点 + 明确恢复输入 + 幂等副作用”设计；对插件建立重启、重试和重复调用测试，而不是只验证 DAG 状态能写回磁盘。 | LangGraph 给的是图执行原语，不等于自动任务规划、独立验收或人类审批系统。interrupt 后节点从头执行，不能假设暂停点之前的外部操作只发生一次。trace/评估工具不等于不可篡改审计。检索到的 docs 页面未显示更新时间；文档中部分能力有版本门槛（例如 response schema ≥1.2.12、若干 timeout/error handlers ≥1.2），不要把门槛写成全版本能力。 |
| **CrewAI v1.15.50**：Crews/Flows 编排框架 | Crews 有 sequential/hierarchical process；Tasks 支持 expected output、guardrails/retries、结构化输出和可选 human input；Flows 提供事件/状态/分支；checkpointing 支持 JSON/SQLite 与续跑，但自动 checkpoint 失败是 best-effort，会记录错误后继续。[Release v1.15.50](https://github.com/crewAIInc/crewAI/releases/tag/1.15.50)、[Tasks](https://docs.crewai.com/v1.15.50/en/concepts/tasks)、[Processes](https://docs.crewai.com/v1.15.50/en/concepts/processes)、[Flows](https://docs.crewai.com/v1.15.50/en/concepts/flows)、[Checkpointing](https://docs.crewai.com/v1.15.50/en/concepts/checkpointing) | 借鉴 checkpoint 失败的显式观测与恢复状态展示；结构化输出/guardrail 可用于约束交接格式，但最终仍由插件现有 evidence/review gate 判定。 | CrewAI 文档页面明确版本 v1.15.50，官方 release tag commit 为 `4a8b2e5`，页面未显示发布日期。`max_steps` 是 prompt 约束，不是硬执行上限；guardrail/JSON schema 证明格式或规则符合，不证明内容真实、修改完整或可交付。官方 AMP 产品层的 RBAC/集中观测能力不能算成开源框架本身能力。 |
| **AutoGen 0.4**：AgentChat Teams + Core 事件模型 | Team 有 round-robin、selector、swarm、Magentic-One、GraphFlow 等模式；提供 save/load state、终止条件、logging/OpenTelemetry。Human-in-the-loop 文档警告：团队运行中阻塞等待用户会处于不稳定状态，无法保存/恢复；更适合结束本轮、应用持久化状态、收到反馈后再继续。[Teams](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/tutorial/teams.html)、[HITL](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/tutorial/human-in-the-loop.html)、[State](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/tutorial/state.html)、[Tracing](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/tracing.html) | 可参考“run 终止 → 存储 → 外部反馈 → 续跑”的人机交互生命周期；区分运行时消息日志和可核验交付证据。 | 官方 GitHub README 已标记 Archived，并明确不再提供 bug/security fixes、功能开发或支持，建议新项目转 Microsoft Agent Framework。[README](https://github.com/microsoft/autogen) 因此不建议把 AutoGen 当新功能的主实现模板。其 state API 是序列化原语，持久后端由应用承担；默认 state 也未必包含自定义 agent 的内部状态。此次未核实其工具沙箱/硬权限门禁，不作不存在的推断。 |

### 这些项目共同说明了什么

- **框架的“恢复”不是恰好执行一次。** LangGraph retry/interrupt 可重跑节点；CrewAI 自动 checkpoint 失败可继续；AutoGen 状态存储由应用承担。插件需要定义“恢复后哪些动作可重试、哪些需要先确认”，尤其是提交、发布、删除、外部 API 写入等副作用。
- **工具可用性不等于安全边界。** OpenHands 明确区分无沙箱与 Docker runtime；CrewAI 的 code execution 需要显式启用，Docker 和直接执行的风险不同。当前插件的 `toolPolicy` 只控制可见工具，`worktree` 也不是阻止命令越界的 OS 沙箱。见 [`docs/quality-gates.md`](quality-gates.md#L100-L113)。
- **可观测性不等于质量证明。** OpenTelemetry、trace、日志适合追因与性能诊断；输出 schema、guardrail 和模型评分适合检查格式/规则或辅助判断。只有独立 review 绑定的当前产物字节、可重跑验证和明确的交付判定，才接近插件现有门禁的证据链。
- **自动化不必等于零人类控制。** 更可信的目标是可配置的自主度：可逆、低风险工作可以自动拆解和执行；涉及凭证、生产系统、外部发布、不可逆删除时则按用户策略暂停。不是所有计划都要反复问人，也不是一次“同意”就把所有副作用都放开。

## 给下一阶段的建议排序

### P0：未决 finding 的收尾与 disposition（小改，优先）

在不改变现有 severity 语义的前提下，要求最终交付列出所有未解决 finding，并明确它们属于“接受风险 / 推迟并有负责人 / 阻断交付 / 已修复并复核”。若交付视图无法判断，就显式 warning，不能只打印 `pass`。加一条回归测试：低/中 severity finding 未解决时，交付报告不能遗漏它；高/blocker 仍维持现有硬阻断。与已有四段式交付方向合并，不另建独立审查器。

### P1：恢复与重试的信任测试（先设计，再实现）

建立故障矩阵：宿主重启、Captain 暂离、成员进程中断、同一团队双进程读写、超时/限流、重试时已有外部副作用。对每类定义持久状态、谁有权恢复、attempt 如何轮换、是否允许自动重试、重复副作用如何防护、用户能看到的状态。优先补跨进程并发一致性/原子状态写入与可恢复测试；是否引入外部数据库，先用实际风险和部署能力决定。

### P2：按风险定义执行边界与自主度（先做设计/原型）

明确 read / workspace write / network or credential access / external irreversible action 的能力档位。每档说明：工具可见性、文件/网络边界由谁强制、何时暂停、确认是否可配置。能由宿主执行器或容器强制的才称“硬边界”；插件内的 `toolPolicy`、提示词和完成时 `changedPaths` 审计应继续标为策略/审计。确认 OpenHands 的思路，不照搬它的产品控制台。

### P3：运行轨迹到交付摘要的连线（中等）

统一呈现派工、attempt、工具拒绝、重试、验证、review、land 的关键事件及引用；把长 trace 的轮转/归档策略和历史查阅一起设计。分清“发生过什么”（trace）与“为什么可交付”（artifact-bound evidence）；不要为了追求可观测性把已有日志包装成不可篡改审计。

## 范围与时效说明

- 这是四个有代表性的官方项目对照，不是 GitHub 排名或穷尽式市场调查；按编排层级、运行时生命周期、执行边界和交付证据作比较。
- 检索日期为 2026-12-05，不代表各官方文档最后更新日。CrewAI 固定对照 v1.15.50；AutoGen 页面标 0.4 且上游仓库 archived；LangGraph 页面未见更新时间且部分机制有版本门槛；OpenHands 当前 README 指向 Agent Canvas，并展示 1.49.0 镜像示例，不能把旧 SDK/runtime 文档默认外推到产品。
- 没有逐一审读这些项目的完整源码、测试套件或部署配置；除官方文档明确写出的执行行为外，不推测沙箱默认值、审批身份校验、不可篡改审计、交付保证或故障恢复 SLA。
- 本文只新增研究记录，不触碰并行会话正在开发的插件实现，也不把之前候选（经验记忆、diff preview、模型档位等）冒充本轮发现。
