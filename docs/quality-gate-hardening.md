# 质量门禁四处修复：接口与语义规格

> 状态：需求已定，待实现。本文是这四项改动的唯一执行规格：实现任务按本文写代码与测试，不新增需求。
> 读者：实现 / 修复任务的 Agent，以及复核这四项改动的 review 任务。
> 输入：iteration-trial 团队的实战记录（`.agent-teams/archive/iteration-trial/team.json` 中的 t4→t6、t5、t7、t8），当前门禁实现见 `docs/quality-gates.md`。
> 仓库：当前工作区根目录。所有路径都是工作区相对的 POSIX 路径。
> 版本基线：`0.1.30-enhanced.17`。门禁现状已包含 `rerun_checks`、worktree 隔离、带合同的任务、自动 repair 与 review 字节绑定。
> 范围：只定义接口、默认值、校验、失败模式、兼容性、测试矩阵与改动文件清单。**本文件不含实现改动，也不授权改实现代码。**

## 0. 结论表

| # | 实战暴露的故障 | 本规格的判决 | 主要落点 |
|---|---|---|---|
| ① | `rerun_checks` 重跑时 cwd 硬绑团队主工作区；命令在子目录或成员副本里跑才成立时，重跑必然误判 | 新增 `rerun_cwd`（团队级默认 + 任务级覆盖），重跑基址按阶段取（成员交活用成员副本根，land 用主工作区根） | `src/rerun.ts`、`src/tool-create.ts`、`src/tool-create-task.ts`、`src/tool-update-task.ts`、`src/tool-land.ts`、`src/types.ts`、`src/state.ts`、`src/tool-status.ts` |
| ② | 自动 repair 的 `inScope` 用正则从 `requiredFix` 散文里切路径，切出实现从未改过的假路径，也漏掉真正要改的文件 | `repair inScope` 只从被修复实现的 `changedPaths` 反推（加它获准过的目录），散文只用于 acceptance 文本，不参与范围 | `src/qg-findings.ts`、`src/qg-follow-up.ts`、`src/qg-paths.ts`、`src/types.ts`、`src/tool-status.ts` |
| ③ | `kind=work` 的 t5 合同自相矛盾（verify 链要求改 `outOfScope` 里的文件），且 work 无 `amend_task` 可走，只能取消重开 | 创建时做合同一致性校验（硬冲突拒绝、软疑点告警）；work 只要带契约字段就可 amend；新增 `verify_writes` 显式声明 verify 会改写的路径 | `src/qg-contract.ts`、`src/qg-create-completion.ts`、`src/qg-paths.ts`、`src/tool-create-task.ts`、`src/tool-amend-task.ts`、`src/types.ts`、`src/state.ts`、`src/tool-status.ts` |
| ④ | review verdict 按整包字节绑定；后续纯文档/版本改动（t8）让 t7 的代码审查漂移，交付被阻断 | verdict 仍记录读过的全部字节，但只让「语义字节」驱动漂移；文档/生成物/`package.json` 的内容改动降级为 advisory，缺失/不可读永远阻断 | `src/qg-verdict.ts`、`src/qg-paths.ts`、`src/qg-delivery.ts`、`src/types.ts`、`src/state.ts`、`src/tool-status.ts` |

三条贯穿全部四项的硬约束：

1. **旧行为逐字不变**：不传新字段的旧调用、旧 `team.json`、旧任务记录，行为与当前版本一致；`node scripts/real-data-baseline.mjs` 必须继续输出「基准一致」。
2. **失败关闭**：重跑目录缺失、repair 推不出范围、合同硬冲突，都不得降级成通过或静默兜底，只能报出可执行的下一步。
3. **判定纯函数**：路径分类、范围推导、一致性校验都写成无 IO 的纯函数，放 `src/qg-paths.ts` / `src/qg-contract.ts` / `src/qg-findings.ts`，允许单测直接 import（现有 12 个 `quality-gates-*.test.mjs` 都是这么做的）。

---

## 1. `rerun_cwd`：重跑工作目录可配置

### 1.1 故障

`rerun_checks` 开启后，verification 任务交活时由插件自己在**团队主工作区根**重跑 `commandsRun`（`src/tool-update-task.ts:181` 调 `rerunCommands(workspace, claims)`，`workspace` 来自 `workspaceOf(captain)`）；land 时同样在主工作区根重跑（`src/tool-land.ts:69`）。两条路径都没有 cwd 参数，`src/rerun.ts` 的 `runOnce` 固定 `cwd: workspace`。

后果有两类，都在实战里出现过：

- 命令必须从子目录跑才成立（本仓库的 verify 依赖在 `agent-teams-plugin/` 下执行），根目录重跑得到完全不同的退出码，成员自报通过、插件判失败。
- 隔离团队的成员在自己的 git 副本里跑命令，插件却在主工作区重跑当时的旧字节，比较的不是同一份代码。

### 1.2 接口

| 层 | 名称 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `agent_teams_create` | `rerun_cwd` | string | 无（等价 `"."`） | 团队级默认重跑目录；仅 `rerun_checks: true` 时有意义 |
| `agent_teams_create_task` | `rerun_cwd` | string | 继承团队 | 任务级覆盖，只对 `kind=verification` 生效；其他 kind 允许写入但被忽略 |
| `agent_teams_amend_task` | `rerun_cwd` | string | — | 与 `inScope` 同样的整值替换 |
| `TeamState` | `rerunCwd?: string` | 持久化 | 缺省 | 与 `rerunChecks` 相邻，读端缺省视为无 |
| `TeamTask` | `rerunCwd?: string` | 持久化 | 缺省 | 只对 verification 任务读取 |
| `Task.rerun` | `{ at, base, cwd, results }` | 持久化 | 缺省 | 在现有 `{ at, results }` 上补 `base`（解析基址）与 `cwd`（实际目录，工作区相对） |

