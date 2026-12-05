# 第二轮上游对齐规格（A1 事件写保护 / #177 契约文案 / A2 唤醒后 attempt 保留）

> 状态：t1（requirements）产出，作为 t2（A1 实现）、t3（A2 实现）、t4（独立验证）、t5/t6（复审）、t7（集成收口）的施工依据。
> 基线：`agent-teams-plugin` HEAD `df621e9`，版本 `0.1.30-enhanced.19`；node `v24.16.0`，pnpm `12.21.0`（corepack）。
> 工作树状态：`git status --porcelain` 只有一处与本文无关的未跟踪文件 `docs/research-2026-12-05.md`；本规格未改 `src/`、`scripts/`、`package.json`，t1 只新增本文。
> 上游基线：`NanmiCoder/dsh-agent-teams` `v0.1.30...v0.1.31` 对比 diff，以及 PR #140、#177 的原始 patch（下载到 `%TEMP%`，未进仓库）。

## 0. 结论摘要

| 编号 | 内容 | 现状 | 本轮目标 |
|---|---|---|---|
| A1-1 | #140 事件写保护回归 | 守卫代码在 `src/events.ts:33-60`，**零回归测试**；`package.json` 无 `verify:events` | 移植 mock session loader + 覆盖本仓库全部事件类型的回归，接进 `pnpm verify` 链 |
| A1-2 | #177 契约矛盾文案 | 完成门禁把「默认排除路径」和「outOfScope 违规」都报成 `is out_of_scope`（`src/qg-create-completion.ts:361`） | 两种情形分开报：显式 `inScope∩outOfScope` 点名两个列表；默认排除路径点名具体规则、说明任何列表都不能认领 |
| A2 | 0.1.31 #345/#301 | 探针实测：running 边删 park marker 后，下一次 kick 把 attempt `1→2` 并重复派工（见 §3.2 B 组）；captain 的「成员空闲但有未完成 attempt」通知完全缺失 | 删掉 running 边的 marker 删除（#345）；新增一次性 parked 通知（#301）；补 `scripts/attempt-retention.test.mjs` |

三条 t1 acceptance 的对应关系见 §4 追踪矩阵；每条下游 acceptance 对应的测试文件与代码位置也在 §4 列出（含一处 scope 缺口，见 §5.2）。

---

## 1. A1-1：事件写保护回归（上游 #140）

### 1.1 机制与现状

`src/events.ts` 的写保护不是「白名单 agent-teams 类型」，而是「只写当前 harness 注册过的 session 事件类型」：

```ts
// src/events.ts:33-60（现状）
export function appendTeamEvent(ctx: Context, session: Session, type: ..., data: ...): void {
  const known = (dshSession as unknown as { KNOWN_SESSION_EVENT_TYPES?: ReadonlySet<string> }).KNOWN_SESSION_EVENT_TYPES
  if (known?.has(type) !== true) { /* debug 一次，直接 return */ }
  try { session.append(type, data) } catch (error) { ctx.logger.warn(`agent-teams: session record failed after ${type}: ${String(error)}`) }
}
```

- 语义：harness 不认识 `agent-teams/*` 时**静默跳过**（不写、不抛、不上报）；`session.append` 失败也**只警告**，不影响工具结果。
- 为什么需要 loader：本仓库 `node_modules` 里装着真的 `@deepseek-ai/dsh-session`，它的 `KNOWN_SESSION_EVENT_TYPES` 由宿主版本决定。直接单测既依赖安装版本，也无法构造「未知类型」场景。上游 #140 的做法是用 ESM loader 把 bare specifier 短路成一个**固定** stub，让回归与宿主版本解耦。

### 1.2 事件清单（本地 12 类 = 上游对齐 11 类 + fork 1 类）

`src/event-types.ts:180-192` 的 union 是唯一权威清单。上游 0.1.31 HEAD 只有 11 类；本 fork 多一个 `member-landed`（worktree 落地用，`src/tool-land.ts:94` 写入）。

| # | 类型 | 上游 11 类 | 本地写入点 |
|---|---|---|---|
| 1 | `agent-teams/team-created` | ✅ | `src/tool-create.ts:247` |
| 2 | `agent-teams/member-added` | ✅ | `src/tool-create.ts:255`、`src/tool-add-member.ts:119` |
| 3 | `agent-teams/member-removed` | ✅ | `src/tool-remove-member.ts:57` |
| 4 | `agent-teams/task-created` | ✅ | `src/tool-create-task.ts:207`、`src/tool-update-task.ts:252` |
| 5 | `agent-teams/task-updated` | ✅ | `src/members.ts:388`、`src/tool-claim-task.ts:115`、`src/tool-reassign-task.ts:172`、`src/tool-update-task.ts:242` |
| 6 | `agent-teams/task-amended` | ✅ | `src/tool-amend-task.ts:92` |
| 7 | `agent-teams/message-sent` | ✅ | `src/members.ts:392`、`src/tool-send-message.ts:77/95` |
| 8 | `agent-teams/team-halted` | ✅ | `src/tools-lifecycle.ts:138` |
| 9 | `agent-teams/team-resumed` | ✅ | `src/tool-resume.ts:51`、`src/tool-create-task.ts:143` |
| 10 | `agent-teams/team-deleted` | ✅ | `src/tool-delete.ts:70` |
| 11 | `agent-teams/plan-discarded` | ✅ | `src/tools.ts:331` |
| 12 | `agent-teams/member-landed` | ❌（fork 独有） | `src/tool-land.ts:94` |

**口径**（写进代码注释与 spec 的验收判据）：

- 回归必须覆盖本地全量 **12** 类（上游 11 类是本地 12 类的真子集；只写 11 类会漏掉 fork 自己的落地事件）。
- 测试内维护两个常量：`LOCAL_EVENT_TYPES`（12 个，权威）与 `UPSTREAM_ELEVEN`（11 个，上游对齐基线）；断言 `UPSTREAM_ELEVEN.length === 11` 且 `UPSTREAM_ELEVEN` 是 `LOCAL_EVENT_TYPES` 的子集、差集恰为 `['agent-teams/member-landed']`。
- 另加源码漂移守卫（§1.6）：任何新增/改名事件类型没同步进测试，`verify:events` 直接失败。

### 1.3 mock session loader 接口（`scripts/mock-dsh-session-loader.mjs`）

这是给 `scripts/verify-events.mjs` 用的**测试专用** ESM loader，只在 `node` 进程内生效，不进发布物、不被运行时加载。

接口契约：

```js
// scripts/mock-dsh-session-loader.mjs（设计定稿，实现以本节为准）
const SESSION_SPECIFIER = '@deepseek-ai/dsh-session'

export async function resolve(specifier, context, nextResolve) {
  if (specifier === SESSION_SPECIFIER) return { url: 'mock:dsh-session', shortCircuit: true }
  return nextResolve(specifier, context)
}

export async function load(url, context, nextLoad) {
  if (url === 'mock:dsh-session') {
    return { format: 'module', shortCircuit: true, source: STUB_SOURCE }
  }
  return nextLoad(url, context)
}

const STUB_SOURCE = `
export const KNOWN_SESSION_EVENT_TYPES = new Set([
  'agent/created',
  'tool-workflow/run-started',
  'tool-workflow/run-completed',
])
`
```

约束：

1. 只短路**精确等于** `@deepseek-ai/dsh-session` 的 bare specifier；`@deepseek-ai/dsh-session/types` 是 type-only import，运行时已被擦除，不需要（也不应该）处理。
2. stub 的 `KNOWN_SESSION_EVENT_TYPES` 必须**不包含任何** `agent-teams/*`；这正是被测前提。
3. 文件必须是 ESM（`.mjs`），`resolve`/`load` 是 Node 的 module hooks 协议，不要导出别的东西。
4. 注册顺序硬要求（写在 `verify-events.mjs` 顶部）：

```js
import { register } from 'node:module'
register('./mock-dsh-session-loader.mjs', import.meta.url)
const { appendTeamEvent, captainSessionOf } = await import('../lib/events.js')
```

