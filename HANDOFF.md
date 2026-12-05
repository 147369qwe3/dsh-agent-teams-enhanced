# 交接文档（活文档，随进度更新）

用途：积分/会话中断时，下一个 agent 从本文档接手。最后更新：组队前讨论超时修复（`docs/preflight-timeout-fix.md`）；版本 0.1.30-enhanced.20。

## 产品与仓库事实

- 产品：`@local/dsh-agent-teams-enhanced`，用户私有 fork，**不合并上游**。
  源码 `D:\dsh开发\agent-teams-plugin`（main，无远端）。该目录以 junction 挂进
  运行中的 DSH：改 src 必须 `pnpm build` 才进 lib/，checkout 即时影响运行中插件。
- 当前工作区版本：`0.1.30-enhanced.20`（第二轮对齐收口已提交 `5261cfa`；第七轮 hardening 已提交 1108fb1）。
- 回退保险（tag）：`v0.1.30-enhanced.16-baseline`（拆分前原版）、
  `v0.1.30-enhanced.16-clean`（存量测试修复后全绿）、`stage-3-done`（阶段三收尾）、
  `stage-4-done`（阶段四收尾）。
- 环境：Windows 本机，只能用 PowerShell（Bash 禁用）；node v22；pnpm 可用
  （若 PATH 没有则 `corepack enable pnpm`）。完全访问模式，不请求确认。
- 用户偏好：汇报用大白话；一个阶段一次 commit；不动 UI/效率；goal-loop 插件本体
  不做（只融了它的重跑机制，见②）；不用 omni_device_use 控制电脑浏览。

## 每步验证链（改任何 src 后必跑）

1. `corepack pnpm build`（只改文档可跳过；改 src 必跑）
2. `node --test scripts/worktree-isolation.test.mjs`（真实 git 仓库隔离用例）
3. `corepack pnpm verify`（全链；新测试挂进 package.json 的 verify:issue-regressions）
4. `node scripts/real-data-baseline.mjs`（exit 0=与 52 团队 335 任务真实数据行为一致；
   2=有差异；依赖 lib/，不 build 测的是旧码）