参数命名沿用现有习惯：团队级用 snake_case（与 `rerun_checks` 一致），工具参数同时接受 camelCase 别名 `rerunCwd`；两者同时出现且值不同时拒绝，报 `rerun_cwd and rerunCwd disagree; pass one`。

### 1.3 解析算法（实现必须是这个顺序）

```text
resolveRerunBase(team, memberName, phase) -> absolute root
  phase = 'completion'（update_task 交活重跑）
    memberUsesWorktree(team, memberName) 且 worktreePath(...) 存在  -> 成员副本根
    否则                                                          -> workspaceOf(captain)（团队主工作区）
  phase = 'land'
    永远 -> workspaceOf(captain)（成员分支已落地到主工作区，重跑必须针对主线）

resolveRerunCwd(task, team, root) -> { cwd, relative, error? }
  raw = task.rerunCwd ?? team.rerunCwd ?? '.'
  rel = normalizeWorkspaceDir(raw)          // 见 1.4；失败 -> error
  abs = realpath(join(root, rel))           // 解析符号链接后再做包含判断
  if (!isInside(root, abs))        -> error 'rerun cwd "<raw>" resolves outside <base>'
  if (!stat(abs).isDirectory())    -> error 'rerun cwd "<raw>" is not a directory'
  return { cwd: abs, relative: rel }
```

`rerunCommands` 的签名改为 `rerunCommands(options: { root: string; cwd: string; claims: readonly RerunClaim[] })`；退出码比较规则（安全整数优先，否则 `passed→0`、`failed→非 0`）与每条命令 120 秒超时（`RERUN_TIMEOUT_MS`）保持不变。

### 1.4 校验

创建与 amend 阶段（写入前）：

- 必须是非空字符串，长度 ≤ 200，不含 NUL。
- 工作区相对 POSIX 目录：允许 `.`、`agent-teams-plugin`、`agent-teams-plugin/`（尾斜杠归一掉）；拒绝 `~` 开头、盘符（`C:`）、以 `/` 开头的绝对路径、任何 `..` 段、以及规范化后为空的输入。
- 落在默认排除清单（`isDefaultExcludedPath`：`.git/`、`.dsh/`、`.agent-teams/`、`.env*`、`secrets/`、`id_rsa*`）里的一律拒绝，报 `rerun cwd "<raw>" is outside the workspace the plugin may run checks in`。
- 目录在创建时**不必存在**（可能随后由 build 生成）：创建成功，但 `agent_teams_status` 在任务行给出 `rerun cwd: agent-teams-plugin (missing)`，`create_task` 输出给同样的 warning。
- `verify` 里出现 `cd ` 开头的命令时给 warning（不是拒绝）：`verify command starts with "cd …"; move the directory into rerun_cwd so the plugin re-runs it in the same place`。命令内部自带的 `cd` 无法被重跑复现，这是误导来源。

运行阶段（`update_task` / `land`）：

- 目录缺失、不可读、越界、不是目录：**任务不得 `completed`**，错误消息必须带 raw 值与解析基址，例如 `verification rerun rejected task t3: rerun cwd "agent-teams-plugin" is not a directory under the team workspace <absolute team workspace>`。
- land 阶段失败：沿用现有回滚，消息前缀改为 `land rolled back for <member>:`，后接同一句 cwd 原因。

### 1.5 与 verification 契约的关系

- verification 任务的合同必须能回答「这些命令在哪个目录跑」。`rerun_cwd` 是合同的一部分，不是运行时补丁；成员自报的 `commandsRun[]` 里即使塞了 `cwd` 字段也**不参与**重跑定位（成员不能把检查指到能通过的地方）。
- 只支持单目录：一个任务内所有 verify 命令共用一个 cwd。要跨目录，拆任务或把命令写成不依赖 cwd 的形式。
- 不引入 `rerun_env`：重跑继承插件进程的环境变量，不接受合同传入 env。本机实测过 verify 依赖前置 PATH shim（t8），这种依赖属于环境而不是合同；文档如实写为已知限制，不通过新字段放宽。
- `rerun_checks` 关闭时，`rerun_cwd` 被持久化但不产生任何行为（保留以便后续开启）。

### 1.6 失败模式

| 场景 | 结果 |
|---|---|
| 非法 `rerun_cwd`（`../x`、`C:\x`、`.git`、空串） | `create` / `create_task` / `amend_task` 拒绝，`team.json` 与任务 attempt 不变 |
| 目录不存在（创建时） | 创建成功 + warning；status 显示 `(missing)` |
| 目录在交活时不存在 | verification 交活被拒，任务保持 `in_progress`，成员可修目录或由 captain amend |
| 成员在 worktree 交活 | 用成员副本根解析；重跑的是成员实际写的字节 |
| land 时目录缺失或重跑失败 | 回滚 land，主工作区保持原状，成员分支保留 |
| 命令超时 / 拉起失败（exitCode=null） | 与现有行为一致：判失败，不比较自报值 |

### 1.7 向后兼容

- 旧团队无 `rerunCwd`：解析结果等价于 `"."` + 主工作区根，与当前行为逐字一致。
- 旧任务无 `rerunCwd`：继承团队值；旧 `task.rerun` 没有 `base`/`cwd` 字段时，status 只打印原来的结果行。
- `rerun_checks` 关闭的团队完全不受影响；`real-data-baseline.mjs` 的 52 团队/335 任务样本不重新校验、不重写记录。
- 现有 `scripts/rerun-checks.test.mjs` 的 6 条用例全部保留通过；新增用例见 1.8。

### 1.8 测试场景

