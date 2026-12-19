# T0-audit：HANDOFF 声明与交付债务核对

- 审计人：repo-auditor（只读）
- 审计时间：2026-12-19
- 基线：HEAD `8d09b973689ce8544c552ac17068baf3ca7189d4`（`git rev-parse HEAD`），`package.json` version `0.1.30-enhanced.28`
- 范围：逐条核对 `HANDOFF.md` 与桌面交接包 `C:\Users\WMQ\Desktop\dsh-teams-28-agent-handoff-20261219.md` 的声明。只读、未改 `src/`、未跑构建、未发布、未推送。
- 标注约定：结论前置；“未验证”= 无本地可复现证据或需运行宿主/CI，本报告不代为断言。

## 结论速览

| 声明 | 判定 | 一句话 |
|---|---|---|
| `docs/followup-2026-12-17-upstream-contract-fixes.md` 存在 | **假** | 文件不存在，且从未进入本仓库 git 历史；HANDOFF 是悬空引用 |
| `.26` 的 14 条交付阻断 | **真（数量）** | 复算 `blockers.length === 14`，与 `.26` 发布说明分类一致；均未修/结构性无法闭合 |
| Case A「claim 成功、verdict 绑定字段未验证」 | **部分真** | 实现与单测在；持久化记录里 `verdictStartScope` 已可见，但 claim 工具返回不暴露该字段，且无一次跑到完成的 verdict |
| 版本 `.26/.27/.28` ↔ buildCommit | **真但需修正** | `.28` 的“正确身份”(`8d09b97/d68e0d/15:22`) 只在未提交工作树；干净检出 `8d09b97` 的 buildCommit 会是 `aea78af` |
| 工作区“只剩两个构建标识文件 dirty” | **假** | 实际 3 个 tracked dirty：`HANDOFF.md` + 两个构建标识文件 |

## 1. `docs/followup-2026-12-17-upstream-contract-fixes.md` 缺失核查

**文件不存在，且从未存在过。**

- 工作树：`Test-Path docs\followup-2026-12-17-upstream-contract-fixes.md` → `False`。
- git 全历史为空引用：
  - `git log --all --oneline -- "docs/followup-2026-12-17-upstream-contract-fixes.md"` → 空
  - `git log --all -S "followup-2026-12-17-upstream-contract-fixes" -- .` → 空
  - `git log --all --diff-filter=D --name-only`（筛选 `followup-2026-12-17`）→ 空
  - 结论：该路径从未被任何提交创建或删除，不是“被删掉”，而是“从没进过库”。
- 另一克隆 `D:\codex-dsh-teams`（HANDOFF 提到 aea78af 只在此）也没有该名文件，`docs` 下只有 `delivery-gates-followup-2026-12-07.md`、`teams-comparison-followup-2026-12-18.md`。
- 全仓库引用该文件名的只有两处：`HANDOFF.md:11`（“Case A「claim 成功、verdict 绑定字段未验证」仍在 docs/…里”）与 `HANDOFF.md:56`（“先读 docs/…和 release-notes/v0.1.30-enhanced.26.md 的「已知边界」”）。`.agent-teams/teams-28-takeover/team.json` 的描述只是转述同一句目标原话，不构成独立来源。
- 当天（2026-12-17）实际落盘的文档是 `docs/bug-a-source-gate.md`、`docs/principle-map.md`、`docs/quality-gates.md`、`docs/mutation-report.md`、`docs/doctor.md`，没有任何一份名为 followup-2026-12-17-upstream-contract-fixes。

**原因判定：** 该文件名是 HANDOFF 作者的悬空引用（dangling reference）——一个本打算写、最终没写或没提交的 follow-up 文档名。**具体为什么没写：未验证**（无提交说明、无 release note 提及）。可确证的是：HANDOFF.md:11 说“Case A 仍在 docs/…里”与事实不符，Case A 的真实取证在 `.agent-teams/archive/qg-runtime-case-a*` 的团队记录里（见第 3 节）。下游若按 HANDOFF:56 去读这份文档会直接落空。

