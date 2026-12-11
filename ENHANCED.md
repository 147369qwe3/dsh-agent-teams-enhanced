# 增强构建说明

本文件记录 `@local/dsh-agent-teams-enhanced` 相对上游 AgentTeams 的改动、安装步骤和证据边界。上游项目是 NanmiCoder 的 `dsh-agent-teams`，本构建派生自其 `0.1.30` 版本，沿用 MIT 许可。

## 定位

这是一个**私有本地构建**。`package.json` 里 `private: true`，`publishConfig.access` 是 `restricted`，`publishConfig.tag` 是 `next`。它不发布到 npm，也不发布到任何镜像站；分发形式是本地 tarball。

代码主体、上游 14 个 `agent_teams_*` 工具、协议文本、状态模型和 Web 面板都来自上游；增强层另加一个只读的 `agent_teams_find_expert`，合计 15 个业务工具。增强层改的是九类事：

1. 同一个进程里不能同时挂两个 AgentTeams —— `src/activation-guard.ts` 在 `apply()` 首句拒绝。
2. 用户不必手工粘贴模板 JSON —— `scripts/cordis-patch.mjs` 在构建期合并三套模板。
3. 消息来源要写清是哪一份构建写的。
4. 评审门禁的文案要与实际实现一致。
5. 质量门禁的修正：评审链允许「已被完成 repair 覆盖的失败祖先」，活动祖先仍拒；作者排除集合与评审覆盖集合分开；命令证据的 `exitCode` 必须是安全整数且在写盘前拒绝；替代验证之后必须有新的 review 覆盖。第二轮独立复审又补了七处：绑定集按每个 write 累加，声明了 inScope 却没有 `changedPaths` 的祖先不再让补救路径不可满足；排序依赖不贡献被评审的字节；卡住的 review 给出可操作原因；祖先在评审创建后失败仍可继续；repair 的 `sourceTaskId` 在创建期就必须是 implementation 或 repair；历史记录里的 failed 依赖会复核；重复 task id 在写盘前就被拒。细节与实测见仓库根目录的 `docs/quality-gates.md`。
6. 门禁不再沉默：队里只要出现质量 kind，门禁就生效，`create` 的返回和 `agent_teams_status` 都写明开关与计数；全部任务都是 `kind=work` 的团队，交付视图明说「没有被证据检查过」。`verdict` 收窄到 `review` / `requirements`——写在不绑定证据的 kind 上会被拒绝，并指出该改 `kind=review` + `reviewedTaskId` 还是 `kind=verification`；`create_task` 遇到复核类主题仍省略 `kind` 时给一次提示。触发这处的实测是：四天里 11 支团队、75 个任务全部 `kind=work`，门禁一次都没被触发过。
7. 专家人设：`agent_teams_find_expert` 只读检索本地 Agency 索引，成员可用 `expert` 字段绑定一位专家，人设只取「身份与记忆 / 核心使命」下 3–5 条要点。
8. 计划变更与收尾有据可查：`create_task` 的 `supersedes` 只能指向已取消/失败的任务，被替换的 id 随任务持久化并在 `status` 显示 `replaces …`；全部任务终态时 `status` 打印 `Closing:`，提示归档或点明仍被什么阻断；给受限成员派需要写文件或跑 `verify` 的活，`create_task` 返回 `policy_check` 说明策略与契约不匹配。触发这三处的是两次实测：一支团队取消两个任务后按新 id 重开、过程无迹可循；一支团队 17 个任务全部终态却留在 `running`；我自己两次把写任务派给只放行 `read`/`glob`/`grep` 的成员，成员直到交证据时才撞墙。

9. 归档自带可读摘要：`agent_teams_delete` 归档后在同一目录写一份 `summary.md`，列出这个团队的质量门禁状态、任务与判定、评审发现、证据命令与改动文件，事后不必解析 `team.json`。摘要是纯函数渲染、有长度上限；写失败只丢摘要，不会让已经完成的归档失败。

10. 结构化交接单（阶段三③，学 OpenAI Agents SDK 的 handoff input_type）：`reassign_task` 新增可选 `handoff` 信封（done/remaining/pitfalls），至少一条非空、空白拒绝；随任务持久化并记录 from/at，注入继任者的派工提示词（Contract 段 `Handoff brief from …`），`status` 可见；下一次不带信封的改派会清除旧简报，避免过期信息误导。测试在 `scripts/handoff-envelope.test.mjs`（3 项）。