| ID | 场景 | 断言 |
|---|---|---|
| T1.1 | 无 `rerun_cwd` 的团队交活 verification | 重跑目录 = 主工作区根；`task.rerun.cwd === '.'`；通过 |
| T1.2 | 团队级 `rerun_cwd: "agent-teams-plugin"`，命令 `node -e "process.exit(require('fs').existsSync('package.json')?0:7)"`（根目录也成立时改为依赖相对路径的断言） | 在子目录成立、在根目录不成立；重跑通过，证明 cwd 生效 |
| T1.3 | 团队级 `rerun_cwd: "."` + 任务级 `rerun_cwd: "agent-teams-plugin"` | 任务级覆盖团队级 |
| T1.4 | `rerun_cwd` 分别为 `../x`、`C:\x`、`.git`、`""` | 创建/amend 拒绝，且 `team.json` 字节不变 |
| T1.5 | 目录在交活前被删除 | verification 交活被拒，消息含 raw cwd；任务仍 `in_progress`；随后重建目录可交活 |
| T1.6 | `isolation: "worktree"` 团队，成员在自己副本里交活 | completion 重跑用副本根；land 重跑用主工作区根；两阶段都记录各自 `base` |
| T1.7 | `verify: ["cd agent-teams-plugin && node x.mjs"]` | 创建成功，warning 指出改用 `rerun_cwd` |
| T1.8 | 成员自报 `commandsRun: [{command, status, exitCode, cwd: ".git"}]` | `cwd` 被忽略；重跑目录仍由合同决定 |

---

## 2. repair `inScope`：从被修复实现的 `changedPaths` 反推

### 2.1 故障

`planQualityFollowUp` 生成 repair 时调用 `repairScopeFromFindings(findings, source.inScope)`，后者：

- 取 `finding.file`；
- 再用 `REPAIR_SCOPE_PATH_PATTERN` 从 `finding.requiredFix` 散文里正则切路径（允许 `a/b/c`、带扩展名的单文件、可带 `:行号`）。

散文不是结构化数据。切出来的路径可能指向实现从未改过的文件（假路径，reviewer 顺手写了 `docs/foo.md` 或示例路径就会进范围），也可能因为散文里只写了符号名而漏掉真正要改的测试文件。范围一错，repair 要么改不动该改的文件，要么凭空获得不该有的写权限。

### 2.2 规则（确定性）

被修复实现记为 `source = closed.reviewedTaskId ?? closed.sourceTaskId`（与现有推导一致），其最终 attempt 的 `changedPaths` 记为 `base`。

```text
deriveRepairScope(findings, source) -> { inScope, outOfScope, basis, excludedFindingIds }
  base   = unique(normalize(source.changedPaths))                       // 只认实现真实改过的文件
  dirs   = source.inScope.filter(isDirectoryPattern)
                          .filter(d => base.some(p => pathMatchesScope(p, d)))
  inScope = unique([...base, ...dirs])
  if (base.length === 0):
      inScope = unique(normalize(source.inScope))                       // 回退 A
      basis   = 'sourceInScope'
  else:
      basis   = 'changedPaths'
  if (inScope.length === 0) -> refuse('auto repair has no derivable scope')   // 见 2.4

  cited    = actionable findings 的 finding.file（唯一非空值）
  excluded = actionable findings where file 存在 but !inScope.some(p => p === file || pathMatchesScope(file, p))
  if (排除后没有可修 finding) -> refuse('every finding cites a path outside the repaired revision')

  outOfScope = withoutScopeConflicts(source.outOfScope, inScope)        // 去掉与 inScope 相交项，沿用现有函数
  verify     = source.verify ?? closed.verify                           // 不变
  acceptance = 未被排除的 actionable findings .map(stripLineAnchors(f.requiredFix))  // 文本仍可用
```

三条必须写进实现注释的理由：

1. **不按 finding 收窄**：t4 的 F1 只点名 `src/tools-profile.ts`，但那次修复必须同时改测试与文档。收窄成「只修点名的文件」会造出第二条 t5 型死合同（verify 链要求改范围外文件），所以 repair 继承实现走过的全部文件。
2. **保留目录形态**：`source.inScope` 里的目录模式（如 `agent-teams-plugin/lib/`）只在它确实覆盖了某个 `changedPaths` 时才继承。这样修复可以在实现已获准的目录内新增文件（t6 需要给测试加用例），又不会因为一个过宽的 `src/` 声明把整棵树都给 repair。
3. **散文不参与范围**：`requiredFix` 只用来生成 acceptance 文本（保留 `stripLineAnchors`），任何从散文解析出的路径都不得进入 `inScope`。

### 2.3 空值回退

| 情况 | `inScope` 来源 | `basis` |
|---|---|---|
| `source.changedPaths` 非空 | `changedPaths ∪ 覆盖到它们的 source 目录` | `changedPaths` |
| `source.changedPaths` 为空/缺失（旧记录、失败后重开） | `source.inScope` 原样 | `sourceInScope` |
| 二者都为空 | 不生成 repair，升级 captain，消息列出缺什么 | — |
| 部分 finding 指向范围外 | 这些 finding 进 `excludedFindingIds` + `nonGoals` 说明；其余照常生成 | 同上 |
| 全部 finding 指向范围外 | 不生成 repair，升级 captain | — |

新增持久化字段（都可选，缺省视为旧记录）：

- `TeamTask.scopeBasis?: 'changedPaths' | 'sourceInScope'`：让 status 与 review 能看出范围怎么来的。
- `TeamTask.excludedFindingIds?: string[]`：被排除的 finding id，同时写进 repair 的 `nonGoals`。

### 2.4 失败模式

- **生成前自检**：自动 repair 在写盘前必须通过 §3 的 `validateContractCoherence`；不通过就直接拒绝生成并升级（宁可要 captain 改一次合同，也不要落一份自相矛盾的工单）。
- **范围不足**：成员发现必须改 `inScope` 外的文件时，按 §3.5 走 amend；完成时的越界错误必须点名缺失路径（现有 `changedPaths` 审计已做到，沿用其消息）。
- **来源任务无 `changedPaths`**（例如被修复的是旧版 work 任务）：走 `sourceInScope` 回退，status 标 `scope: sourceInScope`，提示「按合同反推，不是按实际改动反推」。

### 2.5 向后兼容

