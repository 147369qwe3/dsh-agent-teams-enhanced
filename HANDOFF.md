## 目标
Stage 2 遗留阻断的取证已经做完：F1/F2/F3 都被 main 当前字节满足，面板不绿是记录漂移，不是代码有病。**归档与「重审整体绑到 HEAD」这两个选项已经收口**：团队已归档（A 完成），绑 HEAD 一项作废（B，依据见「下一步」）。今天之后没有任何待办动作，不要再在 `src/` 里找活干。

## 现在到哪了
- 仓库 `D:\dsh开发\agent-teams-plugin`，main 分支。**审计基线 `9a49c0e`**（本收口文档随后以一次 docs-only 提交并入 main，所以文件里的 HEAD hash 不指自己那一条），审计时版本 `0.1.30-enhanced.20`；收口后又以一次 release 提交 bump 到 `0.1.30-enhanced.21`（仍未发布、未 push）。
- **工作区现状**：这份文档和两份 docs 已经以一次 docs-only 提交并入 main，工作区回到干净；`.agent-teams/` 不进提交，它有独立的归档路径。
- 今天做完的：t1（verifier，只读）在审计基线 `9a49c0e` 上逐条核对了 F1/F2/F3 → 全部已被满足，性质是记录过期；t2 把结论写进 `docs/stage2-findings-closure-2026-12-09.md` 并更新本文件。
- 面板仍不绿：team `stage2-delivery-tails-1207` 是 escalated / Delivery blocked。**原因不是 F2/F3 待修**——是三条 finding 的字节与团队记录脱钩：7 条实现任务需要重审，但性质分两类（4 条 t1/t8/t12/t17 记录字节已变，其中 t17 的漂移来自 `093115b`、t1 来自 `e978c07`/`9a49c0e`、t8/t12 来自更早的 `3fac52b`/`5d01b24`/`105a9ed`；3 条 t14/t15/t16 只是没有通过的独立评审覆盖当前字节），5 条评审没有 `contractDigest` 绑定，t19 的 pass 绑在落后两个提交的 `093115b`；再加上 finding ledger 没有合法关闭路径。
- 真正还开着的四条缺口（详见 closure §2，别在这里当已解决读）：
  1. t3 取消留下的未知写入：字节已由 `3fac52b` 落地（「取消=没落地」是过期认知），但 `cancelledWriteAudit.state='residual-unknown'`、`writeBaseline=null`，写入是否静默从未被证明。
  2. t18 判 needs_revision 后没有后续修复任务，仍 failed。
  3. t2/t3/t4/t5/t6 全 cancelled，Stage 2 四段式交付的 review + verification 链从未存在（t9/t10 评的是 t8）。
  4. 字节绑定整体失效：7 条实现任务需重审（4 条字节漂移 + 3 条无评审覆盖）、5 条评审无 digest 绑定、t19 绑在旧提交。
- 团队现状：19 个任务（completed 13 / cancelled 5 / failed 1），三个成员 `impl` / `reviewer` / `verifier` 全 idle，都是 `kunkunai/deepseek-v4.1-flash` + reasoning high。impl 分支尖端是 `093115b`，`git log main..teams/stage2-delivery-tails-1207/impl` 为空（两边一致，旧交接的领先/落后说法已作废）。
- 没卡的地方：代码没有未完成的改动，也没有半截文件。

