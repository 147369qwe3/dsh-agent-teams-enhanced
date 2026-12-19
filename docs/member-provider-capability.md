# 成员 provider 能力契约与 `spawn` 启动失败定案

本文回答三件事：已批准团队 `mechanical-v01-closeout` 的成员为什么一个都没起来；`memberProvider` 的能力该按什么口径判定；已经 running 的团队怎样在不重建、不重新批准的前提下恢复。结论按源码、真实 `team.json` 和本机 DSH build 逐条给证据；推测的部分明确标为推测。

> **修订（T1-B，2026-12-19）：现代 host 的能力判据改为 `prepareContinuable`。** 本文 §1–§6 是 t2 阶段的记录，其中"现代 host 只接受 `provider.continuable === true`"的口径已被 T1-B 推翻：真实 `@deepseek-ai/dsh-subagent 0.2.1-rc.2` 的 `startActivation` 用 `provider.prepareContinuable === void 0 ? startExternal : startLocal` 判定，provider 类型根本没有 `continuable` 字段。新契约以 `prepareContinuable` 方法存在为准，`continuable === true` 仅作前向兼容，详见 §7。

## 1. 定案

**判 (b)：`spawn` 在本机 build 上是可续接的；失败来自插件里一条 legacy 能力校验，它在现代 host 上误炸。**

判定 (a)"该 build 的 spawn provider 真不支持续接成员"不成立，理由不是"provider 名字听起来对"，而是三处可核对的事实：

1. 本机 host 的 `startActivation` 实现只在 `provider.continuable === true` 时走 `manager.startLocal`，否则回落到 `provider.start`。`spawn` provider 类显式声明 `readonly continuable = true`，所以 host 侧不会拒绝它。
2. 该 build 的 asar 里 `prepareContinuable` 与 `startContinuable` 都是 0 命中。旧校验要求的前置条件在本机不存在——不是"spawn 缺这一项"，是**本机任何 provider 都不可能带这一项**。
3. 旧校验抛的是插件自己的文案（`agent-teams: provider ... does not support continuable members`），不是 host 的 `UNSUPPORTED_CAPABILITY`。错误发生在到达 host 之前。

### 1.1 失败现场

`D:\jxiexuanxingzhushou\.agent-teams\mechanical-v01-closeout\team.json`（mtime 2026-12-14 16:41:26）：

- `phase: "running"`，`approvedAt: 1797237613236`，6 个任务全部 `pending`。
- 3 个成员（`impl`、`verifier`、`acceptance-lead`）的 `id` 都是空串，`status: "idle"`——一个成员会话都没创建。
- `acceptance-lead.spawnError` 原文：

```text
Error: agent-teams: provider "spawn" does not support continuable members
```

栈逐层对应到源码：`spawnMember`（`lib/members.js:816`）← `tools.js:128` ← `withTeamLock`（`state.js:83`）← `dispatchMember`（`tools.js:83`）← `scheduler.js:524` ← `serializeMember`（`scheduler.js:299`）← `kickMember`（`scheduler.js:325`）← `kickTeam`（`scheduler.js:319`）← `tool-status.js:40`。

### 1.2 配置不是原因

`D:\dsh-data\.dsh\profiles\desktop\cordis.patch.yml:1154` 的 `agent-teams-enhanced` 行里 `memberProvider: spawn`（1163），另有 `memberMaxDepth: 0`、`maxMembers: 8`、`toolPolicies`。插件 zod default 也是 `spawn`。即：默认值与显式配置都指向 `spawn`，这条路由本身没有选错。

### 1.3 旧校验的实际形状

`HEAD 268a0d6` 的 `src/members.ts` 里，三条能力检查并排，只有第一条没做 host 形态门控：

