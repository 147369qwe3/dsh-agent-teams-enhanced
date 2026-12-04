# 成员能力快照与任务级工具策略契约

本文规定 Enhanced Teams Slice A（member capability snapshot 与 drift 检测）和 Slice B（任务级 `toolPolicy` 收窄）的持久化、判定、展示与拒绝语义。本文是实现契约，不改变现有质量门禁的作者谱系或独立评审规则。

## 1. 术语与基线

- **声明值（declared）**：创建成员或任务时，经既有解析流程得到并向调用方承诺的值。
- **实际值（persisted actual）**：`team.json` 当前保存的对应值。漂移检测只读该记录，不从活动会话反向修补。
- **快照（snapshot）**：成员创建完成时一次性保存的能力描述。快照用于审计和 status 展示，不成为第二个执行 runtime。
- **漂移（drift）**：声明值与持久化实际值不一致，或缺少足够证据，导致系统不能证明二者一致。
- **owner**：部署配置的所有者。owner 通过既有 `toolPolicies` 声明可引用的策略；Captain、成员和任务只能引用这些策略 ID，不能提交内联 allow/deny 列表。
- **收窄（narrowing）**：任务权限是成员权限的子集。权限集合按具体可调用工具名比较，而不是只比较策略 ID。

现有行为是本契约的基线：成员路由按显式请求、插件配置、Captain 会话的优先级解析；`MemberToolPolicy` 只能来自 owner 配置；成员的 `toolFilter` 仍由既有 `resolveMemberToolFilter` 和 spawn 路径执行；独立评审仍按 `authorLineage`、历史作者完整性和 reviewer 身份校验。

## 2. 成员能力 snapshot

### 2.1 持久化形状

每个新成员必须持久化一个完整 snapshot。以下七个键必须全部存在。可以没有语义值的字段用 JSON `null` 明确表示“已检查且没有值”，不得通过省略键表达。

| 字段 | 类型 | 声明值来源 | 规范化与比较 | 缺失键的处理 |
| --- | --- | --- | --- | --- |
| `provider` | `string` | 成员路由解析后的 provider | 非空字符串，精确比较 | `not-persisted`，整体判为 `unverified` |
| `model` | `string` | 成员路由解析后的 model | 非空字符串，精确比较；`/` 是 model ID 的一部分 | `not-persisted`，整体判为 `unverified` |
| `reasoningEffort` | `string \| null` | 目标 provider/model 解析后的 effort | effort ID 精确比较；目标没有显式/default effort 时为 `null` | `not-persisted`，整体判为 `unverified` |
| `toolPolicy` | `string \| null` | 成员选择的 owner-declared 策略 ID | ID 精确比较；未选择命名策略时为 `null` | `not-persisted`，整体判为 `unverified` |
| `expert` | `string \| null` | 成员创建时已解析的 expert slug | slug 精确比较；未选择 expert 时为 `null` | `not-persisted`，整体判为 `unverified` |
| `executionPromptDigest` | `string \| null` | 最终生效的成员 execution prompt | 有 prompt 时保存小写十六进制 SHA-256；确实无 prompt 时为 `null`。不持久化明文副本 | `not-persisted`，整体判为 `unverified` |
| `capturedAt` | `number` | snapshot 写入时刻 | Unix epoch 毫秒，必须为有限正整数；只校验存在与格式，不与当前时间做相等比较 | `not-persisted`，整体判为 `unverified` |

`null` 与缺失键含义不同：`null` 证明创建时已捕获“无值”；缺失键表示旧记录或损坏记录没有持久化证据。不得把缺失键补成 `null` 后再报告 matched。

`provider` 和 `model` 描述创建时解析出的主路由。既有 fallback 的 `activeProvider`/`activeModel` 切换不改写该 snapshot，也不单独构成 drift；若将来需要审计 active route，应另立契约。

### 2.2 逐字段 drift 判定

每个字段独立判定，成员级结果取最严重状态：`overridden` 高于 `unverified`，`unverified` 高于 `matched`。`not-persisted` 是 `unverified` 的原因码和展示标签，不是“通过”状态。

| 声明侧 | `team.json` 实际侧 | 字段结果 | status 必须展示 | 是否自动修复 |
| --- | --- | --- | --- | --- |
| 有规范值 | 键存在且规范值相等 | `matched` | 字段可简写为 matched | 否 |
| 有规范值 | 键存在但规范值不同，包括一侧为 `null` | `overridden` | 字段名、declared、actual、`overridden` | 否 |
| 有规范值 | 键不存在 | `unverified` | 字段名、declared、actual=`not-persisted`、`unverified` | 否 |
| 声明侧本应产生值但声明证据不存在 | 任意 | `unverified` | 字段名、declared=`unverified`、actual 值或 `not-persisted` | 否 |
| `capturedAt` 已持久化 | 类型错误、非有限数或非正整数 | `unverified` | `capturedAt`、actual、reason=`invalid-persisted-value` | 否 |
| digest 声明可重算 | digest 格式合法但与重算值不同 | `overridden` | `executionPromptDigest`、declared digest、actual digest | 否 |
| digest 声明无法重算 | digest 存在或不存在 | `unverified` | reason=`declaration-unavailable` 或 `not-persisted` | 否 |