- 已存在的 repair 任务不改写、不重算；只有新生成的 follow-up 用新规则。
- `scopeBasis` / `excludedFindingIds` 缺失时按旧记录处理，status 不打印这两行。
- `scripts/quality-gates-repair-scope.test.mjs` 现有 5 条里有 1 条断言的正是被删除的行为（`repair scope includes the fix target named in requiredFix, not just the observed file`），必须改成「scope 只来自 `changedPaths`」；其余 4 条（绝对路径剔除、无合法路径时回退 `source.inScope`、行号剥离、端到端）保留，夹具补上 `source.changedPaths`。

### 2.6 测试场景

| ID | 场景 | 断言 |
|---|---|---|
| T2.1 | 实现 `changedPaths: [src/a.ts, test/a.test.ts, ENHANCED.md]`；finding 的 `file=src/a.ts`，`requiredFix` 散文里提到 `docs/nonexistent.md` 与 `src/b.ts` | repair `inScope = [src/a.ts, test/a.test.ts, ENHANCED.md]`；散文里的两个路径都不出现 |
| T2.2 | 同一实现，finding 只点名文档路径（`ENHANCED.md`） | `inScope` 仍包含全部 changedPaths；acceptance 文本保留 finding 原文 |
| T2.3 | `source.changedPaths` 缺失、`source.inScope=['src/']` | `inScope=['src/']`，`scopeBasis='sourceInScope'` |
| T2.4 | `source.changedPaths=[lib/x.ts]`、`source.inScope=['lib/']` | `inScope=[lib/x.ts, lib/]`，允许在 `lib/` 下新增文件 |
| T2.5 | finding 指向 `scripts/other.mjs`（从未被实现改动），另有一条指向 `src/a.ts` | `scripts/other.mjs` 进 `excludedFindingIds` 与 `nonGoals`；repair 正常生成 |
| T2.6 | 所有 finding 都指向范围外 | 不生成 repair；团队 escalated；消息说明每个 finding 被排除的原因 |
| T2.7 | t4→t6 复现：实现改了 3 个文件（含测试），finding 只点名其中一个 | repair `inScope` 覆盖 3 个文件；完成时测试文件的改动不判越界 |

---

## 3. work 合同一致性校验与 amend

### 3.1 故障（t5）

t5 是 `kind=work`，合同为：

- `inScope`：`package.json`、`README.md`、`HANDOFF.md`、`ENHANCED.md`、`lib/git-artifact-stamp.json`
- `outOfScope`：`src/`、`scripts/`、`docs/`
- `verify`：`corepack pnpm build`、`corepack pnpm verify`、`node scripts/real-data-baseline.mjs`

矛盾在 verify 链内部：`corepack pnpm verify` 的 readme/distribution/release 三项要求同步 `README_ZH.md` 与 `scripts/distribution-identity.test.mjs:22`、`scripts/release-metadata.test.mjs:46`（都硬编码版本号），而 `README_ZH.md` 和 `scripts/` 都在 `outOfScope`。任务取消时的记录写明：`kind=work 又无法 amend_task`。

两个问题必须分开解决：

- **创建时能判的矛盾**：范围自相交、`deliverables` 越界、acceptance 点名 outOfScope 路径——机器可判，拒绝。
- **创建时判不了的矛盾**：verify 脚本内部的耦合，静态检查看不到。补救不是「聪明的启发式」，而是 (a) 新增 `verify_writes` 让作者显式声明 verify 会改写的路径，(b) 让 work 任务可以 amend。

### 3.2 校验函数

新增纯函数（放 `src/qg-contract.ts`，复用 `src/qg-paths.ts` 的规范化与匹配）：

```ts
interface ContractShape {
  objective?: string
  inScope?: string[]
  outOfScope?: string[]
  acceptance?: string[]
  verify?: string[]
  deliverables?: string[]
  verifyWrites?: string[]
}
validateContractCoherence(shape: ContractShape): { conflicts: string[]; warnings: string[] }
```

调用点三处，缺一不可：`create_task`（只要有任意契约字段，含 `kind=work`）、`amend_task`（替换字段之后）、自动 repair 生成前（§2.4）。

规则（`conflicts` 非空即拒绝写入；`warnings` 随任务持久化并在 status/claim brief 显示）：

| ID | 级别 | 规则 | 消息示例 |
|---|---|---|---|
| C1 | 硬 | `inScope` 与 `outOfScope` 不得相交：相等、`inScope` 项落在 `outOfScope` 目录内、`outOfScope` 项落在 `inScope` 目录内，三种都算 | `inScope and outOfScope both claim src/x.ts (inScope "src/" vs outOfScope "src/x.ts"); remove one` |
| C2 | 硬 | `verifyWrites` 必须非空（给了就给值）、每项落在 `inScope` 内、且与 `outOfScope` 不相交 | `verify_writes contains scripts/release.test.mjs, which is outside inScope` |
| C3 | 硬 | `deliverables` 中的路径形态条目必须落在 `inScope` 内（路径形态 = 含 `/` 或带扩展名，且工作区里存在或与声明 scope 精确匹配；`version bump` 这类纯名称跳过） | `deliverable README_ZH.md is not inside inScope; add it to inScope or drop it` |
| C4 | 硬 | `acceptance` 文本里点名的路径若落在 `outOfScope` 且不在 `inScope` → 拒绝（acceptance 描述的是要交付的东西） | `acceptance item names scripts/release.test.mjs, which this task puts out of scope` |
| C5 | 软 | `verify` 文本里点名 `outOfScope` 路径 → warning（verify 读输入是合法的） | `verify reads scripts/release.test.mjs, which is out of scope; make sure it only reads it` |
| C6 | 软 | `objective` / `description` 点名 `outOfScope` 路径 → warning | 同上，前缀 `contract mentions …` |
| C7 | 软 | 带 `inScope` 的 `work` 任务与其他 open 写任务的 `inScope` 相交 → warning（`implementation`/`repair` 之间仍按现有规则硬拒） | `inScope overlaps t6 at src/x.ts; serialize these tasks or split the paths` |
| C8 | 软 | 带契约字段的 `work` 任务缺 `objective` → warning | `work task declares scope but no objective; state the result in one line` |