```ts
// 旧代码（已删除）
if (provider.prepareContinuable === undefined) {
  throw new Error(`agent-teams: provider "${config.provider}" does not support continuable members`)
}
if (!usesManagedActivations(ctx.subagents) && !legacyCapabilities.persona) { ... }
if (!usesManagedActivations(ctx.subagents) && !legacyCapabilities.toolFilter) { ... }
```

后两条已经用 `!usesManagedActivations(...)` 判断"现代 host 不走 legacy 路径"，第一条却无条件执行。这不是设计取舍，是同一次改造里漏掉的一处。

### 1.4 本机 build 证据

- `D:\dsh\resources\app.asar`，243,496,048 字节，mtime 2026-12-12 19:11:06（`D:\dsh\version` 为 Electron 44.11.5）。
- `@deepseek-ai/dsh-subagent/src/index.ts`：`class SubagentRuntime extends TypertRemoteService`（198）；`startActivation` 重载在 261/268，实现 276–300：`const provider = this.expectProvider(spec.provider)`；`if (spec.childId !== undefined && provider.continuable !== true) throw new SubagentError('reserved child ids require a local backend', 'UNSUPPORTED_CAPABILITY')`；`if (provider.continuable === true) return manager.startLocal(spec, ...)`，否则 `provider.start(...)`（startExternal）。
- `@deepseek-ai/dsh-subagent/src/types.ts:295-332`：`SubagentProvider` 只有 `name`、`capabilities`、`inheritsParentContext`、`agentRouteDefaults?`、`continuable?: true`、`start?`；没有 `prepareContinuable`。
- `@deepseek-ai/dsh-subagent-spawn-in-process/src/index.ts:35-47`：`class SpawnInProcessProvider implements SubagentProvider`，`capabilities: { agentOptions, agentPreset, outputSchema, depthLimit }`，`inheritsParentContext = false`，`readonly continuable = true`；注册名默认 `spawn`。
- 结构化解码扫描（asar 头部 23,168 条目，含目录）：代码条目里 `prepareContinuable` 0 命中、`startContinuable` 0 命中；两个 legacy seam 在该 build 的代码中都不存在，唯一的创建 API 是 `startActivation`。
- 原始字节扫描（全文件 243,496,048 字节，未解码）：`prepareContinuable` 14 命中、`startContinuable` 2 命中。逐条定位后**全部**落在 DSH 自带的升级指南文档，无一条在可执行代码：`node_modules/@deepseek-ai/dsh/docs/upgrade-guide/README.md`（2）、`upgrade-guide/v0.2.1-alpha.1/subagent-activations/guide.md` 与 `guide.zh.md`（各 2）、`upgrade-guide/v0.2.3-alpha.4/subagent-continuable-provider/guide.md` 与 `guide.zh.md`（各 4）。后一份指南的原文本身写着该包*移除*了 `SubagentProvider.prepareContinuable()`、`ContinuableCreateRequest`、`ContinuableCreateSpec`，迁移方式为 `readonly continuable = true`——这些命中是迁移说明的散文/示例，不能当作"该 build 曾有 seam"的证据。
- 运行期实测（`cordis_inspect`，只读，DSH `0.3.0-rc.1`）：`subagents` 服务暴露的 `SubagentProvider` 声明只有 `name / capabilities / inheritsParentContext / agentRouteDefaults? / continuable?: true / start?`，没有 `prepareContinuable`；`registerProvider` 的契约描述写明"A provider that neither declares `continuable` nor implements `start` is rejected with UNSUPPORTED_CAPABILITY before registration"。所以"现代 host 可创建成员 = `continuable === true || typeof start === 'function'`"不是插件的私有定义，而是 host 注册期就在用的同一条判据。

> 方法与边界：结论以结构化扫描与运行期契约读取为准。原始字节命中是无效证据（文档/示例/三方串），只能说明"字符串出现在包里"，不能说明有可调用入口。实例级字段值（`getProvider('spawn').continuable`）本轮未直接探针——`cordis_inspect` 只暴露签名，不能调用业务方法；这一点在 t3 的真 host 探针里补。

