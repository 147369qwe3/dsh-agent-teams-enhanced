# Teams 对照报告接续记录

本页对照仓库根目录的 `Teams-latest-code-comparison-20261218.md`。原报告固定在 `cd664fd`，是只读判断；这里记录本工作区后续改动及仍需验证的边界。未提交、未发布、未同步宿主候选包。

| 项 | 当前处置 | 证据与边界 |
| --- | --- | --- |
| U01 | 沿用需求合同与范围检查 | 不新增规格系统。 |
| U02 | 补了按任务依赖关联的落地重跑 | A 实现、B 验证的测试会选中 B 的检查；零项在工具展示中明确不算验证通过。旧任务若没有依赖或来源边，无法可靠推断关联。 |
| U03 | 评审清单增加需求/实现分别判断、未覆盖范围与待验证风险口径，并重新编译注入 | 具体评审质量仍待真实任务评估。 |
| U04 | 沿用现有认领锁、身份和 attempt 检查 | 未验证多进程共享资源场景。 |
| U05 | 超时改为进程树清理、等待退出；不确定时停止重跑 | Windows 后代延迟写入回归通过；Linux/macOS 与清理工具故障注入未验证。 |
| U06 | 回滚固定到合并前 commit，并核对 HEAD/干净工作区 | 失败时报告未知且保留现场；状态写入失败明确报告 Git 与团队账本可能不一致。还没有跨重启自动对账。 |
| U07 | 依赖输出截断时标明完整任务记录位置；总量截断显示省略项，要求不要推断缺失约束 | 压缩后的交接尚无真实宿主证据。 |
| U08 | 沿用 README 编码守卫 | 无重复实现。 |
| U09 | 保留已知债务和归档原始记录 | 自动经验检索需先以少量真实任务证明收益和版本适用性，未上线。 |
| U10 | 沿用运行指标 | 这批修改前没有同一组真实任务基线，不能补造 A/B 结论。下一次固定任务、模型与预算后记录成功率、人工介入、耗时和未知消耗。 |
| U11 | DSH 源码继续在本仓库维护 | Codex 运行时适配是后续独立任务。 |
| U12 | 无性能改动 | 报告没有可复现的前端瓶颈。 |
| U13 | 现有真实工具回归已覆盖失败实现后孤儿评审/验证取消及计划继续编辑 | `scripts/quality-gates-orphan-convergence.test.mjs` 本轮 7 项通过；更广的随机操作序列仍未构造。 |

## 落地异常时核对

若 `agent_teams_land` 报回滚失败、清理未知或状态写入未确认，先停下同一工作区的继续落地。检查主树 `git rev-parse HEAD`、`git status --short`，再查团队任务的 `landedCommit` 与成员分支。合并提交存在而账本没有落地标记时，不能直接宣称完成或反复落地；先确定 Git 和账本各自的实际状态。不要对真实工作区手工套用测试中的 `reset --hard`。

本轮本机验证：`pnpm typecheck`、`pnpm verify:git-artifact`、`pnpm verify:issue-regressions`（217/217）、`pnpm verify:quality-gates`（187 通过、3 跳过）、评审简报 25 项、依赖输出 2 项均通过。

本机 Desktop 内置 `@deepseek-ai/dsh@0.3.0-rc.3`，复制出的实际运行图中 381 个 DSH 分包同版。当前 `compatibility.json` 的最新预览仅到 `0.2.2-rc.2`，推荐 `0.2.1-rc.2`；不能凭下面两项 smoke 直接扩大完整支持矩阵。桌面 profile 的插件 junction 指向 `D:\dsh-data\_agent-teams-candidate\pkg\package`，候选包与本工作区有 11 处字节差异。

隔离产品探针新增显式 `--host-version`，在桌面原装 Electron/CLI/Loader 与真实工具、文件、评审路径上测试同一份打包产物（SHA-256 `b78740ce48629cf807f032b1f8c35f5d414f5d04fdb2bbeb29c42870db1ae986`）：

- `node scripts/harness-workflow-verify.mjs --host-version 0.3.0-rc.3`：通过，队长直接执行三轮；报告 `C:\Users\WMQ\AppData\Local\Temp\dsh-workflow-rc5-2o5bP8`。
- `node scripts/harness-workflow-verify.mjs --host-version 0.3.0-rc.3 --executor-target executor`：通过，独立 executor 四轮；含未认证控制器写请求返回 401 的断言；报告 `C:\Users\WMQ\AppData\Local\Temp\dsh-workflow-rc5-xpVds9`。

0.3 的 Host WebServer 已通过路由 `auth: required` 与新的 Connection 鉴权服务执行准入，原 `requestRejection` 方法不存在。插件的 Web 路由包装现按宿主能力选择，旧宿主路径仍通过 `node scripts/web-routes-verify.mjs`。这些探针使用脚本模型，不验证真实 provider、完整桌面 UI、冷恢复、跨平台进程清理或断电式中断。仓库开发依赖仍固定在 `0.2.1-rc.2`；本机普通 Node 为 `v24.16.0`，低于桌面 0.3 运行时的 `v24.22.3`，故没有将 0.3 cohort 写入锁文件。

隔离验收后，`node scripts/sync-candidate.mjs` 先将旧版备份到 `D:\dsh-data\_agent-teams-candidate\pkg\package.bak-0.1.30-enhanced.27-20261218-181929`，再把当前工作区产物同步到候选包；`--check` 确认 297 文件 byte-identical。`pnpm verify` 最终 exit 0。运行中的 desktop profile 尚未重启，因此它是否已加载这些新字节仍待 `agent_teams_doctor` 真机确认。