> 建议给 G0：把 `HANDOFF.md:11`、`HANDOFF.md:56` 更正为指向 `release-notes/v0.1.30-enhanced.26.md`「已知边界」+ `.agent-teams/archive/qg-runtime-case-a-final/team.json`，或补建该文档。

## 2. `release-notes/v0.1.30-enhanced.26.md` 的 14 条交付阻断逐条现状

`release-notes/v0.1.30-enhanced.26.md:26` 记：“交付账本仍有 **14 条阻断**（5 条 verdict 失配、5 条无覆盖当前字节的通过评审、3 条未闭合 finding、1 条 `t2 failed without a follow-up repair`）”。明细登记在 `docs/known-debt-2026-12-16.md:1-75`。

**复算（只读，用归档账本重算，未用历史摘要）：** 对 `.agent-teams/archive/briefs-runtime-truth/team.json` 跑 `lib/workspace-audit.js` 的 `auditTeamWorkspace` + `lib/qg-delivery.js` 的 `canDeclareDelivery`，得 `ok=false`、`blockers.length=14`，分类与 `.26` 完全一致（3+1+5+5）。账本属归档团队 `briefs-runtime-truth`。

逐条（“现状”区分“代码层”与“账本层”；`docs/known-debt-2026-12-16.md:65-67` 明确归档团队不再接受任何 `agent_teams_*` 操作，故账本层结构性无法闭合）：

### A. 未闭合 finding（3 条）——代码层已修，账本 finding 未闭合

| finding | 级别 | requiredFix 要点 | 当前源码/测试证据 | 现状 |
|---|---|---|---|---|
| `T3-R1@0086323f…475575` | medium | 用 `Object.hasOwn(BRIEFS_BY_KIND, kind)` 限制查找 | `src/persona-briefs.ts:101-103`：`if (kind===undefined||kind==='') return undefined` / `return Object.hasOwn(BRIEFS_BY_KIND, kind) ? BRIEFS_BY_KIND[kind] : undefined` | 代码层已修；账本 finding 无 `resolves` 边 → 未闭合 |
| `T5-R2-1@d893ebef…f3ceb` | medium | 同上，且生成器模板也要有 | `scripts/build-persona-briefs.mjs:228-231` 模板同样用 `Object.hasOwn(BRIEFS_BY_KIND, kind)`；生成物 `src/persona-briefs.ts:101-103` 已含同一逻辑 | 代码层已修；账本未闭合 |
| `T12-1@70297566…49d0c` | high | persona 注入要用与 scheduler 同一权威选择结果 | 新增共享选择器 `src/scheduler-selection.ts:25 selectNextReadyTask`、`:58 selectTaskForMemberPersona`；`src/members.ts:848` 用 `selectTaskForMemberPersona`，`src/scheduler.ts:497` 用 `selectNextReadyTask` | 代码层已修；账本未闭合 |

测试证据：`scripts/persona-briefs.test.mjs:145-157` 断言 `for (const kind of ['implementation','repair','integration','work','','__proto__','toString','constructor'])` 时 `briefForKind(kind)===undefined`，并对 `__proto__/toString/constructor` 断言 persona 明写 “carries no compiled checklist”；`scripts/persona-briefs.test.mjs:88-110`（`persona brief follows the scheduler when an earlier assigned task is dependency-blocked`）用 `selectNextReadyTask` / `selectTaskForMemberPersona` 断言 persona 跟随实际派发任务。

### B. 无后继修复（1 条）——未修（账本）

- `t2 failed without a follow-up repair`（`docs/known-debt-2026-12-16.md:36-40`）。t2 是失败的验证任务，其后从未登记修复任务，账本里没有可解除的边 → 未修。

### C. 当前字节无通过评审（5 条）——未修（缺覆盖当前字节的独立评审）

覆盖缺口落在 `t1`、`t4`、`t6`、`t10`、`t13`（`docs/known-debt-2026-12-16.md:42-50`）。复算输出的字节漂移举例（来自本次 blocker 原文）：`scripts/build-persona-briefs.mjs sha256 58199d30→b87541dd`、`scripts/persona-briefs.test.mjs 8f85d957→456383b1`、`src/members.ts ed3dc790→469b5b36`、`src/persona-briefs.ts 9ae7a182→27198b11`；`t10/t13` 另含 `lib/members.js 12f24ba9→559f0909`、`lib/scheduler.js f1b5f93c→2ba093d3`、`src/scheduler.ts f386c6fe→3d043e77`。处置要求“重评当前字节” → 未修。