PowerShell 坑：node -e 内嵌反引号会被转义破坏→写 .mjs 到 `D:\dsh开发\_realtest\` 再跑；
ESM 中文路径用 fileURLToPath。`pnpm verify` 的 readme/distribution 用例需要
`PATH=D:\dsh开发\_realtest\_shim` 前缀（否则 exit 1 是环境缺失，不是回归）。

## 已完成（全部已提交）

- 组队前讨论超时修复（2026-12-06，`.20`）：`agent_teams_preflight_discuss` 的规划调用
  原先只有 60 s 总墙钟、失败不重试、一路失败即丢另一路、失败账本按 goal 原文锁死。
  现改为空闲 150 s + 总 300 s 双计时、单路由重试 2 次（0.5→8 s 退避）、一路成功即整合并
  把缺失视角写进 `unresolved`、账本键改归一化指纹、规划调用传 `low` 推理档和 6000 token
  预算。证据与开源对照见 `docs/preflight-timeout-fix.md`；四个新用例在
  `scripts/preflight-discuss.test.mjs`。

- 上游对齐（第七轮后）：`agent_teams_reassign_task` 的 handoff brief 加 2048 字符
  总长硬上限（`src/tool-reassign-task.ts`，超限拒绝而非截断，避免静默丢 pitfalls）；
  `worktree_include` 与 `docs/worktree-design.md` 4.2 写清“条目按字面复制、目录整棵
  递归、密钥随副本走、白名单只列最小前置”；`scripts/handoff-envelope.test.mjs` 补
  2048 边界用例。
- 上游 0.1.32 门禁 5 项对照审计（2026-12-05，只读，对照 #371 批次）：
  #213 移除成员保留终态任务——已具备（`src/tool-remove-member.ts:49` 用
  `TERMINAL_TASK_STATUSES`）；#214 review 目标限 implementation/repair——已具备
  （`src/qg-review-chain.ts:131,237`、`src/qg-create-completion.ts:117`）；#215 独立
  评审所有权——已具备（`reviewLinkError` 校验作者链，create/claim/reassign/update/
  scheduler/validateStagedGraph 均调用）。第二轮对齐补齐了 #177 与 #140：完成门禁按
  「默认排除 / 显式 inScope∩outOfScope / 仅 outOfScope / undeclared」给四类可操作
  文案（`src/qg-create-completion.ts`、`src/qg-paths.ts` 的 `defaultExclusionReason`），
  回归在 `scripts/quality-gates-excluded-scope.test.mjs`；事件写保护回归
  `scripts/verify-events.mjs` + `scripts/mock-dsh-session-loader.mjs` 已接入 `verify`
  链（9 项：12 类越界不写、已识别事件照写、append 抛错不外泄、captain session
  回退、event-types 漂移守卫）；A2（0.1.31 #345/#301）在 `src/scheduler.ts` 保留
  running 边 parked marker 并新增 `notifyParkedAttempt`（确定性邮件 id 去重、
  steer 在 team lock 外），回归 `scripts/attempt-retention.test.mjs`（10 项）与
  `docs/attempt-retention.md`，`verify:attempt-retention` 已串入 `verify` 链。
  #371 附带两项（round 透传、removed 成员 attempt
  观察）经查为 fail-closed，未发现缺口。
- 阶段一二：回归基准 + 两大文件拆分 + 存量测试修复（见 GOALS.md）。
- 阶段三：③交接单（3f50162）、④拆任务纪律（8c05f90）、①worktree 设计稿
  （56369dd，docs/worktree-design.md，只设计未实施）。
- 阶段四②：零信任验收重跑。`create` 加 `rerun_checks`（默认关）；开启后
  verification 交活时插件重跑 commandsRun（src/rerun.ts，120s/条超时），
  对不上打回；记录存 task.rerun，status 可见。改动文件：types.ts、rerun.ts（新）、
  tool-update-task.ts、tool-create.ts、state.ts（isTeamState）、qg-guards.ts
  （isTaskRerun）、tool-status.ts、scripts/rerun-checks.test.mjs（新，6 项）、
  package.json、ENHANCED.md 第 11 条、GOALS.md。基准一致。
- 阶段四①：worktree 隔离实施。create 加 isolation:"worktree"（默认关，前置 git
  干净树检查）；成员 spawn 进副本（src/worktree.ts + tools.ts dispatchMember +
  members.ts spawnMember cwd 透传 + harness-compat.ts MemberStartSpec.request.cwd）；
  新工具 agent_teams_land（tool-land.ts，第 17 个工具，tool-names.ts 已登记，
  activation-guard 测试刻度 16→17）；归档清理（tool-delete.ts）；事件
  agent-teams/member-landed（event-types.ts）；协议第 5 条加隔离句。
  测试 scripts/worktree-isolation.test.mjs（8 项，真实 git 仓库，core.autocrlf=false）。
  设计差异记录在 docs/worktree-design.md 头部。基准一致。
- 落地安全缺口修复（2026-12-04 晚，见本次提交）：实测发现成员未提交的改动会被 land
  静默跳过，随后 cleanup 把副本和分支一起删掉。修三处：land 前查副本 `git status`，
  脏则拒绝并列出文件（worktree.ts uncommittedWork/landMemberBranch）；隔离派工提示词
  要求收工前 commit（tools.ts）；cleanup 对仍有未提交改动的副本保留，不删分支
  （worktree.ts cleanupTeamWorktrees）。worktree-isolation 测试 8→11 项（含合并失败
  无冲突时返回 git 原始报错，不再误报冲突）；`_realtest/probe-worktree-loss.mjs`
  用真实 git 复现修复前后行为。真实小团（IsoTrial，2 成员，隔离开）跑通：
  未提交时 land 拒绝 → 提交后 land 成功 → 主树文件与合并提交都在；无 git 身份时
  land 曾误报"冲突"，已修。
- worktree 副本补种（2026-12-04 晚，见本次提交）：新副本只含 git 跟踪的文件，被 ignore
  的本地前置（.env、本地配置、生成物）默认缺失。create 新增 `worktree_include` 参数，
  并读取 workspace 根下已提交的 `.worktreeinclude`（每行一个相对路径，`#` 注释），两者
  合并去重后快照进 `state.isolationInclude`，派工时传给 `ensureWorktree`，只在新建副本
  时复制一次。路径校验拒绝绝对路径、`..` 逃逸、`.git` 与状态目录；缺失条目跳过；目录
  递归合并、已有条目（含被跟踪文件）不覆盖；符号链接按链接复制。status/create 返回都
  带 `worktree_include`；state 守卫校验其形状。测试 `worktree-isolation.test.mjs` 11→14 项。
