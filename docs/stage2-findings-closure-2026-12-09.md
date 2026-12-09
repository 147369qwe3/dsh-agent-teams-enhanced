# Stage 2 遗留阻断收口：F1/F2/F3 在 main 当前字节上的核对结论

- 日期：2026-12-09
- 仓库：`D:\dsh开发\agent-teams-plugin`，main，审计基线 `9a49c0e`（本收口文档随后以一次 docs-only 提交并入 main，所以文件里的 HEAD hash 不指自己那一条），版本 `0.1.30-enhanced.20`
- 取证来源：team `stage2-closure-1209` 的 t1（verifier，kind=verification，只读）。本文件由 t2（impl）按 t1 的结论整理，不新增判断；凡 t1 没取到的证据，本文标「未验证」。
- 旧记录：team `stage2-delivery-tails-1207` 的 Delivery blocked 清单，原样快照在 `docs/team-delivery-stage2-delivery-tails-1207-2026-12-08.md`。

## 0. 一眼结论：旧面板为什么不绿

主因是**团队记录绑不住 main 当前的字节**（4 条字节漂移 + 3 条无评审覆盖 + 5 条评审判决过期），不是代码有病。

1. F1/F2/F3 三条 finding 指向的字节，在审计基线 `9a49c0e` 上**全部已经存在**。没有「代码缺一块、等人修」的状态。
2. 面板仍然不绿，是因为团队记录绑不住这些字节：
   - 7 条实现任务需要重审，性质分两类：4 条（t1/t8/t12/t17）的记录字节已变；3 条（t14/t15/t16）的 blocker 里没有字节漂移子句，只是当前 attempt 与全部路径都没有通过的独立评审。
   - 4 条漂移的来源不统一：t17 的 5 条路径最后一次改动是 `093115b`（`git log 093115b..HEAD -- src/tool-create.ts src/tool-create-task.ts lib/tool-create*.js scripts/precheck-before-commit.test.mjs` 为空、blob 相同），漂移不是 `e978c07`/`9a49c0e` 造成的；t1 的 4 条路径都被 `e978c07`/`9a49c0e` 碰过；t8/t12 的路径最后一次改动在更早的 `3fac52b`/`5d01b24`/`105a9ed`，与 `e978c07`/`9a49c0e` 只重合 `lib/git-artifact-stamp.json`。
   - 5 条评审判决没有 `contractDigest` 绑定（team.json 里 `contractDigest` 计数 = 0），判决覆盖的 revision 也已不存在；
   - t19 的 round 2 pass 绑在 `093115b`，落后审计基线 `9a49c0e` 两个提交。
3. 另外，finding ledger 没有合法关闭路径（Delivery 快照 §Four-part：findings `3 unresolved, 0 closed by a passing review`），旧 finding 只能继续挂着。

所以：**把 F2/F3 当待修项继续修，既修不到东西（已满足），也不会让面板变绿（漂移还在）。**

### 0.1 旧 blocker 逐条对账

