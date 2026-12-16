# Teams 模型发现与路由诊断

## 使用入口

队长使用只读工具 `agent_teams_list_models`，无需先创建团队：

```json
{}
{"provider":"workbuddy"}
{"provider":"workbuddy","model":"hy4flash-free"}
```

无参数列出当前已注册 provider；指定 provider 列出其广告目录中的精确 ID 和显示名；同时指定 model 则精确解析该路由，并返回可确认的 reasoning efforts、默认 effort 和输入模态。缺少能力信息时返回 `unknown`，不根据名称猜测 vision、免费档或 reasoning 支持。工具不调用 `stream`，不创建团队、child 或任务，也不修改队长的模型选择。

`provider` 和 `model` 分别是身份字段。显示名仅供展示：`hy4flash-free`、`hy4flash` 和另一个 provider 下的同名模型分别处理；`vendor/model` 中的 `/` 保留在模型 ID 内。只传 model 会被拒绝，不能将显示名或斜杠前缀当作 provider。

## 结果的证据范围

| 字段 | 能证明什么 | 不能证明什么 |
| --- | --- | --- |
| `registered` | 当前 llm 注册表中是否有该 provider | 账号、网络或请求成功 |
| `catalog`、`catalog_membership` | 本次目录读取结果和是否列出该精确 ID | 目录是穷尽清单 |
| `resolution`、`validation` | 精确 resolver 接受路由，或仅经过旧宿主目录保守检查 | 凭证、配额、网络和真实服务可用 |
| `capability_status`、`reasoning_status`、`modalities_status` | 宿主实际提供的能力元数据 | 未声明能力的推断 |
| `native_subagent_authorization` | 本工具未读取原生工具的 Session 选择权限，值为 unknown，并注明适用范围 | 为原生 subagent 授权 |
| `request_status` | 固定为 `not_tested` | 真实模型调用成功 |

原生 `list_subagent_models` 由 `dsh-tool-subagent` 管理 model-facing Session allowlist。其 `not allowed for this Session` 表示那个工具的选择权限受限，不能据此断定 Teams 的 provider 不存在。Teams 通过已部署 host 插件的成员配置启动，仍须遵守用户选择、暂存/Web 批准、owner 工具策略及队长/成员能力边界。目录查询不改变这些权限。

## 统一解析规则

成员创建、profile/inline plan、add、暂存编辑、批准和首次激活都复用成员解析路径。`validateMemberLlmSelections` 再验证精确路由，不再把非空目录当作拒绝动态 ID 的依据。批准先验证全 roster，失败时保持 staged、未创建 child、任务 pending。冷恢复保留已存精确路由和 effort；既有 fallback 的触发条件、事务和 `fallbackActive` 清除旧 effort 的行为保持不变。

路由优先级保持 issue #189 约定：显式 provider/model 优先；请求只给 model 时保留队长 provider；配置 `memberLlmProvider` 是明确 owner；只有配置仅给 `memberModel` 才查询目录推断 owner。队长 provider 精确命中时可优先，否则须完整目录中仅有一个 owner。多 owner、目录不完整或无命中均要求明确 provider，不能把某个失败目录当作没有该模型。明确路由由自己的 exact resolver 验证，不受无关目录故障阻断。

同一路由默认继承队长当前 requestHeader effort；换路由且未指定 effort 时采用目标默认；显式 effort 由 resolver 验证；`default` 清除继承。暂存编辑只改角色或提示词保留成员原 effort，换路由省略 effort 则清除旧 effort。provider/model 不允许被 resolver 静默替换。

宿主优先使用 `resolveCallConfig` 验证配置和默认 effort；只有 `resolveModelInfo` 时按其元数据验证。缺少两者时只接受广告目录中无显式 effort 的已知路由，报告 `catalog_only` / exact resolution `unavailable`；目录外路由报告 `VALIDATION_UNAVAILABLE`。不会伪造当前宿主不存在的 `allowedRoutes()`。

preflight 仍需用户 opt-in。显式路由必须完整且 `confirmed=true`，省略全部路由时复用 owner 配置。其路由检查共用 exact resolver，目录外动态 ID 可以通过；默认路由失效会保留实际原因并请求重新选择。可选 effort 仍是 hint，不支持时省略。取消和真实请求失败不会自动换 provider 或转单模型。

诊断保留精确路由、失败阶段、code/message 和下一步，区分 `NO_ADAPTER`、`UNKNOWN_MODEL`、`UNSUPPORTED_REASONING_EFFORT`、`AUTH`、`QUOTA`、`RATE_LIMIT`。常见 token、Bearer、api-key 文本会脱敏；发现工具不读取配置凭证。

## 版本依据与验证

需求阶段核实运行 Desktop 的 dsh、dsh-llm、dsh-tool-subagent 为 `0.2.2-rc.5`，开发依赖为 `0.2.1-rc.2`。运行 Inspect 的 llm 契约明确目录 advisory、exact resolver 不证明真实请求成功。安装 rc.5 仍在 `agent/created` 时写入原生模型选择策略，投影读取首条；master 的实时 `allowedRoutes()` 指南不能套到本机。没有修改依赖、宿主、profile 或历史授权事件。

已执行并通过：

- `pnpm typecheck`、`pnpm build`、`pnpm verify:git-artifact`、`git diff --check`。
- `node --test scripts/model-directory.test.mjs`：10 项行为场景，含真实 Cordis ToolRuntime/执行器消费 `lib/tool-list-models.js`、schema、输出、错误和卸载；模型、网络边界用可控 adapter fixture。
- `node --test scripts/preflight-discuss.test.mjs scripts/issue-189.test.mjs scripts/member-spawn-recovery.test.mjs scripts/capabilities.test.mjs`：61 项，含新工具队长可见、成员限制与 PTC 暴露回归。
- `node --test scripts/preflight-defaults.test.mjs scripts/activation-guard.test.mjs`：默认路由协议和工具冲突覆盖。
- `node scripts/verify.mjs`、`node scripts/lifecycle-verify.mjs` 及 modern/delivery 两分支；批准原子性、fresh/cold route/effort 恢复通过。
- `pnpm verify:harness-contract`、`node --test scripts/tool-policies.test.mjs`：既有恢复、fallback、取消和工具策略通过。

新增行为用例可以识别原误判：非空目录只有已知模型，exact resolver 接受 `dynamic/not-listed`，创建、编辑、批准、启动参数与 preflight 必须保留该 ID。重新加入旧目录 veto 会使这些用例失败。exact resolver 拒绝时另有逐字文件断言，确认未写入不合格计划。

未验证：Hy4 免费/付费/vision 的真实网络请求、图片输入、GUI 实际交互、原截图旧 Session 的原生 allowlist，以及当前进程是否重新加载本次新工具。测试的旧策略是可控 fixture，并非原截图会话。未执行全量 `pnpm verify`、安装、发布或重启。安装目录是指向仓库的 Junction，build 已更新底层 `lib` 文件；这不证明运行进程已经装载新字节。后续须按用户授权选择真实请求和部署验收范围。

2026-12-12 后续加载记录：用户授权更新版本、commit 与加载后，本地版本升至 `0.1.30-enhanced.24`，重建及版本相关检查通过。现有 `unlag_refresh` 报告插件已换好；当前进程实际调用 `agent_teams_list_models`，精确查询 `workbuddy / hy4flash-free` 返回 `validation=resolved`、`resolution=resolved`、文本输入、默认 effort `high` 和 `request_status=not_tested`。这补足了新工具运行时加载证据；界面还需刷新，真实 Hy4 网络请求与图片输入仍未验证。