`register` 之后必须用 **动态 import** 加载 `lib/events.js`；静态 import 会被提升到注册之前，loader 不生效。

5. 兼容性：Node 22+ 的 `module.register`；本仓库 `corepack pnpm verify` 在 Node 22/24 均可用。若 loader 注册失败，测试必须显式失败而不是静默跳过。

### 1.4 回归套件 `scripts/verify-events.mjs`

用例清单（每条都打印 `ok: <name>` / `FAIL: <name> — <detail>`，全部跑完；任一失败 `process.exitCode = 1`）：

| 编号 | 用例 | 断言 |
|---|---|---|
| V0 | loader 生效的 sanity check | `await import('@deepseek-ai/dsh-session')` 拿到的 `KNOWN_SESSION_EVENT_TYPES` 必须等于 stub 的 3 项集合（排序后比较）；否则说明 loader 没接上，直接失败并提示「loader 未生效，勿信后续结果」 |
| V1 | 12 类写保护（核心用例） | 每条 `agent-teams/<type>` 调 `appendTeamEvent`，fake session 的 `append` 记录调用；断言 12 次调用后 `appendCalls.length === 0`，且全程不抛异常 |
| V2 | 未知自定义类型也不写 | `agent-teams/not-a-real-event` 同样 `appendCalls.length === 0` |
| V3 | harness 已识别的类型照写 | 传 `tool-workflow/run-started` + payload `{ step: 1 }`，断言 `appendCalls` 恰好 1 条、`type/payload` 原样透传 |
| V4 | append 失败不外溢 | fake session 对已知类型 `throw new Error('disk full')`；断言 `appendTeamEvent` 不抛，且 `ctx.logger.warn` 收到恰好 1 条，内容包含 `agent-teams: session record failed after tool-workflow/run-started: Error: disk full` |
| V5 | `captainSessionOf` 在线 | `ctx.agents.get('captain-1')` 返回带 `session` 的 agent → 返回该 session，不回退 |
| V6 | `captainSessionOf` 离线回退 | `ctx.agents.get(...)` 返回 `undefined` → 返回 fallback |
| V7 | 源码漂移守卫 | 读 `src/event-types.ts`，从 `export type AgentTeamsEventType =` 起截到该类型声明结束，正则抽 `'agent-teams/[a-z0-9-]+'`，去重排序后必须与 `LOCAL_EVENT_TYPES` 完全相等；缺项/多项都失败并打印集合差 |
| V8 | 上游对齐子集 | `UPSTREAM_ELEVEN` 恰好 11 个、是 `LOCAL_EVENT_TYPES` 子集、差集为 `['agent-teams/member-landed']` |

fixture 形状（最小、自包含）：

```js
function fakeCtx() {
  const warns = []
  const captain = { session: { id: 'captain-session' } }
  return {
    warns,
    ctx: {
      logger: { debug() {}, info() {}, warn: (line) => warns.push(line) },
      agents: { get: (id) => (id === 'captain-1' ? captain : undefined) },
    },
  }
}
function fakeSession() {
  const calls = []
  return { calls, append(type, payload) { calls.push({ type, payload }) } }
}
```

套件末尾输出一行汇总：`verify-events: 9/9 passed`（9 = V0–V8），并显式打印 `LOCAL_EVENT_TYPES` 数量，便于复审核对「11 vs 12」。

失败语义：任何用例失败 → 非零退出；**不允许** catch 后继续假装通过，也不允许 `process.exit(0)` 提前结束。

### 1.5 `package.json` 接线（t2 范围）

两处编辑（`agent-teams-plugin/package.json`）：

1. 在 `verify:*` 脚本区新增：

```json
"verify:events": "node scripts/verify-events.mjs",
```

2. 在 `"verify"` 长链（package.json:96）里，把 `pnpm verify:events` 插到 `node scripts/verify.mjs` 之后：

```json
"verify": "node scripts/verify.mjs && pnpm verify:events && node scripts/fallback-tdd.mjs && ..."
```

理由：`events.ts` 是所有工具共用的写入路径，先跑它能在十几秒内暴露 loader/类型漂移，而不是等整链跑完。`pnpm` 在链内已被既有 `pnpm verify:*` 使用，不引入新的 PATH 依赖。

验收（t2）：`corepack pnpm verify` 的 stdout 里能看到 `verify-events: 9/9 passed`；把 `src/event-types.ts` 里任意一个类型改名（临时）后 `pnpm verify:events` 必须失败（复核后还原）。

### 1.6 漂移守卫的实现提示

V7 不要硬编码行号。推荐：`const source = await readFile(new URL('../src/event-types.ts', import.meta.url), 'utf8')`；用 `source.indexOf('export type AgentTeamsEventType =')` 定位起点（当前在 `src/event-types.ts:180`），一直截到文件尾（union 是最后一个声明，`:192` 结束）；对截出的片段跑 `/'(agent-teams\/[a-z0-9-]+)'/g` 并去重。

注意：`agent-teams/` 在当前文件里出现 26 次 —— 12 次在 `declare module '@deepseek-ai/dsh-session/types'` 的 `SessionEventMap`（`:114-177`），12 次在 union（`:180-192`），另有 2 次是注释里的 `agent-teams/*`（不带引号，正则不会命中）。因此全文件抽取 + 去重也能得到同样的 12 个集合，但建议限定区段，免得未来注释里的带引号示例把集合撑大。

### 1.7 为什么用 loader 而不是「直接 mock 模块」

- `lib/events.js` 对 `@deepseek-ai/dsh-session` 是**值导入**（`import * as dshSession`），不是可注入参数；改源码加注入点会扩大 A1 的改动面并触到 `src/events.ts`（不在 t2 scope）。
- loader 让同一份 `lib/events.js` 在「stub 世界」里运行，测的是真实守卫代码，不是复制品。
- 缺点也要写明：这是进程级全局替换，测试内不能再 import 真的 harness session 能力；本套件不需要，故可接受。

---

## 2. A1-2：#177 契约矛盾文案（显式重叠 vs 默认排除）

### 2.1 现状：三种拒绝被压成一句

`src/qg-create-completion.ts:353-364`（现状）：

```ts
if (kind === 'implementation' || kind === 'repair') {
  const changed = update.changedPaths ?? task.changedPaths
  if (changed === undefined) return { ok: false, error: `${kind} completion requires changedPaths` }
  for (const path of changed) {
    const classification = classifyChangedPath(path, task.inScope ?? [], task.outOfScope ?? [])
    if (classification !== 'in_scope') {
      return { ok: false, error: `${kind} cannot complete: ${path} is ${classification}` }   // ← :361
    }
  }
}
```

`classifyChangedPath`（`src/qg-paths.ts:65-75`）把**默认排除路径直接归为 `out_of_scope`**（:71），于是 `.env.local`、`.git/config`、`secrets/x` 与「真的写了 outOfScope 里的文件」得到同一句报错。`docs/issue-maintenance-2026-10-10/quality/REPORT.md:133` 留有实证：`repair cannot complete: src/secrets/redactor.js is out_of_scope` —— 路径其实是被默认策略拦下的。

另一个层面：显式 `inScope∩outOfScope` 在**创建期**已被 `validateContractCoherence` 硬拒（`src/qg-contract.ts:276-374`，文案见 `docs/quality-gates.md:411`），所以完成门禁遇到显式重叠只可能来自历史记录/迁移/手改 state；这个分支存在的意义是「老合同在完成时给人一句能修的说明」，不是常规路径。规格必须把这个优先级写清：**默认排除先讲清、不能误报成 outOfScope 违规；显式重叠才报两列表矛盾。**

### 2.2 两种情形与触发面