**误报边界（必须按此实现，且写进单测）**

- 只把「路径形态 token」当真：含 `/` 的多段路径，或带已知扩展名（`.ts .tsx .js .mjs .cjs .json .md .yml .yaml .txt .sh .ps1 .py .rs .go .java .html .css .toml .xml`）的单文件。裸文件名（`README`、`ENHANCED`）不判。
- 先剔除：URL（含 `://`）、含 `=`、`{`、`}`、`"`、`'`、`<`、`>`、`--` 的 token、以 `~`/盘符/`/` 开头的绝对路径、默认排除清单下的路径。
- token 去掉尾部 `:行号`（复用 `stripLineAnchors` 的行号规则）。
- token 必须能对上「工作区里存在的路径」或「合同里已声明的 scope 条目」之一，否则忽略（不存在的示例路径不判）。
- `verify` 里以 `cd ` 开头的命令另有一条 warning（见 §1.4），但不对命令内部路径做硬判。
- **明确不判**：脚本内部依赖、命令运行时才出现的路径、通配符展开。t5 的真因属于这一类，所以提供 `verify_writes`，而不是假装能静态推断。

### 3.3 `work` 何时被校验

- `kind=work` 且至少一个契约字段（`objective`、`inScope`、`outOfScope`、`acceptance`、`verify`、`deliverables`、`verifyWrites`）→ 走 C1-C8。
- `kind=work` 且一个字段都没有（裸 work）→ 完全不校验，与当前行为一致。这条是 `real-data-baseline.mjs` 保持逐字一致的前提，不要顺手「补全」裸 work 的校验。
- 质量 kind（`requirements/implementation/verification/review/repair/integration`）在现有必填校验之后追加同一套 C1-C8；已有测试（`quality-gates-tdd.mjs`、`quality-gates-amend.test.mjs`）里的合法夹具不应被误伤，误伤即规则写错。

### 3.4 t5 型的补救：`verify_writes` + work amend

- 新增可选合同字段 `verify_writes`（工具参数）/ `verifyWrites`（持久化，camelCase 别名互认）：声明「验证链本身会改写这些路径」。t5/t8 这类版本同步任务的正确写法是把 `README_ZH.md`、`scripts/distribution-identity.test.mjs`、`scripts/release-metadata.test.mjs` 放进 `inScope`，再把它们列进 `verify_writes`。C2 会保证这个声明与范围自洽。
- `amendTaskContract` 放开 `kind=work`：只有「完全没有契约字段」的 work 任务才维持拒绝，报 `task <id> has kind=work and no contract fields to amend`（与旧消息 `and no contract to amend` 的区别写进测试）。带契约的 work 任务可改 `objective`/`acceptance`/`verify`/`inScope`/`outOfScope`/`verifyWrites`；仍拒绝终态任务、仍拒绝已被 `review`/`requirements` 判过 pass 的任务（合同冻结）。
- amend 之后必须重跑 `validateContractCoherence`：硬规则拒绝，软告警追加到 revisions 记录。
- 每次 amend 继续追加 `TaskRevision`（`at/by/reason/fields/previous`），status 显示 `amended N: <reason>`，成员在下一次 quality gate 前重读合同（现有行为）。

### 3.5 改了合同但成员已在跑

- amend 允许任务处于 `pending/claimed/in_progress`（现有规则只拒绝终态）。
- 允许「从无到有」添加字段（例如 t5 原本没有 `verify_writes`），也允许整表替换。
- 不自动重开 attempt：正在跑的成员下一次 `update_task` 会读到新合同；越界提交会被现有范围审计拒绝，消息里指出冲突路径与可用的 amend 动作。

### 3.6 向后兼容

- 不传新字段：创建/amend/完成路径与当前一致。
- 已存在的任务不回溯校验（读取时不跑 C1-C8，避免旧团队一冷启动就报错）。
- 旧 amend 对 work 的拒绝行为只对「裸 work」保留；带契约的 work 从本次起可改。
- `Task.contractWarnings` 缺失时 status 不打印告警行。

### 3.7 测试场景

| ID | 场景 | 断言 |
|---|---|---|
| T3.1 | **t5 型（能判）**：work 合同 `inScope` 含 README 与 `package.json`、`outOfScope: [scripts/]`、`verify_writes: [scripts/release-metadata.test.mjs]` | 创建被拒，消息点名 `scripts/release-metadata.test.mjs` 与 `outOfScope`；`team.json` 未写 |
| T3.2 | **t5 型（判不了 → amend）**：同一合同不带 `verify_writes`，创建一个 work 任务 → 成功（C1 不触发，因为原 t5 无自相交）；captain 用 `amend_task` 把 `README_ZH.md`、两个 scripts 测试加入 `inScope`、从 `outOfScope` 移除 `scripts/`、补 `verify_writes` | amend 通过；revisions 记录 previous 值；status 显示 `amended 1`；随后任务可正常完成 |
| T3.3 | 裸 work 任务（无任何字段） | 创建成功、无校验、无 warning；`amend_task` 被拒并报 `kind=work and no contract fields to amend` |
| T3.4 | C1：`inScope: ["src/"]`、`outOfScope: ["src/x.ts"]` | 拒绝，消息含 `src/x.ts` |
| T3.5 | C1：`inScope: ["agent-teams-plugin/lib/"]`、`outOfScope: ["agent-teams-plugin/lib/"]` | 拒绝 |
| T3.6 | C3：`deliverables: ["README_ZH.md"]`、`inScope` 不含它 | 拒绝 |
| T3.7 | C3：`deliverables: ["version bump", "README.md"]`、`inScope: ["package.json","README.md"]` | 通过（纯名称 `version bump` 跳过） |
| T3.8 | C4：acceptance 写「改 `scripts/release-metadata.test.mjs:46`，scripts/ 不在范围」 | 拒绝；把该路径加入 `inScope` 后通过 |
| T3.9 | C5/C6：verify 命令含 `node scripts/release-metadata.test.mjs`，author 的 `outOfScope` 含 `scripts/` | 创建成功 + 一条 warning；warning 出现在 `create_task` 输出与 status |
| T3.10 | 误报边界：acceptance 写 `corepack pnpm verify`、URL `https://example.com/docs/x.md`、`isolation:"worktree"`、`--out=dist/x.js` | 全部不判路径冲突；仅 C8（缺 objective）可能触发的场景另测 |

