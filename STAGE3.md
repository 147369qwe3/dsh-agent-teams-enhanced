# 阶段三：外部机制学习判断（只看不写，2026-12-04）

四个项目各回答三问：解决什么痛点？我们有没有？抄过来动哪里、风险多大？
结论按性价比排序：**② goal-loop 验收 → ③ 结构化交接 → ④ 拆任务纪律 → ① worktree 隔离**。

---

## ① 工作目录隔离 — DawnFz/dsh-antigravity-preset（MIT，2★）

来源：https://github.com/DawnFz/dsh-antigravity-preset （swarm-worktree.js 全文 + swarm.js 相关段）

**它的机制**
- 按成员可选开启（workspace: inherit/share/branch，默认共用目录）
- 开启时 `git worktree add -b swarm/<名字>-<时间戳> .agents/worktrees/<名字> HEAD`，成员的会话 cwd 直接指到副本
- 提示词要求成员结束前 commit 或明确汇报分支改动；协调者被禁止在成果评审/落地前 kill 带 worktree 的成员
- 清理用 `git branch -d`（小写）：未合并的分支绝不强删，成果不丢
- **没有自动合并**——落地（merge）留给人/协调者
- 路径越界校验（Windows 大小写不敏感）、spawn 失败自动回滚 worktree

**我们有没有这个痛点**：有。成员共用一个工作区，inScope/outOfScope 是"契约+事后审计"，
两个成员同时写重叠文件仍会互相覆盖；我们的 artifactDrift/交付审计只能事后发现，不能事前防止。

**抄过来动哪里**：members.ts 的 spawnMember（cwd 覆盖）+ 新增"落地"步骤。
**风险（大）**：我们整条证据链（changedPaths、工件快照、交付审计、评审判定）都假定
成果在船长工作区根目录。成员在副本里干活，门禁就看不到成果——必须先合并回主区再评审，
等于给团队加一道新工序；非 git 工作区（如机械设计目录）用不了；Windows 路径要额外小心。

**判断**：机制干净值得学，但对我们是"大手术"，牵动门禁全家。**暂缓，先出设计再动手。**

---

## ② 验收接入 — goal-loop（本地 D:\dsh开发\dsh-goalloop-agentteams，v0.13.0）

来源：README.zh.md、docs/agent-teams-loop.md、lib/index.js（本地仓库实测）

**它的机制**
- 契约先行：goal.md 里每条验收标准（AC）必须带一条"真的能失败"的 check
- 人类盖章冻结"完成的定义"，之后改契约 = 批准失效
- **门控自己重跑每条 check，零模型信任**；verdict 绑定内容摘要；账本 HMAC 签名、密钥在工作区外
- 假完成抓 2 次 → BLOCKED，只有人类能解；轮次/时间预算是保险丝
- 退出码分诊：GO / NO-GO / BLOCKED / state-error / busy，"门控没跑起来"不再冒充"失败"

**我们有没有这个痛点**：有，而且它 README 点名了我们这类插件——
"verify 命令不由运行时重跑，commandsRun 的 exitCode 是成员自己填的"。
我们的门禁核的是证据的形状与一致性（纯函数），**命令本身没人重跑**。
goal-loop 正好补在脚下：我们管"步骤按契约做完"，它管"目标真的达成"。

**接入现状（实测）**
- v0.13.0 的完成拦截器**已经认识我们的工具名** `agent_teams_update_task(status:'completed')`，
  拦截模式开箱即用，几乎零代码
- **更新（2026-12-11）**：为避免与宿主同名服务冲突，本插件的只读成员/任务视图改发在私有键 `agentTeamsEnhanced`；原生服务键 `agentTeams` 保留给宿主。本地 goal-loop 构建仍读取 `agentTeams`，尚未改为消费私有视图，也未验证已部署接通。私有视图本身不含 `createTask` / `updateTask` / `spawnTeammate`，因此不能据此声称派工或编队可用。
- ~~我们之前打的 3 个补丁（INVALID_TOOL_OUTPUT 修复）只在安装副本里，本地仓库是原版——
  重装会丢，**先把补丁移植进本地仓库**~~
  **已核销（2026-12-09）**：这条前提过期了。`D:\dsh开发\dsh-goalloop-agentteams` 的 gen2
  基线提交 `2dbd9c8` 里就已经带着补丁（`lib/index.js:124`、`:1100`、`:1544` 三处注释即补丁点），
  `git log -S INVALID_TOOL_OUTPUT` 只命中该基线提交；安装副本
  `profiles\desktop\node_modules\dsh-goalloop-agentteams` 与仓库 24 个文件逐个 SHA256 一致、
  且不是 junction。⇒ 无需移植，重装也不会丢。唯一遗留：补丁没有独立提交，只在基线快照里，
  要追溯"改了什么"得对着 v0.13.0 上游比；`docs/platform-contract.md:16` 已把这条契约写清楚。