| 旧记录里的阻断项 | 今天的核对结论 | 证据 |
|---|---|---|
| t18 F1 `92b85e1a87c13b5c786659e108874027d5396c7770f9162faebc5d6885547d7f`：t16（邮箱边界）与 t17（落盘顺序）从未提交 | **不成立，已满足（记录过期）** | 字节在 `093115b`；见 §1.1 |
| t18 F2 `434529292da57ee16b9f5eb1ebb20d8573888576f974fe9a844908c8a0e8d88f`：`interruptMember` 吞异常只记 warn | **已满足（记录过期）** | 实现在 `9a49c0e`；见 §1.2 |
| t18 F3 `58aa87bdad986e0bb4637646dc6d4d502df2b5cdb51de2dc62f4fc42f997b9fb`：`appendMailbox` 自身不做并发保护 | **契约已入源码（满足「文档化」选项）** | `src/state.ts:960-967`；见 §1.3 |
| t1/t8/t12/t17：记录的字节已变，需重审（4 条） | **成立，仍真实** | §2.4 |
| t14/t15/t16：没有通过的独立评审覆盖当前 attempt 与全部路径（3 条，无字节漂移子句） | **成立，仍真实** | 快照 Blockers 第 21-23 行 / §2.4 |
| t7/t9/t10/t13/t19：评审判决覆盖的 revision 已不存在 | **成立，仍真实** | §2.4 |
| t2：historical evidence gap（cancelled，无 live 工作可验） | **成立，仍真实** | 快照 Blockers 第 15 行 / §2.3 |
| t3：cancelled write audit 未证明静默 | **成立，仍真实（两层要拆开）** | §2.1 |
| t18：failed / needs_revision 后无后续修复任务 | **成立，仍真实** | §2.2 |
| team 级 escalated | 成立；是团队状态标记，不是代码缺陷 | team.json `phase=running`、`escalated=true` |

## 1. 已满足（记录过期，不是待修）

### 1.1 F1：t16 邮箱边界 + t17 落盘顺序

- **引入提交**：`093115b`「fix(teams): bound mailboxes and validate before team commit」。用 pickaxe 双向确认：
  - `git log --all --oneline -S 'MAILBOX_MAX_MESSAGE_BYTES' -- src/state.ts` → 只命中 `093115b`；
  - `git log --all --oneline -S 'Validate the rerun_timeout budget BEFORE anything is written' -- src/tool-create.ts` → 只命中 `093115b`。
- **t16 字节（邮箱边界）**：
  - `src/state.ts:57` `export const MAILBOX_MAX_MESSAGE_BYTES = 64 * 1024`
  - `src/state.ts:64` `export const MAILBOX_MAX_MESSAGES = 100`
  - `src/state.ts:980-1003`：序列化 → 字节上限（实测语句 `:982`、`:984`）→ 读现有邮箱 → 条数上限（`:997`、`:999`）→ 原子写。
  - 构建产物同形：`lib/state.js:29`、`:36`，字节上限块 `:907-909`、条数上限块 `:921-923`。
- **t17 字节（落盘前校验）**：
  - `src/tool-create.ts:177-185`：`rerunTimeoutMs` 在 `withTeamLock` / 落盘之前解析并校验（越界直接 throw）。
  - `src/tool-create-task.ts:136-143`：依赖存在性与 `requireMember` 校验，在 `resumeTeamWrite` 之前。
- **仍在 main**：`git merge-base --is-ancestor 093115b HEAD` EXIT=0；`git branch -a --contains 093115b` = main / impl / reviewer。
- **分支已对账**：`teams/stage2-delivery-tails-1207/impl` 的 tip 就是 `093115b`；`git log main..teams/stage2-delivery-tails-1207/impl` 为空。t18 needs_revision 要求的「把字节原样提交到 impl」已满足。
- **之后没被改写**：
  - `git log 093115b..HEAD -- src/tool-create.ts src/tool-create-task.ts lib/tool-create*.js scripts/precheck-before-commit.test.mjs` 为空；相关 blob 相同（`4adbb7724d` / `e1f5a37bae`）。
  - `scripts/mailbox-limits.test.mjs` 的 blob 相同（`11f48b8a38`）。
  - `src/state.ts` 后来被 `e978c07`、`9a49c0e` 改过（progressNotes 文案区段 + JSDoc），但邮箱边界所在 `:57` / `:64` / `:980-1003` 未被触碰。
- **行为补充实跑**（t1 执行）：`scripts/mailbox-limits.test.mjs` 5/5、`scripts/precheck-before-commit.test.mjs` 2/2，均 EXIT=0。
- **结论**：F1 的字面陈述（「t16/t17 从未提交，`git log --all` 无对应提交」）在 HEAD 上不成立。t19 已判 pass；只是 finding ledger 没有合法关闭路径，所以 F1 仍显示 unresolved。

