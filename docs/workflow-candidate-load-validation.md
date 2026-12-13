# 冻结候选加载与验证交接记录

记录日期：2026-12-12。任务 t16，当前 attempt 2：`9a94680c-9169-4edc-b142-b266347d789d`。本记录交接精确候选的加载、依赖解析、正式评审和验证证据；代码修复由 t13 完成，本轮只新增本记录。

## 候选与写入边界

冻结候选为 `@local/dsh-agent-teams-enhanced@0.1.30-enhanced.24`，SHA-256 为 `6711ea1c40ae0756730e81ea03b4417d46778c82edc7d9a3d666f70dc7f4e048`。[原始候选](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-BaYTVv/local-dsh-agent-teams-enhanced-0.1.30-enhanced.24.tgz>)共含 268 个文件。

本轮正式修订后的开始 baseline 含 29 条记录，本文件在其中明确为 `present:false`。实际变更只包含本文件，既有代码、产物及已评审文档保持原字节。t18 严格绑定的 141 个文件不含本文件。后续 t19/t20 必须通过正式任务覆盖新增记录，不能给 t18 旧快照补填路径。

[打包清单](<../package.json:21>)不包含本文件、[原工作流说明](<team-workflow-improvements.md>)或[原进度记录](<../PROGRESS.md>)；[产物 stamp 脚本](<../scripts/git-artifacts.mjs:23>)也不将这些文档作为构建输入。因此本记录不改变冻结包、源码和产物 stamp。原两份文档保留其 t13 交接时点的内容，以下记录补充后续事实。

## 加载前后及证据层次

1. t13 作者候选完成、t14 独立验证时，当前生产进程尚未验证新范围绑定语义。t15 attempt `471f2548-5016-4a78-9cc8-2da3b1add42e` 正式失败：旧入口只记录 130 个开始快照文件，缺少 11 个显式路径，也没有持久化 `verdictStartScope`。该失败、原快照和 finding 保留。
2. 用户随后明确批准精确 SHA-256 `6711ea1c40ae0756730e81ea03b4417d46778c82edc7d9a3d666f70dc7f4e048` 候选的完整 Host 模块加载。captain 通过正式 `plugin_manager` 执行 `set_plugin`，目标为 `include:agent-teams-enhanced`、`enabled:true`，工具返回 `changed:false`、`application:applied`、`warnings:[]`。这项结果与后续语义实证共同用于验收；单凭 `changed:false` 不能判断没有重新加载。未禁用插件、重新安装包或关闭整个 Desktop。
3. backend 在独立 Electron 进程只读调用实装 `createRuntimeResolution` 与 `PluginPackages`。真实 resolver 发现 Junction linked root 指向本仓库，以候选入口 URL 为 parent 时，`dsh-agent`、`dsh-session`、`dsh-tools`、`dsh-commands` 均选中 ASAR 安装图 `0.2.2-rc.5`，Cordis 选中 `4.1.0`。载体为 Electron `44.7.0` / Node `24.21.0`。该核查没有导入候选或应用 profile patch，也不冒充生产进程的内存模块清单。
4. 加载后的当前生产入口由正式 t18 review 提供语义实证：attempt `0953f627-4417-4850-a752-ad1fe59b60c1` 持久化开始 scope 141、开始 snapshot 141，结束时正式 `reviewedScope` / `reviewedArtifacts` 也均为 141；显式 68 个路径及旧 11 个漏项全部覆盖，无 missing、extra、gap 或 drift。正式 judged lineage 为 `[t10,t8,t2,t6,t13]`，没有伪纳入当时未完成的 t16。t18 已由独立 reviewer 提交 `pass`。

正式任务、attempt、快照和 verdict 的核对入口为 [团队持久化记录](<../.agent-teams/teams-workflow-improvements/team.json>)。该记录由 AgentTeams 正式工具维护，本轮未直接编辑。加载语义已通过正式快照证实；生产命令 registry 的实时描述符列表和人工解除操作尚未取得验证，不能据此宣称最终解除已完成。

