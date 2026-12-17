# AgentTeams 质量门禁与多轮审查实现文档

> 状态：已实现（本文件是唯一执行规格）
> 读者：新开窗口的实现 Agent。只按本文实现，不要再发明需求，不要先写代码再补测试。
> 仓库：当前工作区根目录。不要从本机绝对路径推断工作区。
> 基线：`feat/captain-planning-team-stop` 上的 Captain 动态规划、DAG 调度、`attempt_id`、失败阻断、停止整队。
> 本文把“多轮需求/代码审查直到通过”从 prompt 协议升级为机器可判定状态。

## 0. 一句话目标

把 AgentTeams 从“可靠的多 Agent 任务调度底座”升级为“带结构化任务合同、审查结论、自动修复链、强制 TDD 和范围门禁的交付系统”。

“直到共识”在本仓库的官方定义不是“几个 Agent 都说没问题”，而是：

```text
所有必需门禁都通过
+ 所有 acceptance 通过
+ 没有 blocker / high finding
+ 最新实现版本已被独立 Reviewer 审查
+ 声明的验证命令通过
+ 修改范围合法
```

## 1. 当前基线：已经有什么，还缺什么

### 1.1 已经有、必须复用

| 能力 | 位置 | 必须保持 |
|---|---|---|
| 任务状态机 `pending → claimed → in_progress → completed\|failed\|cancelled` | `src/types.ts`、`src/state.ts` | 终态只读；`claimed` 不能直接 `completed` |
| 依赖只认上游 `completed` | `unsatisfiedDependencies()` | `failed` / `cancelled` 永远不解锁下游 |
| `attempt` + `attemptId` | `beginTaskAttempt()` / `update_task` | 迟到写入必须继续被拒绝 |
| Captain 动态规划 | `taskPlanning: captain` | 不要改回固定 seed DAG 才能审查 |
| 并行 ready tasks | `src/scheduler.ts` | 无真实依赖仍可并行 |
| 停止整队 | `haltTeamWork()`、`POST /plugins/dsh-agent-teams/halt` | 停止仍不删除团队 |
| 现有验证入口 | `pnpm typecheck`、`pnpm build`、`pnpm verify` | 新检查必须挂进 `pnpm verify` |

### 1.2 当前缺口（必须修）

1. `TeamTask` 只有 `subject` + 可选 `description`，没有合同、范围、验收、验证。
2. 审查只是 `role` 字符串；调度器不知道这是 review。
3. `completed` 无条件放行。Reviewer 可以写“仍有重大分歧”却标 `completed`。
4. 审查失败后不会自动生成 `repair-N` / `review-N+1`。
5. 没有 `round`、`maxReviewRounds`、finding 生命周期。
6. 没有 `changed_paths`，无法审计越界修改。
7. `create_task` 会静默解除 `halted`，存在误恢复风险。
8. 现有测试覆盖调度，不覆盖质量门禁。本需求必须先写失败测试。

## 2. 可以做 / 不可以做

### 2.1 可以做

- 给任务增加结构化合同、`kind`、`round`、`verdict`、`findings`、`changedPaths`、`verify`。
- 让 `create_task` / `update_task` 按合同和 verdict 拒绝非法完成。
- 审查失败后自动创建 repair 任务和下一轮独立 review 任务。
- 给 profile 增加审查策略配置：最少轮数、最大轮数、必需 reviewer。
- 完成时记录 `changed_paths`、`acceptance_results`、`commands_run`。
- 用 git/工作区 diff 做完成时范围审计。
- 把 `create_task` 自动 unhalt 改成显式 `resume`。
- 增加 Captain coverage matrix / 阶段汇总。
- 增加强制 TDD 脚本，并让 `pnpm verify` 运行它。
- 更新 `docs/usage.md`、`README.md`、`README_ZH.md` 中与本功能直接相关的说明。
- 复用现有 DAG、attempt、mailbox、halt、scheduler。

### 2.2 不可以做

- 不要新建另一套 workflow 引擎。
- 不要做 Issue #72 的 Staging / Approve & Run / 规划期 GUI 审批。
- 不要把“几个 Agent 互相说 OK”做成终止条件。
- 不要让实现者批准自己的实现或修复。
- 不要让 review / test 任务默认拥有写代码权限语义。第一版至少要在合同和完成审计上禁止；不要假装已经拦截了全部 bash/fs。
- 不要让 repair 任务依赖 `failed` 的 review 任务。
- 不要用 `reassign_task` 重跑旧 review 来代替新建 `review-N+1`。`beginTaskAttempt()` 会清掉旧 output。
- 不要把 `send_message` 当成正式下一轮审查。邮件没有门禁。
- 不要复活 `failed` / `cancelled` 任务。终态只读；下一轮必须新建任务。
- 不要修改 `~/.dsh/profiles/web/cordis.patch.yml`，除非用户本窗口明确要求。
- 不要提交或推送 `docs/multi-role-profiles.md`、`docs/personal-kb-delivery/`。
- 不要 commit / push / 开 PR，除非用户明确要求。
- 不要启动替换 Web GUI 的新服务器。
- 不要做真实部署，也不要自动执行生产发布。
- 不要把 Prompt 里的“禁止改其他文件”宣传成硬安全边界。第一版只保证完成时审计和拒绝 `completed`。
- 不要在没有 host 统一写入拦截接口时，伪造“成员写工具越界立刻失败”。
- 不要一次做独立 git worktree 隔离。那是后续 PR，不在本需求范围。
- 不要为了本功能改官方 DSH checkout。
- 不要扩大到重构无关 UI、面板动画、图片资源。

## 3. 边界和职责

### 3.1 系统职责

系统必须机器强制：

- 没有合同的实现/修复任务不能创建。
- 没有验收证据的任务不能 `completed`。
- review / requirements 没有 `verdict=pass` 不能 `completed`。
- `verdict` 只属于 review 门槛：`work`、`implementation`、`verification`、`repair`、`integration` 完成时带 `verdict` 一律拒绝，报 `… tasks cannot record a verdict`，并指出该改用 `kind=review` + `reviewedTaskId`（判别的任务）或 `kind=verification`（复查改动本身）。已经写在磁盘上的历史 `verdict` 仍可读，也仍允许该任务完成——新规则只拒绝新写入，不回溯改写旧记录。
- 门禁状态是显式的：`create` 的返回值和 `agent_teams_status` 都给出门禁开关与计数（`gated_tasks` / `work_tasks`，以及历史遗留的 `verdicts_on_ungated_tasks`）。全部任务都是 `kind=work` 的团队，交付视图会写明「没有任何任务绑定证据、这次交付没有经过证据检查」，不允许被当成已验证。
- `create_task` 在主题命中审查/复核/验证但 `kind` 省略时给一次提示（建议改 `kind=review` + `reviewedTaskId`，或 `kind=verification`），只提示不拒绝。
- 改计划要留下痕迹：`create_task` 的 `supersedes` 只能指向已 `cancelled` 或 `failed` 的任务，指向不存在或仍在进行的任务一律拒绝（报 `… only a cancelled or failed task can be superseded — depend on it, or retry it, instead`）。被替换的 id 随任务持久化，`agent_teams_status` 的任务行显示 `replaces …`，所以「取消后重开」不再是无法解释的空白。
- 收尾要显式：当团队所有任务都已终态，`agent_teams_status` 返回 `closing` 并在渲染里打印 `Closing:` 一行——可交付时提示汇报后 `agent_teams_delete` 归档，被阻断时点明阻断原因并要求「只在用户明确要求时恢复团队」。
- 派活前核对权限：`create_task` 指定的成员若生效策略的可执行工具集与任务契约冲突（要写文件或要跑 `verify`，但策略只放行 `read`/`glob`/`grep` 之类），返回 `policy_check` 说明冲突与两条出路（换策略或改派），只提示不拒绝。策略是工具可见性，不是 OS 级只读；跑命令本身就能写文件，所以插件不提供「只读但能跑命令」的假档位。
- `needs_revision` / `reject` 不能解锁下游。
- 越界 `changed_paths` 不能 `completed`。
- 验证命令失败只能 `failed`。
- 审查失败自动开 repair + 下一轮 review，直到通过或达到上限。
- 达到 `maxReviewRounds` 后停止自动循环，升级给 Captain / 用户。
- halted 团队默认不能被普通 `create_task` 恢复。