---

## 4. review 语义绑定

### 4.1 故障（t7 × t8）

t7（对 t6 的 review，verdict=pass）记录了自己读过的 30 条字节，包含 `src/tools-profile.ts`、`scripts/worktree-isolation.test.mjs`，也包含 `ENHANCED.md`、`HANDOFF.md`、`docs/worktree-design.md`、`lib/git-artifact-stamp.json`——因为 t6 的实现顺手更新了文档，绑定按「整包」收了全部路径。

t8（版本号 16→17 的纯文档/版本任务）改了 `README.md`、`README_ZH.md`、`HANDOFF.md`、`ENHANCED.md`、`package.json`、`docs/worktree-design.md`、两个 scripts 测试，并由 build 重生成 `lib/git-artifact-stamp.json`。按当前规则，`verdictDrift`（`artifactDriftDetails` 逐条比 `sha256`）把这些全判成漂移，t7 的 pass 失效 → 交付被阻断。而 t7 判定的行为（`worktree` 语义、编译产物、测试）并没有被推翻。

### 4.2 判决

- **绑定不缩水**：verdict 依旧记录它读过的全部字节（`reviewedArtifacts` 不变），审计与展示照旧。
- **漂移分级**：新增 `reviewedSemanticArtifacts?: ArtifactDigest[]`（语义子集）。`verdictDrift` / `bindsRecordedRevision` / `coversDrift` 只让语义子集驱动阻断；非语义子集的漂移降级为 advisory，出现在 status 与 delivery 的提示行里，不阻断。
- **缺失永远阻断**：`present=false`、不可读、被删除，不论分类都阻断——verdict 不能为一组已经不存在的字节背书。
- **旧记录不变**：`reviewedSemanticArtifacts` 缺失 = 按 `reviewedArtifacts` 全量比较，即当前行为。这是「旧状态行为不变」的落点，也保证现有 `quality-gates-content-bound.test.mjs` 的 #161 用例不改语义。

### 4.3 分类器（纯函数，`src/qg-paths.ts`）

```text
isDocPath(p)
  p 以 docs/ 或 release-notes/ 开头
  或 basename 以 .md / .mdx / .markdown 结尾
  或 basename 属于 LICENSE、LICENSE.txt、CHANGELOG、CHANGELOG.md、NOTICE

isGeneratedPath(p)
  basename === 'git-artifact-stamp.json'          // 由 pnpm build 重写

isSemanticPath(p) = !isDocPath(p) && !isGeneratedPath(p)

isMetadataPath(p) = p === 'package.json'          // 版本字段所在的清单文件
```

分组规则（这是「按语义路径而非整包」的定义）：

```text
semanticBindingPaths(team, review) -> string[]
  writes = reviewedLineage(team, review) 中每个写入任务的声明路径组
           （有 changedPaths 用 changedPaths，否则用它的 inScope ?? deliverables，保持目录形态）
  for 每个组 group:
      if (group 全部是 isDocPath 或 isMetadataPath)：           // 文档/版本任务
          group 全部计入语义集                                 // 它的文档就是被判的东西
      else:                                                    // 代码任务
          group.filter(p => isSemanticPath(p)) 计入语义集       // 文档/生成物是打包副作用
  union，去重；若结果为空，退回全部已绑定字节（不允许绑空集）
```

结果写进 `reviewedSemanticArtifacts`；`reviewedArtifacts` 里不在语义集的条目就是 advisory 集合（status 直接算差集，不额外持久化）。

`agent_teams_update_task` 的 review 完成加可选参数 `strict_binding: true`：把语义集强制设为全部已绑定字节（等价旧行为），供安全敏感审查使用。

### 4.4 为什么是路径分类而不是内容比对

- 内容比对（去掉 `version` 字段再算哈希）需要保存第二份摘要与归一化规则，还要处理「同一文件既是文档又是配置」的歧义；路径分类是纯函数，可单测、可解释。
- 判定的对象是行为：review 说「这个实现的行为是对的」。`docs/`、`README*`、`*.md`、`HANDOFF*`、`ENHANCED*`、构建戳的字节变化不改变行为；`src/`、`scripts/`、`lib/*.js`、`package.json` 的依赖/脚本变化会。
- 代价必须写明：代码 review 之后有人单独改了 `package.json` 的依赖，这条 pass 不会因字节漂移阻断，只出 advisory。这是可接受的，因为那次依赖改动自己是写任务，需要自己的 review 与覆盖；advisory 行保证它不会悄悄消失。
- 文档任务的 review 不受影响：它的分组全是文档 → 全量语义 → 任何字节改动照样阻断（requirements 与文档审查的严格性不降低）。

### 4.5 与 t8 场景的对应

t7 的语义集 = `src/tools-profile.ts`、`scripts/worktree-isolation.test.mjs`、`lib/tools-profile.js`（代码），advisory = `ENHANCED.md`、`HANDOFF.md`、`docs/worktree-design.md`、`lib/git-artifact-stamp.json`。t8 的改动落在 advisory 与未被绑定的路径上 → pass 保持有效，交付不再被纯文档/版本任务推翻；若 t8 之后有人改了 `src/tools-profile.ts`，漂移照旧阻断。

### 4.6 交付与展示