### D. verdict 覆盖的版本已不存在（5 条）——未修（需重审当前字节）

`t7`(review)、`t9`(verification)、`t11`(verification)、`t14`(review)、`t15`(review)（`docs/known-debt-2026-12-16.md:51-61`）。其中 `t11` 的漂移最广：`lib/` 下 `build-identity.js`、`doctor.js`、`scheduler-selection.js`、`stall-report.js` 及多份 `.d.ts` 在 verdict 之后才出现在被审范围、`lib/index.js 641d6985→38cc461e` 等大批 `lib/*.js` 变化 → 需重新评审当前字节，未修。

**小结：** 14 条计数为真、分类与 `.26` 一致；其中 3 条 finding 背后的**代码缺陷在 HEAD 上已修**（且有 `scripts/persona-briefs.test.mjs` 覆盖），但 14 条作为**账本交付阻断**均未闭合，且归档团队在机制上无法补 `resolves` 边。下游 T2/T3 讨论“零证据语义”时，应区分“代码已改”与“账本阻断未清”，不能把前者当后者已通过。

> 未验证项：14 条阻断由本次只读脚本复算，未跑 `pnpm verify`；阻断文本随归档账本冻结，未来源码继续变动不会自动改变这 14 条。

## 3. Case A 当前实现与测试状态

**Case A = “verdict claim 的继承 scope 判定”运行期探针**，对应三支归档团队（captain 会话 `session-0ab2bfbb-c679-486d-bd68-de200dd5cf4f`，2026-12-18）：`qg-runtime-case-a`、`qg-runtime-case-a2`、`qg-runtime-case-a-final`。

**实现（在 HEAD 上存在）：**
- `src/tools-guards.ts:55 export function startVerdictBinding(workspace, team, task)`：`:82 task.verdictStartScope = [...scope]`、`:83 task.verdictStartSnapshot = { at, artifacts, gaps? }`。
- 调用点：`src/tool-claim-task.ts:125`、`src/scheduler.ts:550`、`src/tool-reassign-task.ts:199`。
- 类型：`src/types.ts:446 verdictStartScope?: string[]`、`:444 verdictStartSnapshot?: ArtifactSnapshot`。
- 关联守卫：`src/qg-delivery.ts:192-194`（读 `review.verdictStartScope`）、`src/qg-guards.ts:262`（校验 `verdictStartSnapshot`）、`src/state.ts:1766`（`verdictStartScope` 结构校验）。

**测试（在 HEAD 上存在）：**
- `scripts/quality-gates-verdict-scope.test.mjs:271` 断言 `task.verdictStartScope === ['a.js', ...inheritedPaths]` 且 `verdictStartSnapshot.artifacts` 同步；`:291-296` 断言禁区路径/与 `outOfScope` 冲突时抛错。
- `scripts/quality-gates-orphan-convergence.test.mjs:108`、`:139` 断言 `verdictStartScope === ['a.js']` 且持久化读到同一值。

**运行期证据（三支探针结局）：**
- `qg-runtime-case-a`：`quality gates: off`，2 个 work 任务全 `pending`，`verdicts: none` → 探针搭台失败（`.agent-teams/archive/qg-runtime-case-a/summary.md:14-33`）。
- `qg-runtime-case-a2`：implementation 完成，verification `pending`、`verdicts: none` → 没跑到 claim 完成（`.agent-teams/archive/qg-runtime-case-a2/summary.md:17-34`）。
- `qg-runtime-case-a-final`：t1(implementation) 完成改了 `src/qg-runtime-probe.txt`；t2(verification) 的持久化记录里 **`verdictStartScope: ["src/qg-runtime-probe.txt","README.md"]`、`verdictStartSnapshot` 含两件 artifact**（`.agent-teams/archive/qg-runtime-case-a-final/team.json` 的 t2 节点）。但 t2 状态是 `cancelled`，`verdicts: none`，其 output 明记：“真实 claim 返回成功，任务随后进入 in_progress；无 scope error。status 未暴露 verdictStartScope，因此该字段不可见 = 未验证。按队长指示未运行 verify、未改文件。”

