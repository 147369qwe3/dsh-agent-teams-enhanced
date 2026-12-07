# 修复：delivery 门禁的四处死结（2026-12-07）

对应下游项目的问题单 `docs/delivery-gates-followup-2026-12-07.md`（来自机械选型助手团队 `coupling-p841-851`）。
版本保持 `0.1.30-enhanced.20`，未发布、未打 tag。

## 改了什么

| 问题 | 根因 | 改法 | 位置 |
|---|---|---|---|
| finding ledger 首次提交必然失败 | ENOENT 分支把**内存中待写入**的 `findingHistory` 当成「曾经有过账本」的证据，而账本恰恰在这之后才创建；错误发生在 `atomicWriteText` 之前，所以重试也永久失败 | 写路径（`append=true`）遇 ENOENT 时落空继续，建账本并记 `findingLedgerHead`；真的 corruption（head 已声明但文件没了）与读路径仍然 fail closed | `src/state.ts` `reconcileFindingLedger` |
| 成员被移除后 `edit_plan` 被历史任务挡住 | 图校验遍历**全部**任务、只看活跃成员，已终态任务的 assignee 被当成非法 owner | 终态任务的历史 assignee 不再要求活跃 owner；仍能派发的任务照旧 | `src/tools-plan.ts` `validateStagedGraph` |
| 移除 reviewer 后历史 review 全部失效 | review 归属校验只认「活跃成员」，终态 review 的 verdict 被追溯作废 | 终态 review 只要求「该成员曾存在」；活跃 review 仍需 active owner | `src/qg-review-chain.ts` `reviewLinkError` |
| `verify` 为空 + `rerun_checks` 双向夹死 | 带命令报 `unknown evidence`，不带命令报 `commandsRun missing evidence`，没有第三种可能 | 创建期就拒绝「rerun 团队建空 verify 的 verification/integration 任务」；完成期空 verify 不再强要命令证据，但仍保留矛盾检查 | `src/qg-create-completion.ts`、`src/tool-update-task.ts` |
| rerun 超时写死 120s | 常量硬编码，慢但诚实的检查只能从 `verify` 里删掉（等于悄悄缩小门禁覆盖） | 新增团队级 `rerun_timeout_ms`（5000–900000，默认 120000），worker 与 land 都按它跑 | `src/rerun.ts`、`src/types.ts`、`src/tool-create.ts`、`src/tool-update-task.ts`、`src/tool-land.ts`、`src/tool-status.ts` |
| cancelled 记录的 blocker 与「真的不安全」混在一起 | 两类原因用同一句式输出 | blocker 文案加 `historical evidence gap (cancelled, no live work to verify)` 前缀；**GO 判定不变** | `src/qg-delivery.ts` |

## 第二轮：给 cancelled 记录一条可审计的出口（团队 `gate-followup-1207`）

上面那条「cancelled 永远 blocked」的第一人称判断，在第二轮被换成了一条更窄的规则：
**不证明「没人写」，但承认「同一批路径后来被完整重做并验证过」。**

覆盖任务必须同时满足（缺一即回落到原 blocker）：

| 条件 | 理由 |
|---|---|
| `completed` 且 `attempt > 0` | 只看跑完的尝试，未完成的不能当证据 |
| `kind` ∈ {implementation, repair, integration} | 只有会写工作区的种类才算重做 |
| `supersedes` 含该 cancelled id | 显式声明「我取代它」，不靠时间先后推断 |
| `inScope` 覆盖 cancelled 的每条路径 | 少一条就漏审 |
| **`changedPaths` 覆盖 cancelled 的每条路径** | 光声明不算，必须证明真写过 |

最后一条是第二轮 review 抓出来的漏洞：只比 `inScope` 时，一个 `changedPaths: []`、
一个字节都没写的覆盖任务也能让 cancelled 记录消失，而 cancelled 声明的路径从未进过审计面。
现在 `changedPaths` 缺失或为空一票否决；`cancelled.inScope` 为空、含目录模式（末尾斜杠 / `.` / `./`）
或含通配（`* ? [ ] { }`）时直接 fail-closed，不做任何推论。

放行时的留痕（写进 delivery warnings，逐字）：

```
... its changedPaths prove it wrote every path t2 declared (src/a.ts, src/b.ts), so the
delivery audit reads those writes rather than this record's declaration; the cancelled
attempt's own write audit stays unproven and is not credited
```

第二段是重点：**cancelled 那条记录自己的 write audit 依然不算数**，只是这次交付的审计面
改由覆盖任务的实写来承担。

## 成员名复活

`add_member` 撞上同名 `removed` 成员时原地复活（保留那一行与历史，按新入参更新 role/description），
不再逼出 `domain-v2` 这类读不懂的名字。旧 session id 在 retired deny list 里，复活不会复用；
新 session 承接新 attempt，名字 + attemptId 唯一标识执行体，capability 仍绑定 `member.id`。

复活**不**清理旧的未读 mailbox 或 pending 任务——`remove_member` 当时已丢弃全部未读并退回非终态任务，
复活只继承已读历史，这是有意的。

## 仍然没有改的（需要授权）

两个放宽方向仍然没做，因为都会打开 GO 洞：

1. **显式归档 API**：让队长手动把 cancelled 记录标成「已归档」。带理由+磁盘核实记录能做，
   但它把「谁保证磁盘干净」交给了人；要做得可信，需要额外的审计字段与二次确认。