实装解析机制位于 [安装图与 linked root 构建](<D:/dsh/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-app-boot/src/profile.ts:317>)、[linked peer 优先解析](<D:/dsh/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-app-boot/src/profile-resolution/resolver.ts:636>)及[启动前安装解析服务](<D:/dsh/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/src/profile-boot.ts:336>)。仓库普通 Node 开发图与 Host 安装图不同，不能以开发依赖版本替代实装解析结论。

## 原失败、finding 与后续依赖

t18 直接复评 t10，同时正式 judged lineage 包含 t13 的修复与当前字节。它通过精确四元组关闭原 t3/t4/t9/t11 的 11 条 finding，持久化 ledger head 为 24。被关闭的项目为：

- t3：`F-SEQ-CONTROLLER`。
- t4：`F-VERIFY-FINDING-RESOLUTION`、`F-CONTROLLER-REPEAT-SETTLEMENT`、`F-MEMBER-REPAIR-STARVATION`、`F-TRANSIENT-RETRY-NOT-IMPLEMENTED`、`F-PROBE-USAGE-MISSING`、`F-CONTRACT-DRAFT-RESET`。
- t9：`F-SIBLING-REPAIR-RESOLUTION`、`F-REPAIR-SCOPE-AND-CHANGE-RECORD`、`F-PROGRESS-REPAIR-HANDOFF-STALE`。
- t11：`F-AMENDED-INHERITED-PATHS-NOT-BOUND`。

这项闭合没有给 t13 补造 `findingSourceTaskIds`，也没有修改 t8 越界/漏报或 t10 晚 amend 开始快照缺口的历史。t15 的 `F-LIVE-REVIEW-SNAPSHOT-INCOMPLETE` 与 `F-MANUAL-REPAIR-ORIGIN-UNEXPRESSIBLE` 仍待后续正式评审裁决，本记录不代替该裁决。

t16 attempt 1 `7f0f3f0d-dcbd-44d7-bc6f-54e8bdcb5c7e` 已执行 17 项原命令并保持零 delta，但完成提交因真实 `changedPaths=[]` 被公共入口 normalizer 删除而失败，错误为 `repair completion requires changedPaths`。该拒绝保留；未虚报改动或修改门禁放行。captain 随后正式修订 objective / acceptance / inScope，并通过 reassign 开始 attempt 2；新 baseline 在写入前记录本文件缺失。新增交接记录保存真实加载证据及验证边界，实际 `changedPaths` 只报告本文件。

后续图为 t16 → t19 独立 verification → t20 对 t13 的正式 strictBinding review，t20 同时依赖 t16、t18、t19、t14、t7；技术 integration t5 等待相应正式结论。加载批准与 t18 pass 均不等于最终用户解除升级或团队交付。

## 验证命令与报告

attempt 1 的原 17 项检查日志保留于[历史结果](<C:/Users/WMQ/AppData/Local/Temp/dsh-t16-frozen-06163697895f450e8800bdd7c3d07b1c/results.json>)；其 current_session / executor 报告分别为 [7Jejya](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-7Jejya/result.json>)、[CSQn41](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-CSQn41/result.json>)。这些是旧 attempt 证据，不计作新 attempt 的执行。

attempt 2 在本记录写入前重新执行以下原 17 项命令，全部 exit 0；每项完成后对 1,244 个 tracked / unignored 工作区文件比对 SHA-256，均无 drift。逐项命令、attempt ID、exitCode、stdout / stderr 路径及 drift 保存在[本次结果](<C:/Users/WMQ/AppData/Local/Temp/dsh-t16-a2-6e248ad33f2f4def98a1de26adc421ea/results.json>)；同目录保留 `before.json` 与 `after-commands.json`。本记录写入后另检查文档事实、diff 和原冻结文件字节，不将写入前的 diff 检查冒充写入后结果。