系统不保证：

- 成员在执行中完全无法用 bash 改范围外文件。
- 模型一定写出高质量代码。
- 用户已经在 GUI 里预审过 DAG。

### 3.2 Captain 职责

- 根据用户目标画最小任务图。
- 先建需求/验收任务，再创建实现任务。
- 输出 coverage matrix：用户每个约束至少映射到一个任务。
- 不自己批准实现，除非用户明确要求 Captain 接管。
- 超轮次或出现契约不清时，向用户升级，而不是无限互审。
- 用户只要汇报、不要继续执行时，不得 `create_task`，必须用 status / 已有结果回答。

### 3.3 成员职责

| 角色 | 可以做 | 不可以做 |
|---|---|---|
| requirements-analyst | 产出目标、范围、验收、open questions | 写实现代码；自己宣布需求已收敛 |
| requirements-challenger | 找遗漏、歧义、冲突 | 直接改需求合同为最终版；写实现 |
| implementer | 只改 `inScope` 内文件；跑 `verify` | 改 `outOfScope`；批准自己的实现 |
| test-engineer | 补测试、跑验证、报告失败 | 用测试失败当通过；扩大产品范围 |
| correctness-reviewer | 只读审查逻辑正确性 | 直接改代码；审查自己刚写的实现 |
| security-reviewer | 只读审查权限/注入/泄露 | 直接改代码 |
| scope-reviewer | 对照合同和 `changed_paths` 查越界 | 放过未入账改动 |
| integrator | 最终验证、汇总证据 | 在审查未通过时宣布交付 |
| fixer / repair | 只修指定 findings | 顺手做 `outOfScope`；自己把 review 标 pass |

### 3.4 用户职责

- 提供目标和约束。
- 确认有歧义的 open questions。
- 明确要求停止或恢复团队。
- 真实部署必须由用户确认。

## 4. 产品流程

```text
用户目标
  ↓
requirements-round-1
  ↓
requirements-challenge
  ↓
requirements 收敛？
  ├─ open questions 未关 → 不能创建实现任务
  └─ verdict=pass
       ↓
coverage matrix 完整
       ↓
implementation
       ↓
verification
       ↓
correctness / security / scope 并行 review
       ↓
全部 pass？
  ├─ 否 → repair-round-N（不依赖 failed review）
  │         ↓
  │       verification
  │         ↓
  │       review-round-N+1（必须针对最新 attempt）
  │         ↓
  │       超过 maxReviewRounds？
  │         ├─ 是 → 升级 Captain / 用户，停止自动循环
  │         └─ 否 → 继续
  └─ 是
       ↓
integration / 最终验证
       ↓
范围审计 + coverage matrix
       ↓
交付
```

需求讨论轮数由 profile 配置，不写死“所有任务必须 3 轮”。小任务可以 1 轮通过；高风险任务可以要求最少 2 轮。

## 5. 数据模型

在现有 `TeamTask` / `TeamState` / `TeamProfileSnapshot` 上扩展。不要另起状态文件，除非现有 `team.json` 放不下 ledger；第一版 ledger 可以先作为任务 output + status 投影。

### 5.1 枚举

```ts
type TaskKind =
  | 'requirements'
  | 'implementation'
  | 'verification'
  | 'review'
  | 'repair'
  | 'integration'
  | 'work' // 兼容旧任务；没有质量门禁的普通工作

type ReviewVerdict =
  | 'pass'
  | 'needs_revision'
  | 'reject'

type FindingSeverity =
  | 'low'
  | 'medium'
  | 'high'
  | 'blocker'
```

### 5.2 任务新增字段

```ts
interface ReviewFinding {
  id: string                 // 稳定 id，例如 SEC-001
  severity: FindingSeverity
  file?: string
  line?: number
  problem: string
  requiredFix: string
  resolved?: boolean
}

interface AcceptanceResult {
  criterion: string
  status: 'passed' | 'failed'
  evidence?: string
}

interface CommandResult {
  command: string
  status: 'passed' | 'failed'
  exitCode?: number
  evidence?: string
}

interface TeamTask {
  // 现有字段保持不变
  kind?: TaskKind
  round?: number
  verdict?: ReviewVerdict
  findings?: ReviewFinding[]
  objective?: string
  inScope?: string[]
  outOfScope?: string[]
  acceptance?: string[]
  verify?: string[]
  deliverables?: string[]
  nonGoals?: string[]
  changedPaths?: string[]
  acceptanceResults?: AcceptanceResult[]
  commandsRun?: CommandResult[]
  reviewedTaskId?: string
  reviewedAttempt?: number
  sourceTaskId?: string        // repair 对应的实现/上一轮产物
  sourceFindingIds?: string[]
  coverageOf?: string[]        // 覆盖的用户约束/目标条目

  // —— 2026-12《quality-gate-hardening》四处修复新增的可选字段 ——
  reviewedArtifacts?: ArtifactDigest[]         // review / requirements 实际读过的字节，全量保留
  reviewedSemanticArtifacts?: ArtifactDigest[] // 其中驱动漂移判定的语义子集；缺省 = 整包严格
  reviewedGaps?: ArtifactScopeGap[]
  reviewedScope?: string[]
  reviewedDuringDrift?: string
  scopeBasis?: 'changedPaths' | 'sourceInScope' // 自动 repair 的 inScope 来源（不再有 findings 回退）
  verifyWrites?: string[]      // verify 链预期写入的路径，创建时必须整体落在 inScope 内
  rerunCwd?: string            // 任务级重跑目录（工作区相对）；缺省继承团队，再缺省为根 ''
  contractWarnings?: string[]  // 创建 / amend 时的一致性告警（不阻断）
  strictBinding?: boolean      // review 专用：整包严格绑定，不启用语义子集
  rerun?: {                    // 插件重跑 verification 的结果（rerun_checks 开启时）
    at: number
    results: CommandResult[]
    cwd: string                // 实际执行目录（工作区相对，'' = 根）
    base: 'workspace' | 'worktree' // cwd 相对于团队主工作区，还是成员副本
  }
}

interface ArtifactDigest {
  path: string
  present: boolean
  size?: number
  mtimeMs?: number
  sha256?: string
  unreadable?: boolean
  reason?: string
}

interface ArtifactScopeGap {
  pattern: string
  reason: string
}
```

旧任务没有这些字段时：

- `kind` 缺省视为 `'work'`。
- `'work'` 保持旧行为，避免破坏已有团队和测试。
- 新创建的 `requirements` / `implementation` / `verification` / `review` / `repair` / `integration` 必须走新门禁。

### 5.3 团队 / profile 新增字段