### 1.5 插件侧现状

工作树里（未提交）已经有一版修复：

- `src/harness-compat.ts:148-150`：`usesManagedActivations` 用 `typeof runtime.startActivation === 'function'` 判定 host 形态。
- 同文件 160-169：`memberProviderRejection(runtime, provider)` 在现代 host 直接放行，只在 legacy host 检查 `prepareContinuable` / `persona` / `toolFilter`。
- 同文件 171-185：`startMember` 在现代 host 反射调用 `startActivation`（`delivery: 'parent'`），legacy host 才要求 `startContinuable`。
- `src/members.ts:946-968`：先查 provider 是否注册，未注册时报可用列表；再用 `memberProviderRejection` 报缺哪项能力；`member.id` 在 1011 由 `start.childId` 写回。

这版代码已打进候选包（`D:\dsh-data\_agent-teams-candidate\pkg\package\lib\harness-compat.js:55/66`、`lib/members.js:818`，mtime 17:04:12）。运行中的 DSH 进程启动于 16:37–16:40，早于这次重建，模块缓存里很可能仍是旧代码——这是"包已修好但现场仍报旧错"的最可能解释，也是恢复前必须先确认的一点。

### 1.6 为什么测试没抓到

所有 fake host 都塞了 `prepareContinuable`：`scripts/lifecycle-verify.mjs:178-191`（`getProvider('spawn')` 返回 `{ prepareContinuable() {}, capabilities: { persona: true, toolFilter: true } }`，另有 `startContinuable`，**没有** `startActivation`）、`scripts/quality-gates-tdd.mjs:1016`、`scripts/stress-verify.mjs:115`、`scripts/issue-336.test.mjs:89`、`scripts/capability-snapshot.test.mjs:259`、`scripts/model-directory.test.mjs:100`、`scripts/verify.mjs:1484`、`scripts/harness-compat-tdd.mjs:370/412`。

于是校验永远满足，回归被掩盖。`lifecycle-verify.mjs --modern-harness` 也只是把投递模式切成 modern，没有现代创建 API。问题在测试前提本身：假 host 的能力形状比真 host 多一项。

### 1.7 为什么在派发时才炸

provider 注册是兄弟插件的 effect，可能晚于本插件挂载。旧代码把这条校验放在 `spawnMember` 的第一次调用里（`src/members.ts:816`），而 `spawnMember` 由 `dispatchMember` 在 `kickTeam → kickMember` 链上触发。失败后 `recordSpawnError` 记下栈、`member.id` 保持空串、团队停在 `running`、任务停在 `pending`；下一次 status 读取又会 kick 一遍，于是表现为"一直 running、全 pending、每次点都报同一条"。

## 2. 修复契约

### 2.1 能力判定入口

**单一入口**：`memberProviderRejection(runtime, provider)`，返回 `undefined`（可创建成员）或一个可操作的结构：

```ts
type MemberProviderRejection = {
  code: 'missing-creatable' | 'missing-persona' | 'missing-tool-filter'
  requirement: string   // 例如 "provider.continuable" / "provider.prepareContinuable" / "provider.capabilities.persona"
  hostApi: 'startActivation' | 'startContinuable' | 'none'
}
```

判定顺序固定为"先 host 形态，后 provider 能力"：

| host 形态 | 可创建成员的条件 | 缺什么时报什么 |
| --- | --- | --- |
| 现代（`typeof runtime.startActivation === 'function'`） | `typeof provider.prepareContinuable === 'function'`，或 `provider.continuable === true`（前向兼容） | `missing-creatable`，`requirement: "provider.prepareContinuable"` |
| legacy（仅有 `startContinuable`） | `prepareContinuable` + `capabilities.persona` + `capabilities.toolFilter` | 依次报 `missing-creatable` / `missing-persona` / `missing-tool-filter` |
| 两者都没有 | 任何 provider 都不行 | `missing-creatable`，`hostApi: 'none'` |