- Windows 上 check 若是 POSIX 写法，要配 shell 指向 Git 的 sh.exe

**判断**：**性价比最高，第一个做。** 先在一个真实团队上试"拦截模式"（只加 goal.md 契约+盖章，
不改代码），验证双层门禁不打架；第二步再做服务适配器打通派工。

---

## ③ 交接语义 — openai/openai-agents-python（31k★）

来源：https://openai.github.io/openai-agents-python/handoffs/

**它的机制**
- 交接 = 一个工具（transfer_to_X），每个目的地一个，模型自己选
- `input_type`：交接时必须交一份**结构化、本地校验**的元数据（reason/priority/summary），
  不是自由文本；校验不过不交接
- `on_handoff` 回调：交接瞬间执行副作用（记录、预取数据）；授权检查放这里，不过就抛错中止
- `input_filter`：显式控制接手者看到哪些历史（默认全量），有现成过滤器
- 官方推荐提示词前缀，让模型理解交接语义

**我们有没有这个痛点**：半个。我们的 reassign_task 有 reason 但是自由文本；
接手成员拿到任务契约+依赖产出，**拿不到"前任干到哪了、剩什么、有什么坑"的结构化简报**，
前任的尝试历史没有摘要传给继任。

**抄过来动哪里**：tool-reassign-task.ts 加结构化交接信封（已完成/剩余/已知坑/原因分类），
schema 校验后注入 scheduler 的 assignmentPrompt。面小，不碰门禁。
**风险（小）**：新增必填字段会改变工具调用形状，需同步协议文案与测试。

**判断**：便宜且实用，**第二个做。** 只借"结构化交接简报"这一个点，不搬整个 handoff 框架
（我们的成员是持久子代理，不是单次 run 内的角色切换，框架不对口）。

---

## ④ 需求转任务 — github/spec-kit（154k★，MIT）

来源：https://github.com/github/spec-kit （README + templates/tasks-template.md）

**它的机制**
- 流程：constitution（项目宪法）→ specify（规格）→ plan（方案）→ tasks（任务清单）→
  implement → converge（收敛校验，循环到 Converged）
- 任务模板的硬纪律：
  - 分阶段：Setup → Foundational（阻塞一切）→ 按用户故事分组（每个故事可独立验收）→ Polish
  - `[P]` 并行标记的判据 = **不同文件 + 无依赖**
  - 每条任务必须写**确切文件路径**
  - 每个故事有 Checkpoint（独立可测）；MVP 优先，先跑通 P1 再叠加
  - 故事内顺序：模型先于服务、服务先于端点、核心先于集成

**我们有没有这个痛点**：有。船长拆 DAG 全凭自由发挥，质量忽高忽低；
协议第 3 条只说"最小可用 DAG"，没给结构。我们的质量 kinds
（requirements→implementation→verification→review→integration）其实和它的
spec→plan→tasks→implement→converge 天然同构。

**抄过来动哪里**：**不搬代码，搬纪律。** 把阶段结构、[P] 判据、确切路径、故事检查点
写进船长协议/qualityPlanningPrompt。[P] 判据正好对上我们已有的 withoutScopeConflicts；
确切路径正好对上 inScope 必填。
**风险（小）**：纯提示词改动，效果依赖模型遵守；但我们的门禁本来就强制了一部分，属于顺水推舟。

**判断**：**第三个做**，一次提示词迭代即可，配合基准测试验证不跑偏。

---

## 汇总

| 顺序 | 机制 | 成本 | 风险 | 形态 |
|---|---|---|---|---|
| 1 | goal-loop 验收接入 | 低（拦截模式近零代码） | 低 | 先试点，再服务适配器 |
| 2 | 结构化交接简报 | 低 | 小 | reassign 加信封字段 |
| 3 | 拆任务纪律 | 低 | 小 | 提示词/模板迭代 |
| 4 | worktree 隔离 | 高 | 大（牵动门禁全家） | 暂缓，先出设计 |

前置事项：把 goal-loop 的 3 个本地补丁移植进 D:\dsh开发\dsh-goalloop-agentteams 仓库（gen2 分支），
避免重装丢失。