- 隔离团队允许成员留共享主工作区（2026-12-04 晚，见本次提交）：成员定义新增可选
  `worktree:boolean`，默认继承团队（有副本）；显式 `false` 的成员在 create 的 inline
  plan 或 `agent_teams_add_member` 时声明，派工跳过 `ensureWorktree`、直接跑在团队主
  workspace，派工提示词用「Shared main workspace」段区分独立副本，`agent_teams_status`
  对隔离团队每个成员标 `worktree:"copy"|"main"`，`agent_teams_land` 对该成员报
  "runs in the shared main workspace; land is not applicable" 且不动主树。非隔离团队
  传该标志在 create/add_member 阶段被拒绝（true/false 都拒绝：create 的 roster 校验按
  `member.worktree !== undefined` 判定）；state 守卫校验布尔形状。
  `worktree-isolation.test.mjs` 14→21 项（默认 true、显式 false、非隔离拒绝 true/false、
  状态往返、land 拒绝）。

- 第五轮「四处门禁强化」（2026-12-05，已提交 `1108fb1`）：按 `docs/quality-gate-hardening.md`
  实现并补测（规格 512 行，含 33 条测试场景）。①rerun cwd：`create` 新增团队级
  `rerun_cwd`、`create_task` 新增任务级 `rerunCwd`；`resolveRerunCwd` 按成员副本/
  团队主树两种基址解析，校验存在、是目录、`realpath` 不越界，失败关闭；记录
  `task.rerun={at,results,cwd,base}`；land 在主工作区按 workspace 基址重跑再回滚判定。
  ②自动 repair 的 inScope 改按 `scopeBasis` 反推：source.changedPaths（目录 pattern
  仅在覆盖时继承；空则回退 source.inScope，findings 的 `file` 不参与范围）→
  被引用的 finding 越界即排除并记入 `excludedFindingIds`/`nonGoals`，全部越界则升级；
  `requiredFix` 散文同样不参与；③work 契约一致性：新增
  `validateContractCoherence`（inScope/outOfScope 重叠、verifyWrites、deliverables、
  acceptance 指 outOfScope 为硬拒；verify 命令/objective 提到 outOfScope 只告警）、
  `verify_writes`、`contract_warnings`；work 有契约字段后允许 amend。④review 语义绑定：
  `reviewedArtifacts` 保持全量，新增 `reviewedSemanticArtifacts` 语义子集；纯文档/
  版本元数据/生成物改动不再推翻行为审查，文件缺失永远阻断；`strict_binding` 逃生口。
  测试新增/改写 89 项（8 个 scripts 文件），四条 verify 全绿，baseline 一致。
  改动：src 18 个文件、scripts 8 个、docs/quality-gates.md、ENHANCED.md、HANDOFF.md。