> T1-B 更正：现代 host 的实际判据是 `prepareContinuable` 方法存在（宿主 `startActivation` 以此为 `startLocal`/`startExternal` 的分界），`continuable === true` 只保留作前向兼容。有 `start` 但既无 `prepareContinuable` 也无 `continuable === true` 的 provider 仍 fail fast（会退化成无会话 id 的一次性 `startExternal`，`queueMemberPrompt` 之后必炸）。见 §7。

现代 host 上**不得**因为缺少 `prepareContinuable` 拒绝任何 provider——host 从不会调用它。legacy host 上**不得**因为缺 `continuable` 放行——host 需要的是 `prepareContinuable`。

这张表是 t2 的**必做增量**，当前落盘的 `memberProviderRejection` 尚未做到：工作树版本对现代 host 一律 `return undefined`（`src/harness-compat.ts:160-169`），所以"provider 既不可续接也没有 `start`"这种情况今天会一路走到 `spawnMember` 才炸。fail-fast 的时机固定在 `spawnMember` 取得 provider 之后、**任何成员会话或任务写入之前**：不新建 subagent 会话、不改 `team.json` 成员槽位、不写 `spawnError` 之外的团队状态；拒绝结果直接作为派出失败返回。

### 2.2 兜底选择：报错，不静默改路由

- 已配置 provider 可用 → 用它，不换。
- 已配置 provider 未注册或不可用 → **fail fast**，在创建任何成员/任务会话之前抛出。
- 不允许"换一个 provider 再试一遍"当作修复：那是猜测，且会把成员路由悄悄改成调用方没批准的那一条。
- 错误信息里可以**建议**一个可用 provider（"把 memberProvider 指向 X"），但不能自动改配置或改写 `team.json`。

### 2.3 报错内容

错误必须同时包含五项，缺一项就算不合格：

1. 配置值：`provider "<name>"`。
2. host 创建 API：`startActivation (modern)` / `startContinuable (legacy)` / `none`。
3. 缺失能力：具体字段名，不是"不支持续接成员"这种笼统话。
4. 已注册 provider 列表，**逐个标注**在该 host 上是否可创建成员：`spawn (continuable)`、`acp (start-only)`。
5. 可执行出路：指向一个可创建成员的 `memberProvider` 值；host 一个 API 都没有时，说明只能升级或补挂 provider 行。

第 4 项的标注必须来自该 host 上**可读的字段**，不能靠 provider 名字猜。判定与来源固定如下：

- `provider.continuable === true` → `continuable`（可创建续接成员）
- `continuable` 不为 `true` 且 `typeof provider.start === 'function'` → `start-only`（只能一次性子代理，不能作成员后端）
- 两者皆无 → `uncreatable`。这一行通常不会出现在注册表里：host 在 `registerProvider` 期间就以 `UNSUPPORTED_CAPABILITY` 拒绝了它。列表里真出现时，按"注册表状态异常"报，不要当成普通能力缺失。

如果某个字段在当前 host 上读不到（例如 provider 对象由别的 effect 持有、`getProvider` 返回 `undefined`），错误文案写 `unknown` 并保留原始 `getProvider(name)` 结果，不要填布尔值。

参考文案（现代 host、provider 存在但不可续接）：

```text
agent-teams: provider "acp" cannot start members on this host (startActivation, modern)
  missing: provider.continuable (the host uses manager.startLocal only for continuable providers)
  registered: acp (start-only), spawn (continuable)
  fix: set memberProvider to "spawn", or mount a provider that supports startActivation
```

示例里的 provider 名按该 host 的实际注册列表替换，不构成对本机注册内容的断言。

legacy host 缺 seam 时把第二、三行换成 `missing: provider.prepareContinuable` / `startContinuable (legacy)`；provider 未注册时保留"available"列表与"check that the subagent provider row is mounted"这一句。