```ts
interface ReviewPolicy {
  requirementsMinRounds?: number // 默认 1
  requirementsMaxRounds?: number // 默认 4
  codeMaxRounds?: number         // 默认 3
  autoExtendRounds?: number      // 默认 3；软上限，超过 codeMaxRounds 后允许再开几轮，0 = 旧行为（到顶即停）
  maxRepairAttempts?: number     // 默认 2
  requiredReviewers?: string[]   // 例如 ['correctness', 'security', 'scope']
}

interface TeamState {
  // 现有字段
  reviewPolicy?: ReviewPolicy
  rerunChecks?: boolean  // 已有：verification 交活时插件自己重跑命令
  rerunCwd?: string      // 新增：团队级重跑目录，工作区相对，'' 表示根；任务级 rerunCwd 覆盖它
}

interface TeamProfileConfig {
  // 现有字段
  reviewPolicy?: ReviewPolicy
}
```

配置校验：

- 所有轮数必须是正整数；`autoExtendRounds` 是唯一的例外（允许 `0`，表示关掉软上限、回到「到顶即停」）。
- `min <= max`。
- `requiredReviewers` 只能是已知角色别名或成员名。
- 未知字段继续按现有 profile allowlist 拒绝。

### 5.3.1 软上限：为什么轮数上限不再直接停机

`codeMaxRounds` / `requirementsMaxRounds` 原本是硬墙：第 `max + 1` 轮直接 `escalated`。实测代价是团队**静默停摆** —— `escalated` 会关掉调度器（`scheduler-selection.ts:36`、`scheduler.ts:793`），成员全部 idle、没有任何任务可认领，界面上就是「进行中 0 / 等待依赖 N」，人只能干等着发现出了事。

现在的语义分两层：

1. **软上限**：`nextRound > maxRounds` 时继续开轮，但在生成的合同里写明「本轮超出配置上限」并要求「关不掉的发现直接说明，不要复述」；
2. **硬上限**：`nextRound > maxRounds + autoExtendRounds` 才 `escalated`，reason 同时报两个数字。

默认 `autoExtendRounds = 3`（3 轮上限 → 实际可跑到第 6 轮），`0` 恢复旧行为。想彻底不设限，把 `codeMaxRounds` 配大即可，`autoExtendRounds` 只是让默认值不再那么早停。

回归测试：`scripts/quality-gates-auto-extend.test.mjs`（4 例：软上限仍开 repair、硬上限才 escalate、`0` 恢复硬墙、默认值）。

### 5.4 持久化校验

`isTeamTask()` / `isTeamState()` 必须接受并校验新可选字段：

- 枚举值非法则拒绝整份 `team.json`。
- 空字符串 `objective` / 空 `inScope` 项非法。
- `round` 若存在必须是 `>= 1` 的安全整数。
- `findings[].id` 非空且同一任务内不重复。

旧文件缺字段必须仍能 cold-resume。

新增可选字段时，`hasValidQualityTaskFields`（`src/qg-guards.ts:200`）与 `isTeamState`（`src/state.ts:1496`）要同时加校验；只加一处的话，带新字段的状态文件要么被读端拒绝，要么在写盘后每次加载都报错。2026-12 的四处修复新增的字段（`reviewedSemanticArtifacts`、`verifyWrites`、`rerunCwd`、`scopeBasis`、`contractWarnings`、`strictBinding`、`rerun.cwd/base`、`team.rerunCwd`）都遵循这一条。

建团队目录时 `createTeamDir` 先跑同一套持久化校验：读端会拒绝的记录（例如两个任务共用一个 id）在写盘前就报错，不会先落一份 `team.json` 再让后续每次读取都抛异常。`writeTeam` 保持只做原子写入，校验责任留在调用方和工具参数解析层。

## 6. 机器规则

这些规则必须由工具/状态机执行，不能只写进 persona。

### 6.1 创建任务

`agent_teams_create_task` 增加可选参数：

```ts
{
  subject: string
  description?: string
  dependencies?: string[]
  assignee?: string
  kind?: TaskKind
  round?: number
  objective?: string
  inScope?: string[]
  outOfScope?: string[]
  acceptance?: string[]
  verify?: string[]
  deliverables?: string[]
  nonGoals?: string[]
  reviewedTaskId?: string
  sourceTaskId?: string
  sourceFindingIds?: string[]
  coverageOf?: string[]
  resume?: boolean
  resumeReason?: string
  verifyWrites?: string[]   // 2026-12：verify 链预期写入的路径
  rerunCwd?: string         // 2026-12：任务级重跑目录
  strictBinding?: boolean   // 2026-12：review 整包严格绑定
}
```

创建规则：

1. `kind` 缺省为 `'work'`，兼容旧调用。
2. `kind` 为 `implementation` / `repair` / `verification` / `review` / `requirements` / `integration` 时：
   - 必须有非空 `objective`。
   - 必须有非空 `acceptance`（至少 1 条）。
3. `implementation` / `repair` 还必须有非空 `inScope` 和非空 `verify`。
4. `review` 必须有 `reviewedTaskId`，且目标任务存在。
5. `repair` 必须有 `sourceTaskId` 和至少 1 个 `sourceFindingIds`。
   - `sourceTaskId` 必须指向 `implementation` 或另一条 `repair`。指向 `review` / `verification` / `requirements` / `work` 一律拒绝，报 `task <id> has invalid source <id> (a repair must fix an implementation or a repair, not a <kind> task)`：这种链没有任何 review 能审，而它一旦进入终态就撤不回来。
6. `repair` 的 `dependencies` 不得包含 `failed` / `cancelled` 任务；它必须用 `sourceTaskId` 指向要修的成功产物，而不是指向 failed 的那一轮。`failed` 任务本身不解锁任何下游。
   - 被审对象（`reviewedTaskId`）及其 `sourceTaskId` 上溯出来的评审链里，可以出现尚未 `completed` 的写入任务祖先，前提是该祖先已经被一条 `completed` 的 `repair` 按 `sourceTaskId` 覆盖（那轮修复就是被审的新版本）。
   - 这不等于可以依赖 failed：`review` 的 `dependencies` 里仍然不得直接写 `failed` / `cancelled` 任务（报 `review must not depend on failed task`）。正确做法是依赖那条 `completed` 的 `repair`，祖先通过它的 `sourceTaskId` 自动进入评审链。
   - 祖先仍处于活动状态（`pending` / `claimed` / `in_progress`，即还没终结或还有未关闭的 attempt）时，review 依旧拒绝：报 `task <id> is <status> and no completed repair of it exists in this review chain`，并给出“完成修复或改为复审取代它的 repair”的下一步。
   - 作者完整性不因此放宽：未知作者的历史记录照旧阻塞评审。
   - 这条“不得依赖 failed / cancelled”不只在创建时检查：`claim_task`、`reassign_task`、调度和交付 blocker 都会重查一遍，报同一句 `<kind> must not depend on <status> task "<id>"`。历史记录或迁移写入的坏边因此也不会被当成合法。
   - 唯一的例外与上面一致：那条 `failed` 写入任务如果已经被本 review 自身链上一条 `completed` 的 `repair` 按 `sourceTaskId` 覆盖，因果边已经移到 `sourceTaskId`，这条死依赖按历史处理，不再阻塞。只被无关分支的 repair 覆盖不算。
7. 同一团队内，两个同时 `pending|claimed|in_progress` 的 `implementation|repair` 任务，若 `inScope` 路径集合相交，拒绝创建或要求加依赖。第一版：相交则拒绝并行创建，错误信息必须指出冲突路径和另一个 task id。
8. 团队 `halted=true` 时：
   - 默认拒绝 `create_task`。
   - 只有 `resume=true` 且 `resumeReason` 非空时才清除 `halted/haltedAt` 并创建任务。
   - 不得因为普通创建而静默恢复。
9. 需求未收敛时，Captain 协议和工具层都要挡实现：
   - 若团队已有 `kind=requirements` 任务，且没有一条 `completed + verdict=pass`，拒绝创建 `implementation`。
   - 若完全没有 requirements 任务，允许创建；这是兼容无质量配置的旧用法。质量 profile 必须先建 requirements。