| 情形 | 触发条件 | 频率 | 期望报错 |
|---|---|---|---|
| E1 默认排除路径 | `isDefaultExcludedPath(path)` 为真（与 `outOfScope` 写法无关） | 常态（agent 误改 `.env`、`secrets/`、`.git/`） | 点名**具体规则**，说明任何 `inScope`/`outOfScope` 都不能认领；不要出现 `out_of_scope` 违规字样 |
| E2 显式重叠 | 路径同时命中 `inScope` 与 `outOfScope`（`pathMatchesScope` 双向） | 仅历史/异常合同 | 点名**两个列表各自命中的 pattern**，说明两列表矛盾、要求收窄其一 |
| E3 普通越界 | `outOfScope` 命中但不在 `inScope` | 常态 | 保留 `is out_of_scope`，但补上命中的 `outOfScope` pattern |
| E4 未声明 | 两个列表都不命中 | 常态 | 保留 `is undeclared` |

### 2.3 设计：单一谓词 + 完成门禁三分支

**(a) `src/qg-paths.ts` 新增规则名函数，`isDefaultExcludedPath` 变成它的薄包装**（保持既有调用方行为不变）：

```ts
export type DefaultExclusionRule =
  | 'vcs-metadata'       // .git/**
  | 'harness-state'      // .dsh/**
  | 'plugin-state'       // .agent-teams/**
  | 'env-file'           // **/.env, **/.env.*
  | 'secrets-directory'  // **/secrets/**
  | 'private-key'        // **/id_rsa*

export function defaultExclusionReason(path: string): DefaultExclusionRule | undefined {
  const normalized = normalizeWorkspacePath(path)
  if (normalized === undefined) return undefined
  const segments = normalized.split('/')
  const base = segments[segments.length - 1] ?? ''
  if (segments[0] === '.git') return 'vcs-metadata'
  if (segments[0] === '.dsh') return 'harness-state'
  if (segments[0] === '.agent-teams') return 'plugin-state'
  if (base === '.env' || base.startsWith('.env.')) return 'env-file'
  if (segments.includes('secrets')) return 'secrets-directory'
  if (base.startsWith('id_rsa')) return 'private-key'
  return undefined
}

/** Paths no quality contract may claim. Exported so the completion gate and
 *  contract generation share exactly one predicate. */
export function isDefaultExcludedPath(path: string): boolean {
  return defaultExclusionReason(path) !== undefined
}
```

规则必须先于 `outOfScope` 判定（与 `classifyChangedPath:71` 的次序一致），这样 `inScope: ['src/']`、`outOfScope: []` 时 `.env.local` 仍被拦，不会被误认为「未声明」。

**(b) `src/qg-create-completion.ts` 的循环改写**（只改报错分支，不改放行/拒绝集合）：

```ts
const DEFAULT_RULE_LABEL: Record<DefaultExclusionRule, string> = {
  'vcs-metadata': 'version-control metadata (.git/)',
  'harness-state': 'harness state (.dsh/)',
  'plugin-state': 'plugin state (.agent-teams/)',
  'env-file': 'environment file (.env / .env.*)',
  'secrets-directory': 'secret directory (secrets/)',
  'private-key': 'private key (id_rsa*)',
}

for (const path of changed) {
  const excluded = defaultExclusionReason(path)
  if (excluded !== undefined) {
    return { ok: false, error:
      `${kind} cannot complete: ${path} is excluded by the default policy (${DEFAULT_RULE_LABEL[excluded]}); ` +
      `no inScope or outOfScope entry can claim it — revert the change or drop the path from changedPaths` }
  }
  const classification = classifyChangedPath(path, task.inScope ?? [], task.outOfScope ?? [])
  if (classification === 'out_of_scope') {
    const inScopeHits = (task.inScope ?? []).filter((pattern) => pathMatchesScope(path, pattern))
    const outOfScopeHits = (task.outOfScope ?? []).filter((pattern) => pathMatchesScope(path, pattern))
    if (inScopeHits.length > 0) {
      return { ok: false, error:
        `${kind} cannot complete: ${path} matches inScope "${inScopeHits[0]}" but also matches outOfScope "${outOfScopeHits[0]}": ` +
        `the two lists contradict each other; narrow one of them before resubmitting` }
    }
    return { ok: false, error: `${kind} cannot complete: ${path} is out_of_scope (matched by outOfScope "${outOfScopeHits[0]}")` }
  }
  if (classification !== 'in_scope') {
    return { ok: false, error: `${kind} cannot complete: ${path} is ${classification}` }
  }
}
```

导入：`defaultExclusionReason` 与 `DefaultExclusionRule`、`pathMatchesScope` 从 `./qg-paths.ts` 引入（`pathMatchesScope` 已导出，`src/qg-paths.ts:24-40`）。

**不要改 `classifyChangedPath` 的返回值**：`qg-follow-up`、`qg-contract` 等调用方依赖「默认排除 = out_of_scope」来生成 exclusion 报告与 C1/C2 判定；本次只改完成门禁的**文案层**，拒绝集合逐条不变（默认排除仍拒、显式重叠仍拒、普通越界仍拒、undeclared 仍拒）。

### 2.4 精确文案（验收比对用）

给定：`kind=repair`、`inScope=['src/']`、`outOfScope=[]`、`changedPaths=['.env.local']`：

```text
repair cannot complete: .env.local is excluded by the default policy (environment file (.env / .env.*)); no inScope or outOfScope entry can claim it — revert the change or drop the path from changedPaths
```

给定：`kind=repair`、`inScope=['src/']`、`outOfScope=['src/app.ts']`、`changedPaths=['src/app.ts']`（历史合同，绕过创建期校验直接构造 task）：

```text
repair cannot complete: src/app.ts matches inScope "src/" but also matches outOfScope "src/app.ts": the two lists contradict each other; narrow one of them before resubmitting
```

给定：`kind=implementation`、`inScope=['src/']`、`outOfScope=['vendor/']`、`changedPaths=['vendor/lib.js']`：

```text
implementation cannot complete: vendor/lib.js is out_of_scope (matched by outOfScope "vendor/")
```

断言要求：E1 文案**不得**匹配 `/is out_of_scope/`（这是 #177 要消灭的误报）；E2 必须同时出现 `inScope "..."` 与 `outOfScope "..."` 且含 `contradict`；E3/E4 保持原语义关键词。

### 2.5 文档改动（`docs/quality-gates.md`，t2 范围）

在 §6.2 完成规则 `449` 行附近插入三行（保持既有编号/风格）：

```text
- `changedPaths` 落在默认硬排除清单（`.git/`、`.dsh/`、`.agent-teams/`、`**/.env*`、`**/secrets/**`、`**/id_rsa*`）时，报 `<kind> cannot complete: <path> is excluded by the default policy (<规则名>); no inScope or outOfScope entry can claim it ...`。这类路径不能靠改合同放行。
- `changedPaths` 同时命中显式 `inScope` 与 `outOfScope`（历史记录或手改 state 才可能出现；创建期已由 C1 硬拒）时，报 `<kind> cannot complete: <path> matches inScope "<pattern>" but also matches outOfScope "<pattern>": the two lists contradict each other ...`。
- 只被 `outOfScope` 命中时，报 `... is out_of_scope (matched by outOfScope "<pattern>")`；两个列表都不命中时报 `... is undeclared`。
```

同时修正 `docs/quality-gates.md:483-493` 的默认排除清单：`其他 git 仓库根` 目前**未**在 `isDefaultExcludedPath` 实现（已核对 `src/qg-paths.ts:49-59`，只覆盖 5 类）。本轮不扩行为（会改拒绝集合），在文档该行标注「（未实现，见 §1.1 的后续项）」，避免文档承诺大于实现。

### 2.6 #177 回归测试位置（含 scope 缺口）

推荐（与上游 #177 同构）：`scripts/quality-gates-tdd.mjs` 新增一个 case：

```js
case 'tdd.scope.contradictory-contract-rejection-explains-itself': {
  // task: kind=repair, inScope=['src/'], outOfScope=['src/app.ts'], changedPaths=['src/app.ts']
  // assert: result.ok !== true
  //         /inScope "src\/"/.test(error) && /outOfScope "src\/app\.ts"/.test(error) && /contradict/.test(error)
}
case 'tdd.scope.default-exclusion-names-its-rule': {
  // task: kind=repair, inScope=['src/'], outOfScope=[], changedPaths=['.env.local']
  // assert: /default policy/.test(error) && /env-file/.test(error) && !/is out_of_scope/.test(error)
}
```