11. 零信任验收重跑（阶段四②，学 goal-loop 的门控自检，只搬这一个机制）：`agent_teams_create` 新增可选 `rerun_checks`（默认关）。开启后 verification 任务交活时，插件在主工作区**自己重跑** commandsRun（每条 120 秒超时），实际退出码与成员自报对不上即打回、任务不算完成；通过则把重跑记录持久化到 `task.rerun` 并在 `status` 可见。关闭时行为与旧版完全一致（真实数据基准逐字一致）。测试在 `scripts/rerun-checks.test.mjs`（6 项）。

12. worktree 隔离与落地（阶段四①，按 `docs/worktree-design.md` 施工）：`agent_teams_create` 新增可选 `isolation:"worktree"`（默认关；要求 workspace 是 git 仓库且工作树干净，状态目录应被 gitignore）。开启后默认每个新派成员 spawn 进独立 git 副本（分支 `teams/<团队>/<成员>`，副本在状态目录 worktrees/ 下），首条派工提示词注明副本身份并要求收工前把工作 commit 到分支；新建副本可用 `worktree_include` 参数和已提交的 `.worktreeinclude` 补种被 gitignore 的本地前置（合并去重、路径校验、缺失跳过、复用副本不重复）。新工具 `agent_teams_land`（队长专用，第 17 个工具）：先查成员副本是否干净（有未提交改动则拒绝并列出文件，主树和副本都不动）→ 合并成员分支回主工作区 → 在主树重跑该成员已完成 verification 的证据命令 → 全过才给任务打 landedAt/landedCommit；冲突中止合并、验收失败回滚合并，分支始终保留；合并失败但没有冲突时（缺 git 提交身份、hook 拒绝）返回 git 原始报错，不再一律报"冲突"。归档时已合并且副本干净的清理，未合并或有未提交改动的分支保留并写进 summary.md 与返回。隔离团队里只读或需要共享状态的成员可显式声明 `worktree:false`（create 的 inline plan 或 `agent_teams_add_member`）：派工跳过 `ensureWorktree`、不建副本，直接跑在团队共享主工作区，派工提示词改用「Shared main workspace」段；`agent_teams_status` 对隔离团队每个成员标 `worktree:"copy"` 或 `"main"`；`agent_teams_land` 对该成员返回 "runs in the shared main workspace; land is not applicable" 且不改主树；非隔离团队传该标志在 create/add_member 阶段被拒绝（那里所有人本来就在主工作区）。测试在 `scripts/worktree-isolation.test.mjs`（21 项，真实 git 仓库）。

前三类属于分发与互斥，后九类属于门禁语义、默认上线、专家人设、计划轨迹、归档摘要、交接语义、验收重跑与工作区隔离。

## 专家人设（`expert` 字段）

给队员配一位对口专家时，不需要复制整篇人设：

- `agent_teams_find_expert`：只读检索部署里的 Agency 索引，按关键词打分返回 slug、名称、部门与描述，不调模型、不写文件。没有索引时返回 `problem` 而不是空列表成功。
- 建队 `create` 的 `plan.members[].expert` 或后续 `add_member.expert` 接受这些 slug。写入人设时取该专家原文里「身份与记忆 / 核心使命」下的 3–5 条要点，加上名称、部门与一句话描述，合计不超过约 1200 字；正文其余章节不注入。
- **未知 slug 在建队前就拒绝**（`unknown expert "x". Did you mean: …?`），不写任何团队目录；但索引在团队创建后才消失时，成员照常启动，只是不带专家段——避免一个数据目录搬走就让已有团队全跑不起来。
- 成员记录新增可选 `expert` 字段，随 `team.json` 持久化，`agent_teams_add_member` 与 `create` 的输出都会回显，便于确认「这一位到底用没用上专家」。

对应实现：`src/experts.ts`（索引读取、打分、解析、要点提取）、`src/members.ts` 的 `expertPersonaBlock`、`src/tools.ts` 的 `agent_teams_find_expert` 与两处建员校验、`src/profiles.ts` 的 `expert` 白名单。测试在 `scripts/expert-injection.test.mjs`（13 项，含缺失索引、去重、大写/中文检索、未知 slug 拒绝、摘要截断、索引消失后仍可启动）。

## 标识与互斥

| 项 | 上游 | 本构建 |
| --- | --- | --- |
| 包名 | `@nanmicoder/dsh-agent-teams` | `@local/dsh-agent-teams-enhanced` |
| 宿主行 id | `agent-teams` | `agent-teams-enhanced` |
| 状态目录默认值 | `.agent-teams` | `.agent-teams-enhanced` |
| 消息来源包装名 | `@nanmicoder/dsh-agent-teams` | `@local/dsh-agent-teams-enhanced` |
| 路由前缀 | `dsh-agent-teams` | `dsh-agent-teams`（未改） |
| 系统提示节名 | `agent-teams:usage` | `agent-teams:usage`（未改） |
| Slash 命令名 | `agent-teams` | `agent-teams`（未改） |

