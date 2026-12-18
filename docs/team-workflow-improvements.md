# 团队工作流改进

本轮增加四个入口：任务范围预览、用户主动测试模型路由、经用户批准的多轮目标控制器，以及耗时、用量和费用复盘。目录查询、范围预览和复盘本身不触发模型请求。

## 模型路由测试

在模型选择旁点击“测试此路由”，或明确确认后调用 `agent_teams_probe_model`。必须提供完整 `provider`、`model` 和唯一 `requestId`；模型 ID 中的斜杠保留原样。`agent_teams_list_models` 继续只查询目录。

探测依次记录注册、目录成员、精确解析及真实短文本请求，各自标注来源。固定提示为 `Reply with OK.`，无会话历史、文件、附件和工具；输出 token 上限 32、总时限 15 秒、空闲时限 5 秒，累计文本、推理和工具参数上限 1024 个 UTF-16 字符。取消只作用于所属请求，同 owner 同时最多一个探测；同 ID 同输入复用结果，不同输入返回冲突。

成功仅表示该时刻的短文本请求完成，不能据此断定图片、工具、长上下文或后续额度可用。达到时间或输出限制会本地中止并尽力清理 iterator；适配器不响应取消时，不能声称远端停止或不再计费。错误只展示脱敏、截断后的白名单字段；未知错误码保持 unknown。

## 范围预览

新建任务使用 `exact-v1`。`lib` 只匹配该精确路径，`lib/` 递归匹配目录，`lib/**` 被拒绝并给出替代写法。绝对路径、父级跳转、控制字符和通配符都不接受。磁盘上存在同名目录不会自动改写合同。

暂存任务可编辑真实的 `inScope`、`outOfScope`、`verifyWrites`、`deliverables` 和 `changedPaths`，再请求预览。预览最多列出 200 个文件；遇到超限、不可读路径或 symlink 逃逸时显示 gap，不能作为完整覆盖证明。`outOfScope` 优先；双边命中保留冲突提示。现有默认排除继续生效，`node_modules` 的枚举排除另作说明。

历史任务缺少 `scopeSyntax` 时继续采用 legacy；预览区分历史门禁匹配与历史产物展开。只有显式修订合同才转为新语法。预览只读，完成和交付仍重新检查当时的实际文件内容。

## 目标控制器

先在暂存计划中配置目标、范围、验收项、验证命令、非目标、精确路由 allowlist、控制模型、执行模型、执行对象和独立评审者。执行对象可以是 `current_session` 或指定成员。Web 用户批准计划后才启动；模型不能代替人批准、启动或恢复。

控制器持久化版本、run ID、轮次、租约、任务 attempt、派发消息 ID 和回执。每轮经任务应用层领取、执行、验证、独立评审，再决定下一步。模型的 finish 只是候选，实际交付由当前文件摘要、命令结果和评审绑定共同决定。恢复遇到已确认投递会附着原任务；投递状态不明则停止并显示 `delivery_unknown`，不会自动补发。

`current_session` 使用宿主的 `Agent.model.current/select`。用户手动更换模型或输入新任务会使控制器暂停；恢复原模型仅在当前选择仍是控制器设置的执行路由时进行。宿主缺少能力时返回 `CONTROLLER_UNSUPPORTED`。任务级成员工具策略不能通过当前队长会话绕过。

限制包括绝对截止时间、轮数、修复数、重规划数、瞬态重试数和可选 token 预算。不能可靠计量 token 时阻断 token 预算执行；价格未知时不接受费用硬预算。重复决策和无进展触发有界重规划，随后明确阻断。用户 halt、评审升级和 finding ledger 异常阻断继续派发。

局部修复预算与用户授权的目标预算用途不同：触及局部上限不能静默扩大既有质量策略或清除 escalated。后续 t13 增加了完成技术集成后的用户解除命令，见下文；全局预算延期、质量策略调整和账本恢复仍没有授权入口。模型超时、账本或浏览器异常属于基础设施问题，不应通过反复修改相同代码消耗修复轮次。

