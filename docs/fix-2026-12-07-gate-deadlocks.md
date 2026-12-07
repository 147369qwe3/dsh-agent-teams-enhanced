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

## 没有改的（需要授权）

`cancelled` 任务的 `residual-unknown` 仍然是永久 blocker。这条是 fail-closed 的核心：
宿主既没有 workspace lease 也没有 writer 事件，插件无法证明「没人在写」。
文档给的两个放宽方向（用后来同 scope 的通过记录覆盖、加一个显式归档 API）都会打开 GO 洞，
需要产品负责人明确授权后才做，不擅自实现。

## 核实结论

- **版本号**：`d0f6ea6` 根本没改 `package.json`（`git show d0f6ea6 -- package.json` 为空），
  提交信息里的 `release 0.1.30-enhanced.21` 是未兑现的声明。当前 `.20` 与 `HANDOFF.md:71-72` 的冻结口径一致，无需改动。
- **`lifecycle-verify` 与实现不一致**：文档 §5.2 担心的那条**已不存在**。
  `scripts/lifecycle-verify.mjs:501-502` 现在断言 failed 任务**被拒**重新指派，与
  `src/tool-reassign-task.ts:89-91` 的实现一致；替代路径是 `create_task({supersedes})` 开新一轮。

## 验证

`pnpm typecheck`、`pnpm build` 通过。以下全部绿（本地实测）：

- `pnpm verify:quality-gates`（149 tests，146 pass / 0 fail）
- `pnpm verify:issue-regressions`（135 tests，含新增 10 条）
- `node scripts/lifecycle-verify.mjs`、`node scripts/stress-verify.mjs`、`node scripts/member-failure-tdd.mjs`、`node scripts/fallback-tdd.mjs`
- `node scripts/verify.mjs`、`pnpm verify:events`、`pnpm verify:attempt-retention`、`pnpm verify:corrupt-state`、`pnpm verify:tool-policies`、`pnpm verify:consult`

新增测试 `scripts/delivery-gates-followup.test.mjs`（10 条），已接入 `verify:issue-regressions`。

## 仍然存在的边界

1. 这些改动只在本仓库与 `lib/` 生成物里验证过，**没有在宿主内真实团队里复跑**——
   下游那三处死结要等装上新版后由他们确认。
2. 历史 `cancelled` 记录不会因为这次改动变成可通过，`coupling-p841-851` 的 Delivery 仍会 blocked。
3. 团队级 `rerun_timeout_ms` 是「调大预算」，不是「跳过重跑」。想不重跑的检查应该从 `verify` 移出去、作为 `acceptanceResults` 证据。