10. 合同内部一致性（`validateContractCoherence`，`src/qg-contract.ts:272`）在创建时对**所有** kind 执行一次，硬冲突拒绝创建，软问题写进 `contractWarnings` 并随 `create_task` 的 `contract_warnings` 返回：
    - C1（硬）：`inScope` 与 `outOfScope` 有重叠，报 `inScope "<命中项>" overlaps outOfScope "<被禁止项>": the same paths cannot be both required and forbidden; remove one entry or split the task`；两侧写法完全相同则报 `"<path>" is listed in both inScope and outOfScope; ...`。
    - C2（硬）：`verifyWrites` 声明了路径但没有非空 `inScope`；条目不是工作区相对路径；条目落在 `outOfScope`（报 `... is inside outOfScope "<pattern>"; a verify chain cannot be asked to write what the contract forbids`）或不在 `inScope`（报 `... is outside inScope; the chain would write an undeclared path`）。
    - C3（硬）：`deliverables` 同样不得落在 `outOfScope` 或 `inScope` 之外——产物不可能在合同之外生成。
    - C4（硬，写入类 kind）：`acceptance` 文本里点名的路径落在 `outOfScope`，报 `acceptance names "<path>", which is inside outOfScope "<pattern>"; the acceptance criterion and the write scope cannot both hold`。写入类 kind 是 `work` / `implementation` / `repair` / `integration`（`CONTRACT_WRITE_KINDS`）；`requirements` / `review` / `verification` 不写文件，同样的文本降级为 warning。
    - C5 / C6（软）：`verify` 命令或 `objective` / `description` 文本里点名的路径落在 `outOfScope`，只告警——命令可能只是读它，或不把路径当参数。
    - C7（软）：`work` 的 `inScope` 与另一条 OPEN 写入任务的 `inScope` 相交，告警 `work inScope overlaps the open write task <id> at <paths>; serialize these tasks or let one write task own the paths`。真正的硬拒绝仍只针对 `implementation|repair`（规则 7）。
    - C8（软）：`work` 声明了合同字段却没有 `objective`。
    - 文本路径提取（`contractPathTokens`）只认带空格 / 引号 / 括号 / `=` / `:` 前缀，且要么有多段路径、要么带已知扩展名的 token；含 `*`、`-` 开头、`..` 开头、`://` 的串一律跳过。URL 里的 `docs/x.md`、`isolation:"worktree"`、`--out=dist/x.js` 不会误判。
11. `rerun_cwd`（团队级，snake_case 参数）用 `normalizeRerunDir` 校验：必须是工作区相对目录，绝对路径、`~`、盘符、`..` 逃逸、默认硬排除目录（`.git` / `.dsh` / `.agent-teams` / `.env*` / `secrets` / `id_rsa*`）都拒绝，报 `rerun_cwd is invalid: <原因>`；空串等同于根。校验发生在建队提交之后、返回结果之前，非法值不会留下半建的团队。
12. 任务级 `rerunCwd` 同样在创建时用 `normalizeRerunDir` 校验，失败即拒绝创建。

### 6.2 更新 / 完成任务

`agent_teams_update_task` 增加可选结构化参数，或允许 `output` 旁路解析一份 JSON。优先显式参数，不要只靠自由文本：

```ts
{
  verdict?: ReviewVerdict
  findings?: ReviewFinding[]
  changedPaths?: string[]
  acceptanceResults?: AcceptanceResult[]
  commandsRun?: CommandResult[]
}
```

完成规则：

1. 现有状态机不变：`claimed` 不能直接 `completed`。
2. `kind=requirements|review`：
   - `completed` 仅当 `verdict=pass`。
   - `verdict=needs_revision|reject` 必须 `failed`，且 `findings` 至少 1 条。
   - 缺少 `verdict` 时拒绝 `completed` 和“口头通过”。
   - `pass` 时不得残留未解决的 `blocker|high` finding。
3. `kind=implementation|repair|verification|integration`：
   - `completed` 必须带齐 `acceptanceResults`，且每条 acceptance 都有对应 `passed`。
   - 必须带 `commandsRun`，覆盖任务 `verify` 中的每一条，且全部 `passed`。
   - `implementation|repair` 必须带 `changedPaths`。
   - `commandsRun[].exitCode` 若出现，必须是安全整数。`1.5`、`1e21` 这类值在写入前就被拒绝，报 `commandsRun[i].exitCode must be a safe integer`；拒绝时 `team.json` 与任务 attempt 都不变。历史记录里已经存在的非法值不会被迁移或自动修复，读回时照旧给出可诊断的错误。
   - 任一 `changedPaths` 落在 `outOfScope`，或不能证明属于 `inScope`，只能 `failed`。
   - 验证失败只能 `failed`。
4. `output` 仍然保存，供人和下游阅读；但结构化字段才是门禁真相。
5. 成员仍必须提交当前 `attempt_id`。
6. 实现者不能把自己的实现任务标成 review pass。review 任务必须由 review 角色 / 被指派的 reviewer 完成。
7. `rerun_checks` 开启时的零信任重跑（`src/tool-update-task.ts`，`src/rerun.ts`）：
   - 只在 `kind=verification` 且本次提交 `completed` 时触发。缺 `commandsRun` 直接拒绝：`rerun_checks is enabled: verification task <id> must report commandsRun before it can complete`。
   - 命令在解析出的目录里顺序执行，每条 120 秒超时；期望结果用 claim 的 `exitCode`（安全整数）严格比较，没给就按 `passed→0 / failed→非 0`。对不上就拒绝完成，报 `verification rerun rejected task <id>: the plugin re-ran the commands in the workspace and the actual results do not match the claim (...)`。
   - 结果写进 `task.rerun = { at, results, cwd, base }`，`cwd` 是工作区相对目录（`''` 为根），`base` 说明它是相对于团队主工作区还是成员副本。
   - 目录解析顺序：任务 `rerunCwd` → 团队 `rerun_cwd` → `''`（根）。成员在隔离副本里工作时基址取副本（`base: 'worktree'`，目录 `worktreePath(stateRoot, teamId, 成员名)`），否则取团队主工作区（`base: 'workspace'`）。解析要求目录存在、是目录、`realpath` 后仍在基址内；任何一条不满足都抛 `rerun cwd rejected for task <id>: <原因>`，任务保持未完成——失败关闭，不猜一个目录去跑。
   - `agent_teams_land` 在主工作区按 `base: 'workspace'` 重新解析同一目录再重跑一遍；失败则回滚合并，报 `land rolled back for <成员>: verification <id> failed in the main workspace (...)`。两阶段各用各的基址：副本里跑过不代表主树里能过。
   - 已知边界：`status` 只渲染 `rerun` 的命令与退出码，不渲染 `cwd` / `base`；这两项只存在 `team.json` 里，需要排查时直接读状态文件。

review 涉及两套**不同**的任务集合，不要混用：

- **作者排除集**（独立性）：沿 `dependencies` 以及 `reviewedTaskId` / `sourceTaskId` 走完整因果 DAG 得到的全部 `implementation|repair`。reviewer 只要写过其中任何一个就不能接这个 review，`captain` 也一样。
- **覆盖集**（能否交付）：只取显式 `reviewedTaskId ?? sourceTaskId` 指向的那条链，外加从它派生的 `repair`。仅为排序而加的依赖（比如 review 排在别的分支之后）**不进**覆盖集：等在前面不等于审过。