### 1.2 F2：成员中断失败改为上报 captain

- **引入提交**：`9a49c0e`「fix(teams): surface a refused member interrupt instead of logging it away」。对照面清楚：`e978c07` 上 `interruptMember` 仍是 `(...): void`，catch 里只 `logger.warn`。
- **实现**：
  - `src/members.ts:1146` `export function interruptMember(ctx, captain, childId): string | undefined`
  - `:1148` 调 `ctx.subagents.interrupt(...)`；`:1150-1154` catch 后 `:1153 return detail`
- **可见性闭环**：
  - `src/tool-update-task.ts:331-337` 生成 `interruptFailure`（`:335` 的文案包含 `its attempt revoked, but member X could not be interrupted (...); its running turn may still write until it notices`），`:337` `return { ...updated, interrupt_warning: interruptFailure }`
  - `src/tool-update-task.ts:122` output schema 声明 `interrupt_warning: { type: 'string' }`
  - `src/tool-update-task.ts:127` render 把 `\n⚠ ${value.interrupt_warning}` 拼进 captain 看到的工具结果正文，不是日志。
- **测试证据**：`scripts/cancel-active-task.test.mjs:145-159`，fixture `interrupt:'throws'`；`:152` 断言 `/could not be interrupted \(busy\)/`，`:155` 断言渲染出 `/⚠ the task is cancelled and its attempt revoked/`。本轮批次包含并通过。
- **范围外观察**（t1 记录，不改结论）：全仓 `interruptMember` 唯一调用点仍是 `src/tool-update-task.ts:334`；tool-delete / remove-member / reassign 的中断失败仍只写 warn，不属于本轮 F2。
- **结论**：F2 已满足。同样卡在 ledger 无合法关闭路径。

### 1.3 F3：`appendMailbox` 的「必须在团队锁内调用」契约

- **契约已入源码**：`src/state.ts:960-967` JSDoc 明确写「The caller must already hold the team lock ... Every current caller goes through `withTeamLock`, so the bare function stays lock-free instead of taking a second lock it would only ever re-enter.」由 `9a49c0e` 引入（`git log --all -S ... -- src/state.ts` 唯一命中），HEAD 仍在。
- **七个调用点逐条核对（审计基线 `9a49c0e` 的行号，均持锁）**：
  - `src/tool-send-message.ts:76`、`:94` —— 都在 `:50` 的 `withTeamLock` 回调内 ✅
  - `src/members.ts:386` —— 在 `:346` 的 `withTeamLock` 内 ✅
  - `src/scheduler.ts:705` —— 在 `:679` 的 `withTeamLock` 内 ✅
  - `src/tool-update-task.ts:286`、`:294` —— 都在 `:145` 的 `withTeamLock` 内 ✅
  - 合计 7/7 持锁。
- **旧交接的行号不可复现**：`HANDOFF.md`（旧版第 17 行）写的是 `tool-send-message:48/74/92`、`update-task:283/291`。`:283`/`:291` 是 `4d69e38` 时代的行号，现为 `:286`/`:294`；而且它没标出真正锁住这些调用的 `withTeamLock` 开启行（`:50` / `:346` / `:679` / `:145`）。结论对，审计轨迹按行号追不到。本次更新已改正。
- **行为探针**：`scripts/mailbox-limits.test.mjs` 的 `concurrent appends through the team lock both survive`，单跑 5/5 EXIT=0。
- **结论**：F3 当时给的就是二选一（快照第 14 行旧 requiredFix：「在 `appendMailbox` 上写明『必须在团队锁内调用』并在后续调用点复核；或改为文件锁/追加写」），本轮落地的是前者；F3 仍是 unresolved，同样因为 ledger 无关闭路径。

## 2. 仍真实缺口（不要写成已解决）

下面四条不是「记录过期」能解释掉的：它们在 HEAD 上依然是事实。

### 2.1 t3：取消留下的未知写入（必须拆两层）

