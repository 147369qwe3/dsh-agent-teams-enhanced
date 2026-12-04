# worktree 隔离落地设计（阶段三①设计，阶段四①已实施）

状态：**已实施**（阶段四①，测试 scripts/worktree-isolation.test.mjs 8 项）。
实施与设计的差异：
1. 副本对**所有新派成员**开启，不区分写/读成员（读成员拿到的是 spawn 时刻的快照；
   按工具策略判定读成员留作后续改进）。
2. 落地验收失败时**回滚合并**（主树合并前已验证干净，reset --hard ORIG_HEAD 无损），
   比设计更严格地满足"通过才算落地"。
3. 状态目录（.agent-teams）必须被 gitignore，否则干净树检查会被状态文件本身挡下；
   测试与真实用法均如此配置。
4. 下游副本刷新靠协议提示队长转告成员手动 merge，不做自动刷新（与设计一致）。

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
- 仅对**写成员**开副本；只读成员（read/glob/grep 策略）留在主工作区。
- 前置检查：workspace 必须是 git 仓库且工作树干净（脏树拒绝开启，提示先 commit/stash）。

### 4.2 副本生命周期
- 派工时创建：`git worktree add -b teams/<teamId>/<成员名> <stateDir>/worktrees/<teamId>/<成员名> HEAD`。
  分支名含 teamId，避免多团队互踩；副本放 stateDir 下，不污染用户工作区。
- 成员派工提示词注明：你在副本里工作，路径仍按 workspace 相对路径报告（副本根=逻辑 workspace 根）。
- 任务完成≠副本销毁：副本保留到"落地"完成。

### 4.3 落地/合并工序（核心新增，参考实现没有的部分）
- 新工具 `agent_teams_land`（captain 权限）：把某成员分支合回主工作区。
  流程：主树干净检查 → `git merge --no-ff teams/<teamId>/<成员>` → 冲突则中止并报告冲突文件，
  分支保留 → 成功后在**主工作区**重跑该任务的 verification 命令，通过才算落地。
- **门禁语义**：implementation 的 `changedPaths`/`commandsRun` 记录的是副本内事实；
  评审与最终 verification 一律在落地后的主工作区执行。即：副本内证据只作过程记录，
  交付判定只认主树证据。这条写进协议，避免"副本里绿了就算过"。
- 落地顺序由 captain 按依赖链排：先落被依赖者，后落依赖者；每次落地后下游副本
  需要 `git merge main`（或重建副本）才能看到上游成果——提示词里写明。

### 4.4 清理与安全
- 归档（`agent_teams_delete`）时：已合并分支 `git branch -d` + `git worktree remove`；
  **未合并分支一律保留**并在归档 summary.md 里列出分支名，人工决定去留。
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
5. 归档：未合并分支保留且 summary.md 可见；已合并副本清理干净。
6. 新增测试：开关默认值、脏树拒绝、落地冲突保留、未合并分支不删（≥4 项）。

## 6. 开放问题（实施前要先回答）

- DSH 宿主给成员的 cwd 能否被插件改写？（spawn provider 的 cwd 注入点要先核实）
- 非 git 工作区的团队怎么办？——维持现状（不开隔离），不降级造伪副本。
- 副本磁盘成本：大仓库多成员时的空间与创建耗时，需要实测一次再定上限。