## 试过什么
1. **先补提交再评审**（上一轮）：t18 判 needs_revision，原因是 t16/t17 只以工作区脏改动存在、impl 分支尖端还是 `4d69e38`。补提交成 `093115b` 后 t19 复评 pass；且 `093115b..HEAD` 对 t17 路径无提交，blob 相同。这条流程修正有效，保留。
2. **修 `scripts/issue-159.test.mjs`**（`e978c07`）：两个用例报 `task t1 cannot receive a write capability without a complete pre-write baseline`。查下来是夹具错——`kind:'repair'` 却不带 `writeBaseline`，而生产路径（`src/scheduler.ts:524` → `:527`、`src/tool-claim-task.ts:122` → `:125`、`src/tool-reassign-task.ts:186` → `:189`）都是先 `setWriteBaseline` 再 `beginTaskAttempt`。加了 `startAttempt` 辅助函数，9/9 通过。没改生产校验。
3. **改 `describeTaskDefect` 的文案**（同提交）：原来 progressNotes 的各种缺陷都报同一句 `record does not satisfy the durable team contract`，现在分别报条数超限和单条超长的具体数字（`src/state.ts:1692-1707`）。
4. **删 `tool-reassign-task` 的死分支**：`written before this attempt` 那一臂不可达（reassign 必开新 attempt），删掉；顺便把输出压平成单行，因为带换行的进度笔记能在 captain 看到的工具结果里伪造一行。
5. **F3（`appendMailbox` 无锁）选「文档化」而不是加锁**：加锁会在团队锁里再进一次锁，直接把正确性依赖写进 JSDoc（`src/state.ts:960-967`）。七个调用点按审计基线 `9a49c0e` 的行号逐个核对都持锁：`src/tool-send-message.ts:76`/`:94`（`:50` 的 `withTeamLock` 内）、`src/members.ts:386`（`:346` 内）、`src/scheduler.ts:705`（`:679` 内）、`src/tool-update-task.ts:286`/`:294`（`:145` 内），7/7。**旧交接给的调用点行号是 `4d69e38` 时代的值，全部偏移，已按审计基线行号改写。**
6. **F2（`interruptMember` 吞异常）改成返回值上报**：`src/members.ts:1146` 返回 `string | undefined`，`:1153` 返回失败文本；`src/tool-update-task.ts:331-337`（`:337` return `interrupt_warning`）、`:122` schema、`:127` render 成 `⚠` 行。测试断言在 `scripts/cancel-active-task.test.mjs:152`、`:155`。
7. **四个环境门禁**：`verify:web-routes`、`verify:release`、`verify:distribution`、`verify:compatibility` 单独跑全部 EXIT=0，**不需要 `pnpm install`**。别为了这四个门禁去装依赖。
8. **两个 `hostRequire('yaml')` 的测试**（`scripts/cordis-patch.test.mjs:48`、`scripts/harness-runtime-identity.test.mjs:36`）在仓库里也能过，yaml 由宿主侧解析，不是本仓库缺依赖。别再花时间找这个依赖。
9. **试过并放弃**：想在运行中把团队成员的模型换成别的——`agent_teams_edit_plan` 在运行态只允许 `update_task`，改不了成员模型。要换只能在建团前（staged）改，或者归档重建。
10. **踩过的工具坑**：`pwsh` 下 `pnpm typecheck 2>&1 | Select-String 'error TS'` 抓不到东西还看不出退出码，可靠写法是 `2>&1 | Out-File -Encoding utf8 .tmp.log; Write-Output "EXIT=$LASTEXITCODE"`。工具定义的 render 在 `definition.output.render`，不是 `definition.render`。
11. **今天：只读取证核对 F1/F2/F3**（t1）：`git log -S` 双向命中 `093115b`（F1）、`9a49c0e`（F2/F3）；`merge-base --is-ancestor 093115b HEAD` EXIT=0；`mailbox-limits` 5/5、`precheck-before-commit` 2/2、五文件批次 34/34 全 EXIT=0。
12. **今天：写 closure 文档**（t2）：把 t1 的结论落成 `docs/stage2-findings-closure-2026-12-09.md`，已满足 / 仍真实缺口分节，逐条带文件行号或提交号。

## 关键决策
- **不伪造 finding resolution**。团队记录没有合法关闭路径，就不关。宁可留着 blocked 当事实记录。
- **不重开 F2/F3 的修复任务**：t1 已证明两者在审计基线 `9a49c0e` 上满足；再修是重复劳动，也关不掉字节漂移。
- **不重开旧链**。t2/t3/t5/t6 是模型切换时被取消的，`cancelled` 之后没有合法清除路径；重开只会再造一批新缺口。
- **版本不 bump**（已推翻：2026-12-09 收口后一次 release 提交把 manifest/README 统一 bump 到 `0.1.30-enhanced.21`，兑现 `d0f6ea6` 的声明）。`d0f6ea6` 提交信息里的 `.21` 当时是没兑现的发布声明，manifest/README 全是 `.20`，那条记录按 `.20` 对外。
- **F3 选文档化而非文件锁**：裸函数不是对外接口，加锁会重入团队锁；把契约写进注释 + 核对调用点更省事。
- **F2 选返回值而非记事件**：记团队事件会让「取消成功但成员没停」变成又一个要关的 finding；直接把它显示在 captain 的工具结果里，问题当场可见就够。
- **区分记录过期与真实缺口**：F1/F2/F3 属前者（字节在 `093115b` / `9a49c0e`）；t3 未知写入、t18 无后续修复、Stage 2 链缺失、字节漂移属后者。其中 **t3/t18 已于 2026-12-09 复核改判为设计意图**（见下一节），剩下的记录缺口只有 Stage 2 链缺失与字节漂移。