### 2.4 幂等：重复点击、重复 kick 只启动一次

现状已经具备三个底座，契约要求保持并用测试锁住：

1. **串行**：`serializeMember`（`src/scheduler.ts:402-415`）按 `${stateRoot}\0${teamId}\0${memberName}` 排队，同一成员的两次 kick 不会并行进入 `spawnMember`。
2. **判重**：`dispatchMember`（`src/tools.ts:73-154`）在 `withTeamLock` 内先看 `member.id !== ''`；非空则 `deliverToMember`，只有空串才 `spawnMember`。
3. **先写后放锁**：`member.id = start.childId` 之后，同一次 `withTeamLock` 里 `writeTeam` 把 id 落盘，然后才释放锁；成功后 `delete member.spawnError`。

必须成立的不变量：

- 同一成员在同一时刻最多一次创建调用；第二次 kick 要么等在串行队列后面、要么走 deliver，不得再 `spawnMember`。
- 失败时 `member.id` 保持空串，`spawnError` 只经 `recordSpawnError` 记录一次；失败不递增成员状态、不写假 id。
- 成功时 id 只写一次；重复 kick 不得重置 `status`、不得清空 id、不得再发一次欢迎 prompt。
- `spawnError` 只在成功启动后清除；失败后重试是允许的（attempt 由 ticket 递增），但重试必须走同一条受控路径，不是"再点一次看运气"。

### 2.5 测试契约（四路径 + 幂等）

新增 `scripts/member-provider-capability.test.mjs`，用 fake host 覆盖：

| 用例 | 假 host | 期望 |
| --- | --- | --- |
| modern host + 可续接 provider | 只有 `startActivation`，provider `continuable: true` | 调用 `spawnMember` 成功；`startActivation` 恰好 1 次，`delivery: 'parent'`；`member.id` 非空 |
| legacy host + 可续接 provider | 只有 `startContinuable`，provider 有 `prepareContinuable` | 走 `startContinuable`；id 非空；persona/toolFilter 被传入 |
| modern host + 不可续接 provider | 只有 `startActivation`，provider 无 `continuable`、无 `start` | fail fast；错误含 `startActivation`、`provider.continuable`、可用列表标注；**未创建任何会话** |
| provider 未注册 | 任意 | fail fast；错误列注册列表；不创建会话 |
| 幂等 | modern host | 连续两次 kick（并发与串行各一次）：`startActivation` 总次数 1；第二次走 deliver/排队，id 不变，spawnError 不清空重记 |

legacy 形态在**本机**无法端到端实测（asar 里没有 `startContinuable`），只能用假 host 测；这点要在测试文件头部写明，不能声称"legacy 路径已在本机验证"。

## 3. 已批准团队的安全恢复路径

前提（2026-12-14 已完成，只读核对，没有改任何团队状态）：

1. 修复已在仓库落地（`src/harness-compat.ts`、`src/members.ts`），并装进运行中的候选包 `D:\dsh-data\_agent-teams-candidate\pkg\package\lib`：205 个文件覆盖，`members.js` / `harness-compat.js` / `index.js` 的哈希与仓库构建逐一对齐。
2. 插件已重载（`unlag_refresh`，请求 id `member-provider-capability-strict-v2`）。服务端生效即可，客户端要按一次页面刷新才拿到新 bundle。

**恢复动作**：对已批准的团队调一次 `agent_teams_status`。它的 execute 走 `scheduler.kickTeam`（`src/tool-status.ts`），正是失败栈里那条路径；有就绪任务的成员各 spawn 一次，成功写回 id、清 `spawnError`。

应该看到（实测，`mechanical-v01-closeout`）：`spawnError` 消失、第一个成员 `id` 非空并进入工作态、6 个任务的 `pending`/`assignee`/`attempt` 与 `approvedAt` 原样不动。