- 第六轮「f1–f10 收尾」（2026-12-05，已提交 `1108fb1`）：按第二轮复审的 10 条 findings 收口。f1 空白新字段
  不落盘（`BLANK_SENSITIVE_STRING_FIELDS`/`_LIST_FIELDS` 加 `rerunCwd`/`verifyWrites`，`create_task`
  写前 `assertWritableTeam`）；f2 漂移判定拆成 `splitArtifactDrift`：存在性/可读性/增删永远用全量
  `reviewedArtifacts` 判阻断，只有内容 sha256 变化才按 `boundPaths` 语义子集降级；f3 非语义内容变化
  进 advisory（`verdictAdvisories` / `verdictAuditNotes` warning），交付只作为 warning、不进 blockers，
  `status` 用 `advisory drift:` 行显示；f4 repair 范围只从 `changedPaths` 反推（空时回退
  `source.inScope`，不再用 `finding.file` 扩范围），被引用的 finding 越界即排除并写
  `excludedFindingIds`/`nonGoals`，全部越界则拒绝生成并升级（`escalated`），生成前过
  `validateContractCoherence`；f5 `status` 渲染 `binding`/`contract warnings`/`advisory drift`/
  `rerun.cwd` 与团队级 `rerun_cwd`；f6 `amend_task` 暴露 `verifyWrites`/`rerunCwd` 并接校验；
  f7 `create` 的 `rerun_cwd` 校验前移到写盘前（非法值不留目录）；f8 deliverables 只校验带斜杠或
  扩展名的路径（`looksLikePath`），纯名称跳过；f9 `normalizeRerunDir` 加 200 字符上限与控制字符
  拒绝，`create`/`amend` 的空串明确报错；f10 文档计数与 §6.8 全局过滤语义对齐。
  测试：8 个 scripts 文件共 113 项全过；四条 verify 全绿，baseline 仍 52 团队/335 任务。

- 第七轮「第三轮复审收尾」（2026-12-05，已提交 `1108fb1`）：`rerunCwd` 的 `'.'` 成为显式根标记——`amend_task`
  传 `.` 时落盘为 `.`（覆盖继承的团队 `rerun_cwd`，而不是清空后继承），`create_task` 把 `./`
  归一为 `.`；`verifyWrites` 的空数组/全空白数组在落盘前无条件删除（与空白字符串同一处理）；
  `RepairScopeBasis` 移除了已不存在的 `findings` 取值，docs §6.3.1 与 §7.1 同步（repair 只从
  `changedPaths` 反推，空则回退 `source.inScope`）。新增 3 条用例（`rerun-checks.test.mjs`：
  `amend '.'` 钉根、`create_task './'` 归一、空/全空白 `verifyWrites` 不落盘）。

- 第八轮「第二轮上游对齐」（2026-12-05，已提交 `5261cfa`）：#140 事件写保护回归
  （`scripts/mock-dsh-session-loader.mjs` + `scripts/verify-events.mjs`，9 项，上游 11 类
  + fork 独有 `member-landed`，`package.json` 接 `verify:events`）；#177 完成门禁区分
  「默认排除」与「显式 inScope∩outOfScope」四类点名文案；A2 唤醒后保留 attempt
  （`src/scheduler.ts` running 边不清 parked marker + `notifyParkedAttempt` 邮件 id 去重、
  steer 锁外；`scripts/attempt-retention.test.mjs` 10 项，接 `verify:attempt-retention`）。
  队长独立复跑 build / verify / baseline 全 0，版本 .19。
  门禁把本交付标 blocked 的记账原因（不是代码失败）：t3 首次 attempt 被上游流中断
  （`PI_AI_ERROR`）失败、由 t8 续作；集成时修了 R9 的既有竞态（补一行 waitFor
  `deliveredAt`，发生在 t9 复审之后，`attempt-retention.test.mjs` sha
  `78df7b4d → c00f6eb2`），故 t9 的字节绑定对当前版本已失效；若要门禁正式闭合，
  需用户明确要求 resume 后给该行补一次只读复审。

## 未完成 / 下一步

- 阶段四①②均已完成提交，tag `stage-4-done`。第五轮至第七轮门禁强化均已提交
  `1108fb1`（`docs/quality-gate-hardening.md` 随该提交入库）；第二轮上游对齐已提交
  `5261cfa`，版本 `.19`，工作树干净。
- 本轮已知缺口（2026-12-05，下一轮优先）：
  1. ~~`agent_teams_amend_task` 不暴露 `verifyWrites`/`rerunCwd`~~（第六轮 f6 已补：两个可选参数已放出，
     与 create_task 同校验）。
  2. ~~`agent_teams_status` 不渲染 `rerunCwd`、`contractWarnings`、`scopeBasis`、`verifyWrites`、
     `reviewedSemanticArtifacts`~~（第六轮 f5 已补摘要行：`binding`、`contract warnings`、
     `advisory drift`、`rerun cwd`；细节仍以 `team.json` 为准）。
  3. 命名不统一：`create` 的团队级参数是 `rerun_cwd`（snake），`create_task` 的
     任务级是 `rerunCwd`（camel）。按兼容性保留，未做统一。