路由前缀、提示节名和命令名保持原样，是刻意的选择：三者属于协议表面，改名会连带影响客户端标签页 id、提示节顺序和用户已经形成的输入习惯。互斥靠宿主行 id 与状态目录，不靠改名。

客户端还有一个看起来像漏改的地方：`src/client/WorkspaceActivity.tsx:15` 的 `TEAM_TAB_ID` 仍是 `@nanmicoder/dsh-agent-teams/activity`。它不是一个漏网的上游名，而是侧栏槽位的稳定键，用来在多会话之间保持同一个标签的位置与折叠状态；真正决定客户端 bundle 模块 id 的是 `tsdown.config.ts:55-57`，那里从 `package.json` 读包名，重建后自然变成新名字。保持这个键不变，已打开的会话不会因为改名而丢掉侧栏状态。

工具名 `agent_teams_create` 等一律不改。成员侧和队长侧的 schema、`attempt_id` 语义、`team.json` 结构都依赖这套词表。

## 安装

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm pack
dsh plugin --profile web add ./local-dsh-agent-teams-enhanced-0.1.30-enhanced.22.tgz
```

把 `web` 换成实际使用的 profile。安装后停止并重启该 profile 的 Harness 进程，再刷新浏览器。

不要用裸包名安装：`@local/dsh-agent-teams-enhanced` 没有 registry 条目，`dsh plugin add` 必须收到 tarball 路径。

如果上游 `agent-teams` 仍在启用，本构建不会挂载成功，而是在挂载前报错，指出具体是哪几个工具名已被占用。解决办法是停用另一份 bundle、完整重启宿主，然后只启用一份。

## 激活前校验

`src/activation-guard.ts` 在 `apply()` 的第一条语句执行，早于读取配置、注册工具、写入状态和注册 Web 路由。

- `findOccupiedTeamTools(lookup, names)` 逐个查 `ctx.tools.get(name)`，返回已占用的名字，顺序与 `TEAM_TOOL_NAMES` 的声明顺序一致。
- `assertNoTeamToolConflict(lookup, names)` 在结果非空时抛出错误，消息里带占用数量和名字列表，并给出两条出路：停用另一份 bundle，或卸掉本构建的另一份副本。
- 检查只看名字是否已被占，不判断占用者是谁。宿主注册表的重复拒绝仍是最后一道防线，这一层只是把失败提前到没有副作用的位置。

## 宿主补丁与模板合并

`scripts/cordis-patch.mjs` 在构建期读取 `templates/{dev-general,code-review,research}.json` 和 `package.json`，生成完整的 `cordis.patch.yml`：

1. 先写一条覆盖行，按 id 与包名禁用上游 `agent-teams`。补丁里的 `name` 是匹配断言，不是重命名；上游不存在时该行会被跳过并给出警告。
2. 再写一条独立 `insert`，插入 `agent-teams-enhanced`，包名取 manifest 的 `name`，配置里带 `stateDir`、`memberProvider: spawn`、`memberMaxDepth: 0`、`maxMembers: 8`、`slashCommand: true`、合并后的 `toolPolicies` 与 `profiles`。

合并规则：

- 三份模板的 `toolPolicies` 按 key 合并。同名策略取值完全相同就去重留一份；取值不同则构建失败，错误里点名两份模板，不让其中一份悄悄胜出。
- `profiles` 同名同理：完全相同去重，不同即失败。
- 成员引用的 `tool_policy` 必须在合并结果里存在，否则失败。
- seed 任务的 `assignee` 必须属于该 profile 的成员，`dependencies` 只能引用同批任务且不能成环，任务缺 `subject` 直接失败。
- `provider`、`model`、`reasoning_effort`、`fallback`、`sessionId`、`attemptId`、`apiKey`、`token`、`password` 属于机器或账号相关字段，出现在模板里一律拒绝。
- 输出按固定键序与固定缩进生成，不带时间戳和绝对路径；同样的输入每次得到逐字节相同的文件。`node scripts/cordis-patch.mjs --check` 用于确认磁盘上的补丁与模板、manifest 仍一致。

生成的 YAML 只用 JSON 风格的双引号标量，因此不需要额外的 YAML 依赖，任何 YAML 1.2 解析器都能读。

三份模板合并后的形态：

| Profile | 规划方式 | 成员 | 固定任务 |
| --- | --- | --- | --- |
| `dev-general` | `captain` | `analyst`、`implementer`、`verifier`、`reviewer` | 无，由队长按仓库生成 |
| `code-review` | `seed` | `correctness`、`risk`、`arbiter` | `correctness`、`risk` → `consolidate` |
| `research` | `seed` | `primary`、`counter`、`synthesizer` | `scope` → `primary`、`counter` → `synthesis` |

策略 `at-local-read` 保留 `read`、`glob`、`grep`；`at-web-research` 在此基础上加 `web_search`、`web_fetch`。四个协调工具始终会被自动加入 allow 列表，队长专属工具始终被拒绝。

`dev-general` 与 `code-review` 的协议文本已按实际实现改写：`kind=review` 必须填 `reviewedTaskId`，目标任务必须是同队未完成的 implementation/repair，依赖图里要有这条边，评审人不能是实现者本人，也不能出现在被评审任务的 `writeAuthors` 里。claim、reassign、完成三个阶段都会校验，不满足时当场拒绝，不再写成“团队纪律”。

三份模板文件本身没有版本字段，`src/profiles.ts` 和 `src/index.ts` 里 `profiles` 的 zod schema 也不校验版本。宿主按 schema 校验的是 profile 的内容（成员、策略引用、任务契约），不比对插件版本，所以模板源自上游 `0.1.30`、构建版本是 `0.1.30-enhanced.22` 这件事不会让安装或激活失败。整套路径上唯一的版本断言在 `templates/validate.mjs:16`（`manifest.version === '0.1.30'`），它对着被检查包自己的 manifest 断言，所以那份上游文件保持原样没改，本构建另用 `scripts/template-profiles.test.mjs` 对同一批模板跑同样的检查。

## 消息来源身份

`src/harness-compat.ts` 里，包装名改为本构建的包名。原因是 v3→v4 会话格式迁移只保留 `plugin` 字符串作为生产者身份：`plugin:<name>`。如果继续上报上游包名，本构建写的消息会被归到一份它并不是的构建上，按包名过滤的工具和面板就看不到这些消息。

同时新增 `isAgentTeamsSource(source)` 作为共享读取入口：它接受 `agent-teams`、`agent-teams-command`，以及包装名等于本构建或上游的 `plugin` 来源。这里刻意不做 `kind === 'plugin'` 的宽松判断——在 v3 之前的宿主上，所有插件都写同一个 `kind`，放宽会把别人的消息当成自己的。

上游包名保留为常量 `UPSTREAM_AGENT_TEAMS_PLUGIN_NAME`，只用于读取历史会话；本构建不写这个值。

## 版本与发布通道

版本号 `0.1.30-enhanced.22` 由 `scripts/release-metadata.mjs` 解析：`enhanced` 后缀表示“派生自某个已发布上游版本的本地构建”，映射到预览通道 `next`，不会被当成稳定版。`0.1.16-dev.1`、`0.1.16-alpha.01`、末尾带换行的版本、`v0.1.16`、`0.1` 仍然照旧被判为非法。

新增一条约束：`private: true` 的包不能声明 `publishConfig.access = "public"`。

`scripts/readme-version.mjs` 的安装版本检查改为从 manifest 读包名，不再写死上游名。README 里写死的安装版本必须等于当前版本或 `latest`；提到其它已发布版本时必须走 release-notes 链接，否则检查失败。

## 医生脚本

`scripts/doctor.mjs` 检查的是它自己所在的这个包，所以包名从 `package.json` 读取并导出为 `PLUGIN_PACKAGE_NAME`，不再写死上游名。改名后如果仍用字面量，诊断会把“已安装”误报成“缺失”。

## 哪些脚本仍写上游名

改名后剩下一批 `@nanmicoder/dsh-agent-teams` 字面量。它们分两类，只有第二类是问题。

**读上游发布通道，保留上游名是对的。** 这些脚本问的是“npm 上那个包现在是什么状态”，答案本来就不该是 fork 名：

- `scripts/upgrade-status.mjs`：`PUBLISHED_PACKAGE` 固定上游名与其 `latest` 路径，`fetchUpgradeStatus` 只允许探测这一份身份，传入别的名字直接报错。同文件的 `LOCAL_PACKAGE_NAME` 从本包 manifest 读取，用于校验“交进来的 manifest 是不是我自己”。两者不可混用——先前用一个字面量同时承担两件事，结果改名后的仓库对着自己的 manifest 报“身份不匹配”。
- `scripts/check-install-channel.mjs`：`PUBLISHED_PACKAGE_NAME` 是上游名，因为这个探针要验证的是“registry 会不会在冷却期内挑中旧版本”，本构建根本没有 registry 条目。包名已提成参数，显式传本构建的名字会得到一条说明性错误（“私有本地构建，没有发布通道可探”），而不是一条读起来像策略问题的解析失败。
- `scripts/cordis-patch.mjs` 的 `UPSTREAM_ROW.name`：补丁覆盖行里的 `name` 是匹配断言，指向被禁用的那一个包，不是自我描述。注释已写明它与 manifest 名不同。
- `scripts/harness-source-verify.mjs`：文件头已写明“UPSTREAM RELEASE ONLY”，`pluginName` 是硬编码的上游名，也不接受六个身份参数。它不在本构建的验收链上，报告不能当作分支已通过的证据。要让它支持分支，需要另做一次改造，而不是换个默认值。

**已改为从 manifest 取值的：** `scripts/doctor.mjs`、`scripts/release-metadata.mjs`、`scripts/readme-version.mjs`、`scripts/upgrade-status.mjs` 的本地身份、`scripts/harness-model-benchmark.mjs` 的产物身份。最后一份单独说明：它对比的两个 tarball 一个是上游基线、一个是本构建候选，本来就带不同包名，所以不能再写死一个名字。身份判断收到 `scripts/harness-artifact-identity.mjs`：接受“本构建 + 上游”这一对，其余仍然报错，宿主行 id、状态目录和 `node_modules` 下的作用域目录都按实际包名推导，不会把候选装进上游的目录里。

**测试里的上游字面量是断言值，不该动。** 这些位置写上游名，是为了确认“上游那一份仍然被正确处理”：

- `scripts/distribution-identity.test.mjs`：断言 `UPSTREAM_AGENT_TEAMS_PLUGIN_NAME` 的值。
- `scripts/readme-version.test.mjs`：用 `@nanmicoder/dsh-agent-teams@0.1.17` 证明安装版本检查已不再把这个规格当成自己。
- `scripts/harness-runtime-identity.test.mjs`：上游身份的空跑对照，以及“运行时装的是上游包”时分支应拒绝的场景。
- `scripts/harness-validation.test.mjs`：构造上游包目录以验证诊断。
- `scripts/verify.mjs`、`scripts/verify-package.mjs`：注释里说明覆盖行的 `name` 指的是另一个包。

## 证据状态

以下结论有实际执行记录：

离线、纯脚本层面：

- `node scripts/activation-guard.test.mjs`：7 项通过。
- `node scripts/cordis-patch.test.mjs`：13 项通过，含字节稳定性、冲突拒绝、悬空引用拒绝、禁用行与插入行结构。YAML 通过宿主自带的 `yaml` 解析器回读验证，未为此新增依赖。
- `node scripts/template-profiles.test.mjs`：9 项通过。这是设计目录 `templates/validate.mjs` 里 `0.1.30` 版本断言的适配器，那个断言保持原样未改。
- `node scripts/distribution-identity.test.mjs`：6 项通过。
- `node scripts/release-metadata.test.mjs`：9 项通过。
- `node scripts/readme-version.test.mjs`：10 项通过。
- `node scripts/compatibility.test.mjs`：17 项通过。
- `node scripts/harness-runtime-identity.test.mjs` 与 `harness-runtime-platform.test.mjs`：合计 14 项通过。
- `node scripts/upgrade-status.test.mjs`：8 项通过，含“改名后的构建校验自己的 manifest”和“探测只读上游声明的那一份身份”。
- `node scripts/check-install-channel.test.mjs`：2 项通过，用随附 pnpm 11.28.5 完成真实 registry 解析（冷却期内选中旧版本、到期后选中新版本），并验证本构建的包名被当场拒绝。需要 `DESKTOP_PNPM_CLI`。
- `node scripts/harness-artifact-identity.test.mjs`：5 项通过。
- `node scripts/harness-validation.test.mjs`：13 项通过，含“每个必需场景逐项复核而非只看汇总标志”与“同一场景的重复运行被拒”。
- `node scripts/readme-version.mjs`：输出 `README version references match 0.1.30-enhanced.22`。
- `node scripts/cordis-patch.mjs --check`：输出补丁与 manifest 及三份模板一致。
- `node scripts/verify-events.mjs`：9 项通过。mock loader 把 `@deepseek-ai/dsh-session` 换成只声明 3 类 harness 事件的桩，据此钉死「本 fork 的 12 类 `agent-teams/*` 事件在未识别 harness 上全部跳过、已识别事件照写、`session.append` 抛错不外泄、captain session 回退」，另有 `src/event-types.ts` 的 union 漂移守卫（V7）。
- `node --test scripts/attempt-retention.test.mjs`：10 项通过（R1–R9 与 R9b）。R1 在修复前失败（attempt `2`、重复 dispatch），覆盖「唤醒后 attempt 号保留」；R3/R4/R5/R9/R9b 覆盖「空闲未完成 attempt 只通知一次」与 steer 成功/失败两种投递结局。

构建与全仓：

- `pnpm build` 与 `pnpm typecheck` 退出码 0。`lib/client.js` 重建后注册名即为本包名，`lib/harness-compat.js` 已导出两个插件名常量，早前记录的两处「重建前预期失败」随之消失。
- `pnpm verify` 退出码 0，末行为 `Git artifacts match source and build settings.`；F 系列定稿后重新 build、重跑 `pnpm verify:quality-gates` 与 `pnpm verify`，仍均为退出码 0。
- 九个质量套件：F 系列新增 7 条后为 96 项，93 通过，3 项跳过（POSIX `chmod` 与符号链接权限探针，在 Windows 上不成立），0 失败；本轮再加 `quality-gates-verdict-scope.test.mjs` 8 项与 `quality-gates-plan-trail.test.mjs` 5 项，合计 110 项、106 通过、3 跳过、0 失败；第二轮对齐后按 `verify:quality-gates` 的 12 个测试文件实测 139 项、136 通过、3 跳过、0 失败。
- 第五轮（四处门禁强化，2026-12-05）：8 个测试文件新增/改写 113 个用例（`node --test` 逐文件全通过）；`corepack pnpm build`、`corepack pnpm verify` 退出码 0（`verify` 需 `PATH=D:\dsh开发\_realtest\_shim` 前缀）；`node scripts/real-data-baseline.mjs` 退出码 0，仍输出 52 团队 / 335 任务 / 8 个启用门禁。规格与 33 条测试场景在 `docs/quality-gate-hardening.md`。第六轮按复审 f1–f10 收尾后同一批命令仍全绿。
- 第二轮核心门禁独立复审：A、B、D、E18 关闭，C 主体关闭；复审者用四条突变把对应测试改红，另写外部反例探针报出 F1..F7。F1..F7 修完后，父会话用同一批外部探针在最终 `lib/` 上复跑：目录/单文件 inScope 均 `ok:true`，排序分支不再被绑进 verdict，`reviewBlocker` 给出可操作原因，指向 review 的 repair 被创建期拒绝，评审创建后祖先失败的链路可 claim、完成并 `ok:true`。
- 严格 UTF-8 检查：`src/`、`lib/`、`scripts/`、`docs/` 下所有 `.ts/.js/.mjs/.md` 用 `TextDecoder('utf-8',{fatal:true})` 解码通过，替换型字符数为 0。

真实宿主（隔离 `DSH_HOME`，宿主 `0.2.2-rc.1`）：

- `dsh plugin add` 装本 tgz 成功；安装树 25 个 `lib/*.js` 与源目录构建产物逐个 SHA256 相等。
- 启动后 `/plugins/dsh-agent-teams/state` 与 `?summary=1` 返回 200，白名单内三张图片返回 200 且字节数固定，白名单外返回 404。
- 与上游同时启用时被 `assertNoTeamToolConflict` 在 `apply` 首句拒绝，报 15 个工具名已被占用，宿主继续运行，且未创建任何状态目录。
- `dsh plugin remove` 后恢复为上游单一启用，`--dump-config` 与 state 路由均正常。
- `node scripts/doctor.mjs --host-root <宿主安装目录>` 退出码 0，输出 `Dependency inspection passed.`

以下**没有**验证，不要当成已验证：

- 没有在图形界面里手动操作过本构建的工具按钮，没有跑真实模型的端到端团队流程。宿主侧验证只到 HTTP 路由与启动/卸载层。
- `scripts/harness-model-benchmark.mjs` 的改动只做了身份层的纯脚本测试，真实模型基准没有跑。
- 没有发布任何 tarball 或 registry 包；候选 tgz 只在本地。
- 宿主构建依赖 `0.2.1-rc.2`（`devDependencies` 与 `compatibility.json` 的 `recommendedHost` 都锁它），本机实际运行的宿主是 `0.2.2-rc.1`。后者在 `compatibility.json` 里属 `supportedHosts` 的 `preview` 轨，装机、状态路由与 `doctor` 都在该版本上通过；真实模型的端到端流程仍未跑。`0.2.2-rc.3` 及更新版本未验证。
  2026-12-10 复核：这两件事并存不是笔误。把 `recommendedHost` 直接改成 `0.2.2-rc.1` 会让 `scripts/release-metadata.mjs:27`「稳定版必须以推荐宿主为开发基线」与 25 个 `devDependencies` 打架，`scripts/release-metadata.test.mjs` 当场变红；要么连依赖一起升（有破坏 API 的风险），要么就维持「推荐版本 = 开发基线，实际运行版本 = 预览轨已验」。本构建取后者。
- `scripts/harness-source-verify.mjs` 仍面向上游包身份，其成功结果不证明本构建可用。

`scripts/verify.mjs` 与 `scripts/verify-package.mjs` 中原先断言“补丁里的包名等于包名”和“scoped 包必须公开”的两处，已按新形态改为：补丁插入行的包名等于 manifest 包名、补丁先禁用上游行、`files[]` 同时包含 `lib`、`cordis.patch.yml` 与 `templates`、私有包不得声明公开访问。这些是断言口径的修正，不是放宽。

## 门禁部分的改动位置

质量门禁的修正落在 `src/quality-gates.ts`、`src/tools.ts`、`src/state.ts`、`src/scheduler.ts` 与对应测试：

- `quality-gates.ts:495` `supersedingRepair` 允许被已完成 repair 覆盖的失败祖先进入评审链，`:533` 活动祖先仍拒，`:526` 未知作者给出可定位诊断。
- `quality-gates.ts:404` `authorLineage` 与 `:449` `reviewedLineage` 分离两套集合；前者沿 `dependencies` 与 `reviewedTaskId`/`sourceTaskId` 收集作者，后者只覆盖显式目标及其修复链。
- `quality-gates.ts:1837` `reviewCoverageIssue` 返回具体未覆盖路径而不是裸布尔，`:1922` 去重后拼进 blocker。
- `quality-gates.ts:1949-1956` 要求替代验证之后存在 `createdAt >= replacement.updatedAt` 且依赖闭包含该验证的新 review。
- `tools.ts:2769` 用 `Number.isSafeInteger` 校验 `exitCode`，`state.ts:330` `assertWritableTeam` 在写盘前拒绝，`tools.ts:2000`/`:2067` 是调用点，`quality-gates.ts:2411` 让附加证据的报错点到具体字段。
- 第二轮 `F1..F7`（行号以定稿源码为准）：`quality-gates.ts:1505` `verdictScopePatterns` 只从 `reviewedLineage` 取路径，并按 write 累加——有 `changedPaths` 的写贡献具体文件，没有的写贡献它声明的 inScope/deliverables；`:1900` 把目录未绑定的文案改成 `which this verdict never bound`，不再说盘上无法枚举。`:581` `failedDependencyError` 只为本链内 completed repair 已覆盖的 failed 依赖留一个窄例外；`:598` `reviewWriteStateError` 与 `:612` `reviewBlocker` 让卡住的 review 给出可操作原因；`:1555` `repairCoversDependency` / `:1586` `pendingWriteDependencies` 接入 `tools.ts` 的 claim 与 captain reassign、`scheduler.ts` 的派遣判定；`:616` 用 `WRITE_KINDS` 在创建期校验 `repair.sourceTaskId`；`:533` `reviewChainDead` 只认永久死结，避免 captain 误取消仍在等待的 review；`state.ts:257` `createTeamDir` 在写盘前调用 `assertWritableTeam`，重复 task id 不再先落盘再被读端拒绝。

- 第三轮（门禁不再沉默）：`quality-gates.ts:866` 在 `evaluateQualityCompletion` 里拒绝非 review/requirements 的 `verdict`；`quality-gates.ts:2070` 定义 `QualityGateSummary`、`:2077` 的 `qualityGateSummary` 统计门禁开关与计数；`tools.ts:693` 的主题正则与 `:695` `qualityStepHint`、`create_task` 的 `quality_hint` 接线；`tools.ts:1196` 是裸建队的 `quality_gates` 文案、`render` 在 `:1062`；`tools.ts:2578` 把 `quality` 拼进 `status`，`:3120-3121` 是它的两行渲染；`index.ts:200` 是协议里的 verdict 规则、`:201` 是质量默认。测试在 `scripts/quality-gates-verdict-scope.test.mjs`（8 项）。

- 第四轮（计划轨迹与收尾）：`types.ts` 的 `TeamTask` 新增 `supersedes`；`quality-gates.ts` 的 `validateCreateTask` 校验只能指向 cancelled/failed，并把该字段写进任务（`hasValidQualityTaskFields` 的名单同步）；`tools.ts:1640` 是 `create_task` 的参数、`:1695`/`:1749` 是接线、`:2553` 把它拼进 `status`、`:3115` 渲染 `replaces …`；`tools.ts:2588` 判定全部终态、`:2591` 生成 `closing`、`:3130` 渲染 `Closing:`；`tools.ts:718` `policyFitHint` 与 `:1768` 的 `policy_check` 接线，`:3066` 是该行渲染。`index.ts:203` 是协议里「Closing 就是归档提醒」「改计划要记 supersedes」两句。测试在 `scripts/quality-gates-plan-trail.test.mjs`（5 项）。

- 第五轮（四处门禁强化，2026-12-05）：①`qg-paths.ts` 新增 `normalizeRerunDir` 与文档/版本元数据/生成物分类器；`rerun.ts` 新增 `resolveRerunCwd`（存在、是目录、realpath 不越界），`tool-update-task.ts` 与 `tool-land.ts` 按副本/主树两种基址解析并记录 `task.rerun={at,results,cwd,base}`。②`qg-findings.ts` 的 `repairScopeFromRevision` 改按 `scopeBasis` 反推（changedPaths 优先，空则回退 source.inScope；findings 的 `file` 不参与范围），`qg-follow-up.ts` 的 `planQualityFollowUp` 不再接收 options，`requiredFix` 散文不参与范围。③`qg-contract.ts` 新增 `validateContractCoherence`（C1–C4 硬拒、C5–C8 告警）与 `verifyWrites`/`rerunCwd` amend 支持；`qg-create-completion.ts` 创建时调用并把 `warnings` 交给 `contract_warnings`；`tool-amend-task.ts` 放开有契约的 work。④`qg-verdict.ts` 新增 `reviewedSemanticArtifacts` 与 `boundDigests`，`qg-drift.ts` 的 `artifactDriftDetails` 保持逐条路径判定，`tools-guards.ts` 的 `bindClosingVerdict` 按“记录完整 + 有语义 + 混杂非语义”决定是否降级，缺文件永不降级。测试在 `scripts/quality-gates-repair-scope.test.mjs`、`quality-gates-repair-wiring.test.mjs`、`quality-gates-excluded-scope.test.mjs`、`quality-gates-amend.test.mjs`、`quality-gates-content-bound.test.mjs`、`quality-gates-verdict-scope.test.mjs`、`quality-gates-work-order.test.mjs` 与 `rerun-checks.test.mjs`（8 个文件、113 项）。

- 第七轮（上游对齐 r2）：#140 新增 `scripts/verify-events.mjs` 与 `scripts/mock-dsh-session-loader.mjs`（loader 短路 bare specifier `@deepseek-ai/dsh-session`，桩只声明 3 类 harness 事件；9 项含 12 类本 fork 事件全部跳过、已识别事件照写、`append` 抛错不外泄、captain session 回退与 union 漂移守卫），`package.json` 新增 `verify:events` 并串入 `verify` 链；#177 在 `src/qg-paths.ts` 新增 `defaultExclusionReason`（返回规则名），`src/qg-create-completion.ts` 的完成门禁把越界路径分成「默认排除 / 显式 inScope∩outOfScope / 仅 outOfScope / undeclared」四类可操作文案，5 条回归加在 `scripts/quality-gates-excluded-scope.test.mjs`；A2（0.1.31 #345/#301）在 `src/scheduler.ts` 保留 running 边的 parked marker，并新增 `notifyParkedAttempt`（确定性邮件 id 去重、steer 在 team lock 外、成功标记投递/失败保留 pending），回归 `scripts/attempt-retention.test.mjs` 10 项与 `docs/attempt-retention.md`，`verify:attempt-retention` 串入 `verify` 链。

`src/capabilities.ts`、`src/client/*`、锁文件、开发依赖版本、兼容性历史声明与 `skills/` 目录未动（`src/types.ts` 只在 `TeamTask` 上加了可选的 `supersedes`）。`src/client/WorkspaceActivity.tsx` 的标签页 id 与 `src/capabilities.ts` 的提示节名保持不变，理由见上文。

## 验证命令

```sh
node scripts/cordis-patch.mjs --check
node --test scripts/activation-guard.test.mjs scripts/cordis-patch.test.mjs
node --test scripts/template-profiles.test.mjs
node --test scripts/distribution-identity.test.mjs
node --test scripts/harness-artifact-identity.test.mjs
node --test scripts/upgrade-status.test.mjs
node --test scripts/release-metadata.test.mjs
node --test scripts/readme-version.test.mjs
node scripts/readme-version.mjs
node scripts/verify-events.mjs
node --test scripts/attempt-retention.test.mjs
node --test scripts/rerun-checks.test.mjs
node --test scripts/quality-gates-repair-scope.test.mjs scripts/quality-gates-excluded-scope.test.mjs scripts/quality-gates-amend.test.mjs
node --test scripts/quality-gates-content-bound.test.mjs scripts/quality-gates-verdict-scope.test.mjs
corepack pnpm verify
```

`check-install-channel.test.mjs` 另需 `DESKTOP_PNPM_CLI` 指向 pnpm 11.28.5 的 `bin/pnpm.mjs`；缺这个变量时会在模块顶部直接失败，这条断言刻意不做跳过处理。

`package.json` 里新增两个聚合入口：`verify:distribution`（补丁检查，加激活校验、补丁、模板适配、分发身份和产物身份五份测试）和 `verify:runtime-identity`（两份 harness 运行时身份测试），都串进了 `verify` 链，各出现一次。