**不会看到**：其余成员同时拿到 id。只有就绪任务（依赖全完成）才会触发 spawn；依赖链前段失败时后面的成员保持无 id 是正确行为，不是启动故障。要让它们起来，得先给失败的那条任务一个结论（`reassign_task` 重试，或改计划），这与 provider 能力无关。

**失败分支**：如果 kick 仍报错，必须是 2.3 的新错误（带 host API 与 provider 标注），不是旧文案。此时只核对 provider 列表并改 `memberProvider` 配置，**不要连续重复 kick**（每次 kick 都会再进一次失败路径），也不要去改 `team.json`。

明确不做：

- 不编辑 `team.json` 或 `inbox`，不改任务/成员内容，不重新批准。
- 不把"再试一次同一路由"当修法；配置路由需要显式改 `memberProvider`。
- 不写 profile 安装目录；重建/安装由发布流程负责。

## 4. 下游分工

- `t2`（实现，scope: `src/members.ts`、`src/index.ts`、`src/scheduler.ts`、`scripts/`、`docs/`、`README.md`、`lib/`）：
  - 边界：`src/index.ts` 只允许动成员启动相关的导出与接线，**不得**碰 RPC 分发器（用户明确暂停那一块）。
  - 把 `memberProviderRejection` 升级成 2.1 的结构化返回（`code`/`requirement`/`hostApi`）。
  - `spawnMember` 按 2.3 组错误文案，附逐 provider 标注。
  - 保持 2.4 的三个底座，补幂等断言。
  - 落地 2.5 的五个用例；假 host 只给 `startActivation` 的那条要覆盖"以前会误炸"的回归。
- `t3`（独立验证）：`pnpm typecheck`、`pnpm build`、`node --test scripts/member-provider-capability.test.mjs`、`pnpm verify:member-spawn-recovery`、`pnpm verify:capabilities`；逐条记退出码，未跑的标未跑。
- `t4`（只读评审）：按本文逐条核对实现；重点看现代 host 的短路、legacy 的 persona/toolFilter 保护、重复 kick 不双开、文档与代码一致。

## 5. 验收对照（t1）

| t1 要求 | 本文位置 |
| --- | --- |
| 可复现根因，读得到源码位置与真实 `team.json` 证据 | §1.1–1.5 |
| 二选一定案并给证据 | §1（判 b）、§1.4–1.5 |
| 修法不要求重建团队、不要求重新批准 | §3 |
| running 团队按单一动作恢复 | §3（一次 `agent_teams_status`，前置为一次插件重载/重启） |
| 新测试模拟 legacy 与 modern host，缺能力时报可操作错误，有能力时真能启动 | §2.3、§2.5 |
| 幂等：重复点击/重复 kick 不重复启动 | §2.4、§2.5 |

## 6. 实现落地对照（t2）

§2 是契约，本节记录工作树里实际写下的东西，供 t3/t4 核对；两处与契约原文不同，都在下面写明。

### 6.1 实际判定表（`src/harness-compat.ts`）

导出：`hostMemberCreationApi(runtime) → 'startActivation' | 'startContinuable' | 'none'`、`memberProviderRejection(runtime, provider) → MemberProviderRejection | undefined`、`memberProviderCapability(runtime, provider) → string`（逐 provider 标注用的短标签）、`MemberProviderShape`。

| host | 拒绝条件 | `code` / `requirement` |
| --- | --- | --- |
| `startActivation`（modern） | `provider.prepareContinuable === undefined` 且 `provider.continuable !== true` | `missing-creatable` / `provider.prepareContinuable` |
| `startContinuable`（legacy） | 无 `prepareContinuable` → 无 `capabilities.persona` → 无 `capabilities.toolFilter`，按此顺序只报第一条 | `missing-creatable` / `missing-persona` / `missing-tool-filter` |
| 两者都没有 | 所有 provider | `missing-creatable` / `a host member creation API (startActivation or startContinuable)` |