- 可选后续（均未获用户指示，勿擅自开工）：
  - 真实团队试用 rerun_checks / isolation 各一次，收集手感；
  - ~~版本号 bump~~ 已完成：`0.1.30-enhanced.20`（已提交 `5261cfa`；已同步 README/README_ZH 与 readme-version、distribution/release 元数据测试）；
  - 两仓库加远端云备份；dashboard 插件纳入 git（用户未答复）。
- 已知边界：isolation 要求状态目录被 gitignore；land 后下游副本要手动 merge 主分支
  （协议第 5 条已写明队长职责）；重跑命令每条 120 秒超时，在团队锁内执行；
  副本有未提交改动时 land 会拒绝，成员必须先 commit；include 只在新建副本时补种，
  之后主工作区的改动不会自动同步进副本，符号链接按链接复制（pnpm 的相对链接布局可用，
  绝对链接或原生依赖可能需要在副本里重装）。隔离团队的成员可用 `worktree:false`
  留在共享主工作区（只读/共享状态用），land 对其不适用；非隔离团队不接受该标志。
  第五轮新增：`rerunCwd` 是**相对所在基址**的目录（成员用副本时相对副本，不用副本
  时相对团队主工作区），所以同一个值在交活与 land 两阶段落到不同物理目录，这是设计
  而非缺陷；语义绑定只影响「字节是否还匹配」，覆盖检查仍用全量 `reviewedArtifacts`；
  改文档/版本号仍会改变 `changedPaths` 覆盖判断（若这些路径在写任务的 changedPaths
  里），只是不再触发「审查漂移」。
- **已识别的短板（下一轮优先）**：
  1. ~~副本不带 gitignored 文件（.env/依赖），成员在副本跑环境相关 verify 会失败~~
     已修（include 机制，见上）；node_modules 这类大目录会被整份复制，耗时需实测。
  2. ~~cleanup 对"分支已合并但副本有未提交改动"会 force 删除~~ 已修（见上）。
  详见 docs/research-2026-12-04.md 第四节。
## 关键文件地图

- 协议文本：src/index.ts（约 219–226 行，capabilities 测试钉住部分正则，改前先看
  scripts/capabilities.test.mjs）。
- 规划提示词：src/qg-loop.ts qualityPlanningPrompt（planning-discipline 测试钉住关键句）。
- 工具层：src/tools.ts 接线 + tool-*.ts 单工具 + tools-*.ts 辅助；闭包经 ToolEnv。
- 门禁：src/quality-gates.ts barrel + qg-*.ts；完成判定在 qg-create-completion.ts
  evaluateQualityCompletion；durable 守卫在 qg-guards.ts hasValidQualityTaskFields
  与 state.ts isTeamState（新字段两处都要加校验，否则旧档重载会砖）。
- 第五轮新增落点：`qg-paths.ts`（路径归一/分类/`normalizeRerunDir`）、`rerun.ts`
  `resolveRerunCwd`、`qg-contract.ts` `validateContractCoherence`、`qg-findings.ts`
  `repairScopeFromRevision`、`qg-verdict.ts` `boundDigests`、`qg-drift.ts`
  `artifactDriftDetails`、`tools-guards.ts` `bindClosingVerdict` 降级判定。
  规格与测试场景：`docs/quality-gate-hardening.md`。
- 测试夹具范本：scripts/handoff-envelope.test.mjs / rerun-checks.test.mjs
  （mkdtemp 工作区 + 假 ctx + registerAgentTeamsTools + createTeamDir）；
  语义绑定/漂移用 scripts/quality-gates-content-bound.test.mjs（真实临时文件 + sha256
  快照），rerun 目录解析用 scripts/rerun-checks.test.mjs。