所以“依赖里有 C”不会让一条审 A 的 review 顺带覆盖 C。当前版本没有“一次审多个目标”的字段，一条 review 只覆盖它显式指向的那条链；多条分支各自需要一条 review（见 6.7 的 blocker 规则）。

一条 verdict 要绑定的字节按**被审的每个写入任务分别累加**：记了 `changedPaths` 的，就绑那些路径；一条都没记的（比如失败的那一轮），就绑它自己合同里声明的 `inScope` / `deliverables`。后者要保留目录形态（`src/aa/` 仍是目录 pattern），这样才能按目录展开去绑定目录下的文件。仅用于排序的依赖既不进覆盖集，也不贡献任何字节，所以那条分支事后正常改动不会把这条 verdict 变成“审了一个不存在的版本”。

路径匹配规则（第一版，必须写成纯函数并单测）：

```text
inScope / outOfScope 使用工作区相对 POSIX 路径。
支持精确文件和目录前缀：
  src/foo.ts     只匹配该文件
  src/foo/       匹配该目录及其子路径
禁止匹配到仓库外、绝对路径、.. 逃逸。
outOfScope 优先于 inScope。
未声明路径对 implementation/repair 视为越界。
```

默认硬排除，即使没写进 `outOfScope`：

```text
~/.dsh/
.git/
**/.env
**/.env.*
**/secrets/**
**/id_rsa*
其他 git 仓库根
```

完成门禁按下面的顺序给出不同的拒绝文案，不再把所有越界路径都压成一句 `is out_of_scope`（#177）：

- 默认硬排除（`.git/`、`.dsh/`、`.agent-teams/`、`.env*`、`secrets/`、`id_rsa*`）：报 `<kind> cannot complete: <path> is default-excluded (<规则>)`，并说明没有 scope 能认领它、改法是从 `changedPaths` 里删掉。这类路径不会因为收窄某个 scope 列表而变得可写，按 `out_of_scope` 报会把人引向错误修法。
- 同一路径既命中 `inScope` 又命中 `outOfScope`：报点名两个 pattern 的 `listed in both inScope ("…") and outOfScope ("…")` 矛盾文案。注意新建或 amend 合同时 6.1 的校验会直接拒绝这种重叠，因此完成门禁遇到它只可能是历史或异常 state。
- 仅命中 `outOfScope`：报 `is out_of_scope: it matches outOfScope pattern "…"`，点名拒绝它的 pattern。
- 两者都不命中：报 `undeclared: it matches no inScope pattern`，指出去 `inScope` 补文件或目录。

清单里的「其他 git 仓库根」当前未实现：`defaultExclusionReason` 只检查路径首段是不是 `.git`，工作区里嵌套的 git 仓库仍会被当成普通目录。要支持这一条，需要先定义「仓库根」的判定方式（例如遍历祖先目录找 `.git`），属于清单的扩展而不是现有规则的收窄。

第一版完成审计以调用方提交的 `changedPaths` 为输入；生命周期测试可再加一个纯函数 `collectChangedPaths(gitStatusText)` 解析 `git status --short` / `git diff --name-only`。不要在单元测试里依赖真实 git 仓库，除非放在临时目录。

### 6.3 自动修复 / 复审

当 `kind=review|requirements` 以 `failed` 且 `verdict=needs_revision` 结束：

系统自动创建：

```text
repair-round-(N+1)
  kind=repair
  assignee=原实现者或 source task 的 assignee
  sourceTaskId=被审任务
  sourceFindingIds=未解决 findings
  dependencies=[sourceTaskId]   // 成功产物，不是 failed review
  round=N+1
  inScope=按 scopeBasis 反推（见 6.3.1）
  verify=继承 source.verify
  acceptance=每个 finding 的 requiredFix

review-round-(N+1)
  kind=review
  assignee=原 reviewer，不得改成实现者
  reviewedTaskId=新 repair 任务
  reviewedAttempt=repair 完成后的 attempt
  dependencies=[repair-round-(N+1)]
  round=N+1
```

若原任务是 `requirements`，自动创建的是下一轮 requirements / challenge，而不是代码 repair。命名保持 `requirements-round-N`。

### 6.3.1 自动 repair 的写范围按 `scopeBasis` 反推

`planQualityFollowUp`（`src/qg-follow-up.ts`）调 `repairScopeFromRevision`（`src/qg-findings.ts`），按固定优先级取范围，来源写进 repair 的 `scopeBasis`（取值只有 `changedPaths` 与 `sourceInScope`）：

1. `changedPaths`：被修复实现（`sourceTaskId`）的 `source.changedPaths` 归一化后非空时用它，丢掉默认硬排除项与重复项。`source.inScope` 里的目录型 pattern 只有在确实覆盖到某个 changed path 时才追加（排在具体文件之后）：修复因此可以在实现已获准的目录内新增文件，又不会因为一个过宽的 `src/` 声明拿到整棵树。
2. `sourceInScope`：source 没有任何可用的 changedPaths——例如失败轮——只能继承 `source.inScope`，并保留目录形态的尾 `/`。

finding 的 `file` 不参与范围推导：`requiredFix` / acceptance 正文、点名的目标文件都不会把 repair 的写范围撑大。被引用的 finding 若指向范围外的路径，记进 `excludedFindingIds` 与 `nonGoals` 并不参与修复；全部被引用 finding 都越界时不生成 repair，直接升级。`acceptance` 仍逐条取 `stripLineAnchors(requiredFix)`，那是验收文字，不是范围。

生成的 repair 把 `contractPaths` 记为这份范围并生成 `contractSnapshot`，交付时能看出 auto-generated 的 acceptance/inScope 描述的是哪一版工作区。

两种场景不生成 repair：

- findings 的 `file` 全部指向默认硬排除路径（`.agent-teams/`、`.dsh/`、`.env*`、`secrets/`、`id_rsa*` 等）：这些路径修不了也不该进任务范围，直接升级（`escalated: true`、`status: 'escalated'`，reason 写明 default-excluded，并记 `excludedFindings`）。混合情况下只剔除被排除的 finding，其余照常生成。
- 达到 `maxRepairAttempts` 上限：沿用原有升级逻辑。

自动创建前检查：

- `round + 1 <= maxRounds`。
- 同一 `sourceTaskId + finding set + reviewer` 未超过 `maxRepairAttempts`。
- 超限后：
  - 不再自动建任务。
  - 给 Captain 发一条 mailbox / steer 消息。
  - status 中出现 `escalated: true` 或等价字段。
  - 团队不自动 halt，除非用户停止。

`verdict=reject`：

- 不自动修复。
- 升级 Captain / 用户。
- 下游保持锁定。

### 6.4 调度

保持现有 scheduler：

- 只派 `pending` 且依赖全部 `completed` 的任务。
  - 例外：依赖里那条 `failed` 写入任务若已被本任务链上一条 `completed` 的 `repair` 按 `sourceTaskId` 覆盖，这条依赖按历史处理，不再挡调度。否则一条在祖先还正常时合法排进来的 review 会永远派不出去。
- mailbox 仍优先于新任务。
- halted 仍不派工。
- 自动创建的 repair / review 只是普通任务，不要为它们发明新调度器。

assignment prompt / persona 必须补上：

- 当前 `kind` / `round` / `objective` / `inScope` / `acceptance` / `verify`。
- review 只能 `pass` / `needs_revision` / `reject`。
- 完成必须走结构化字段。
- 只改本任务范围。
- 不要把邮件当成正式下一轮审查。

这些 prompt 是辅助，不是门禁本身。

成员没有可跑任务时，scheduler 不再静默返回：它把“哪个任务卡住了、卡在什么上”写进日志。没有这句日志时，一个已经跑起来的团队可能既没有活干也看不出原因——`edit_plan` 已拒绝，`remove_task` 只对暂存计划有效，`reassign_task` 又会被同一条未完成依赖挡住。