## 两处记录缺口的判定（2026-12-09 复核）
上一节把它们归进「真实缺口」。复核后改判：**这两条是设计意图，不是待修缺陷**；真正剩下的只是一个产品抉择（见本节第 3 条）。留着这段是为了以后别再从头怀疑一遍。

### 1. 取消写入审计的 `residual-unknown`
- 状态取值在 `src/types.ts:108`：`audited-no-execution | audited-no-delta | residual-detected | residual-unknown`。
- 分流点 `src/state.ts:286`：从没启动过的任务记 `audited-no-execution`，并带 `inScope` 当“可证明没写过”的证据。
- 交付门禁只收两种可证明态：`src/qg-delivery.ts:258`（`audited-no-execution` 还要配一致的 never-started 生命周期证明，见 `:263`）；`:271` 对其余状态一律判“不能从宿主 API 证明”。`residual-unknown` 属于“被接受但仍阻断”——记下来，然后拦着。
- 这条边界被测试钉死：`scripts/halt-audit-classification.test.mjs:97-98`（两条相反边界：未启动 → `audited-no-execution`，可能跑过 → `residual-unknown`）、`:117`、`:159-160`；注释明写「这一条不许被放宽」。
- 事实面已经查清：那次被取消的写入**确实落地**，字节在 `3fac52b`。所以“写没写成”有答案，只是答案不在那条审计记录里——记录描述的是那次 attempt，不是最终字节。

### 2. review `needs_revision` 之后没有后续修复任务
- 自动跟进本来就存在：`src/qg-follow-up.ts:184` 起，`failed` + `needs_revision` 会生成 `kind: 'repair'`（`:264` / `:277`）+ 下一轮 review，并把仍 pending 的下游依赖改接到新门禁（协议文本在 `src/qg-loop.ts:141`）。
- 不生成的情况有五种，都在同一文件的返回路径上：`reject` → 交人决定（`src/qg-follow-up.ts:183`）、轮次打满（`:195`）、同一组 finding 的自动修复次数用尽（`:246`）、生成的 repair 契约自相矛盾（`:273`）、找不到被评审的源任务（`reviewedTargetOf` 为空）。
- t18 属于第二种。团队最终 `escalated`，`src/qg-loop.ts:185` 的 summary 明写「hit its ceiling … escalate to the user instead of inventing another needs_revision cycle」。随后手动开 t5–t9 就是协议规定的接手路径，不是绕过机制。

### 3. 真正剩下的一个产品抉择（未做）
先说清一件事：**合法关闭路径是有的**，就在 `src/qg-delivery.ts:370-383` 的 `coveringTaskOf()` —— 一个 `completed` 的 `implementation`/`repair`/`integration` 任务，只要（a）在 `supersedes` 里显式列出被取消任务的 id、（b）`inScope` 写具体文件而非目录/glob、（c）`changedPaths` 逐条覆盖被取消记录声明的每个路径，这条阻断就解除。旧团队当时仍被拦，说明这五条至少缺一条，最可能缺的是 `supersedes` 那条链接——机制在，协议当时没说要这么用，队长就没这么写（本稿同批已在队长协议第 7 条补上这句话）。
真正开不了口子的只有一种：`inScope` 是目录或 glob 的取消记录（`src/qg-delivery.ts:375`）恒判 fail-closed。理由是硬的——目录声明对应多个文件，任何 `changedPaths` 都证明不了“该目录下当时可能被写的所有文件都被接管了”，而取消路径又不写目录级基线快照（`src/state.ts` 的 `cancelUnfinishedTask` 里 `writeBaseline` 常为 `undefined`）。要放开，前提是先有写前目录快照，那是另一件事，比半天大。
所以这里剩下的不是“要不要开一条路”，而是“要不要为目录声明的记录先做目录基线快照”。倾向上：等真有必须解的需求再立项；在此之前交付门禁宁可假红。