逐 provider 标签：modern 下 `continuable` / `start-only` / `not continuable`；legacy 下 `continuable` 或 `missing <requirement>`；无创建 API 时 `no member creation API`。

### 6.2 与契约的两处差异

1. **现代 host 只认 `prepareContinuable`（`continuable === true` 仅前向兼容）**（§2.1 表格那行的口径）。`startActivation` 是托管激活：成员会话由其建立、由 `installContinuableMemberSetup` 续接；宿主据此判 `startLocal` 的字段就是 `prepareContinuable`。带 `start` 但既无 `prepareContinuable` 也无 `continuable === true` 的 provider 只能走一次性 `startExternal`，成员会退化成不能再收消息的外部运行，`queueMemberPrompt` 之后必炸。所以现代分支在派发前给出可操作错误，不放行 start-only。**（T1-B 更正：此条原写"只认 `continuable === true`"，与真实 0.2.1-rc.2 宿主不符，见 §7。）**
2. **没有更强 provider 时不给"换成它"的建议**。§2.3 的示例句是 `fix: set memberProvider to "spawn"`；实现里只有在**确实存在另一个可创建成员的 provider** 时才这么建议，否则改成 `fix: no registered provider can start members on this host (startActivation); mount one that supports startActivation`——避免把人指向一个同样起不来的兄弟 provider。这一条被新增测试锁住（`a sibling provider is offered as the way out` / `the error carries all five facts`）。

### 6.3 报错五要素（真实串）

`src/members.ts` 的 `spawnMember` 现在抛出两种文案，都带 host 形态标注：

```text
agent-teams: provider "spawn" cannot start members on this host (startActivation, modern)
  missing: provider.prepareContinuable (...)
  registered: spawn (start-only)
  fix: no registered provider can start members on this host (startActivation); mount one that supports startActivation
```

> T1-B 备注：现代 host 的 `missing:` 字段已由 `provider.continuable` 更正为 `provider.prepareContinuable`（见 §7）。括号内的解释文案由 `src/members.ts` 的 `memberProviderMissingHint` 生成，本任务未改该文件，它对现代 host 仍沿用 legacy 措辞——这是已知残留，需后续让该 hint 按 `hostApi` 分支。

```text
agent-teams: provider "acp" is not registered on this host (startActivation, modern)
  missing: a registered subagent provider named "acp"
  registered: spawn (continuable)
  fix: check that the subagent provider row (e.g. @deepseek-ai/dsh-subagent-spawn-in-process) is mounted in the composition, or set memberProvider to a registered provider above
```

legacy 缺 seam 时第三行是 `missing: provider.prepareContinuable (startContinuable, legacy)`，其余行同构。

### 6.4 现代路径无残留 legacy 假设（t2 复核）

- `usesManagedActivations` 仍只判 `typeof runtime.startActivation === 'function'`（`src/harness-compat.ts:148`），三处调用语义一致：`src/members.ts:613`（冷恢复时缺 `runtimeSetup` 又无 descriptor filter → 拒绝无限制恢复）、`:619`（有 `runtimeSetup` 才 `tools.restrict` + persona section）、`:1070`（成功创建后只把 `runtimeSetup` 落盘）。legacy host 上这三处一律跳过，改由 descriptor 的 `toolFilter` / `member.toolFilter` 恢复，`spawnMember:1076` 保留 policy 成员的 filter 快照。
- 现代启动路径（`startMember`）不读 `prepareContinuable`，只发 `startActivation` 请求（`delivery: 'parent'`、剥掉 persona/toolFilter）；全仓 `prepareContinuable` 仅剩类型定义、legacy 拒绝分支和错误提示映射，没有无条件要求。

### 6.5 幂等落地