### 6.5 恢复语义

新增工具：

```text
agent_teams_resume
```

参数：

```ts
{
  reason: string   // required, 非空
}
```

行为：

- 仅 Captain 可调用。
- 团队未 halt 时返回 `already_running`，不报致命错误。
- 团队已 halt 时清除 `halted/haltedAt`，然后 `kickTeam`。
- 不自动重建被取消的旧任务。
- 恢复后只调度仍然 `pending` 的任务；halt 时已被标 `cancelled` 的任务保持 cancelled。

`create_task` 不再隐式 unhalt。若 Captain 需要“恢复并创建下一阶段任务”，应先 `resume` 再 `create_task`，或使用 `create_task({ resume: true, resumeReason })` 作为同一锁内的便捷入口。两种入口语义必须一致，并有测试。

### 6.6 Coverage matrix

Captain 或系统在 status 中投影：

```ts
{
  goal_item: string
  task_ids: string[]
  status: 'missing' | 'in_progress' | 'passed' | 'blocked'
  evidence?: string
}
```

规则：

- 质量模式下，用户目标拆出的每条约束都应出现。
- 存在 `missing` 时，status / finalize 不得声称项目完成。
- 第一版允许 Captain 通过任务 `coverageOf` 声明覆盖关系；系统检查“是否有任务声明覆盖”，不解析自然语言目标。
- 必须提供一个纯函数：输入目标条目 + 任务列表，输出 matrix。

### 6.7 最终交付

不要新增独立“发布”工具。交付条件是 Captain 向用户汇报前必须能从 status 看出：

- 所有必需 `requirements` / `implementation` / `verification` / `review` / `integration` 都是 `completed`。
- 所有 review `verdict=pass`。
- 没有未处理 `failed` 且没有对应 repair。
- 没有 `missing` coverage。
- 没有未入账越界路径。

可提供纯函数 `canDeclareDelivery(team): { ok: boolean; blockers: string[] }`。Captain 协议要求：`ok=false` 时不得向用户宣布完成。

每个未通过的 `implementation|repair` 会产生一条 blocker，基本格式是 `<task id>: no passing independent review covers its current attempt and all paths; re-review the current revision`。若已经有 review 但不满足条件，会在中间补一段括号说明，写清是哪条路径没被绑定、attempt 对不上、评审期间工作区变动，还是字节已经漂移；同一句原因只出现一次。完全还没有 review 时没有括号。

目录形态的 scope 没被绑定时，说明写的是 `the directory scope <pattern>, which this verdict never bound`。`audit` 只展开这条 verdict 自己声明过的 scope，所以“没展开到”只说明它从没看过这里，不能写成“目录下枚举不出文件”——目录里确实有文件时那句话是错的。

一条永远跑不起来的 pending review 同样出现在 blocker 里，而且用的是和 `claim_task` 失败时同一句：`<task id>: review must not depend on failed task "<ancestor>"`，或者当问题出在被审的那条 repair 还没完成时，`<task id>: task <repair id> is in_progress and no completed repair of it exists in this review chain; complete the repair (or re-review the repair that supersedes it) before reviewing`。在这之前这句话只有真正去 claim 时才看得到，status 上只剩“祖先未完成”，团队因此没有可执行的下一步。Captain 可以直接 `update_task status=cancelled` 撤掉这种不可执行的 review，不必先做一次注定失败的 `reassign_task`；还能正常跑的 review 不在此列，仍然要先 `reassign_task`。

这里的「不可执行」是严格限定的：目标链已经断掉、坏的依赖边无法恢复、被审写入任务已经 `failed` / `cancelled` 且链上没有 completed repair 接上它，或者历史作者记录已无法补全。祖先还在 `pending` / `claimed` / `in_progress` 只说明 review 还在等，它随时可能变成可跑的；独立评审人暂时缺席或当前 owner 不合格也只说明该重派。这些都不计入 Captain 的直接取消豁免。

历史证据还有一条单独的 blocker：`<task id>: historical evidence is invalid (<原因>) and <verification id> replaced it, but no independent review of <verification id> is recorded; re-review the verified revision before delivery`。

历史证据的兼容边界：已经 `completed` 的旧记录不重写、不迁移，但在被用于新的交付判定时同样要满足当前规则。若历史 `commandsRun` 自相矛盾（例如 `passed` 配非零 `exitCode`），Captain 需要新建一条 verification 补上当前证据，并**再跑一条新的 review**：这条 review 的 `createdAt` 不早于该 verification 的 `updatedAt`，且依赖闭包含这个 verification id。只有 verification 没有新 review 时仍然阻塞，报 `... but no independent review of <id> is recorded; re-review the verified revision before delivery`。

### 6.8 review 语义绑定：按行为绑定字节，不按整包

2026-12 之前，一条 review 的 verdict 绑的是它读过的全部字节，之后任何纯文档或版本改动都会让它漂移，把一份仍然成立的代码审查推翻。现在的规则：

**记录两层，都不缩水。**

- `reviewedArtifacts`：review / requirements 完成时实际读过的全部字节（`ArtifactDigest[]`），保持全量——审计和“审过哪些路径”的回答都靠它。
- `reviewedSemanticArtifacts`：其中真正驱动漂移判定的语义子集。只有满足降级资格时才写入。

**路径分类器**（`src/qg-paths.ts`，纯函数）：`isDocumentationPath`（`.md/.mdx/.txt/.rst` 等扩展名、`README*/CHANGELOG*/LICENSE*/HANDOFF*/ENHANCED*` 等文件名、`docs/ release-notes/ notes/` 等目录段，`:149`）、`isVersionMetadataPath`（`package.json`、`pnpm-lock.yaml/yarn.lock/package-lock.json`、`*-stamp.json`，`:161`）、`isGeneratedPath`（`dist/ build/ out/ coverage/ node_modules/`，`:169`），其余是语义路径（`:181`）。

`lib/` 刻意不算生成物：本插件自己的 `lib/` 是 build 产物，但通用门禁不能假定所有仓库的 `lib/` 都是产物，且“编译产物与源码匹配”本身就是要审的行为。本仓库只有 `lib/git-artifact-stamp.json` 这类戳记走版本元数据，`lib/*.js` 仍按语义代码对待。

**降级资格**（`bindClosingVerdict`，`src/tools-guards.ts:54`）：同时满足才写语义子集——任务没有 `strictBinding: true`；记录下来的每个字节都 present、可读、有 sha256（拿不到完整快照就不降级）；至少一个语义路径、至少一个非语义路径；非语义项全部属于文档 / 版本元数据 / 生成物。否则整包严格。

**漂移判定**（`verdictDriftDetails` / `splitArtifactDrift`，`src/qg-verdict.ts` 与 `src/qg-drift.ts:38`）：存在性检查永远用全量 `reviewedArtifacts`——记录后缺失、当前不可读、记录时不可读、新增与删除一律阻断（文档改动可以降级，文件消失不行）。内容变化（sha256）才看语义子集：`boundPaths` 返回了语义集合时，只把集合内路径的内容变化算阻断，集合外的内容变化进 advisory；`boundPaths` 为 `undefined`（没有语义子集、或 `strictBinding: true`）时整包严格比较。

**全局过滤而非按组过滤**：`boundPaths` 是**整条 verdict 一个集合**，不是「每个写入任务一组」。所以“分组全文档则整包严格”不是逐组判断出来的，而是由写记录时的降级资格（`bindClosingVerdict` 只在同时存在语义与非语义路径时写子集）保证的；混合 lineage 下，若整组都被降级，则整条 verdict 的非语义内容变化都是 advisory，读起来要比单组审查更宽——这是已知的取舍，重在“删除永远阻断”这一硬线。