补充 `node --test` 用例（可选）：`scripts/quality-gates-excluded-scope.test.mjs` 已有 7 条默认排除测试，可加一条「默认排除文案点名规则、且不出现 out_of_scope 违规字样」，与 tdd case 互补。

**缺口（必须由队长处理）**：t2 的 inScope 只有 `scripts/verify-events.mjs`、`scripts/mock-dsh-session-loader.mjs`、`src/qg-create-completion.ts`、`src/qg-paths.ts`、`docs/quality-gates.md`、`ENHANCED.md`、`HANDOFF.md`、`package.json`，**不含任何 `quality-gates-*.mjs` 测试文件**。若不放宽，t2 无法在仓库内留下 #177 回归，只能靠 t4 的独立探针覆盖语义（t4 acceptance 要求「事件写保护 11 类 + attempt 保留」，未点名 #177 文案，但复审 t5 会对照本 spec 检查）。

建议队长二选一：

1. 给 t2 inScope 追加 `agent-teams-plugin/scripts/quality-gates-tdd.mjs`（推荐；该文件已被 `verify:quality-gates` 执行，能在 `pnpm verify` 链上跑）。
2. 或追加 `agent-teams-plugin/scripts/quality-gates-excluded-scope.test.mjs`，用 `node --test` 写两条断言（同样在链上）。

在队长答复前，t2 不得自行改动 outOfScope 文件；本条已写入 §5.2 风险清单。

---

## 3. A2：0.1.31 唤醒后 attempt 号保留（#345 + #301）

### 3.1 上游事实

`release-notes/v0.1.31.md` 原文（逐字）：