**判定：** HANDOFF.md:11/22 的「claim 成功、verdict 绑定字段未验证」**部分准确**：
- “claim 成功”成立（case-a-final 的 t2 进了 in_progress 且持久化写了 scope）；
- “绑定字段未验证”只在**claim 工具返回层**成立——返回体里不暴露 `verdictStartScope`；
- 但在**持久化层**，`qg-runtime-case-a-final/team.json` 的 t2 已记录 `verdictStartScope` 含被继承路径，说明绑定本身是落盘的；
- 仍缺一次“跑到完成 verdict”的端到端（三支探针 `verdicts: none`）。所以整体应记为：**实现与单测在、持久化写入可见、claim 返回值与完整 verdict 未验证**。

## 4. 版本号 `.26/.27/.28` 与 buildCommit 对应关系

版本串（`package.json`）由以下提交引入（`git log -S <version> -- package.json`）：
- `.26` → 引入于 `b769919 chore(release): 0.1.30-enhanced.26`。
- `.27` → 引入于 `33eaca7`；随后 `4b90d41`（chore(build): align 04:42 build stamp）与 `aea78af`（feat: harden reruns and landing）**两份提交的 `package.json` 都是 `.27`** → 同一版本号对应两次不同构建（`HANDOFF.md:16` 所述成立）。
- `.28` → `8d09b97 chore(release): bump to 0.1.30-enhanced.28`；`package.json` version 现为 `0.1.30-enhanced.28`。

**buildCommit 的口径：** `src/doctor.ts:91 BUILD_COMMIT_FILE='source-commit.txt'`、`:105 readBuildCommit(moduleDirectory)` 读同目录 `lib/source-commit.txt`。即 buildCommit 完全来自 `lib/source-commit.txt` 内容，不是 `package.json`、也不是 `git log`。

**关键差异（“提交后重建未提交”）：**

| 载体 | `lib/source-commit.txt` | `lib/git-artifact-stamp.json` |
|---|---|---|
| **已提交 HEAD `8d09b97`**（`git show HEAD:…`） | `aea78af8ab3f655ce1ed5497c41dec1f7c77b6ac` | version `.28`，`output 3ecb8dc730db…`，`builtAt 2026-12-18T15:06:25.637Z` |
| **未提交工作树**（`Get-Content`） | `8d09b973689ce8544c552ac17068baf3ca7189d4` | version `.28`，`output d68e0da26a29…`，`builtAt 2026-12-18T15:22:53.233Z` |

- `git show --stat 8d09b97` 显示该提交改了 `lib/client.js`(+358)、`lib/git-artifact-stamp.json`、`lib/source-commit.txt`、`README*.md`、`package.json`、发布说明——即提交里确实重建了 `lib/client.js`，但把 stamp/source-commit 停在了 `aea78af / 15:06 / 3ecb8dc`。
- 随后又跑了一次构建（`15:22`），把 `source-commit.txt` 更新为 `8d09b97`、`output` 更新为 `d68e0d`，但**这两个文件没有再提交**（`HANDOFF.md:19,28,55` 明确“不把提交后的两个构建标识文件再提交”）。
- **因此：** 从 `8d09b97` 干净检出的仓库，`lib/source-commit.txt = aea78af`，`agent_teams_doctor` 的 `buildCommit` **必然是 `aea78af`，而不是 `8d09b97`**。“正确的 `.28` 身份”（`8d09b97 / d68e0d / 15:22`）**只存在于当前未提交工作树**。
- 结论：`HANDOFF.md:8` 与 `:36` 里 doctor 报 `buildCommit: 8d09b97`、stamp `output d68e0d`、`builtAt 15:22`，描述的是**脏工作树**，不是已提交的 HEAD。这份 `.28` 构建身份**无法从已提交仓库复现**，是交付/可复现性层面的债，不是普通“两个文件脏”这么轻。

> 未验证项：运行中的 DSH 实际加载的 buildCommit（需运行宿主 `agent_teams_status`/`agent_teams_doctor`，归 T0-runtime，本报告不代断）；`git ls-remote origin` 亦未由本报告执行。