**覆盖检查仍然全量**：`reviewCoverageIssue` / `canDeclareDelivery` 判断“这条 verdict 是否覆盖某个写入任务的 changedPaths”时用 `reviewedArtifacts`，不会因为语义子集漏掉路径。语义子集只作用于“内容字节是否还匹配”这一项。

**逃生口**：`create_task` 的 `strictBinding: true`（仅 review 有意义）让该条 verdict 整包严格，给“文档本身就是交付物”的审查用。

已知边界：`status` 现在渲染 `binding: semantic N/M`、`contract warnings:` 摘要与 `advisory drift` 行（f5 已补），但只显示摘要文本，要确认一条 pass 绑定的是哪一层字节，仍以 `team.json` 里的 `reviewedArtifacts`/`reviewedSemanticArtifacts` 为准。

## 7. 工具与事件

### 7.1 现有工具改动

| 工具 | 改动 |
|---|---|
| `agent_teams_create` | 增加合同字段；halt 默认拒绝；质量 kind 强制合同；范围冲突拒绝；新增 `rerun_cwd`（团队级重跑目录，`normalizeRerunDir` 校验），返回与渲染都带 `rerun_cwd`；profile 可带 `reviewPolicy`，快照到 `team.profile` / `team.reviewPolicy` |
| `agent_teams_create_task` | 增加合同字段；halt 默认拒绝；质量 kind 强制合同；范围冲突拒绝；新增 `verifyWrites` / `rerunCwd` / `strictBinding`，创建时跑 `validateContractCoherence`，软告警经 `contract_warnings` 返回 |
| `agent_teams_amend_task` | 合同改写；`kind=work` 已有合同字段时可 amend（无合同字段仍拒）；改写后同样跑一致性校验。可选参数覆盖 `verifyWrites` / `rerunCwd`（整组替换，不做增量）：`rerunCwd` 传 `.` 表示显式使用工作区根——它会覆盖继承的团队 `rerun_cwd`，而不是清空后继承；省略该字段保留当前值；空串一律拒绝 |
| `agent_teams_update_task` | 增加 verdict / findings / changedPaths / acceptanceResults / commandsRun；按 kind 拒绝非法 completed；`rerun_checks` 开启时按 `rerunCwd` 解析目录并记录 `rerun.cwd/base` |
| `agent_teams_land` | 在主工作区按 `base: 'workspace'` 重新解析同一个重跑目录再重跑；目录不可用或重跑失败则回滚合并 |
| `agent_teams_status` | 增加 kind、round、verdict、findings 摘要、coverage matrix、escalated、halt/resume 状态；`rerun` 只渲染命令与退出码 |

### 7.2 新工具

| 工具 | 作用 |
|---|---|
| `agent_teams_resume` | 显式恢复 halted 团队，必须带 reason |

不要新增 `submit_review` 作为第一版必做项。优先把审查结论收进 `update_task`，减少工具膨胀。如果实现时发现参数过载，可以把结构化提交抽成内部函数，不必先暴露新工具。

### 7.3 事件

扩展现有事件，不要另起 event map 文件：

- `agent-teams/task-created` 增加 `kind?`、`round?`。
- `agent-teams/task-updated` 增加 `verdict?`、`round?`。
- 新增 `agent-teams/team-resumed`：`{ teamId, reason }`。
- 自动创建 repair/review 仍走 `task-created`。

`event-types.ts` 继续保持零运行时 import。

## 8. Prompt / 文档同步

必须更新：

- `src/index.ts` 的 usage protocol：补上合同、verdict、禁止依赖 failed、显式 resume、禁止自我批准。
- `src/members.ts` persona。
- `src/scheduler.ts` assignmentPrompt。
- `docs/usage.md`。
- `README.md` / `README_ZH.md` 各加一小节，说明质量门禁存在，细节指向本文。

不要把本文全文贴进 usage prompt。prompt 只保留机器规则摘要。

## 9. 强制 TDD

这是硬门禁，不是建议。

### 9.1 顺序

每个机器规则都必须：

```text
1. 先写失败测试
2. 跑测试，确认失败原因是功能不存在或旧行为不符合本文
3. 再写最小实现
4. 再跑测试，确认变绿
5. 最后补文档和 prompt
```

禁止：

- 先实现再补测试。
- 用“以后再测”跳过门禁。
- 只测 prompt 字符串，不测工具拒绝。
- 删除或放宽已有 verify / lifecycle / stress 断言来让新功能通过。

### 9.2 测试文件

新增：

```text
scripts/quality-gates-tdd.mjs
```

风格照抄 `scripts/fallback-tdd.mjs`：

- Node ESM。
- 从 `../lib/...` 导入编译产物。
- `check(label, value)` / `throws(label, fn)`。
- 失败 `process.exitCode = 1`。

`package.json` 的 `verify` 必须改成：

```text
node scripts/verify.mjs
&& node scripts/fallback-tdd.mjs
&& node scripts/quality-gates-tdd.mjs
&& node scripts/lifecycle-verify.mjs
&& node scripts/stress-verify.mjs
&& pnpm verify:skill
```

`scripts/verify.mjs` 可补充少量纯函数断言，但质量门禁主清单必须集中在 `quality-gates-tdd.mjs`，方便对照本文。

`scripts/lifecycle-verify.mjs` 必须补工具级闭环，至少覆盖：

- 非法 completed 被拒绝。
- review `needs_revision` 自动生成 repair + next review。
- repair 不依赖 failed review。
- halted 后普通 `create_task` 不恢复。
- `resume` 后才能继续派工。
- 超 `maxReviewRounds` 不再自动建任务。

### 9.3 必须先写、必须失败的测试清单

下列 label 应当作为测试名的稳定前缀，实现时不要改意：

#### A. 合同与创建

1. `tdd.create.work-kind-remains-compatible`：旧 `create_task({subject})` 仍可创建 `kind=work`。
2. `tdd.create.implementation-requires-objective`：缺 objective 抛错。
3. `tdd.create.implementation-requires-acceptance`：缺 acceptance 抛错。
4. `tdd.create.implementation-requires-inscope-and-verify`：缺 inScope 或 verify 抛错。
5. `tdd.create.review-requires-reviewed-task`：缺 reviewedTaskId 抛错。
6. `tdd.create.repair-requires-source-and-findings`：缺 sourceTaskId / sourceFindingIds 抛错。
7. `tdd.create.repair-must-not-depend-on-failed-review`：dependencies 含 failed review 抛错。
8. `tdd.create.overlapping-inscope-rejects-parallel-ready-tasks`：两个无依赖实现任务 inScope 相交则拒绝。
9. `tdd.create.overlapping-inscope-allowed-when-serialized`：后者依赖前者时允许相交。
10. `tdd.create.implementation-blocked-until-requirements-pass`：存在未 pass 的 requirements 时拒绝创建 implementation。

#### B. 完成门禁

11. `tdd.complete.review-without-verdict-rejected`。
12. `tdd.complete.review-needs-revision-cannot-complete`。
13. `tdd.complete.review-pass-requires-no-open-high-findings`。
14. `tdd.complete.implementation-requires-acceptance-results`。
15. `tdd.complete.implementation-requires-all-verify-commands`。
16. `tdd.complete.out-of-scope-path-cannot-complete`。
17. `tdd.complete.undeclared-path-cannot-complete`。
18. `tdd.complete.verify-failure-must-fail-task`。
19. `tdd.complete.claimed-still-cannot-jump-to-completed`。
20. `tdd.complete.work-kind-keeps-legacy-output-only-complete`：旧 work 任务仍可用自由文本完成。