2. **同 scope 通过记录覆盖** 的简化版（只比声明、不比实写）：第二轮已经证明这版可被一句
   声明骗过，因此不采用；采用的严格版见上表。

`residual-unknown` 且**找不到覆盖任务**的 cancelled 记录，仍是永久 blocker。这是 fail-closed 的核心：
宿主既没有 workspace lease 也没有 writer 事件，插件无法证明「没人在写」。

## 核实结论

- **版本号**：`d0f6ea6` 根本没改 `package.json`（`git show d0f6ea6 -- package.json` 为空），
  提交信息里的 `release 0.1.30-enhanced.21` 是未兑现的声明。当前 `.20` 与 `HANDOFF.md:71-72` 的冻结口径一致，无需改动。
- **`lifecycle-verify` 与实现不一致**：文档 §5.2 担心的那条**已不存在**。
  `scripts/lifecycle-verify.mjs:501-502` 现在断言 failed 任务**被拒**重新指派，与
  `src/tool-reassign-task.ts:89-91` 的实现一致；替代路径是 `create_task({supersedes})` 开新一轮。

## C 段：重启后在宿主里冒烟（2026-12-07 21:22 之后）

重启后的进程用的是新构建（`d4d0e28` + 输出 schema 补丁），实测：

| 探针 | 结果 |
|---|---|
| 建团传 `rerun_timeout_ms: 600000` | **通过**：`team.json` 里 `rerunTimeoutMs: 600000` 落盘（旧进程会直接忽略该参数） |
| `add_member` → `remove_member` → 同名 `add_member` | **通过**：`members` 仍只有一行，`status: idle`、`id: ""`、`revivedAt` 有值、`role` 按第二次入参更新，没有出现 `probe-a-v2` |
| 建团返回值 | **发现一处回归并已修**：见下 |
| finding ledger 首写 | 待验：只有真的出现 `verdict=needs_revision` 才有数据可写，不能为验证而制造失败 |
| cancelled 覆盖出口端到端 | 待验：需要在真宿主里产生一条 cancelled 记录并用覆盖任务解除，等真实团队遇到时确认 |

**回归（已修，待再次重启生效）**：`agent_teams_create` 的 `output` 声明是
`additionalProperties: false`，而我加 `rerun_timeout_ms` 时只改了参数、没改返回值声明。
于是在传该参数时，工具**已经建好团队**，却在返回值校验时报
`value.rerun_timeout_ms is not a declared property`，调用方拿到错误、状态却已落盘——
比单纯报错更糟，因为它会诱导重试并叠第二个团队。已补上声明，并加了一条
「返回值不得出现未声明字段」的结构测试（扫 `output.schema.properties`，不硬编码字段名），
`scripts/delivery-gates-followup.test.mjs` 增至 29 条。

## 验证

`pnpm typecheck`、`pnpm build` 通过。以下全部绿（本地实测，第二轮集成时复跑）：

- `pnpm verify:quality-gates`（149 tests，146 pass / 0 fail / 3 POSIX-skip）
- `pnpm verify:issue-regressions`（154 tests，0 fail）
- `node scripts/lifecycle-verify.mjs` — `all lifecycle checks passed`
- `node scripts/stress-verify.mjs` — `all complex stress checks passed`
- `node scripts/member-failure-tdd.mjs`（23 tests，0 fail）
- `node --test scripts/delivery-gates-followup.test.mjs`（28 tests，0 fail）
- `node scripts/fallback-tdd.mjs`、`node scripts/verify.mjs`、`pnpm verify:events`、
  `pnpm verify:attempt-retention`、`pnpm verify:corrupt-state`、`pnpm verify:tool-policies`、`pnpm verify:consult`

新增测试 `scripts/delivery-gates-followup.test.mjs`（28 条），已接入 `verify:issue-regressions`。
覆盖出口的反例是逐条实测的：`changedPaths` 为空 / 缺失 / 无交集 / 只写其中一条，四种都仍报原 blocker；
`'src/'` 与 `'src'` 双向不互认；目录与通配 scope 在入口即 fail-closed。

## 仍然存在的边界

1. 这些改动只在本仓库与 `lib/` 生成物里验证过，**没有在宿主内真实团队里复跑**——
   下游那三处死结要等装上新版后由他们确认。
2. 历史 `cancelled` 记录不会因为这次改动自动变绿：只有找到满足上表全部条件的覆盖任务才会解除，
   `coupling-p841-851` 的 Delivery 仍会 blocked。
3. 团队级 `rerun_timeout_ms` 是「调大预算」，不是「跳过重跑」。想不重跑的检查应该从 `verify` 移出去、
   作为 `acceptanceResults` 证据。
4. **评审不通过在本轮宿主上没有结构化通道**。运行中的宿主进程是修复前的版本（启动早于基线提交），
   `review` 任务带结构化 `findings` 会撞 finding-ledger 首次写入的死锁；带 `verdict=needs_revision`
   却不带 findings 又被工具拒绝。本轮 t3 因此以 `failed` + 全文 output 承载结论，未伪造账本。
   这一条在修复后的进程里应已消失，但没有在宿主内实测过——与第 1 条同源。
5. `revivedAt` 只写不读（状态视图看不出某行换过执行体）；`coveringTaskOf` 取第一个匹配的覆盖任务，
   多条 `supersedes` 时留痕点名哪一个取决于依赖数组顺序。两条记为 follow-up，不阻塞本轮。
