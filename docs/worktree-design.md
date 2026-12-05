# worktree 隔离落地设计（阶段三①设计，阶段四①已实施）

状态：**已实施**（阶段四①，测试 scripts/worktree-isolation.test.mjs 21 项）。
实施与设计的差异：
1. 副本默认对**所有新派成员**开启；成员可用 `worktree:false` 显式留在共享主工作区
   （见差异 5，替代设计里"按工具策略判定只读成员"的自动方案）。
2. 落地验收失败时**回滚合并**（主树合并前已验证干净，reset --hard ORIG_HEAD 无损），
   比设计更严格地满足"通过才算落地"。
3. 状态目录（.agent-teams）必须被 gitignore，否则干净树检查会被状态文件本身挡下；
   测试与真实用法均如此配置。
4. 下游副本刷新靠协议提示队长转告成员手动 merge，不做自动刷新（与设计一致）。
5. 成员级 `worktree:false`：隔离团队的成员可在 inline plan 或 `agent_teams_add_member`
   时显式留在共享主工作区（只读、需要看到主树共享状态的成员），派工时跳过
   `ensureWorktree`、不建副本，派工提示词标明"共享主工作区"；`status` 对隔离团队
   每个成员标注 `worktree:"copy"` 或 `worktree:"main"`；`agent_teams_land` 对该成员
   明确拒绝（没有分支可落）。非隔离团队传该标志会被 create/add_member 拒绝——那里
   所有人本来就在主工作区，标志没有意义。

参考：DawnFz/dsh-antigravity-preset 的 `swarm-worktree.js`（MIT，机制已全文审读，见 STAGE3.md ①）。

## 1. 要解决什么问题

现在多个成员并行写同一个工作区：靠 `withoutScopeConflicts` 的 scope 纪律防冲突，
但纪律是提示词层的约定——两个任务一旦 scope 写漏/写错，就是真实的文件互相覆盖。
worktree 的思路：给每个写成员一份**独立的 git 工作副本**，物理上写不坏别人的文件。

## 2. 参考实现怎么做（antigravity-preset）

- opt-in：每个成员自己声明用不用 worktree，不强制全队。
- `git worktree add -b swarm/<成员名>-<时间戳36进制> .agents/worktrees/<成员名> HEAD`。
- 成员的 cwd 指向副本，所有读写都发生在副本里。
- 清理用 `git branch -d`（小写）：未合并的分支拒绝删除，成果不会被静默丢掉。
- **没有自动合并**：副本里的成果怎么回到主工作区，它不管。

## 3. 为什么对我们是大手术（暂缓原因）

我们的质量门禁证据链**整条都假定主工作区**：

1. `changedPaths` 是相对 workspace 根的路径，评审/验证按它找文件；
2. `commandsRun` 的 verify 命令在主工作区跑才有意义；
3. 评审绑定集（write→review 链）按同一棵文件树累加；
4. 真实数据基准（52 团队 335 任务）全部是单工作区语义。

直接照搬 = 证据全部指向副本路径，门禁链断裂。所以必须先设计"落地/合并"工序，再谈隔离。

## 4. 我们的落地设计（将来实施时按此施工）

### 4.1 开关与范围
- 团队级 opt-in：`agent_teams_create` 加 `isolation: "worktree"`（默认关闭，行为与现在完全一致）。
- 默认每个新派成员开副本；成员级 opt-out：`worktree:false` 让只读或需要共享状态的成员
  留在共享主工作区（不建副本、直接写主树，`land` 不适用）。该标志仅在隔离团队可用，
  非隔离团队没有副本可退，create/add_member 阶段直接拒绝。
- 前置检查：workspace 必须是 git 仓库且工作树干净（脏树拒绝开启，提示先 commit/stash）。

### 4.2 副本生命周期
- 派工时创建：`git worktree add -b teams/<teamId>/<成员名> <stateDir>/worktrees/<teamId>/<成员名> HEAD`。
  分支名含 teamId，避免多团队互踩；副本放 stateDir 下，不污染用户工作区。
- 成员派工提示词注明：你在副本里工作，路径仍按 workspace 相对路径报告（副本根=逻辑 workspace 根）。
- 成员完成任务前必须把工作 commit 到分支（`git add -A && git commit`）；落地只搬运提交，
  副本里未提交的改动不会被合并，也不允许被落地。