#### C. 路径规则

21. `tdd.scope.file-match`。
22. `tdd.scope.directory-prefix-match`。
23. `tdd.scope.out-of-scope-wins`。
24. `tdd.scope.rejects-parent-escape`。
25. `tdd.scope.rejects-absolute-path`。
26. `tdd.scope.default-excludes-env-and-git`。

#### D. 自动循环

27. `tdd.loop.needs-revision-creates-repair-and-next-review`。
28. `tdd.loop.repair-depends-on-source-not-failed-review`。
29. `tdd.loop.next-review-assigned-to-original-reviewer`。
30. `tdd.loop.next-review-cannot-be-implementer`。
31. `tdd.loop.round-increments`。
32. `tdd.loop.stops-at-max-review-rounds`。
33. `tdd.loop.reject-does-not-autoresume`。
34. `tdd.loop.requirements-needs-revision-opens-next-requirements-round`。

#### E. halt / resume

35. `tdd.resume.create-task-does-not-unhalt`。
36. `tdd.resume.explicit-resume-clears-halt`。
37. `tdd.resume.create-with-resume-reason-unhalts`。
38. `tdd.resume.cancelled-tasks-stay-cancelled`。
39. `tdd.resume.missing-reason-rejected`。

#### F. coverage / delivery

40. `tdd.coverage.missing-item-blocks-delivery`。
41. `tdd.coverage.passed-item-requires-completed-task`。
42. `tdd.delivery.ok-only-when-all-gates-pass`。
43. `tdd.delivery.failed-review-without-repair-blocks`。

#### G. 兼容与持久化

44. `tdd.state.old-team-json-without-new-fields-still-loads`。
45. `tdd.state.invalid-verdict-rejected-at-durable-boundary`。
46. `tdd.prompt.assignment-includes-kind-scope-acceptance`。
47. `tdd.usage.mentions-explicit-resume-and-verdict`。

以上 47 条是最低集。可以多写，不能少写。少写视为需求遗漏。

### 9.4 测试替身

lifecycle 继续使用现有 fake ctx / fake agents，不要依赖真实 LLM。

TDD 脚本优先测纯函数：

- 路径匹配
- 完成校验
- 自动展开下一轮任务的纯规划函数
- coverage / delivery 判定
- resume 状态变化

工具层测试通过 `registerAgentTeamsTools` 调真实 compiled tools。

## 10. 建议的代码落点

不要为了本功能大搬目录。优先这些文件：

| 文件 | 职责 |
|---|---|
| `src/types.ts` | 新字段和枚举 |
| `src/state.ts` | 持久化校验、范围纯函数、完成校验、delivery/coverage 纯函数 |
| `src/tools.ts` | create/update/resume 门禁，自动展开下一轮 |
| `src/profiles.ts` | `reviewPolicy` 解析与 allowlist |
| `src/members.ts` | persona 增补 |
| `src/scheduler.ts` | assignment 增补合同摘要 |
| `src/event-types.ts` | 事件字段 |
| `src/index.ts` | usage protocol、Config schema、resume 工具名 |
| `src/snapshot.ts` / client status 投影 | 如 status/UI 需要显示 verdict/round |
| `scripts/quality-gates-tdd.mjs` | 强制 TDD |
| `scripts/verify.mjs` | 少量纯函数补充 |
| `scripts/lifecycle-verify.mjs` | 工具闭环 |
| `docs/usage.md`、`README.md`、`README_ZH.md` | 用户可见说明 |

客户端最小要求：

- status / 活动面板能看到 `kind`、`round`、`verdict`。
- 不要为此重做面板布局。
- 没有这些字段的旧快照必须继续可渲染。

## 11. 实现阶段（同一需求，允许同一 PR，但必须按序）

允许一个实现窗口做完全部，但必须按这个顺序，每步先红后绿：

### Phase 0：TDD 骨架

- 新建 `scripts/quality-gates-tdd.mjs`。
- 把第 9.3 节全部断言写成失败测试。
- 把它挂进 `pnpm verify`。
- 此时 `pnpm verify` 必须失败。

### Phase 1：类型、持久化、纯函数

- 扩展类型和 `isTeamTask`.
- 实现路径匹配、完成校验、coverage、delivery 纯函数。
- 对应 TDD 变绿。

### Phase 2：create / update 门禁

- 改两个工具。
- 旧 `work` 行为保持兼容。
- 对应 TDD / lifecycle 变绿。

### Phase 3：自动循环 + resume

- 审查失败自动建下一轮。
- `agent_teams_resume`。
- 去掉 `create_task` 隐式 unhalt。
- 对应 TDD / lifecycle 变绿。

### Phase 4：prompt、status、文档

- persona / assignment / usage。
- status 投影。
- 用户文档。
- 全量 `pnpm typecheck && pnpm build && pnpm verify` 变绿。

## 12. 验收标准

完成当且仅当：

1. 第 9.3 节 47 条测试全部存在且通过。
2. `pnpm typecheck` 通过。
3. `pnpm build` 通过。
4. `pnpm verify` 通过，且包含 `quality-gates-tdd.mjs`。
5. `git diff --check` 无空白错误。
6. 旧 `work` 任务、旧 `team.json`、旧 profile seed/captain planning 仍可用。
7. Reviewer 不能再靠自由文本 `completed` 放行下游。
8. `create_task` 不再静默恢复 halted 团队。
9. 文档写明：第一版范围控制是完成时审计，不是 host 写入拦截。
10. 未改用户排除的文件，未做未授权 commit/push/PR。

## 13. 明确不在本需求内

- Staging UI / 执行前人工改 DAG / Approve & Run。
- 独立 worktree。
- Host 级 bash/fs 写入拦截。
- 人类会签投票组件。
- 自动部署。
- 多团队并行（一个 Captain 仍只能带一个团队）。
- 修改官方 DeepSeek Harness。

## 14. 新窗口执行指令

把下面整段复制到新窗口。不要删减。

```text
按 docs/quality-gates.md 完整实现 AgentTeams 质量门禁与多轮审查。

硬性约束：
1. 本文是唯一需求来源。不要发明额外功能，也不要缩成只改 prompt。
2. 强制 TDD：先写 scripts/quality-gates-tdd.mjs 的失败测试，再实现。第 9.3 节 47 条一条不能少。
3. 把该脚本挂进 package.json 的 verify。
4. 复用现有 DAG / attempt / halt / scheduler，不要新建 workflow 引擎。
5. 不要做 Staging UI、worktree、host 写入拦截、部署、commit、push、PR。
6. 不要修改 ~/.dsh/profiles/web/cordis.patch.yml。
7. 不要提交 docs/multi-role-profiles.md 和 docs/personal-kb-delivery/。
8. 旧 kind=work 必须兼容；质量 kind 才走新门禁。
9. review 只有 verdict=pass 才能 completed；needs_revision 只能 failed，并自动创建不依赖 failed review 的 repair + next review。
10. create_task 不得再静默 unhalt；必须显式 resume 或 create_task({resume, resumeReason})。
11. 完成后运行 pnpm typecheck、pnpm build、pnpm verify，并报告改了哪些文件。

执行顺序严格按文档第 11 节：Phase 0 红灯 → Phase 1–3 绿灯 → Phase 4 文档。
```

## 15. 实现时的定义优先级

如果实现中发现冲突，按这个顺序解释：

1. 本文第 2 节“不可以做”。
2. 本文第 6 节机器规则。
3. 本文第 9 节测试清单。
4. 现有状态机、attempt、failed 不解锁下游。
5. 现有 UI / 文档文案。

冲突时写进实现备注，不要静默改语义。