## 证据与数字
- 今天实跑：五文件批次 tests 34 / pass 34 / fail 0（EXIT=0）；`pnpm typecheck` EXIT=0；`pnpm build` EXIT=0（client 542.25 kB）；`node scripts/git-artifacts.mjs` EXIT=0「Git artifacts match source and build settings.」
- `mailbox-limits` 5/5、`precheck-before-commit` 2/2，均 EXIT=0。
- **`pnpm verify` 全量曾在 `d7f221c` 上跑过 EXIT=0**（2026-12-09 23:35，含新增 `verify:service` 6/6）；上几段说的「未验证」指更早时点。没动代码就别重跑。
- 四个环境门禁：`verify:web-routes`、`verify:release`、`verify:distribution`、`verify:compatibility` 上一轮单独跑全部 EXIT=0（`compatibility` 打印 `DSH package identities checked: 295`）。**这是上一轮证据，不是审计基线 `9a49c0e` 上的本轮复跑**，与 `pnpm verify` 同属旧时点（见 closure §3）。
- 提交：`093115b`（F1 字节 + impl 分支尖端）→ `e978c07` → `9a49c0e`（审计基线，F2/F3 契约）。团队相关旧提交还有 `660bebd`、`2428bc3`、`3fac52b`、`5d01b24`、`efbe885`、`4d69e38`、`aa34ba0`。
- 团队：19 任务 / completed 13 / cancelled 5 / failed 1；成员 3 个全 idle；finding ledger 5 条（F1 ×1、F2 ×2、F3 ×2），`findingLedgerHead = 5`。
- Delivery blocked 清单 19 条 = 12 条重审（4 条字节漂移 + 3 条无评审覆盖 + 5 条评审判决过期）+ 3 条 finding（F1/F2/F3）+ t2/t3 两条历史证据缺口 + t18 无后续修复 1 条 + team 级 escalated 1 条。原样快照在 `docs/team-delivery-stage2-delivery-tails-1207-2026-12-08.md`。

## 第 3 轮审查缺陷的落地（2026-12-09，已提交 `927aa43`）
上一节之后又跑了一轮独立审查，查出 8 条，全部处理完并提交，工作区回到干净。只记「改了什么」，机制不在这里重述：

- **归档清理不再带 `--force`**（`src/worktree.ts` 的 `removeWorktreeTeamDir`）：`git worktree remove --force` 会连未提交改动和未跟踪文件一起无声删掉。现在遇到仍有未提交改动、或分支没并入 HEAD 的副本，一律保留、报出原因，并让根目录留着——避免一个被保留的副本把旁边的纯遗留目录一起带走。递归删除前先断言根目录是 `worktrees` 的直接子目录（`assertRemovalRoot`）。
- **取消写入记录的阻断旁边给出解除路径**（`src/qg-delivery.ts` 的 `cancelledWriteExitHint`）：声明目录、glob、不可用路径或空 scope 的记录，明说「任何已完成任务都覆盖不了」；其余明说什么形态能解除。队长协议第 7 条同步改成超集口径（`src/index.ts:258`）。
- **`readdir` 失败不再假装「没有目录」**：只有 `ENOENT`/`ENOTDIR` 报 skipped，其余 errno 报 failed 并带原始错误（`classifyWorktreeRootFailure`）。原审查担心的 `ENAMETOOLONG` 实测不成立，这条是被推翻前提后保留下来的加固。
- **`.git` 不能当成员名**（`sanitizeMemberName`）。
- **交付阻断的单行摘要最多列 3 条 warning**，`warnings` 数组本身保持全量（`src/qg-loop.ts`）。
- **删团队时把 worktree 清理放进团队锁**（`src/tool-delete.ts:90-96`）：归档提交时已排队的 mutation 必须先跑完，才能递归删它可能正在写的副本。
- 测试：新增 `scripts/quality-loop-summary.test.mjs`（4 条），`scripts/worktree-cleanup.test.mjs` 增至 12 条，`scripts/worktree-member-name.test.mjs` +12 行；新测试已接进 `verify:quality-gates`。
- **在 `927aa43` 上跑过的**：`pnpm verify` 全量 EXIT=0（改前改后各一次）、`pnpm typecheck` EXIT=0、`pnpm build` EXIT=0、`node scripts/git-artifacts.mjs` EXIT=0。两条与本任务无关的既有红灯照旧（`check-install-channel` 缺 `DESKTOP_PNPM_CLI`、`update-skills` 的 `EPERM symlink`），都不在 `pnpm verify` 链里。
- 代码侧这一轮没有新债；「下一步」那条 B 已作废（见该节三条依据），所以这里也没有待办。