§2.4 三个底座未改（`serializeMember` 串行键、`dispatchMember` 的 `member.id !== ''` 判重、`withTeamLock` 内先写 id 再放锁）。新增测试用真实 `installTeamScheduler` + 真实 `writeTeam`/`readTeam` 锁住三件事：并发两次 kick 只 spawn 一次；成员还在跑时再 kick 由调度器的 availability 拦下、连 dispatch 都不进；**成员跑完转 idle 且已有 id 时，dispatch 会进但走 deliver 分支**，`startActivation` 总数恒为 1。

第三件事是 t4 复核时必须补的一条：只测"还在跑就被拦"，证明不了 `dispatchMember` 的判重真的生效——那条路径根本没被走到。

### 6.6 测试与验证链

- 测试：`scripts/member-provider-capability.test.mjs`，30 条断言全过；modern 用例对应真机 `startActivation` 形态，legacy 用例是假 host（本机 asar 无 `startContinuable`，文件头已写明）。
- 新脚本：`pnpm verify:member-provider-capability`（`node --test scripts/member-provider-capability.test.mjs`），已接进 `pnpm verify`，位置在 `verify:member-spawn-recovery` 之后，原有顺序未动。
- 写测试时踩到的坑：`MemberToolFilter.deny` 不能为空（`src/state.ts:1405-1411` 要求非空名单，真实团队总会并入 captain-only deny 列表）。假 ctx 还要提供 `ctx.subagents`（不是裸 runtime）与 `ctx.on`（`installTeamScheduler` 会注册 `agent/status`），并在 `writeTeam` 前先 `mkdir` 团队目录。

## 7. T1-B 更正：现代 host 判据改为 `prepareContinuable`

### 7.1 为什么要改

回归提交 `724c733`（2026-12-16）把现代（`startActivation`）分支的可创建判据写成 `provider.continuable === true`。真实 `@deepseek-ai/dsh-subagent 0.2.1-rc.2` 的 `startActivation` 用 `provider.prepareContinuable === void 0 ? startExternal : startLocal` 决定后端，`SubagentProvider` 类型没有 `continuable` 字段，真实 spawn/fork provider 只暴露 `prepareContinuable()`。结果每个真实 provider 都被判 `not continuable`，`spawnMember` 在成员创建前抛 `cannot start members … missing: provider.continuable`，`memberRequests=0`，后续派活/唤醒全部超时。诊断证据见 `reports/t1b-diagnosis.md`。

### 7.2 更正后的契约（`src/harness-compat.ts`）

- `memberProviderCapability` 现代分支：`typeof provider.prepareContinuable === 'function' || provider.continuable === true` → `continuable`；否则 `typeof provider.start === 'function'` → `start-only`；否则 `not continuable`。
- `memberProviderRejection` 现代分支：仅当 `provider.prepareContinuable === undefined && provider.continuable !== true` 时返回 `{ code: 'missing-creatable', requirement: 'provider.prepareContinuable', hostApi }`；其余返回 `undefined`。
- legacy（`startContinuable`）分支行为不变：仍要求 `prepareContinuable` + `capabilities.persona` + `capabilities.toolFilter`。

### 7.3 测试

`scripts/member-provider-capability.test.mjs` 的现代用例改用真实 spawn 形状 `{ prepareContinuable(){}, capabilities: { persona: true, toolFilter: true }, inheritsParentContext: false }` 断言接受；`{ start(){} }` 与 `{}` 仍拒绝且 `requirement` 为 `provider.prepareContinuable`；另保留 `{ continuable: true }` 前向兼容用例。这个新测试在旧代码（`724c733` 的 `provider.continuable` 判据）上会失败，可直接证明修复。

### 7.4 已知残留（不在本任务范围）

`src/members.ts` 的 `memberProviderMissingHint` 仍按 `requirement` 分支，`provider.prepareContinuable` 命中的是 legacy 措辞（`this legacy host creates members through startContinuable …`）。现代 host 上这条括号解释因此不准确。`src/members.ts` 不在 T1-B 的 inScope 内，未改动；建议后续让该 hint 按 `hostApi` 分支。
