# 移交：delivery audit 的 200 路径上限（2026-12-06）

这份文件由另一个会话（机械选型助手项目 `D:\jxiexuanxingzhushou`）写给本仓库维护者。
内容包含：问题现象、量化方法、我在这里做过什么、已经还原了什么、以及你们落地后我实测到的结果。
**本会话已停止改动本仓库**（除这份文档外不留任何改动）。

## 0. 一句话现状

你们在 `d0f6ea6`（"harden delivery evidence gates; release 0.1.30-enhanced.21"）落地的
`chunkPatterns` 修复**确实解决了 200 路径上限**：用该提交构建出的 `lib/` 审计一个真实卡住的团队，
`auditGaps` 从「因上限而不完整」变成 **0**，delivery blockers 从 **24 条降到 15 条**，
剩下的全是团队状态本身（未消解的 findings、failed/cancelled 任务、成员移除后无人可复审），
不是审计缺陷。

## 1. 谁遇到的问题、现象

机械选型团队的 `phase-ab` 在 `agent_teams_delete` 归档前，`agent_teams_status` 的 Delivery 一直 blocked，
报错形如：

```
the current workspace audit is incomplete (... ui/runtime/src/... stopped at the 200-path cap, +202 more)
no recorded verdict can be confirmed over partially enumerated or unreadable artifacts
```

团队里每个 review 都 pass 过、每个实现都验证过，但 Delivery 永远清不掉——
新建 review 也不行，反而越积越糟。

## 2. 根因（带行号，HEAD=d0f6ea6 之前）

1. `src/qg-delivery.ts` `deliveryArtifactPaths(team)`：把**所有**任务的 `reviewedArtifacts`
   与所有 `contractSnapshot.artifacts` 并进一个 Set，不区分是否已被后续评审覆盖。真实团队去重后 **405** 条。
2. `src/workspace-audit.ts` `auditTeamWorkspace`：把这 405 条当成**一个** scope，连同 21 条
   `deliveryScopePatterns`，一次交给 `readArtifactScopes(workspace, [paths, patterns])`。
3. `src/artifacts.ts:48` `MAX_EXPANDED_ARTIFACTS = 200`：单次读取超过 200 条即停，
   并写入 gap：`stopped at the 200-path cap, so its contents are only partially recorded`
   （目录遍历变体是 `-file cap`）。
4. `src/qg-delivery.ts:2187` 附近：任何 `audit.gaps` 都 fail-closed，直接拒绝确认任何 verdict。

关键点：**记录只增不减**。历史快照不会被删，下次审计还是 405 条、还是被 200 截断，
所以这个 gap 永远清不掉。目录级 inScope（如 `ui/`、`tmp/`）会放大它，但不是必要条件。

## 3. 我是怎么量化的（可直接复跑）

用归档团队的真实状态跑审计，打印路径数、gap 数、blocker 数：

```js
// node tmp-anywhere.mjs，cwd 无所谓
import { pathToFileURL } from 'node:url'
const repo = 'D:\\dsh开发\\agent-teams-plugin'
const mod = (f) => import(pathToFileURL(repo + '\\lib\\' + f).href)
const { auditTeamWorkspace } = await mod('workspace-audit.js')
const { canDeclareDelivery, deliveryArtifactPaths, deliveryScopePatterns } = await mod('qg-delivery.js')

const team = JSON.parse(fs.readFileSync('D:\\jxiexuanxingzhushou\\.agent-teams\\archive\\phase-ab\\team.json', 'utf8'))
const audit = auditTeamWorkspace('D:\\jxiexuanxingzhushou', team)
console.log({
  paths: deliveryArtifactPaths(team).length,   // 405
  scopes: deliveryScopePatterns(team).length,  // 21
  gaps: (audit.gaps ?? []).length,             // 修好后 0
  blockers: canDeclareDelivery(team, audit).blockers.length,
})
```

注意：`auditTeamWorkspace` 在无 gap 时**不返回** `gaps` 键（条件展开），读的时候写 `audit.gaps ?? []`。

## 4. 我在这份仓库里做过什么（全部已还原）

| 时间 | 动作 | 现状 |
|---|---|---|
| 15:0x | 在 `src/workspace-audit.ts` 加 `chunkPatterns`、在 `scripts/quality-gates-work-order.test.mjs` 加回归用例 `#174`（225 条 > 200 上限，断言 gaps 为空） | **已 `git checkout` 还原**，两文件与 HEAD 一致 |
| 15:0x | `pnpm build`、`pnpm verify:quality-gates`（142 tests / 139 pass / 0 fail）、`tsc --noEmit` | 结果见下，未改版本号 |
| 15:59 | 你们的重建把 `lib/` 更新到含 `chunkPatterns` 的状态（`lib/workspace-audit.js` mtime 15:59:21） | 保留 |
| 15:38 | 写了 `docs/handoff-2026-12-06-200-path-cap.md`（旧版交接） | 本文取代它，已删除旧文件 |