## 2026-12-09 晚：四条遗留的处置
四条是：发布、服务适配器、归档审计冻结、goal-loop 补丁移植。现状：

- **第 4 条（补丁移植）核销，提交 `39c5f89`**：补丁不是只活在安装副本里——gen2 基线提交 `2dbd9c8` 自带三处补丁（`lib/index.js:124`、`:1100`、`:1544`），`git log -S INVALID_TOOL_OUTPUT -- lib/index.js` 只命中它；安装副本 `D:\dsh-data\.dsh\profiles\desktop\node_modules\dsh-goalloop-agentteams` 不是 reparse point（`fsutil reparsepoint query` 报 `Error 4390`），与仓库 24 个文件逐个 SHA256 一致。`STAGE3.md:53-54` 已改成取证结论。遗留：补丁没有独立提交、只存在于基线快照内。
- **第 2 条（服务适配器）落地只读版，提交 `d7f221c`**：`src/service.ts` 提供 `tryMembership` / `listTasks` / `listMembers`，`src/index.ts` 用 `ctx.provide('agentTeams', …)` 挂上；三个方法都是同步纯读、不抛错（非成员/无状态目录/坏 `team.json` 一律返回空），`staged` 团队不暴露板子。goal-loop 探到它就进 collect，不再一律降级成建议。**`createTask` / `updateTask` 故意不提供**：我们的创建/改派带着质量契约校验、tool_policy 收窄、改派 attempt 撤销，外部调用者不该绕过这条边；打开写操作是另一次设计，不是补个函数。测试 `scripts/agent-teams-service.test.mjs` 6 条，接进 `verify:service` → `pnpm verify`。
- **第 1 条（发布）暂缓**：用户明确「暂时不发」。附一个事实：`LICENSE` 是 MIT、署名是上游作者（程序员阿江 / Relakkes）；MIT 允许再分发与修改，条件是保留版权声明——所以公开不是法律问题，是选择问题。真要发还得先定 scope 名（见「远端」节）。
- **第 3 条（归档时冻结审计结论）仍待立项**：B 方案已在 `53f26cd` 做完，C 的触发条件写在 `docs/archive-audit-freeze-2026-12-09.md` 第 6 节。
- 顺手记一条环境事实，省下次踩坑：本机 PowerShell 里 `pnpm xxx 2>&1 | Select-Object` 会把 node 的 stderr 包成 `NativeCommandError` 并报 exit 1，看起来像失败；可靠写法是 `cmd /c "pnpm xxx > log 2>&1"` 再读 `$LASTEXITCODE`。

## 你的偏好
- 汇报用大白话，说清今天干了什么、卡在哪、下一步干什么，别写完成汇报腔。
- 一个阶段一次 commit。
- 正在跑的任务先让它跑完，不要中途抢活。
- 只读审查场景：只读取证、不改文件，结论前置、逐条带文件行号。
- 猜的东西标「未验证」，别写成事实；区分「官方明确说了」和「我推断的」。
- 交接文件只写没落地的内容，已进代码的只记路径和提交号。
- 这份交接要求新会话先沟通、确认计划再动手。

## 下一步
**没有待办动作了。** A 已执行完，B 已作废（下面写清了为什么），别再从这两条里找活。