- `canDeclareDelivery`（返回 `{ ok, blockers, warnings }`）：advisory 漂移只进 `warnings`，绝不进 `blockers`，`ok` 保持 true；`verdictBindingIssues` 增加 `warnings` 出口（当前只有 `blockers`/`warnings` 两路，语义漂移走 blockers，advisory 走 warnings），消息形如 `advisory drift: docs/worktree-design.md, ENHANCED.md (+2 more); re-read before quoting them`。
- `qualityGateSummary` 不变（它数的是门禁开关与未被门禁的任务，与绑定方式无关）。
- `agent_teams_status`：review 行显示 `binding: semantic 4/8` 或 `binding: strict (legacy)`；有 advisory 漂移时单独一行 `Advisory drift: …`。
- delivery blocker 文案（含漂移原因的那句）只在语义漂移时出现；advisory 不进 blocker 数组。

### 4.7 向后兼容

- 旧 verdict 无 `reviewedSemanticArtifacts` → 全量严格，行为与现在逐字一致（含 t7 这类已归档记录）。
- 旧 review 任务如果被这次改动后的代码重跑交活，会写新字段（因为它是新绑定的）——这是新行为，不是迁移。
- 已被语义漂移卡住的在线团队（如果存在）不需要改 `team.json`：新建一条 `review-round-N+1` 即可，它的绑定是语义模式。
- `contractStaleness` / `workOrderWarnings` 不受影响。

### 4.8 测试场景

| ID | 场景 | 断言 |
|---|---|---|
| T4.1 | 代码 review 绑定 `src/a.ts`、`docs/a.md`、`lib/git-artifact-stamp.json`；随后改 `docs/a.md` | `deliverable` 保持 true；status 出现 advisory 行；`blockers` 为空 |
| T4.2 | 同上，随后改 `src/a.ts` | 阻断，blocker 点名 `src/a.ts` |
| T4.3 | 同上，随后删除 `docs/a.md` | 阻断（缺失永远阻断），消息含 `docs/a.md` |
| T4.4 | **t8 型**：review 绑定 `src/x.ts`+`ENHANCED.md`+`HANDOFF.md`+`docs/d.md`+`lib/git-artifact-stamp.json`；模拟版本 bump 改 `README.md`、`package.json`、上述文档、重写 stamp | pass 有效、可交付；advisory 列出文档与 stamp；`src/x.ts` 不在 advisory |
| T4.5 | 文档任务的 review（分组全是 `.md`）绑定 `docs/spec.md`；随后改它 | 阻断（分组全文档时全量语义） |
| T4.6 | `strict_binding: true` 的 review 绑定代码+文档；随后改文档 | 阻断（显式选择旧行为） |
| T4.7 | 旧 verdict（无 `reviewedSemanticArtifacts`）+ 改文档 | 阻断，与当前实现完全一致 |
| T4.8 | 新文件落在 `docs/` 目录 scope 下（review 用 `inScope` 兜底声明了 `docs/`） | advisory，不阻断；新文件落在 `src/` 目录 scope 下则阻断 |

---

## 5. 四项的最小改动面

统计口径：只列需要改的源文件与测试文件；`lib/` 由 build 生成，禁止手改。

### ① `rerun_cwd`

`src/rerun.ts`（cwd/base 参数与错误）、`src/qg-paths.ts`（`normalizeWorkspaceDir`）、`src/types.ts`（两处可选字段 + `Task.rerun` 扩展）、`src/state.ts`（持久化校验）、`src/tool-create.ts`（参数与回显）、`src/tool-create-task.ts`、`src/tool-amend-task.ts`（字段）、`src/tool-update-task.ts`（completion 基址）、`src/tool-land.ts`（land 基址）、`src/tool-status.ts`（显示）、`scripts/rerun-checks.test.mjs`（T1.1-T1.8）。

### ② repair scope

`src/qg-findings.ts`（`repairScopeFromFindings` 改签名与规则；`stripLineAnchors` 保留）、`src/qg-follow-up.ts`（新推导、`basis`、排除、拒绝生成分支、生成前自检）、`src/qg-paths.ts`（复用匹配，必要时加 `coversAny`）、`src/types.ts`（`scopeBasis`、`excludedFindingIds`）、`src/tool-status.ts`（显示 basis 与 excluded）、`scripts/quality-gates-repair-scope.test.mjs`（改写 1 条、补夹具）、`scripts/quality-gates-repair-wiring.test.mjs`（端到端）、`scripts/quality-gates-work-order.test.mjs`（contractSnapshot 仍用派生 scope）。

### ③ work 合同校验与 amend

`src/qg-contract.ts`（`validateContractCoherence`、放开 work amend、amend 后复检）、`src/qg-paths.ts`（`scopeOverlap` 双向相交，`inScopeOverlap` 改为调用它）、`src/qg-create-completion.ts`（创建时调用）、`src/tool-create-task.ts`（`verify_writes`、warning 回显）、`src/tool-amend-task.ts`（work 可改、`verify_writes`、warning 回显）、`src/types.ts`（`verifyWrites`、`contractWarnings`）、`src/state.ts`（校验）、`src/tool-status.ts`（`Contract warnings:` 行）、`scripts/quality-gates-amend.test.mjs`（work 断言改写）、`scripts/quality-gates-tdd.mjs`（如涉公共夹具）。

### ④ 语义绑定

`src/qg-verdict.ts`（`semanticBindingPaths` 接入 `bindReviewToRevision`、drift 分级、`coversDrift`）、`src/qg-paths.ts`（`isDocPath`/`isGeneratedPath`/`isMetadataPath`/`isSemanticPath`）、`src/qg-delivery.ts`（advisory 汇总、blocker 过滤）、`src/types.ts`（`reviewedSemanticArtifacts`）、`src/state.ts`（可选字段校验）、`src/tool-update-task.ts`（`strict_binding` 参数）、`src/tool-status.ts`（binding 行）、`scripts/quality-gates-content-bound.test.mjs`（新增 T4.1-T4.8，原有 #161 用例不动）、`scripts/quality-gates-verdict-scope.test.mjs`（目录 scope 分类）。