> - Preserve a member's current task attempt when guidance wakes it, so a status poll cannot deliver the same task again. [#345]
> - Notify the captain once when a member goes idle with an unfinished attempt. [#301]

`v0.1.30...v0.1.31` diff 中 `src/scheduler.ts` 的两处关键改动（已核对原始 patch）：

1. `syncMemberStatus` 的 running 分支：**删掉** `else { parkedAttempts.delete(agent.id) }`，并加注释：

```ts
// Guidance can wake the member without replacing its parked attempt.
```

2. 新增 `notifyParkedAttempt(stateRoot, teamId, agent)`，在 idle 边 `kickMember` 之后调用：

```ts
if (status === 'idle') {
  await runtime.kickMember(workspace, located.id, member.name)
  await notifyParkedAttempt(stateRoot, located.id, agent)
}
```

通知实现要点（上游原文语义）：

- team lock 内重读 state；要求成员是 `idle`、未 `removed`/`stopping`、团队未 `halted`/`staged`；
- `owned = ownedOpenTask(...)`；要求 `owned.attemptId !== undefined`、等于 `parkedAttempts.get(agent.id)`、且 `owned.reassigning !== true`；
- 邮件 id 用 `parked-attempt:` + `JSON.stringify([memberId, taskId, attemptId])`，靠**扫描 captain 邮箱里是否已有同 id** 去重（durable，进程内 marker 之外的第二重）；
- 内容原文：`Member "<name>" is idle with open task <taskId> (attempt <n>, attempt_id <uuid>). Scheduling is parked; use agent_teams_reassign_task to resume.`；
- 追加到 captain 邮箱并发 `agent-teams/message-sent` 事件；
- lock 外 `nearestLiveLead` + `steerCaptainReport`（注释：steer 可能同步启动 turn，host 调用必须在锁外），成功则 `markMailboxDelivered`，失败 `releaseMailboxDelivery`。

### 3.2 行为探针（已真实执行）

探针是临时文件，**不进仓库**：

| 项 | 值 |
|---|---|
| 脚本 | `C:\Users\WMQ\AppData\Local\Temp\probe-attempt-retention.mjs` |
| SHA256 | `9E7D01FD189F4121E61617648F9DD060FE36BB39CDA5841400963853A254CDEE` |
| 运行目录 | `D:\dsh开发\agent-teams-plugin` |
| 命令 | `node "$env:TEMP\probe-attempt-retention.mjs"` |
| 结果 | exit 0，输出见下；脚本全文见附录 A |

探针用真实编译产物 `lib/scheduler.js` + `lib/state.js`，fake ctx（捕获 `agent/status`、内存 agent 表、记录 `dispatch`），每组场景用独立临时工作区 `createTeamDir` 建团队后清理。**限制**：边是脚本合成的，不跑真 harness；它验证的是 scheduler 的状态机与 state/mailbox 落盘，不是宿主何时发边。

完整 stdout（原样）：

```text
=== A 完整边序列 idle→running→idle→status poll ===
{"step":"0-initial","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
{"step":"1-idle-edge","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
{"step":"2-running-edge","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"working","dispatches":0,"captainMailbox":0}
{"step":"3-idle-edge-again","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
{"step":"4-status-poll-kick","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}

=== B running 后无 idle 边，再 kick（当前实现） ===
{"step":"0-initial","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
{"step":"1-idle-edge-park","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
{"step":"2-running-edge-marker-deleted","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"working","dispatches":0,"captainMailbox":0}
{"step":"3-agent-disposed","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"working","dispatches":0,"captainMailbox":0}
{"step":"4-kick-after-dispose","attempt":2,"attemptId":"75b6877d-4d1d-41a9-b8eb-478611e0829f","taskStatus":"claimed","memberStatus":"working","dispatches":1,"captainMailbox":0}
dispatch: {"memberName":"writerA","mode":"queue","attemptId":"75b6877d-4d1d-41a9-b8eb-478611e0829f","attemptLine":"Attempt: 2 | Attempt id: 75b6877d-4d1d-41a9-b8eb-478611e0829f"}

=== C B + kick 前补一条 idle 边 ===
{"step":"0-initial","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
{"step":"1-idle-edge-park","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
{"step":"2-running-edge","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"working","dispatches":0,"captainMailbox":0}
{"step":"3-agent-disposed","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"working","dispatches":0,"captainMailbox":0}
{"step":"4-idle-edge-restores-marker","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
{"step":"5-kick","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}

fix-preview exports: DEPENDENCY_OUTPUTS_TOTAL_MAX_CHARS,DEPENDENCY_OUTPUT_MAX_CHARS,assignmentPrompt,collectCompletedDependencyOutputs,formatDependencyOutputs,installTeamScheduler
fix-preview patched: true

=== D fix-preview 重放 B（running 边不删 marker） ===
{"step":"0-initial","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
{"step":"1-idle-edge-park","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
{"step":"2-running-edge","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"working","dispatches":0,"captainMailbox":0}
{"step":"3-agent-disposed","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"working","dispatches":0,"captainMailbox":0}
{"step":"4-kick-after-dispose","attempt":1,"attemptId":"attempt-A","taskStatus":"claimed","memberStatus":"idle","dispatches":0,"captainMailbox":0}
```

读法：

- **A**：完整边序列下现有保护已经生效（attempt 不变、dispatch 0）。
- **B**：running 边之后没有新的 idle 边（句柄 dispose、状态边丢失、或同回合内 status poll），marker 已被删除，下一次 kick 把 attempt `1→2`、换新 attemptId，并用新 attempt 重复派同一任务（`Attempt: 2`）。这就是 #345 描述的「status poll 再派一次任务」。
- **C**：与 B 相同，只在 kick 前补一条 idle 边，attempt 就不动 —— 证明 **marker 是唯一开关**。
- **D**：用 loader 在内存中把 running 边的 `parkedAttempts.delete` 替换成空操作后重放 B，attempt 保持 1、dispatch 0 —— 证明删掉那 3 行即可修复。
- 四组 `captainMailbox` 均为 0：#301 的通知当前**完全不存在**。

> 附注：输出里的 `fix-preview patched: true` 是个空断言 —— 它只检查 loader 文本里有没有 `TODO`，与替换是否命中无关。D 真正可信的证据是重放结果本身：若替换没生效，D 会原样复现 B 的 `attempt:2`、`dispatch:1`；实际是 `attempt:1`、`dispatch:0`，说明删掉 running 边的 3 行确实改变了行为。

### 3.3 丢失路径（机制）

`parkedAttempts` 是 `installTeamScheduler` 内的进程级 `Map<memberId, attemptId>`（`src/scheduler.ts:329`），只在两处写入：

- idle 边：`owned?.attemptId === undefined ? delete : set`（`src/scheduler.ts:647-650`）；
- kick 派工成功：`recoverOwned ? set(newAttemptId) : delete`（`:478-479`）。

判定「要不要冷恢复」只看 `owned.attemptId !== parkedAttemptId`（`:419-424`）。因此：

| 路径 | 边序列 | 结果 | 证据 |
|---|---|---|---|
| P1（主因） | idle mark → **running 删 marker** → 句柄 dispose / 丢边 → 下一次 kick | `recoverOwned=true` → `beginTaskAttempt` 尝试号 +1、换 attemptId、重复派工 | 探针 B |
| P2 | 同上，但下一次 kick 来自 `agent_teams_status`（`src/tool-status.ts:40` 每次轮询 `kickTeam`） | 同 P1；队长每查一次状态就可能触发一次旋转 | 探针 B 的 kick 即 `kickTeam`；P1/P2 共用同一路径 |
| P3（可接受） | 进程重启 / 新 scheduler 实例，marker 空，成员仍有 open attempt | 第一次 kick 冷恢复一次（+1），之后再 idle 边 park 稳定 | 设计如此；不进本轮修复范围 |
| P4（缺失功能） | idle 边 park 成功，但无人告知队长 | 队长不知道调度已停，任务可能永远 claimed | 探针 A/B/C/D 的 `captainMailbox:0` |

要点：guidance 唤醒本身**不旋转** attempt —— `kickMember` 先走邮箱路径（`src/scheduler.ts:363-406`），`config.dispatch(..., 'steer')` 不带 attemptId，不经过 ticket/`beginTaskAttempt`。旋转发生在唤醒之后的**下一次 kick**，因为 running 边把 marker 擦了。

### 3.4 可见口径（t3 acceptance 采用）

**A2-1（attempt 保留）**：对成员 M 的任务 T，在 T 的 attempt 未终结期间，下列任一观察点的 `task.attempt` 与 `task.attemptId` 必须与首次派工一致：

- O1 `agent_teams_status` 返回的 `tasks[].attempt` / `attempt_id`（该调用内部会 `kickTeam`）；
- O2 任意其它 kick（新建任务、改派、`update_task`、消息投递失败重试等）之后的 `team.json`；
- O3 若发生一次派工，派工提示词里的 `Attempt: N` / `Attempt id: X` 必须是同一 attempt（正常情况应 **dispatch 次数 0**，不重复派工）。

必须成立的两条序列：

1. `idle → running → idle → kick`（guidance 唤醒后正常 settle）；
2. `idle → running →（无新 idle 边）→ kick`（句柄 dispose / 丢边 / 同回合 status poll）。

允许的唯一例外：新进程/新 scheduler 首次观察到该 attempt 时的一次冷恢复（P3），此后保持稳定。

**A2-2（只通知一次）**：以 captain 邮箱中 id 以 `parked-attempt:` 开头的消息计数。同一 `(memberId, taskId, attemptId)` 至多一条；attempt 变化后允许再发一条；历史通知不删除、不复用；重复 idle 边、重复 kick、进程重启都不得产生第二条同 id 消息。

### 3.5 修复点

#### F1（#345，必做）：running 边保留 marker

`src/scheduler.ts:669-671` 现状：

```ts
      } else {
        parkedAttempts.delete(agent.id)
      }
```

改为删除该 `else` 分支，只保留注释：

```ts
      }
      // Guidance can wake the member without replacing its parked attempt
      // (upstream 0.1.31 #345): keep the marker until the attempt is replaced.
```

验收：探针 D 的行为（重放 B：attempt 1、dispatch 0）。

#### F2（#301，必做）：`notifyParkedAttempt`

在 `src/scheduler.ts` 的 `kickMember` 之后、`syncMemberStatus` 之前新增内部函数（`const notifyParkedAttempt = async (stateRoot: string, teamId: string, agent: Agent): Promise<void> => { ... }`），实现契约如下。

**锁内（`withTeamLock(teamLockKey(stateRoot, teamId), ...)`）**：

1. `fresh = await readTeam(stateRoot, teamId)`；`fresh === undefined || fresh.halted === true || fresh.phase === 'staged'` → return。
2. `current = fresh.members.find(m => m.id === agent.id && m.status !== 'removed')`；`current === undefined || current.status !== 'idle' || current.stopping === true` → return。
3. `owned = ownedOpenTask(fresh.tasks, current.name)`；`owned === undefined || owned.attemptId === undefined` → return。
4. 必须仍处于 park 状态：`owned.attemptId === parkedAttempts.get(agent.id)` 且 `owned.reassigning !== true`；否则 return（成员已被重新派工/改派，不该再提示）。
5. 确定性邮件 id：`` `parked-attempt:${JSON.stringify([current.id, owned.id, owned.attemptId])}` ``。
6. `existing = await readMailbox(stateRoot, teamId, CAPTAIN_KEY)`；`existing.some(m => m.id === id)` → return（**durable 去重**，不依赖进程内 Set）。
7. 内容（必须包含成员名、任务 id、attempt 号、attempt_id、"parked" 字样；上游原文基础上允许补一句 fork 的唤醒方式，测试只断言 token）：

```text
Member "<current.name>" is idle with open task <owned.id> (attempt <owned.attempt ?? 1>, attempt_id <owned.attemptId>). Scheduling is parked; use agent_teams_send_message to continue the same attempt, or agent_teams_reassign_task to restart it.
```

8. `message = { ...createMessage(CAPTAIN_KEY, CAPTAIN_KEY, content), id, sourceTaskId: owned.id, sourceAttemptId: owned.attemptId, sourceTaskStatus: owned.status }`；`await appendMailbox(stateRoot, teamId, CAPTAIN_KEY, message)`。
9. `appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, agent.session), 'agent-teams/message-sent', { teamId, messageId: id, from: CAPTAIN_KEY, to: CAPTAIN_KEY, content, ts: message.ts })`。
10. 返回 `{ captainSessionId: fresh.captainSessionId, memberName: current.name, message }`。

**锁外**：

1. `const team = await readTeam(stateRoot, teamId)`；`const captain = nearestLiveLead(ctx, team)`；`captain === undefined` → 保留未投递状态（下次 turn 走 fallback），return。
2. `const receipt = mailboxPrompt(teamId, CAPTAIN_KEY, [message])`；`steerCaptainReport(captain, CAPTAIN_KEY, message.content, receipt)` 为 true → `withTeamLock(..., () => markMailboxDelivered(stateRoot, teamId, CAPTAIN_KEY, [message.id]))`；false → `releaseMailboxDelivery(stateRoot, teamId, CAPTAIN_KEY, [message.id])`。

**调用点**（`syncMemberStatus` 末尾，`src/scheduler.ts:676`）：

```ts
    if (status === 'idle') {
      try {
        await runtime.kickMember(workspace, located.id, member.name)
        await notifyParkedAttempt(stateRoot, located.id, agent)
      } catch (error: unknown) {
        ctx.logger.warn(`agent-teams: parked-attempt notification failed for ${agent.id}: ${String(error)}`)
      }
    }
```

顺序说明：先 `kickMember` 再通知。若 kick 真的派了工（冷恢复），成员状态已被置 `working`，`notify` 的 `status === 'idle'` 条件不成立，不会为新派工发「parked」通知；若 kick 没派工（正常 park），成员是 `idle`，通知发出。`syncMemberStatus` 本身是 fire-and-forget，通知失败只 warn，不能影响状态落盘。

**需要补的 import**（`src/scheduler.ts` 顶部；已存在的不要重复）：

- `./state.ts`：`appendMailbox`、`CAPTAIN_KEY`、`createMessage`、`readMailbox`（`markMailboxDelivered`/`releaseMailboxDelivery` 已导入）；
- `./events.ts`：`appendTeamEvent`、`captainSessionOf`；
- `./members.ts`：`steerCaptainReport`；
- `./lineage.ts`：`nearestLiveLead`；
- `./mailbox.ts`：`mailboxPrompt`。

`src/members.ts` 已有的 `steerCaptainReport`（`members.ts:207`）与 `deliverToMember`（`members.ts:1115`）无需改动；本轮**预计不改** `src/members.ts`、`src/tool-claim-task.ts`、`src/tool-update-task.ts`（它们出现在 t3 inScope 是为了允许必要的小修，不是必须改）。

### 3.6 明确不做

- 不改 `activateTaskAttempt` / `beginTaskAttempt` / `invalidateTaskAttempt`（`src/state.ts:217/231/252`）：attempt 递增语义是「一次执行尝试」，保留它，只减少「不该发生的旋转」。
- 不改 `classifyChangedPath`、不改门禁拒绝集合（属 A1）。
- 不做跨进程持久化 marker：上游 0.1.31 也没做；P3 的一次冷恢复是设计允许。
- 不改 `docs/quality-gates.md`、`package.json`（t3 outOfScope）。
- 不引入新的 npm 依赖。

### 3.7 回归测试 `scripts/attempt-retention.test.mjs`（t3 新建）

框架：`node --test`（与 `scripts/quality-gates-excluded-scope.test.mjs` 风格一致），`import { installTeamScheduler } from '../lib/scheduler.js'`、`import { CAPTAIN_KEY, createTeamDir, readMailbox, readTeam, writeTeam } from '../lib/state.js'`。跑前必须 `pnpm build`（lib 是测试输入）。

fixture（与探针同构，可复制）：

- 临时工作区 `mkdtemp(join(tmpdir(), 'attempt-retention-'))`，`createTeamDir(join(ws, '.agent-teams'), state)`；
- team：`{ id:'fixture', name:'fixture', captainSessionId:'captain', createdAt:0, taskSeq:1, members:[{id:'writerA',name:'writerA',status:'idle',joinedAt:0}], tasks:[{ id:'t1', subject:'task t1', description:'t1 description', status:'claimed', assignee:'writerA', dependencies:[], attempt:1, attemptId:'attempt-A', kind:'work', createdAt:0, updatedAt:1 }] }`；
- ctx：`on` 收集 `agent/status` handler；`agents.get` 走内存 Map（captain + member，member 带 `session`/`steer`/`whenIdle`）；`logger` 收集 warn；
- `installTeamScheduler(ctx, { stateDir: '.agent-teams', dispatch: recorder })`，recorder 记录 `{ memberName, mode, attemptId, text }` 并返回 true；
- 触发：`agent.status = status; handlers.get('agent/status')({ agent, status })`。因为 `syncMemberStatus` 是异步 fire-and-forget，**不要用固定 sleep 猜**：写 `waitFor(async () => predicate, 2000)` 轮询 `readTeam`，超时失败并打印最后一次快照。

用例矩阵：

| 编号 | 序列 | 断言 |
|---|---|---|
| R1 | idle 边（park）→ running 边 → 从 `agents` Map 删除成员（模拟 dispose）→ `kickTeam` | `task.attempt === 1`、`task.attemptId === 'attempt-A'`、`dispatches.length === 0`（**当前实现失败，修复后通过**） |
| R2 | idle → running → idle → `kickTeam`（完整 settle 序列） | 同上；保护原有行为不回退 |
| R3 | idle 边 park 后 `kickTeam` 两次 | attempt/attemptId 不变、dispatch 0；captain 邮箱里 `parked-attempt:` 前缀消息恰好 1 条 |
| R4 | R3 之后再次触发 idle 边（成员仍 idle、attempt 未变） | 邮箱里同前缀仍只有 1 条（durable 去重），id 不变 |
| R5 | 直接把 `task.attempt=2`、`attemptId='attempt-B'` 写回，触发 idle 边 | 允许出现第 2 条通知，id 含 `attempt-B`，且两条 id 不同；attempt 保持 2 |
| R6 | 冷恢复允许一次：新建 scheduler 实例（新 `installTeamScheduler`）但不清 state，成员 idle、无 marker，`kickTeam` | 第一次 kick：attempt 2、dispatch 1（记录在测试注释里作为设计允许项）；第二次 kick：attempt 仍 2、dispatch 仍 1 |
| R7 | 任务置终态：`task.status='completed'`、`task.verdict='pass'`，再调 `invalidateTaskAttempt(task)`（终态分支只清 `attemptId`/`handoffId`，不复活任务，`src/state.ts:257-266`），然后触发 idle 边 | 无 `parked-attempt:` 通知；marker 被清除（再 kick 不派工，`ownedOpenTask` 不算 completed） |
| R8 | `task.reassigning = true` 时触发 idle 边 | 无通知（防止改派过程中误报） |
| R9 | 通知的 captain steer（两条子用例）：(a) `steer` 正常返回 → 已投递；(b) `steer` 抛错（`steerCaptainReport` 内部 catch 返回 false）→ 释放租约 | (a) `steer` 恰好 1 次，receipt 含 `[Source task t1`（`mailboxPrompt` 的 header）且含 `attempt_id attempt-A`；邮箱里该消息 `deliveredAt !== undefined`，`readPendingMailbox` 长度 0。(b) 该消息 `deliveryClaimedAt === undefined`，`readPendingMailbox` 仍包含它（下次 turn 走 fallback） |

断言辅助：读 `team.json` 用 `readTeam`，不要直接 `JSON.parse` 文件（避免绕过 schema 校验）；邮箱用 `readMailbox(root, 'fixture', CAPTAIN_KEY)`。

测试计数：9 条（R1–R9）。R1 在修复前必须失败——交付时在 `docs/attempt-retention.md` 记录「修复前 R1 失败、R3/R4/R5 失败（无通知）」的证据（可贴修复前的一次运行输出）。

### 3.8 `docs/attempt-retention.md`（t3 新建）内容要求

1. 口径：抄 §3.4 的 A2-1/A2-2（含允许的一次冷恢复）。
2. 上游映射：#345/#301 引文，说明本地实现与上游 0.1.31 的差异（内容模板多一句 `agent_teams_send_message`；id 去重、steer 锁外顺序同上游）。
3. 证据：探针 B/D 的 before/after 行（`attempt 1→2` vs `attempt 1`），以及 R1 修复前失败输出摘要。
4. 边界：进程重启只允许一次冷恢复；队长看到 parked 通知后的两种操作（消息唤醒继续同一 attempt / 改派重启）；不通知的情形（reassigning、stopping、halted/staged、无 open attempt）。
5. 追踪表：R1–R9 → `src/scheduler.ts` 行号。

### 3.9 接线与顺序

- `package.json` 在 t3 outOfScope：`attempt-retention.test.mjs` 本轮的入口是 t3 verify 第 2 条 `node --test scripts/attempt-retention.test.mjs`；**不要**在 t3 里改 package.json。
- t7 集成收口时（`package.json` 在其 inScope）把它挂进链：

```json
"verify:attempt-retention": "node --test scripts/attempt-retention.test.mjs",
```

并插入 `"verify"` 链（建议放在 `pnpm verify:events` 之后）。t7 的 acceptance 含「测试计数与实际套件一致」，届时同步 README/HANDOFF 的计数。

### 3.10 风险

- **行为变化**：F1 之后，「成员 idle 且有 open attempt」的成员不再被自动重派同一任务。若成员真的失联且没人发消息/改派，任务会停在 `claimed`——这正是 #301 通知要覆盖的场景；通知里必须给出下一步，否则队长只能手动翻状态。
- **误报**：`notifyParkedAttempt` 的锁内条件必须与 ticket 逻辑一致（`owned.attemptId === parkedAttempts.get(...)`）；条件放宽会在每次 idle 边刷屏，条件收紧会漏报。R3/R4 锁死这一点。
- **异步顺序**：`syncMemberStatus` 在 `ctx.on('agent/status')` 里 fire-and-forget（`src/scheduler.ts:679-683`），`notify` 的失败必须被 catch，否则会变成未处理 rejection。
- **探针 D 的替换依赖 lib 的代码格式**：`lib/scheduler.js` 里 `else { parkedAttempts.delete(agent.id); }` 被压缩成一行，正则才匹配得上。修复落地后不再需要 fix-preview；若有人重跑探针 D，需确认当时代码形状。

---

## 4. 验收追踪矩阵

### 4.1 t1 acceptance（本规格自身）

| t1 acceptance | 本规格落点 | 证据 |
|---|---|---|
| spec 覆盖 A1 的 11 类事件、loader 接口、verify:events 接线 | §1.2（12 类表 + 11 类基线口径）、§1.3（loader 契约）、§1.4（V0–V8）、§1.5（package.json 两处编辑） | 本文 |
| 以及 A2 的丢失路径、修复点、回归测试 | §3.3（P1–P4）、§3.5（F1/F2）、§3.7（R1–R9） | 本文 |
| A2 探针已真实执行，命令与输出原文写入 spec | §3.2（脚本路径/SHA256/命令/完整 stdout）+ 附录 A（脚本全文） | exit 0；SHA256 `9E7D01FD…CDEE` |
| spec 列出每条 acceptance 对应的测试文件/代码位置，不改 src/ | §4.2（t2/t3）、§4.3（t4/t5/t6/t7）；t1 只新增本文 | `git status --porcelain` 仅本文 + 既有未跟踪文件 |

### 4.2 t2（A1 实现）acceptance → 文件/行

| t2 acceptance | 实现位置 | 测试/证据 |
|---|---|---|
| 事件写保护回归覆盖 11 类（≥ 本地 12 类）：越界不写、识别类型照写、append 失败不外溢 | `scripts/verify-events.mjs` V1/V2/V3/V4/V8；`scripts/mock-dsh-session-loader.mjs` | 套件自身；`pnpm verify:events` 输出 `verify-events: 9/9 passed` |
| verify 链包含新套件 | `package.json`：新增 `verify:events`，插入 `verify` 链（§1.5） | `corepack pnpm verify` 日志中出现 `verify-events:` |
| 完成门禁区分「显式重叠」与「默认排除」，分别点名 | `src/qg-paths.ts` 新增 `defaultExclusionReason`；`src/qg-create-completion.ts:353-364` 循环（§2.3） | 建议 `scripts/quality-gates-tdd.mjs` 两 case（§2.6，**需队长放宽 t2 scope**）；t4 独立探针兜底 |
| 所有 verify exit 0、未改 outOfScope | — | t2 三条 verify 命令；`git diff --name-only` 对照 §5.1 |

### 4.3 t3（A2 实现）acceptance → 文件/行

| t3 acceptance | 实现位置 | 测试/证据 |
|---|---|---|
| 成员空闲后重新唤醒/派工 attempt 与上次一致，且有回归 | `src/scheduler.ts:669-671` 删除 running 边 delete（F1，§3.5） | `scripts/attempt-retention.test.mjs` R1/R2/R6；探针 B/D 对照（§3.2） |
| 空闲未完成 attempt 只通知一次 | `src/scheduler.ts` 新增 `notifyParkedAttempt` + 调用点（F2，§3.5） | R3/R4/R5/R7/R8/R9；`docs/attempt-retention.md` 口径 |
| 四条 verify exit 0、未改 outOfScope | — | t3 四条 verify 命令；diff 对照 t3 inScope |

### 4.4 t4 / t5 / t6 / t7

| 任务 | 用本规格的哪节做验收 |
|---|---|
| t4 独立验证 | §3.2 探针（可复用附录 A 脚本）+ 自写探针覆盖 A2-1/A2-2；§1.4 用 `pnpm verify:events` 真跑；§2.4 文案逐字比对；t4 acceptance 的「11 类」按 §1.2 口径覆盖 12 类（超集可接受） |
| t5 复审 A1 | §1.4 用例齐全性、§2.3 拒绝集合不变、§2.4 文案、§4.2 证据链 |
| t6 复审 A2 | §3.4 口径、§3.5 F1/F2 契约、§3.7 R1–R9（尤其 R1 修复前失败证据）、§3.6 未做项 |
| t7 集成 | §3.9 接线（`verify:attempt-retention` 挂链）、§2.5 文档措辞、版本号与计数同步 |

---

## 5. 风险、未决与范围缺口

### 5.1 范围纪律

- t1：只改 `agent-teams-plugin/docs/upstream-alignment-r2.md`。
- t2：只改 §4.2 列出的 8 个 inScope 文件；`src/members.ts`、`src/scheduler.ts`、`src/tool-reassign-task.ts`、README* 是 outOfScope，**不得**碰。
- t3：只改 t3 inScope 的 6 个路径；`src/qg-*`、两个新脚本、`package.json` 是 outOfScope。
- 任何验证都要先 `pnpm build`（测试 import `../lib/`）；`pnpm verify` 的 readme/distribution 用例需要 `PATH=D:\dsh开发\_realtest\_shim` 前缀（HANDOFF 记录），否则 exit 1 是环境缺失不是回归。

### 5.2 未决 1：t2 缺 #177 回归测试文件（需队长裁定）

见 §2.6。二选一：给 t2 追加 `scripts/quality-gates-tdd.mjs`（推荐）或 `scripts/quality-gates-excluded-scope.test.mjs`。在裁定前，t2 只能实现 §2.3 的文案，回归证据依赖 t4 独立探针；复审 t5 会看到这个缺口。

### 5.3 未决 2：11 类 vs 12 类口径

t1/t2/t4 的 acceptance 都写「11 类」。本规格的口径：**11 = 上游对齐基线，12 = 本地全量**；回归覆盖 12 类（11 是它的子集），并保留 `UPSTREAM_ELEVEN` 常量与 V8 断言。这样既不漏 fork 的 `member-landed`，也能对上游 diff 交代。若复审坚持只测 11 类，删除 V8 与第 12 行即可，但那是覆盖缩小，不建议。

### 5.4 未决 3：文档与实现的既有偏差

`docs/quality-gates.md:492` 写了「其他 git 仓库根」属默认硬排除，但 `src/qg-paths.ts:49-59` 未实现。本轮按 §2.5 在文档标注「未实现」，不扩代码行为（扩了会改变拒绝集合，超出 A1 的「文案改进」范围）。

### 5.5 探针与复现

- 探针脚本是临时产物（`%TEMP%`），t4 可直接复用；如果要重跑，注意它硬编码 `LIB = 'D:/dsh开发/agent-teams-plugin/lib/'`，换机需改。
- 探针里的 `dispatch` 只记录，不真的唤醒 agent；所以「一次通知的 steer 调用」由 R9 在单元测试里覆盖，探针不覆盖 steer。
- 附录 A 是探针全文；若脚本被清理，按 §3.7 的 fixture 可重写。

---

## 附录 A：A2 探针脚本全文（临时文件，不进仓库）

路径：`C:\Users\WMQ\AppData\Local\Temp\probe-attempt-retention.mjs`
SHA256：`9E7D01FD189F4121E61617648F9DD060FE36BB39CDA5841400963853A254CDEE`

```js
#!/usr/bin/env node
/**
 * A2 行为探针（临时文件，不进仓库）
 *
 * 目的：用真实编译产物 lib/scheduler.js 观察「成员空闲（带未完成 attempt）后
 * 被唤醒」时 attempt / attemptId 的现有变化：running 边删除 park marker 之后，
 * 下一次 kick 是否重复派同一任务并把 attempt 号 +1。
 *
 * 序列：
 *   A 完整边序列 idle → running → idle → status poll：现有保护是否生效
 *   B running 边之后没有新的 idle 边（句柄 dispose / 丢边）→ 下次 kick
 *   C 与 B 相同，但在 kick 前补一条 idle 边：证明 marker 是唯一开关
 *   D fix-preview：ESM loader 在内存中删掉 running 边的 parkedAttempts.delete，
 *     重放 B（不修改仓库文件）
 *
 * 运行：node %TEMP%\probe-attempt-retention.mjs
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { register } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'

const LIB = 'D:/dsh开发/agent-teams-plugin/lib/'
const MOD = suffix => pathToFileURL(LIB + suffix).href
const { installTeamScheduler } = await import(MOD('scheduler.js'))
const { createTeamDir, readTeam, readMailbox, CAPTAIN_KEY } = await import(MOD('state.js'))

const TEAM = 'fixture'
const MEMBER = 'writerA'
const ATTEMPT_ID = 'attempt-A'

function sessionOf(cwd) {
  return {
    header: { cwd, seedLength: 0 },
    events: [],
    append() {},
    requestHeader() { return { config: { provider: 'fake', model: 'fake' } } },
  }
}

function agentOf(id, workspace) {
  return {
    id, status: 'idle', options: { provider: 'fake', model: 'fake' },
    session: sessionOf(workspace), steer() {}, followup() {}, cancel() {}, whenIdle: async () => {},
  }
}

function runtime(workspace, installer = installTeamScheduler) {
  const handlers = new Map()
  const agents = new Map()
  const dispatches = []
  const captain = agentOf('captain', workspace)
  const member = agentOf(MEMBER, workspace)
  agents.set('captain', captain)
  agents.set(MEMBER, member)
  const ctx = {
    effect: setup => setup(),
    on: (name, fn) => { handlers.set(name, fn); return () => {} },
    tools: { register() {} },
    agents: { list: () => [], get: id => agents.get(id) },
    llm: { resolveCallConfig: async c => c, listModels: async () => [] },
    subagents: {
      registerContinuableSetup: () => () => {}, listChildren: async () => [],
      listDescendants: async () => [], followup: async () => 'accepted', interrupt() {},
      drainContinuableChildren: async () => {},
    },
    logger: { debug() {}, warn() {}, info() {} },
  }
  const scheduler = installer(ctx, {
    stateDir: '.agent-teams',
    dispatch: async (_captain, _teamId, memberName, text, _signal, mode, attemptId) => {
      dispatches.push({
        memberName, mode, attemptId,
        attemptLine: (text.match(/Attempt[^\n]*/g) ?? []).join(' | '),
      })
      return true
    },
  })
  const fire = async (status, agent = member) => {
    agent.status = status
    handlers.get('agent/status')({ agent, status })
    await delay(150)
  }
  return { ctx, agents, handlers, dispatches, captain, member, scheduler, fire }
}

function teamState() {
  return {
    id: TEAM, name: 'fixture', captainSessionId: 'captain', createdAt: 0,
    taskSeq: 1,
    members: [{ id: MEMBER, name: MEMBER, status: 'idle', joinedAt: 0 }],
    tasks: [{
      id: 't1', subject: 'task t1', description: 't1 description',
      status: 'claimed', assignee: MEMBER, dependencies: [],
      attempt: 1, attemptId: ATTEMPT_ID, kind: 'work', createdAt: 0, updatedAt: 1,
    }],
  }
}

async function snapshot(rt, workspace) {
  const root = join(workspace, '.agent-teams')
  const team = await readTeam(root, TEAM)
  const task = team.tasks[0]
  const mail = await readMailbox(root, TEAM, CAPTAIN_KEY)
  return {
    attempt: task.attempt, attemptId: task.attemptId, taskStatus: task.status,
    memberStatus: team.members[0].status,
    dispatches: rt.dispatches.length, captainMailbox: mail.length,
  }
}

async function scenario(label, run, installer) {
  const workspace = await mkdtemp(join(tmpdir(), 'probe-attempt-'))
  try {
    await createTeamDir(join(workspace, '.agent-teams'), teamState())
    const rt = runtime(workspace, installer)
    const trace = []
    const record = async step => trace.push({ step, ...(await snapshot(rt, workspace)) })
    await record('0-initial')
    await run({ rt, workspace, record })
    console.log(`\n=== ${label} ===`)
    for (const row of trace) console.log(JSON.stringify(row))
    for (const d of rt.dispatches) console.log('dispatch: ' + JSON.stringify(d))
    return trace
  } finally { await rm(workspace, { recursive: true, force: true }) }
}

// A: 完整边序列。idle（park）→ running（当前实现删 marker）→ idle（重新 park）→ kick
await scenario('A 完整边序列 idle→running→idle→status poll', async ({ rt, workspace, record }) => {
  await rt.fire('idle'); await record('1-idle-edge')
  await rt.fire('running'); await record('2-running-edge')
  await rt.fire('idle'); await record('3-idle-edge-again')
  await rt.scheduler.kickTeam(workspace, TEAM, rt.captain); await record('4-status-poll-kick')
})

// B: running 边之后没有新的 idle 边（句柄被 dispose / 边丢失），下次 kick
await scenario('B running 后无 idle 边，再 kick（当前实现）', async ({ rt, workspace, record }) => {
  await rt.fire('idle'); await record('1-idle-edge-park')
  await rt.fire('running'); await record('2-running-edge-marker-deleted')
  rt.agents.delete(MEMBER); await record('3-agent-disposed')
  await rt.scheduler.kickTeam(workspace, TEAM, rt.captain); await record('4-kick-after-dispose')
})

// C: 与 B 相同，只是在 kick 前补一条 idle 边（证明 marker 是唯一开关）
await scenario('C B + kick 前补一条 idle 边', async ({ rt, workspace, record }) => {
  await rt.fire('idle'); await record('1-idle-edge-park')
  await rt.fire('running'); await record('2-running-edge')
  rt.agents.delete(MEMBER); await record('3-agent-disposed')
  await rt.fire('idle', agentOf(MEMBER, workspace)); await record('4-idle-edge-restores-marker')
  await rt.scheduler.kickTeam(workspace, TEAM, rt.captain); await record('5-kick')
})

// D: fix-preview —— loader 在内存中改写 scheduler.js，删掉 running 边的 delete
const loaderPath = join(tmpdir(), 'probe-fix-loader.mjs')
await writeFile(loaderPath, [
  "import { readFile } from 'node:fs/promises'",
  'export async function load(url, context, nextLoad) {',
  "  if (url.includes('/lib/scheduler.js') && url.includes('fix-preview=1')) {",
  '    const source = await readFile(new URL(url), "utf8")',
  "    const patched = source.replace(/else \\{\\s*parkedAttempts\\.delete\\(agent\\.id\\);\\s*\\}/, 'else { /* fix-preview: keep marker */ }')",
  '    return { format: "module", source: patched, shortCircuit: true }',
  '  }',
  '  return nextLoad(url, context)',
  '}',
].join('\n'), 'utf8')
register(pathToFileURL(loaderPath).href)
const fixed = await import(pathToFileURL(LIB + 'scheduler.js').href + '?fix-preview=1')
console.log('\nfix-preview exports: ' + Object.keys(fixed).join(','))
console.log('fix-preview patched: ' + String(!(await readFile(join(tmpdir(), 'probe-fix-loader.mjs'), 'utf8')).includes('TODO')))

await scenario('D fix-preview 重放 B（running 边不删 marker）', async ({ rt, workspace, record }) => {
  await rt.fire('idle'); await record('1-idle-edge-park')
  await rt.fire('running'); await record('2-running-edge')
  rt.agents.delete(MEMBER); await record('3-agent-disposed')
  await rt.scheduler.kickTeam(workspace, TEAM, rt.captain); await record('4-kick-after-dispose')
}, fixed.installTeamScheduler)
```