## 5. 工作树 dirty 数量与 `HANDOFF.md` 修改来源（并入 captain 复核点）

- `git status --short` → ` M HANDOFF.md`、` M lib/git-artifact-stamp.json`、` M lib/source-commit.txt`、`?? reports/`（`reports/` 是本轮新建的报告目录）。即 **3 个 tracked dirty**，与 `HANDOFF.md:10`“工作区只剩两个构建标识文件 dirty；其它干净”**不符**——HANDOFF 漏算了自己。
- **HANDOFF.md 修改来源与内容差异**（`git diff -- HANDOFF.md`）：这是一次**整篇重写**，不是小改。
  - 已提交版本（`HEAD:HANDOFF.md`，blob `058b42c`）是**上一批**的交接：“修掉 AgentTeams 质量门禁两处会卡死流程的缺陷……剩下的是重启宿主后按真机核对”，HEAD 记录为 `5b32cf2`/`efcb1e8`。
  - 工作树版本（blob `cb13027`）是**新的 `.28` 交接**：“让已合并、已升到 `.28`、已推送的插件真正被运行中的 DSH 加载并核对”，HEAD 记为 `8d09b97`。
  - 也就是说，HANDOFF.md 的“新内容”本身处于未提交状态；这正是“实际 3 个 dirty”的来源。旁证：`HANDOFF-teams-resume.md:8`“HANDOFF.md 保留为未提交状态（那是上一批的交接，别覆盖）”、`:19` 也显示 HANDOFF.md 一直故意不提交。
- G0 提示：如果要求工作树“干净”，要么提交 HANDOFF.md（会推进 HEAD 并使 stamp 再次错位），要么按 HANDOFF 的既定策略把 HANDOFF.md 与两个构建标识文件一起视为“故意不提交”，但**不能声称“只剩两个 dirty”**。

## 6. 与桌面交接包 `C:\Users\WMQ\Desktop\dsh-teams-28-agent-handoff-20261219.md` 的一致性

- 该包第 11 行称“.28 的发布提交只改版本标签和构建产物；行为修复来自父提交 `aea78af…`”——与 `git show --stat 8d09b97`（只改 README/package.json/release-note/lib.client/stamp/source-commit，无 `src/` 改动）+ `package.json` 仅版本变化一致，成立。
- 第 12 行“`src/tool-land.ts` 已通过 dependencies、reviewedTaskId、sourceTaskId 寻找相关 verification……零项只在展示文字中声明『不是验证通过』，代码仍可能写 landed 标记”——属 T0-code-audit 范围（源码行为审计），本报告不展开，请与 `reports/t0-code-audit.md` 交叉核对。
- 第 14 行 CI run `50327822939` 结论（Ubuntu/Windows 静态检查与打包通过、多个 Real Harness cohort 失败）——归 T0-ci（`reports/t0-ci.md`），本报告未访问 CI，标 **未验证**。

## 附：本报告用到的可复现命令

```
git rev-parse HEAD                                   # 8d09b973689ce8544c552ac17068baf3ca7189d4
git status --short                                   # 3 tracked dirty + ?? reports/
git show HEAD:lib/source-commit.txt                  # aea78af8ab3f655ce1ed5497c41dec1f7c77b6ac
git show HEAD:lib/git-artifact-stamp.json            # output 3ecb8dc…, builtAt 2026-12-18T15:06:25.637Z
Get-Content lib\source-commit.txt                    # 8d09b973…  （工作树）
Get-Content lib\git-artifact-stamp.json              # output d68e0da…, builtAt 2026-12-18T15:22:53.233Z
git log --all --oneline -- "docs/followup-2026-12-17-upstream-contract-fixes.md"   # 空
git log --all -S "followup-2026-12-17-upstream-contract-fixes" -- .                # 空
git log -S "0.1.30-enhanced.27" -- package.json      # 33eaca7 引入；4b90d41、aea78af 仍为 .27
# 14 阻断复算：canDeclareDelivery(team, auditTeamWorkspace(root, team)) on
#   .agent-teams/archive/briefs-runtime-truth/team.json → ok=false, blockers.length=14
```