## 运行复盘

`agent_teams_run_metrics` 和详情页展示已观察请求、输入输出 token、缓存明细、首块/首文本延迟和耗时区间。计算并行时间时取区间并集，不把并行成员时间相加冒充墙钟耗时。事件和请求标识去重，current_session 的观察游标绑定 run/task/attempt，恢复继续使用持久化游标。只有非负 safe integer 且不早于 afterSeq/lastSeq 的宿主序号才能闭合区间；未知、字符串或倒退序号保留 open 与 `session_sequence_unavailable`，控制器等待可靠终点再进入下一轮。已出现后继 attempt 的旧未闭合区间停止归属新事件，并记录 `attempt_boundary_unavailable`。

用量只接受宿主或适配器明确提供的权威 usage。缺失字段保持 unknown，并列出覆盖缺口；失败或中断请求也可能产生用量。价格快照须包含精确路由、来源、时间、币种和明确计费条件，否则不计算费用。历史无游标的数据保留为部分覆盖，不推算成已知消费。

## 修复链审计

 t9 独立复评保留三项 needs_revision：主 repair 单链遗漏已等待的另一 repair 分支；t8 实际变更范围与 changedPaths 不完整；进度文档仍停在 t6。t10 在 captain 正式扩大为 37 条路径后开始写入，保留 t8 原终态及其补充审计。finding 关闭候选取自正式 reviewedLineage，要求已完成、显式 finding 关联及 source 链回到唯一 write；普通依赖 sibling 不获得覆盖。真实工具回归包含同一 write 的两条 repair 分支及 review/verification 两类 finding 来源，并拒绝无依赖、错误来源、歧义 write、旧 attempt、自评和篡改字节。

本轮合同 amend 未扩充已有 writeBaseline/contractSnapshot 的 22 项快照，因此新增 15 项没有本轮开始快照，不能补造。新增 lib 产物已与 t9 独立 rc.5 报告 Y44FYQ 中 ad70f117aa2a32b9aa760e410ac23601f9165ad62fc7ce57a3c5596ffaddc4dd 包的解包字节逐项比对，均一致；源码及测试未打包，另与 t9 verdictStartSnapshot 的原 SHA-256 比对一致。本轮未手改这些继承文件；这项核验不追认 t8 原越权或漏报合规。新的独立评审仍须覆盖 t2/t6/t8/t10 的全部当前产物与作者。

 t10 最终作者验证：14 项合同命令全部 exit 0，日志目录 `C:\Users\WMQ\AppData\Local\Temp\dsh-t10-final-b8bbf3fe2f1b49afb0386a08878fe343`；四功能 34 pass，quality 158 pass/3 Windows skip，corrupt-state 6 pass/1 Windows skip。最终候选 SHA-256 `2637cd525a35ed8fbf02f82d818418949ebc4feb673cc02a9397ace64a771541`，current_session 三轮报告 `C:\Users\WMQ\AppData\Local\Temp\dsh-workflow-rc5-ax6NWx\result.json`，指定 executor 四轮报告 `C:\Users\WMQ\AppData\Local\Temp\dsh-workflow-rc5-RwfyoI\result.json`；两者使用同一冻结包，保留原实现者 repair、独立 review、继续执行、当前 bytes 通过/篡改拒绝/路由恢复。此前 cbb5b4d4... 包先通过，随后增加 retry baseline 时间边界校验并完整重建复跑，旧包不作为最终证据。t11 随后以 `F-AMENDED-INHERITED-PATHS-NOT-BOUND` 要求修订：补充的三份继承文件虽在合同范围中，仍未进入评审快照。t12 已确定后续契约，t13 按正式扩大后的范围修复；旧失败、快照和轮次保留。

## 显式评审范围与升级解除