| 序号 | 命令 | attempt 2 结果 |
| --- | --- | --- |
| 1 | `pnpm typecheck` | exit 0 |
| 2 | `pnpm build` | exit 0；产物字节不变 |
| 3 | `node --test scripts/scope-preview.test.mjs scripts/model-probe.test.mjs scripts/goal-controller.test.mjs scripts/goal-controller-runtime.test.mjs scripts/run-metrics.test.mjs scripts/model-diagnostics.test.mjs scripts/command-execution.test.mjs scripts/team-usage.test.mjs` | 34 pass / 0 fail / 0 skip |
| 4 | `pnpm verify:model-directory` | exit 0 |
| 5 | `pnpm verify:quality-gates` | 171 pass / 0 fail / 3 POSIX-only Windows skip |
| 6 | `pnpm verify:consult` | exit 0 |
| 7 | `pnpm verify:web-routes` | exit 0 |
| 8 | `pnpm verify:corrupt-state` | exit 0 |
| 9 | `pnpm verify:events` | exit 0 |
| 10 | `pnpm verify:harness-contract` | exit 0 |
| 11 | `pnpm verify:service` | exit 0 |
| 12 | `pnpm verify:capabilities` | exit 0 |
| 13 | `pnpm verify:git-artifact` | exit 0 |
| 14 | `node scripts/harness-workflow-verify.mjs` | exit 0；current_session 三轮 |
| 15 | `node --test scripts/quality-gates-verdict-scope.test.mjs scripts/quality-gates-content-bound.test.mjs scripts/quality-gates-independent-review.test.mjs scripts/escalation-resolution.test.mjs` | 80 pass / 0 fail / 0 skip |
| 16 | `node scripts/harness-workflow-verify.mjs --executor-target executor` | exit 0；指定 executor 四轮 |
| 17 | `git diff --check` | exit 0；写入前执行 |

本 attempt 的 [current_session 报告](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-IRPxXr/result.json>)与[指定 executor 报告](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-GaJEBd/result.json>)均为 `passed:true`，`artifactHash` 均为 `6711ea1c40ae0756730e81ea03b4417d46778c82edc7d9a3d666f70dc7f4e048`；分别完成三轮和四轮，当前文件通过、篡改文件拒绝。两份报告的 runtime graph 摘要分别为 `759dd97f95be1d9971cb2d94c58af0117d48e81ad1ac0e8499ade03626233c1f`、`f9ef8f439a0e363f06282ee1ba15527eb8f22382bfae3047cb3b3f09d78c1e93`。

组合使用真实 rc.5 CLI、Loader、Agent、ToolRuntime、文件工具和交付审计，但 LLM 响应由脚本提供。组合内原实现者修复、独立复评、保留升级完成 integration、真实命令 run/done / flush 与持久化解除均发生在隔离临时团队；不代表当前团队已经解除升级，不证明真实 provider 网络、人工 GUI 点击、长上下文质量或实际费用。

t14 独立验证证据另见[原 17 项结果](<C:/Users/WMQ/AppData/Local/Temp/dsh-t14-checks-966c7153cf2d4fc2946b4c706c77aea4/results.json>)、[current_session 三轮](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-Hmh7aS/result.json>)和[executor 四轮](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-3bAWmX/result.json>)。t13 首次新增 integration 场景缺 verify 的[失败报告](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-vcVYjO/result.json>)继续保留；早期 command retry 专项未复用宿主原 run.args 的失败记录也未删除。

## 尚未完成的用户裁决

截至本记录，当前团队 `escalated=true`。未调用当前团队的 `check` 或 `resolve`，未修改历史授权、质量预算、finding 来源或旧开始快照。最终用户命令仍须由真实用户入口产生有效宿主证据；技术 integration、独立验证评审及其余 delivery 条件必须先满足。当前团队的最终升级解除和交付尚未完成。
