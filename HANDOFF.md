# 交接文档（活文档，随进度更新）

用途：积分/会话中断时，下一个 agent 从本文档接手。最后更新：完成版本号收口到 0.1.30-enhanced.17（工作区改动，未提交）。

## 产品与仓库事实

- 产品：`@local/dsh-agent-teams-enhanced`，用户私有 fork，**不合并上游**。
  源码 `D:\dsh开发\agent-teams-plugin`（main，无远端）。该目录以 junction 挂进
  运行中的 DSH：改 src 必须 `pnpm build` 才进 lib/，checkout 即时影响运行中插件。
- 当前工作区版本：`0.1.30-enhanced.17`（未提交；版本收口见下）。
- 回退保险（tag）：`v0.1.30-enhanced.16-baseline`（拆分前原版）、
  `v0.1.30-enhanced.16-clean`（存量测试修复后全绿）、`stage-3-done`（阶段三收尾）、
  `stage-4-done`（阶段四收尾）。
- 环境：Windows 本机，只能用 PowerShell（Bash 禁用）；node v22；pnpm 可用
  （若 PATH 没有则 `corepack enable pnpm`）。完全访问模式，不请求确认。
- 用户偏好：汇报用大白话；一个阶段一次 commit；不动 UI/效率；goal-loop 插件本体
  不做（只融了它的重跑机制，见②）；不用 omni_device_use 控制电脑浏览。

## 每步验证链（改任何 src 后必跑）

1. `pnpm build`
2. `node scripts/real-data-baseline.mjs`（exit 0=与 52 团队 335 任务真实数据行为一致；
   2=有差异；依赖 lib/，不 build 测的是旧码）
3. `pnpm verify`（全链；新测试挂进 package.json 的 verify:issue-regressions）

PowerShell 坑：node -e 内嵌反引号会被转义破坏→写 .mjs 到 `D:\dsh开发\_realtest\` 再跑；
ESM 中文路径用 fileURLToPath。

## 已完成（全部已提交）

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

## 未完成 / 下一步

- 阶段四①②均已完成提交，tag `stage-4-done`。无进行中的半成品。
- 可选后续（均未获用户指示，勿擅自开工）：
  - 真实团队试用 rerun_checks / isolation 各一次，收集手感；
  - ~~版本号 bump~~ 已完成：`0.1.30-enhanced.17`（未提交；已同步 README/README_ZH 与 readme-version、distribution/release 元数据测试）；
  - 两仓库加远端云备份；dashboard 插件纳入 git（用户未答复）。
- 已知边界：isolation 要求状态目录被 gitignore；land 后下游副本要手动 merge 主分支
  （协议第 5 条已写明队长职责）；重跑命令每条 120 秒超时，在团队锁内执行；
  副本有未提交改动时 land 会拒绝，成员必须先 commit；include 只在新建副本时补种，
  之后主工作区的改动不会自动同步进副本，符号链接按链接复制（pnpm 的相对链接布局可用，
  绝对链接或原生依赖可能需要在副本里重装）。隔离团队的成员可用 `worktree:false`
  留在共享主工作区（只读/共享状态用），land 对其不适用；非隔离团队不接受该标志。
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
- 测试夹具范本：scripts/handoff-envelope.test.mjs / rerun-checks.test.mjs
  （mkdtemp 工作区 + 假 ctx + registerAgentTeamsTools + createTeamDir）。