我**没有**提交、没有改 `ENHANCED.md`（你们已经排到「第七轮」）、没有动 `package.json`。

### 我踩过的坑（供参考，避免重复）

我一开始改的是 `D:\dsh-data\dsh-local-deps\agent-teams-plugin`——那是 **0.1.30-enhanced.16 的旧副本，没有 git，任何 profile 都没加载**。
宿主实际加载的是 `D:\dsh-data\.dsh\profiles\desktop\node_modules\@local\dsh-agent-teams-enhanced`，
而它是一个 **junction → `D:\dsh开发\agent-teams-plugin`**。也就是说所有源码改动都要落在本仓库。
那份旧副本已在 2026-12-06 由我按使用者确认删除（`rd /s /q`，此前确认无引用）。

## 5. 我实测到的结果（用你们已提交的 lib）

团队：`phase-ab` 归档状态（21 个任务，包含 4 个 pass review、1 个 failed integration、2 个 cancelled review）

| 指标 | 修复前（b15ec04 的 lib） | 修复后（d0f6ea6 的 lib） |
|---|---|---|
| `deliveryArtifactPaths` | 405 | 405 |
| `deliveryScopePatterns` | 21 | 21 |
| audit 读到的 artifacts | 被 200 截断 | **405 全部读到** |
| audit gaps | 有（`stopped at the 200-path cap`） | **0** |
| delivery blockers | 24 | **15**（无一条属于 cap/incomplete） |

剩下 15 条的构成（都是真实团队状态，建议按这个思路处理，而不是再改审计）：

- 5 条：早期 review（t5 / t11）留下的 findings 仍是 `unresolved [unnoted]`。
- 1 条：`t6 failed without a follow-up repair`。
- 2 条：`t17` / `t18` 是「已取消但有执行历史」的质量任务，无写审计。
- 7 条：`t2/t3/t7/t8/t12` 报 `no passing independent review covers its current attempt and all paths
  (reviewer reviewer is not an active member)` —— 团队归档时 reviewer 成员被移除，
  于是历史上那些 pass 不再能绑定到「活跃成员」。这条在归档团队上是预期的，
  但对**还在跑的团队**要留意：移除成员会让已有 review 失效。

## 6. 请你们确认的三件事

1. **版本号**：`d0f6ea6` 的提交信息写 `release 0.1.30-enhanced.21`，但 `package.json` 仍是
   `"version": "0.1.30-enhanced.20"`（该文件最后一次 bump 是 `b15ec04`）。如果发布流程要求版本号与提交一致，这里漏了一步。
2. **生效条件**：宿主主进程 PID 26040 启动于 12:27:40，`lib/` 重建于 15:59:21 —— 修复**尚未加载**，
   要重启宿主才生效。重启后建议拿一个真实卡住的团队重跑 audit，确认 gaps 归零。
3. **回归用例**：你们在 `scripts/quality-gates-work-order.test.mjs` 里补的用例（+39 行）覆盖到什么程度我没核细节；
   我那份临时用例的要点是「**225 条 > 200 上限**、每条都是单独 read 的 reviewedArtifact、断言
   `audit.gaps` 为空且 `audit.artifacts.length === 225`」——如果你们的用例只用了目录级 scope，
   建议补一条纯文件级累积的场景。

## 7. 另一个既存问题（与本次无关，未修）

`pnpm verify:harness-contract` 在 `scripts/lifecycle-verify.mjs:495` 期望 `failed` 任务可以
`agent_teams_reassign_task` 重派，但 `src/tools.ts` 对 `TERMINAL_TASK_STATUSES` 直接抛
`failed task t1 is immutable and cannot be reassigned; open a new round instead`。
脚本期望与实现不一致，跑全量 verify 会红。要不要改、改哪边，需要你们定。

## 8. 复跑清单

```powershell
cd D:\dsh开发\agent-teams-plugin
corepack pnpm build
node node_modules\typescript\bin\tsc -p tsconfig.json --noEmit
node --test scripts/quality-gates-work-order.test.mjs
corepack pnpm verify:quality-gates          # 142 tests / 139 pass / 3 POSIX 跳过
# 然后重启宿主，再在一个真实团队上重跑 audit（见第 3 节脚本）
```

> 注意：`pnpm typecheck` 会先跑 install 并把 stderr 当失败（返回 1），不能作为类型检查判据；
> 用上面的 `tsc --noEmit`。