新评审在正式 judged lineage 的实际写入之外，还绑定自己明确声明的 `inScope`。调度领取、成员 claim 和队长 takeover 共用同一开始快照；结束时复核冻结范围，并保存继承文件的摘要。普通 ordering dependency 不贡献评审范围，`changedPaths` 仍只记录实际变化。旧评审和旧快照保持原样，遗漏文件须由新的独立评审覆盖。三份继承产物在 claim 期间或 close 后分别修改、删除的 12 个反例均阻断交付；排除项、无关 sibling 和 200 文件上限继续生效。

完成代码修复、独立复评和技术 integration 后，用户可在拥有团队的会话使用 `/agent-teams-resolve-escalation`。先提交 `{"action":"check","teamId":"团队ID"}`，取得当前 `decisionDigest` 与阻断列表；确认后再提交 `{"action":"resolve","teamId":"团队ID","expectedDecisionDigest":"check返回的64位摘要","reason":"解除理由"}`。预检仅忽略 escalated；未完成 integration、未闭 finding、账本错误、旧 attempt、不独立评审和当前文件变化仍阻断解除。check 只读，integration 可以在保留 escalated 时完成，解除后才允许最终交付。

解除命令没有模型 Tool 或 HTTP 等价入口。宿主须为本次命令生成匹配的 `command/run` 和成功的 `command/done`，并持久化会话事件；输入中的 user、confirmed 或 by 不授予权限。业务记录保存命令 ID、run/done 序号、会话、理由、决定摘要、finding 四元组、ledger head 和评审/集成 attempt；追加记录与 escalated=false 原子提交。相同宿主请求可读取已提交结果；不一致请求、并发后的过期证据、持久化失败或卸载均不能清除标志。崩溃前尚未提交的请求不会自动重放，用户须重新 check。该入口不恢复损坏账本，不延长目标预算，也不修改历史失败或授权。

本轮作者专项 80 项通过，其中解除命令使用真实 CommandRuntime 与 SessionStore；四功能 34 项通过，quality 171 pass/3 Windows skip。原合同其他检查通过的日志见临时目录 `C:\Users\WMQ\AppData\Local\Temp\dsh-t13-checks-6946701c48aa442d841bffc76039faec`。rc.5 current_session 三轮报告位于 `C:\Users\WMQ\AppData\Local\Temp\dsh-workflow-rc5-BaYTVv`，指定 executor 四轮报告位于 `C:\Users\WMQ\AppData\Local\Temp\dsh-workflow-rc5-6QjGIE`；使用同一冻结包 SHA-256 `6711ea1c40ae0756730e81ea03b4417d46778c82edc7d9a3d666f70dc7f4e048`。组合包含原修复链、保留升级时完成 integration、真实宿主命令 run/done、持久化解除与最终交付。测试脚本调用真实命令 registry，不代表用户在 GUI 中实际点击；当前正在使用的进程仍未加载这些改动。

首轮新增场景因 integration 缺少 verify 被门禁拒绝，原失败报告 `C:\Users\WMQ\AppData\Local\Temp\dsh-workflow-rc5-vcVYjO` 保留；补足场景合同和真实 re-run 后通过。重复请求专项首次因没有复用宿主原始命令文本而失败，改为读取真实 run.args 后通过。以上是作者验证，仍须 t14 独立验证及 t15 strictBinding 评审。

## 验证入口与边界

`pnpm verify:workflow` 运行行为及工具组合测试。`node scripts/harness-workflow-verify.mjs` 在全新临时目录离线冻结候选 tgz，复制桌面实装的完整 `0.2.2-rc.5` 运行时，再通过真实 CLI、Loader、Agent、ToolRuntime、文件工具和交付审计执行三轮。桌面为其他精确版本时传 `--host-version <exact>`（例如 `0.3.0-rc.3`），探针要求复制出的 DSH 分包同版。失败保留报告并以非零退出；它不会修改现有 profile、安装包或凭证。默认桌面路径可用 `--desktop-exe` 指定；已有冻结包可用 `--artifact` 指定，`--report-dir` 必须是新目录。