### 新增测试文件（已按 t14 决定取消）

T1.2/T1.4/T1.5/T2.6/T3.1/T3.2/T4.4 这些跨模块场景没有单独建 `scripts/quality-gate-hardening.test.mjs`，而是分散补进现有 verify 链覆盖的文件：`rerun-checks.test.mjs`（T1.x）、`quality-gates-repair-scope.test.mjs`（T2.x）、`quality-gates-amend.test.mjs`（T3.x）、`quality-gates-content-bound.test.mjs`（T4.x）。这样不用改 `package.json` 的 verify 链。

---

## 6. 允许修改 / 禁止修改的文件

### 允许修改（实现任务）

```text
agent-teams-plugin/src/types.ts
agent-teams-plugin/src/state.ts
agent-teams-plugin/src/rerun.ts
agent-teams-plugin/src/artifacts.ts            # 仅在需要时（本次规格未要求改它）
agent-teams-plugin/src/qg-paths.ts
agent-teams-plugin/src/qg-contract.ts
agent-teams-plugin/src/qg-create-completion.ts
agent-teams-plugin/src/qg-findings.ts
agent-teams-plugin/src/qg-follow-up.ts
agent-teams-plugin/src/qg-verdict.ts
agent-teams-plugin/src/qg-delivery.ts
agent-teams-plugin/src/tool-create.ts
agent-teams-plugin/src/tool-create-task.ts
agent-teams-plugin/src/tool-amend-task.ts
agent-teams-plugin/src/tool-update-task.ts
agent-teams-plugin/src/tool-land.ts
agent-teams-plugin/src/tool-status.ts
agent-teams-plugin/scripts/rerun-checks.test.mjs
agent-teams-plugin/scripts/quality-gates-repair-scope.test.mjs
agent-teams-plugin/scripts/quality-gates-repair-wiring.test.mjs
agent-teams-plugin/scripts/quality-gates-work-order.test.mjs
agent-teams-plugin/scripts/quality-gates-amend.test.mjs
agent-teams-plugin/scripts/quality-gates-content-bound.test.mjs
agent-teams-plugin/scripts/quality-gates-verdict-scope.test.mjs
agent-teams-plugin/docs/quality-gate-hardening.md            # 本规格，仅由本任务写
agent-teams-plugin/docs/quality-gates.md                     # 规格同步，建议单独任务
```

### 禁止修改

```text
agent-teams-plugin/package.json        # 版本号与 scripts 都不在本轮
agent-teams-plugin/README.md
agent-teams-plugin/README_ZH.md
agent-teams-plugin/README*             # 含其它 README 变体
agent-teams-plugin/release-notes/
agent-teams-plugin/lib/                # tsc/tsdown 产物，只能由 pnpm build 重写
agent-teams-plugin/lib/git-artifact-stamp.json
agent-teams-plugin/templates/          # 分发包模板，含自己的清单
agent-teams-plugin/docs/releases/      # 历史归档
.agent-teams/                          # 团队运行状态，只读诊断，不能手改
node_modules/、.dsh/
官方 DSH checkout
```

理由：这四项是门禁本体修复，不伴随版本发布；一旦顺手 bump 版本，`verify:readme`、`verify:distribution`、`verify:release` 会连锁要求同步四处硬编码（t8 的成本），把一次修复变成发布任务。版本收口另开任务。

---

## 7. 实现任务的验证方式

```text
corepack pnpm build
node --test scripts/rerun-checks.test.mjs
node --test scripts/quality-gates-repair-scope.test.mjs scripts/quality-gates-repair-wiring.test.mjs scripts/quality-gates-excluded-scope.test.mjs scripts/quality-gates-amend.test.mjs scripts/quality-gates-content-bound.test.mjs scripts/quality-gates-verdict-scope.test.mjs scripts/quality-gates-work-order.test.mjs
corepack pnpm verify
node scripts/real-data-baseline.mjs
```

- `corepack pnpm verify` 需要 `pnpm` 在 PATH；本机环境若不满足，先按仓库现有方式补齐（不要把环境特例写进任务合同）。
- `real-data-baseline.mjs` 必须继续输出「基准一致：行为与原始版本完全相同。团队 52 个，任务 335 个，启用门禁 8 个。」——新字段全部可选、全部只在显式传入时才改变行为，这是它的前提。
- 完成时 `changedPaths` 必须落在 §6 的允许清单内；`lib/` 的改动是 build 的正常产出，随构建入账，不算越界，但不得手工编辑。

## 8. 已知限制与不做的取舍

| 不做 | 理由 |
|---|---|
| 不给 `work` 加必填契约 | 会破坏旧团队与 baseline；裸 work 保持「无门禁」语义，只在带契约时校验 |
| 不从 verify 脚本内部推断依赖 | 静态检查看不到脚本里的路径；用 `verify_writes` 显式声明，检查只对声明负责 |
| 不支持任务内多 cwd | 一个 verification 任务一个目录；跨目录拆任务，保持「一条命令一个可复现环境」 |
| 不引入 `rerun_env` | 环境属于执行环境，不属于合同；文档记录该限制 |
| 不回溯重算旧 verdict 的语义集 | 旧记录必须逐字保持旧行为；需要语义模式就新建一轮 review |
| 不自动修 `docs/` 与 `package.json` 的 advisory 漂移 | 交付不阻断，advisory 行提示重读；判定行为的字节才是阻断依据 |

## 9. 未决问题（已有默认，Captain 可否决）

1. `docs/quality-gates.md` 的规格同步是否并入实现任务？**默认**：另开文档任务，实现任务只改代码与测试。
2. `verify_writes` 是否进入交付视图与 claim brief？**默认**：进 status 与 claim brief（成员需要知道验证会改哪些文件）。
3. 旧在线团队被旧式漂移卡住时，是否提供重绑工具？**默认**：不提供，靠新建 `review-round-N+1`。