- 副本只含 git 跟踪的文件，被 ignore 的本地前置默认缺失。新建副本时从两个来源补种：
  workspace 根下已提交的 `.worktreeinclude`（每行一个相对路径，`#` 注释）与 create 的
  `worktree_include` 参数；合并去重、只复制一次，之后不再同步。路径必须是 workspace 内
  相对路径（拒绝绝对路径、`..` 逃逸、`.git`、状态目录），缺失条目跳过，目录递归合并，
  已有条目（含被跟踪文件）不覆盖，符号链接按链接复制；pnpm 这类相对链接布局可用，
  绝对链接或原生依赖可能需要在副本里重装。大目录（如 node_modules）整份复制会很慢，
  清单应只列真正需要的前置。**条目按字面复制：目录里的密钥、令牌、浏览器 profile 也会
  随副本走**（Agentastic 六问的教训），所以白名单默认应窄，只列成员跑通验收所需的最小项，
  不要把存放生产密钥的目录列进来；`.env` 也只放成员真正需要的变量，不要放全量生产配置。
- 任务完成≠副本销毁：副本保留到"落地"完成。

### 4.3 落地/合并工序（核心新增，参考实现没有的部分）
- 新工具 `agent_teams_land`（captain 权限）：把某成员分支合回主工作区。
  流程：主树干净检查 → 成员副本干净检查（有未提交改动则拒绝，列出文件）→ `git merge --no-ff teams/<teamId>/<成员>`
  → 冲突则中止并报告冲突文件，分支保留 → 成功后在**主工作区**重跑该任务的 verification 命令，通过才算落地。
- **门禁语义**：implementation 的 `changedPaths`/`commandsRun` 记录的是副本内事实；
  评审与最终 verification 一律在落地后的主工作区执行。即：副本内证据只作过程记录，
  交付判定只认主树证据。这条写进协议，避免"副本里绿了就算过"。
- 落地顺序由 captain 按依赖链排：先落被依赖者，后落依赖者；每次落地后下游副本
  需要 `git merge main`（或重建副本）才能看到上游成果——提示词里写明。

### 4.4 清理与安全
- 归档（`agent_teams_delete`）时：已合并且副本干净的，`git branch -d` + `git worktree remove`；
  **未合并分支一律保留**；已合并但副本仍有未提交改动的也保留（不删副本、不删分支），
  并在归档 summary.md 里列出分支名，人工决定去留。
- 任何路径操作限定在 stateDir/worktrees 下；不碰用户自己的分支。

### 4.5 明确不做
- 不做自动合并/自动 rebase（冲突必须人来裁决）。
- 不改 UI、不做效率优化。
- 不动 goal-loop。

## 5. 实施验收标准（将来动手时逐条过）

1. 默认关闭时：真实数据基准逐字一致，pnpm verify 全绿（隔离代码零影响）。
2. 开启后：两个写成员并发改同一文件，主工作区在落地前零变化。
3. 落地冲突：merge 中止、分支保留、captain 收到冲突文件清单。
4. 落地成功：主树重跑 verification 通过才标记 landed；评审在主树进行。
5. 归档：未合并分支保留且 summary.md 可见；已合并且副本干净的清理干净，副本有未提交改动的保留。
6. 新增测试：开关默认值、脏树拒绝、落地冲突保留、未合并分支不删、未提交副本拒绝落地/不被清理（≥6 项）。
7. include：文件与参数合并去重、非法路径拒绝、新副本补种文件/目录、缺失条目跳过、
   复用副本不重复补种、create 落 state 并回显。
8. 成员级 worktree:false：默认继承团队（有副本）；显式 false 不建副本、dispatch 到主工作区、
   status 标 `main`、land 拒绝；非隔离团队 create/add_member 传 worktree:true/false 都被拒绝；
   state 持久化与 isTeamState 校验覆盖该字段。

## 6. 开放问题（实施前要先回答）

- DSH 宿主给成员的 cwd 能否被插件改写？（spawn provider 的 cwd 注入点要先核实）
- 非 git 工作区的团队怎么办？——维持现状（不开隔离），不降级造伪副本。
- 副本磁盘成本：大仓库多成员时的空间与创建耗时，需要实测一次再定上限。