- **A（已完成，2026-12-09）归档团队，把 main 当唯一事实来源。** 已执行：`agent_teams_delete` 归档 `stage2-delivery-tails-1207`，摘要落在 `.agent-teams/archive/stage2-delivery-tails-1207/summary.md`（19 任务表 + 3 成员 + F1/F2/F3 + 各任务 acceptance/commands 证据）；blocked 清单仍在 `docs/team-delivery-stage2-delivery-tails-1207-2026-12-08.md`。现在活动团队为 0。
- **B（作废，2026-12-09）把重审整体绑到 HEAD 让面板变绿——撤销这一项，不要再做。** 三条依据：
  1. **做不了了。** `agent_teams_status` 现在返回 `you do not lead or belong to any active team yet`；`.agent-teams/` 下只剩 `archive/`、`worktrees/`、`preflight-ledger.json`、`retired-members.json`，没有活动团队目录。`src/` 全量搜 `unarchive|restoreTeam|moveBack` 零命中——没有反向归档路径。要做得凭空重建团队、重放 13 个已完成任务的历史。
  2. **换不回任何东西。** 12 个新任务（7 实现 + 5 评审），每个 verify 链都是 `typecheck + build + 测试 + git-artifacts`，评审人不能是实现者；做完代码一个字节不变，只是让历史记录的措辞对上 HEAD。事实来源本来就是 git（`927aa43` 代码 / `653d9a2` 文档）和 HEAD 上 EXIT=0 的 `pnpm verify`。
  3. **「面板红」已经不在了。** 归档面板走的是另一条路径：`src/snapshot.ts:303-309` 调 `assembleTeamSnapshot` 只传 `{ includeRemoved: true, historic: true }`，**不传 `workspacePath`**；而 `src/snapshot.ts:190` 只有拿到 `workspacePath` 才调 `workspaceAuditor(ctx).audit(...)`，`:210-214` 没有审计就整组不输出 `loopState / deliverable / delivery`。**归档团队根本不计算交付阻断。** 归档摘要自写 `open work: none — every task reached a terminal status`。仍会让卡片带 warning 色调的只有 5 条 cancelled + 1 条 failed（`src/client/ActivityPanel.tsx:315`），那是事实，不是误报。
- 归档团队实际状态（`stage2-delivery-tails-1207`）：19 任务 / completed 13 / failed 1（t18 needs_revision）/ cancelled 5；`escalated: true`；`isolation: "worktree"`；`rerunChecks: true`；`findingLedgerHead: 5`；三个成员全 removed。归档时间 `2026-12-09T02:24:19.768Z`。
- 归档摘要的交付口径已按 B 方案修掉（同一分支上的 `archive summary:` 提交）：`open work: none — every task reached a terminal status` 原先落在 `## Delivery` 小节，读起来像交付通过；现在 Delivery 只留 tasks/kinds/verdicts/changed paths 四个计数，终态声明挪到 `## Tasks` 表后并改成 `a terminal status is not a delivery verdict`。抉择与备选方案仍留在 `docs/archive-audit-freeze-2026-12-09.md`（选项 C「归档时冻结审计结论」仍是待立项，触发条件见该文档第 6 节）。
- **不要做**：不要再开 F2/F3 修复任务；别为了面板变绿去改 `src/`（一改就制造新字节）；别重跑全量 `pnpm verify`；别为了四个环境门禁去 `pnpm install`；别重开 t2/t3/t5/t6；别把 `.agent-teams/worktrees/stage1-progress-notes-c` 当垃圾删掉（删之前问一声）。

## 远端（2026-12-09 建立）
- `origin` = `https://github.com/147369qwe3/dsh-agent-teams-enhanced.git`，**私有仓库**，`main` 已跟踪 `origin/main`。
- 首次推送时远端与本地是同一个 `53f26cd`；5 个 tag 也已推上去（`stage-1-2-done`、`stage-3-done`、`stage-4-done`、`v0.1.30-enhanced.16-baseline`、`v0.1.30-enhanced.16-clean`）。
- **收尾动作：做完一次提交就 `git push`。** 这个仓库此前 63 个提交只在一块盘上，远端是唯一的备份；不推就等于没备份。
- 历史里的作者邮箱是本地占位（`WMQ <wmq@local>`、`lead <lead@local>`、`impl <impl@local>`、`dsh <dsh@local>`），推上去的提交不会关联 GitHub 账号。**知道就行，不要去改历史**——改写 63 个提交会换掉全部 hash 和 tag。
- 发布仍然没做：`package.json` 还是 `private: true`、名字 `@local/...`、`publishConfig.access: restricted`；要公开发布得先定 scope 名并确认增强 fork 的分发许可，那件事没有结论。

## 起手命令
首选：`/a-resume`——它会读这份文件、核对漂移、输出速览后停下等确认，不会自己开工。如果界面上没有这个命令（未验证本机是否注册），就说这句话：

> 读 HANDOFF.md，先跟你核对现状和计划，我确认后再开工。