**第一层，过期认知**：「t3 被取消，所以它的字节没落地」不成立。t3 涉及的字节已由 `3fac52b` 落地——`git log -- src/qg-delivery.ts src/tool-status.ts src/tools-profile.ts scripts/four-part-delivery.test.mjs` 可查。

**第二层，当前事实**：t3 的**写入是否静默**从未被证明。team.json 的 `t3.cancelledWriteAudit`：

- `state: 'residual-unknown'`
- `scope`: 7 条 inScope 路径
- `reason`: `Known child activations drained, but the runtime cannot prove every shared-workspace and private-worktree writer was quiescent; no final snapshot was used to infer no-delta.`
- `writeBaseline = null`；`writeLifecycle` 只有 `created` + `cancelled`（没有 capability-revoked）

口径在源码里：`src/tools-lifecycle.ts:116` 的 `haltShouldRewriteCancelledTask` 判真，`:192` 处重写成 `residual-unknown`；`src/qg-delivery.ts:257` 对 `residual-unknown` 直接 fail-closed（`:271` 说明只接受 `audited-no-execution` 和 `residual-unknown` 两种状态）。

**处置建议**：这是需要人裁决的项——接受这次取消留下的未知写入风险，或提供能证明「无 delta」的 final snapshot。改文档、改代码都消不掉它。

### 2.2 t18 判 needs_revision 后没有后续修复任务

- t18 目前是 failed / needs_revision；t19（round 2，pass）绑的是 `093115b`。
- 其后 `e978c07`、`9a49c0e` 又改了 `src/state.ts`、`src/tool-update-task.ts`、`src/members.ts`，**t19 的 pass 不覆盖 HEAD**。
- F2/F3 的实际修复提交 `9a49c0e`，在团队记录里没有任何评审。
- **处置建议**：若要让 HEAD 的字节获得评审，需要新增一条 review 任务、绑 `9a49c0e` 之后的字节，评审人不能是实现者。但这只补评审，不解决 §2.4 的漂移。

### 2.3 Stage 2 四段式交付的 review + verification 链从未存在

- t2/t3/t4/t5/t6 全部 cancelled；t9/t10 评的是 t8，不是这条交付链。
- **处置建议**：这是历史链，不重开（`cancelled` 之后没有合法清除路径，重开只会再造新缺口）。留档当事实，别在文档里说成「已完成」。

### 2.4 字节绑定整体失效

- 7 条实现任务都报「no passing independent review covers its current attempt and all paths」，但原因分两类：
  - 4 条（t1/t8/t12/t17）的记录字节已变。漂移来源不统一：t17 的 5 条路径最后一次改动是 `093115b`（`git log 093115b..HEAD` 对这些路径为空、blob 相同），不是 `e978c07`/`9a49c0e`；t1 的 4 条路径都被 `e978c07`/`9a49c0e` 碰过；t8/t12 的路径落在 `3fac52b`/`5d01b24`/`105a9ed`，与 `e978c07`/`9a49c0e` 只重合 `lib/git-artifact-stamp.json`。
  - 3 条（t14/t15/t16）不带字节漂移子句，只是当前 attempt 与全部路径都没有通过的独立评审。
- 5 条评审判决无 `contractDigest` 绑定（team.json 里 `contractDigest` 计数 = 0），判决覆盖的 revision 也已不存在。
- t19 绑在 `093115b`，落后审计基线 `9a49c0e` 两个提交（`e978c07`、`9a49c0e`）。
- 按快照 Blockers 逐条数出的重审项是 12 条（4 条字节漂移 + 3 条无评审覆盖 + 5 条评审判决过期）；快照自己记的是 19 条硬阻断（其余 7 条是 3 条 finding、t2/t3 两条历史证据缺口、t18 无后续修复 1 条、team 级 escalated 1 条），两个数口径不同，不矛盾。独立复核成立。
- **处置建议**：要么把重审全部绑到 HEAD（工作量大，且任何后续提交会让字节再变），要么归档团队、把 main 当唯一事实来源。见 §5。