比较必须逐字段完成，不能因 `provider`/`model` 相同就跳过其他字段。所有 drift 诊断均不得自动修复。发现 `overridden`、`unverified` 或 `not-persisted` 时：

1. `agent_teams_status` 的结构化结果必须包含成员级结论和每个非 matched 字段的详情。
2. 文本 render 必须显式出现 `drift overridden` 或 `drift unverified`；缺失键还必须出现 `not-persisted`。
3. status 是只读诊断。不得回填 `team.json`、重启成员、改路由、改策略、改 prompt 或更换 expert。
4. 漂移不伪装成 spawn 失败，也不绕过既有任务调度。是否阻断后续动作必须由具体写入/执行入口按本契约判断。

## 3. 任务级 `toolPolicy`

### 3.1 声明和持久化

任务可以省略 `toolPolicy`。若提供，只能是 owner 已在既有 `toolPolicies` 中声明的策略 ID；任务不能携带内联 `allow`、`deny` 或 `toolFilter`。未知、空白、已删除或无法解析的 ID 必须拒绝，不能降级为无策略。

任务一旦有 assignee，任务策略必须相对该成员的已解析成员策略做收窄校验。未分配任务可以保存策略 ID，但在 claim、assign、reassign 以及执行 admission 时都必须针对当时成员重新校验。Captain 作为 assignee 时不使用成员策略收窄功能；向 Captain 指定任务级 `toolPolicy` 必须拒绝，避免把成员策略误当 Captain 沙箱。

### 3.2 有效权限与子集规则

令 `M` 为成员现有策略和既有 Captain-only/depth 限制解析后的可调用工具集合，`T` 为任务策略解析后的可调用工具集合。合法任务的有效权限为：

```text
effectiveTools = M ∩ T
```

任务策略必须满足 `T ⊆ M`。交集公式用于形成合法收窄后的有效权限，不能用来吞掉非法放宽请求。只要 `T` 请求了任一不在 `M` 中的工具，该写入或 admission 就必须 fail closed，任务不得开始，且必须留下 trace。

对 allow/deny 两种策略都按最终具体工具集合判定：

- 任务 allow-list 中出现成员不可见工具，是放宽请求。
- 任务 deny-list 不能撤销成员 deny、Captain-only deny 或深度限制；任何能使任务集合超出 `M` 的解释都按放宽请求拒绝。
- 四个成员协调工具仍遵守既有 `resolveMemberToolFilter` 不变量。任务策略不能借由重述 allow-list 恢复成员层已拒绝的工具。
- 成员未选择命名 `toolPolicy` 时，`M` 仍是既有默认成员 filter 解析出的权限，而不是“无限权限”。任务策略仍须为该 `M` 的子集。
- 同一个任务 reassign 给另一成员时必须重算并重新验证，不得复用前一成员的有效 filter。

### 3.3 fail closed 与 trace

以下入口必须先校验再持久化状态转换：create（已有 assignee 时）、assign、reassign、claim 和执行 admission。失败时不得静默删除工具、忽略任务策略、启动成员执行、递增有效 attempt，或自动修改成员策略。

每次拒绝至少记录以下 trace 数据：

| trace 字段 | 要求 |
| --- | --- |
| `event` | 固定为 `task-tool-policy-rejected` |
| `teamId` / `taskId` | 团队和任务标识；create 尚无 taskId 时记录拟分配 ID 或 `null` |
| `member` | 拟执行成员名 |
| `memberPolicy` | 成员策略 ID；未选择命名策略时为 `null` |
| `taskPolicy` | 请求的任务策略 ID |
| `reasonCode` | 下表中的稳定代码 |
| `requestedExtraTools` | 放宽请求涉及的排序后工具名；非放宽类拒绝可为空数组 |
| `at` | Unix epoch 毫秒 |
| `operation` | `create`、`assign`、`reassign`、`claim` 或 `admission` |

trace 不包含 execution prompt 明文或其他密钥材料。status 至少展示任务最后一次拒绝的 `reasonCode`；该 trace 必须完整保留。

trace 的落盘位置是团队目录下的 `tool-policy-rejections.jsonl`（每行一条 JSON，追加写），不是宿主会话事件流。宿主 `KNOWN_SESSION_EVENT_TYPES` 白名单不含任何 `agent-teams/*` 类型（`src/events.ts:33-54` 对未登记类型只写 debug 后丢弃），因此把 trace 写进会话事件会在真实部署里静默消失。`team.json` 必须逐字节不变：拒绝不是状态。

## 4. 稳定拒绝理由码