该组合只替换 LLM 响应，不能证明真实 provider 的可用性、账单、质量或 GUI 交互。每次报告的 `result.json`、`runtime-graph.json`、trace、stdout/stderr 和候选 hash 说明实际测试了哪份内容。尚未通过的场景应明确标记失败或未验证，不能以 fixture 通过代替产品组合。

2026-12-12 实跑记录：三轮真实组合通过。首轮 `one.js` 的语义检查失败，原生调度生成 repair，另一成员修复后由独立 reviewer 通过，再执行其余两轮；当前文件通过交付审计，随后改写文件会被拒绝。当前会话执行模型恢复为原路由。报告目录为 `C:\Users\WMQ\AppData\Local\Temp\dsh-workflow-rc5-l7WVuP`；冻结候选 SHA-256 为 `e397bc083051fb4e5f5fa0d5f88d7c41ef25ca80a3086ad94ce8cc0432668c0b`，完整运行时图摘要为 `024ddaf5fc13912e68fccc6b3804def18ece3f0df55d4a19a5aa9a9605ec9b31`。载体为 Electron 44.7.0 / Node 24.21.0，328 个 DSH 包均为 `0.2.2-rc.5`；开发图仍为 `0.2.1-rc.2`。

该场景同时发现并修复了两处既有 finding 闭合问题：resolution 仍精确引用失败评审的 task/attempt/finding/revision，独立通过评审的目标则必须是对应写任务或显式 repair 后代，并带原 finding 关联。闭合还须通过当前 attempt、全部祖先产物、实际文件内容和历史作者独立性审计。账本允许真实 `resolved` 事件作为当次 finding 的不可变记录，保留逐 finding 身份与账本 head 检查，不补造 `observed`。正反例和真实账本写入/读取回归均已通过。

t3 独立验证发现 `F-SEQ-CONTROLLER`：旧闭合路径把未知宿主 seq 转为 NaN，JSON 落盘变成 null。t6 已将控制器、collector、checkpoint 和持久化验证统一到严格序号规则，并把该复现加入正式 controller tick→write/read→恢复 collector 回归，覆盖 undefined/null/NaN/负数/倒退/超大/字符串及后续 usage 去重。修复后重新构建并执行上述 rc.5 组合。

作者验证结果（2026-12-12，t8 修复后的候选）：完整 14 项合同命令全部 exit 0，四功能及 ToolRuntime 行为、质量门禁等详见原始命令结果；新增 verification finding 到唯一 write frontier 的错误来源/多写入歧义反例与真实 ToolRuntime repair→独立 verification/review→账本写入/读取交付闭环专项 28 项通过。草稿状态回归覆盖同内容新对象/其他成员轮询、远端合同变化冲突、保存后的草稿确认和 task.id 切换；仅是状态逻辑测试，未声称真实 GUI 点击。`verify:corrupt-state` 最初用直接 `node --test` 在 Node v24.16.0 因 strip-only 模式不支持 `workspace-audit-service.ts` 的参数属性而失败，确认该 Node 支持 `--experimental-transform-types` 后，仅调整该已授权 npm script 的执行模式；原测试保留 Windows POSIX chmod skip，不改语义。完整合同复跑后该命令 6 pass/1 Windows skip。最终 `pnpm build` 后冻结候选的 rc.5 current_session 组合通过（3 轮），指定成员 executor 组合也使用同一 SHA-256 `ad70f117aa2a32b9aa760e410ac23601f9165ad62fc7ce57a3c5596ffaddc4dd` 候选复跑通过（包含原实现者 repair、独立 review 与后续轮次；4 轮）。报告分别见 `C:\Users\WMQ\AppData\Local\Temp\dsh-workflow-rc5-LqUkVo` 与 `C:\Users\WMQ\AppData\Local\Temp\dsh-workflow-rc5-6Z1iOC`。真实 provider 请求未发，故不可据此声称真实可用性或费用；未验证 GUI 点击，未部署或发布。