## 3. 未验证

- **全量 `pnpm verify`**：本轮没有跑（上一轮记录为绿，但那是旧时点的证据）。不要把它当作 HEAD 的通过证明。
- **四个环境门禁**（`verify:web-routes` / `verify:release` / `verify:distribution` / `verify:compatibility`）：上一轮实跑全部 EXIT=0（`DSH package identities checked: 295`），**同样不是 HEAD 上的本轮复跑**。
- **t19 的评审内容**：t1 只读了它的 round 2 pass 与 `093115b` 绑定，没有复核评审正文。
- **t3 是否真的没有残留写入**：没有任何证据能证明，所以状态是 `residual-unknown`，不是「已验证无写入」。
- **当前会话模型**：与本案无关，已从交接中删去；此前「kunkunai 与 mf 是同一模型」的说法属未验证推断，不要当事实用。

## 4. 取证与校验命令

**t1 实跑（审计基线 `9a49c0e`）：**

- `git merge-base --is-ancestor 093115b HEAD` → EXIT=0
- `git log --all --oneline -S 'MAILBOX_MAX_MESSAGE_BYTES' -- src/state.ts` → 只命中 `093115b`
- `git log --all --oneline -S 'Validate the rerun_timeout budget BEFORE anything is written' -- src/tool-create.ts` → 只命中 `093115b`
- `git log 093115b..HEAD -- src/tool-create.ts src/tool-create-task.ts lib/tool-create*.js scripts/precheck-before-commit.test.mjs` → 空
- `node --test scripts/four-part-delivery.test.mjs scripts/halt-audit-classification.test.mjs scripts/issue-159.test.mjs scripts/progress-notes-tails.test.mjs scripts/cancel-active-task.test.mjs` → tests 34 / pass 34 / fail 0，EXIT=0
- `scripts/mailbox-limits.test.mjs` 5/5、`scripts/precheck-before-commit.test.mjs` 2/2，均 EXIT=0
- `pnpm typecheck` → EXIT=0（无 `error TS` 行）
- `pnpm build` → EXIT=0（client 542.25 kB）
- `node scripts/git-artifacts.mjs` → EXIT=0「Git artifacts match source and build settings.」

**t2 落地本文件后复跑（验收命令，2026-12-09）：**

- `pnpm typecheck` → EXIT=0，`error TS` 行数 0
- `pnpm build` → EXIT=0，`lib/client.js` 254.77 kB / 2 files total 542.25 kB，`Build complete in 108ms`
- `git status --short` → 只有 `HANDOFF.md`（M）、本文件（??）、`docs/team-delivery-stage2-delivery-tails-1207-2026-12-08.md`（??）；`src/`、`lib/`、`scripts/` 无改动（build 没造成产物漂移）
- 未跑：`pnpm verify` 全量（见 §3）

## 5. 处置建议（从这份结论出发）

面板不绿是记录问题，不是代码问题。两条路，都需要人拍板：

- **A. 归档团队，main 当唯一事实来源（建议）。** 理由：12 条重审追不完，重审完的字节还会再变。动作前先把 Delivery blocked 清单留档（`docs/team-delivery-stage2-delivery-tails-1207-2026-12-08.md` 已存），再 `agent_teams_delete` 归档；这是 captain 才能做的破坏性操作，需要用户明确说「归档」。
- **B. 整体重审并把新判决绑到 HEAD。** 这是让面板变绿的唯一技术路径，代价是 7 条实现 + 5 条评审全部重审，且期间不能再有提交。只新增 F2/F3 的 review 任务不解决问题——它们已满足，漂移也还在。
- **不要做**：不要再开 F2/F3 的修复任务；不要为了面板变绿去改 `src/`（会制造新字节，让重审重新计时）；不要伪造 finding resolution。