| reasonCode | 触发条件 | 对外结果 |
| --- | --- | --- |
| `TASK_TOOL_POLICY_UNKNOWN` | 任务引用的策略 ID 不在 owner 配置中，或已无法解析 | fail closed；任务不进入执行 |
| `TASK_TOOL_POLICY_EMPTY` | 调用方显式提交空白策略 ID | fail closed；不得视为省略 |
| `TASK_TOOL_POLICY_OWNER_REQUIRED` | 任务引用的不是 owner-declared 策略，或提交内联 allow/deny/filter | fail closed |
| `TASK_TOOL_POLICY_ASSIGNEE_REQUIRED` | 需要完成成员相对校验但没有可确定的成员 | fail closed 于 claim/admission；create 可保持未分配 pending |
| `TASK_TOOL_POLICY_CAPTAIN_UNSUPPORTED` | 带任务策略的任务分配给 `captain` | fail closed |
| `TASK_TOOL_POLICY_MEMBER_UNVERIFIED` | 成员策略或其持久化 filter 缺失/损坏，无法证明任务是子集 | fail closed，不猜测默认值 |
| `TASK_TOOL_POLICY_WIDENING` | `T ⊄ M`，任务请求成员不可调用的工具 | fail closed，并填充 `requestedExtraTools` |
| `TASK_TOOL_POLICY_RESOLUTION_FAILED` | 已知策略无法规范化为可比较的最终工具集合 | fail closed；保留底层错误摘要但不用它替代稳定码 |

## 5. status 展示要求

status 的结构化成员项必须增加 snapshot/drift 信息；文本 render 必须让 Captain 不查看原始 `team.json` 也能区分：

- `snapshot matched`：七个键均有持久化证据，逐字段比较通过。
- `drift overridden`：至少一个字段实际值与声明值不同；列出字段。
- `drift unverified`：没有不一致证据，但至少一个字段无法验证；缺失键显示 `not-persisted`。
- 同时存在不一致和缺失时，成员级结论为 `overridden`，但仍逐项展示所有 `unverified/not-persisted` 字段，不能被严重级汇总吞掉。

任务项必须显示任务 `toolPolicy`（若有）、当前校验状态，以及最后一次 fail closed 的稳定 reasonCode。status 仅报告，不自动修复任何记录。

## 6. 必须覆盖的负向用例

1. **声明不一致**：分别篡改 `provider`、`model`、`reasoningEffort`、`toolPolicy`、`expert`、`executionPromptDigest`，每项均得到 `overridden`；status 同时显示 declared 和 actual，且 `team.json` 未被改写。
2. **字段缺失**：对七个 snapshot 键逐个删除。每项均得到 `unverified` 和 `not-persisted`，不得报告 matched，也不得自动补 `null` 或当前值。
3. **未知策略**：create/assign/reassign/claim/admission 遇到未知或已删除任务策略 ID，返回 `TASK_TOOL_POLICY_UNKNOWN`，不降级执行，并留下 trace。
4. **放宽请求**：成员拒绝工具 `x`，任务策略请求 `x`。返回 `TASK_TOOL_POLICY_WIDENING`，`requestedExtraTools` 包含 `x`，任务未启动；不能只做交集后静默继续。
5. **非团队 subagent 不受影响**：通过普通 `subagent`、`subagent_fork` 或其他非 AgentTeams 路径启动的代理不读取任务 `toolPolicy`，其 schema、filter 和运行行为保持不变。
6. **显式 null 与缺失不同**：`reasoningEffort/toolPolicy/expert/executionPromptDigest` 为合法 `null` 时可 matched；删除同一键后必须 `unverified/not-persisted`。
7. **重分配重新校验**：任务对成员 A 是合法子集，重分配给更窄的成员 B 后成为放宽请求；reassign fail closed，不能沿用 A 的有效 filter。
8. **成员证据不足**：旧成员缺少策略/filter 持久化证据时，带任务策略的 claim/admission 返回 `TASK_TOOL_POLICY_MEMBER_UNVERIFIED`，不得推断其权限。
9. **Captain 边界**：带任务策略的任务分配给 Captain，返回 `TASK_TOOL_POLICY_CAPTAIN_UNSUPPORTED`，Captain 的全局工具不被成员策略改写。
10. **独立评审不回归**：任务策略字段不改变 `authorLineage`。作者本人仍不能评审自己的写入链；历史作者不完整仍 fail closed。

## 7. 明确不做

本 Slice 不包含以下改动：

- 不改变成员 spawn 时既有 `toolFilter` 运行时行为，不替换 `resolveMemberToolFilter`，不改变 `startContinuable({ toolFilter })` 的现有职责。
- 不新增 AgentTeams 工具或全局工具。
- 不修改 UI 组件；可见性通过现有 `agent_teams_status` 的结构化结果和文本 render 提供。
- 不改普通 `subagent`、`subagent_fork` 或其他非团队 subagent 工具及其策略。
- 不引入第二个 runtime、旁路执行器或任务专用子代理系统。
- 不自动修复 snapshot、`team.json`、成员路由、成员策略或任务策略。
- 不改变质量门禁的 `authorLineage`、独立 reviewer 判定、历史作者完整性要求和 review/repair 流程。
