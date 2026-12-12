# 任务目标
修复 Teams 的模型发现与路由说明，使模型菜单中的身份能被准确识别，按明确的 Teams 用户选择与批准边界使用，失败时说明实际原因。

# 已完成
- 基线为 3926b20ff1ebb1dd2195d8018921024d258b0168，分支 fix-model-route-discovery；插件 @local/dsh-agent-teams-enhanced 0.1.30-enhanced.23。
- t1 requirements 已通过。实际安装 dsh、dsh-llm、dsh-tool-subagent 均为 0.2.2-rc.5，开发依赖为 0.2.1-rc.2。安装目录是指向当前仓库的 Junction，t1 检查源/产物一致；这不证明运行进程已装载本次字节。
- 原生 list_subagent_models 本会话已能列出 workbuddy 的 hy4flash-free、hy4flash，尚未验证真实调用。not allowed for this Session 只表示原生工具的 Session 选择限制，不证明 Teams provider 不存在。
- rc.5 的 model-selection-settings 在 agent/created 写策略、投影只读首条；精确 tag blob 为 99c806fa3634cb0cd923ebb036b395d7ff7f3093。master 查询时 commit 741a7ae1a55f760398cf93ae3fd9dbd97cb07e90 的 allowedRoutes() 指南不同，不能套用到本机。
- t2 已实现只读 agent_teams_list_models 和共享 model-directory：精确身份、目录/能力/请求证据分开；目录外 ID 走 exact resolver；局部目录失败不丢健康项、不据残缺目录猜 owner。
- 成员创建/profile/inline/add/edit/approve/dispatch 与 preflight 共用精确路由校验；保留 issue #189 优先级。暂存编辑换路由省略 effort 清除旧 effort，只改角色/提示词保留成员 effort。未修改 fallback/恢复事务。
- 已通过 pnpm typecheck、pnpm build；模型发现行为测试 10 项通过；要求的 preflight/issue-189/member-spawn/capabilities 回归 61 项通过。
- preflight defaults、activation guard、tool policies 回归通过；node scripts/verify.mjs、lifecycle 默认/modern/delivery 三分支和 pnpm verify:harness-contract 通过。冷恢复 route/effort、fallback、取消和批准失败原子性保留。
- 新增 scripts/harness-model-directory.mjs 由真实 Cordis ToolRuntime/作用域/执行器消费 lib 工具入口，验证 schema、输出、错误与卸载；外部 adapter 使用可控 fixture，不发真实模型请求。
- 文档 docs/model-route-discovery.md 已记录契约、用法、版本依据和验证缺口。未安装发布、未改 profile、未重启宿主。
- 一手历史来源：https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/subagent/tool-subagent/src/model-selection-settings.ts ；https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/docs/upgrade-guide/v0.2.2-rc.3/subagent-model-selection-live-setting/guide.zh.md 。AnySearch/联合搜索失败未被解释为内容不存在。

# 当前正在做
截至 2026-12-12，t1→t2→t3→t4→t5 全部完成，团队 Delivery: ok，已归档，无未解决 finding。t3 独立复跑 typecheck、71 项测试和产物核验通过；t4 attempt 2 独立评审通过并绑定 t2 当前 32 个产物；t5 最终 diff --check、产物核验及 10 项模型测试通过。实际成员路由为 xiaojin/gpt-6.1-sol、reasoning high；executionPromptDigest overridden 来自暂存后补充执行提示，不是模型路由漂移。需求阶段历史 artifact identity 警告由后续 t4 的实现产物绑定补足。
用户随后授权加载、commit 和更新版本。本地版本已升至 0.1.30-enhanced.24，版本文档、测试断言和构建产物同步；重跑 build/typecheck、模型与版本相关 35 项测试、README 检查和 artifact 核验均通过。unlag_refresh（requestId=teams-enhanced-24-model-discovery-20261212）报告插件已换好；当前进程实际调用 agent_teams_list_models 查询 workbuddy/hy4flash-free，返回 validation/resolution=resolved、文本输入、efforts/default_effort=high，request_status=not_tested。插件运行时已加载修复，界面尚需刷新；正在将全部变更提交到当前分支。

# 下一步
1. 本次交付以当前分支的本地 Git 提交为准，提交后核对工作区；未要求 push、合并或 registry 发布。
2. 界面刷新后可使用新入口。Hy4 真实请求、图片输入与 GUI 实际交互仍未验收，不能由目录或 resolver 通过代替。

# 关键决策与理由
- provider/model 分字段保存，显示名只展示；hy4flash-free、hy4flash 和 vision provider 不混用，模型 ID 内斜杠不切分。
- 目录 advisory；resolveCallConfig 校验 effort/default，resolveModelInfo 提供能力；无对应能力时标 unknown/unavailable，不伪造 allowedRoutes。
- 保留原生 Session 授权与 Teams host 配置/用户选择的范围差异；不补写历史事件、不加第二套 allowlist、不自动发探测请求。
- 只有配置仅 memberModel 才允许目录推断 owner，部分失败不能声明唯一；显式 route 不受无关目录故障阻断。
- 保留 preflight opt-in、显式 confirmed、owner defaults 和失败不自动转单模型协议。
- 未改前端选择器：其现有 pair lookup 和 not-in-current-catalog 文案已符合边界；不额外扩大 UI 改动。
- 依据两名专家原文分工：backend 实现；reviewer 需求、独立验证和评审，不由作者自评通过。

# 卡点与待确认
- 无代码交付阻塞；t3/t4/t5 已通过，当前分支工作区保留全部变更。
- Hy4 真实请求、图片输入、GUI 实际交互及原截图旧会话授权仍未验证；未运行全量 pnpm verify。
- 已通过现有 unlag_refresh 加载新插件并在当前进程实际调用新工具成功；未重启宿主，界面仍需刷新。

# 涉及文件
PROGRESS.md
src/model-directory.ts
src/tool-list-models.ts
src/members.ts
src/tools.ts
src/tool-names.ts
src/tool-preflight-discuss.ts
src/tool-edit-plan.ts
src/index.ts
scripts/model-directory.test.mjs
scripts/harness-model-directory.mjs
scripts/preflight-discuss.test.mjs
scripts/preflight-defaults.test.mjs
scripts/activation-guard.test.mjs
scripts/lifecycle-verify.mjs
scripts/verify.mjs
package.json
docs/model-route-discovery.md
lib/
