# 任务目标
实现范围预览、用户主动模型诊断、持久化多轮目标控制器、耗时用量费用复盘，并完成构建、回归及独立验证评审。

# 已完成
- 基线 fix-model-route-discovery / a304b53d551af3828a3c8b2ba411304b63cc4280；插件 0.1.30-enhanced.24；实装宿主 0.2.2-rc.5，仓库开发图 0.2.1-rc.2。
- t2 四切片、t6 序号修复、t8 六项修复及 t10 finding 分支闭合修复均已有作者证据；t3/t4/t9/t11 的失败、finding 和历史轮次保留。t7 独立验证通过。t8 越界和漏报事实没有被删除或追认为合规。
- t11 finding F-AMENDED-INHERITED-PATHS-NOT-BOUND 指出三份继承产物未进入评审快照。t12 完成后续需求契约，captain 建立 t13 repair → t14 verification → t15 strictBinding review → t5 integration 的正式依赖。
- t13 在已批准的 68 项范围内实施：评审显式 inScope 与正式 judged lineage 并集绑定，scheduler/claim/reassign 共用开始快照，结束复核冻结范围，持久化和交付检查继续审计当前字节。普通 ordering sibling 不获得覆盖；changedPaths 保持真实。
- 新增用户命令 agent-teams-resolve-escalation：真实 command/run、command/done、所属会话和持久化证据共同确认身份；先只读预检，再匹配摘要解除。业务审计追加与 escalated=false 原子提交；重复、并发、过期证据及持久化失败均有专项验证。
- t13 作者专项 80 pass；四功能行为 34 pass；quality 171 pass/3 Windows skip；typecheck、build、model-directory、consult、web-routes、corrupt-state、events、harness-contract、service、capabilities、git-artifact、diff 检查均 exit 0。其他命令日志见 [results.json](<C:/Users/WMQ/AppData/Local/Temp/dsh-t13-checks-6946701c48aa442d841bffc76039faec/results.json>)。
- 同一候选 SHA-256 `6711ea1c40ae0756730e81ea03b4417d46778c82edc7d9a3d666f70dc7f4e048` 的 rc.5 [current_session 三轮报告](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-BaYTVv/result.json>)、[指定 executor 四轮报告](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-6QjGIE/result.json>) 均通过：包含修复链、原实现者修复、独立评审、升级标志保留时完成 integration、真实宿主命令与持久化解除、最终交付及篡改拒绝。测试脚本调用真实宿主 registry，未声称实际 GUI 人工点击。
- 首次新增 integration 场景缺 verify，按门禁失败，报告 [result.json](<C:/Users/WMQ/AppData/Local/Temp/dsh-workflow-rc5-vcVYjO/result.json>) 保留。重复请求专项首次未复用原 run.args 而失败，改正输入后通过；原结果不删除。

# 当前正在做
 t13 repair，attempt 9c681d53-89f1-45f4-8d05-fe4bd68eb9f6：收尾文档、核对与开始快照的真实 delta，准备提交完整结构化证据；尚未经过 t14/t15 独立验证评审。

# 下一步
1. 核实最终文档、产物 hash、实际 changedPaths 及 17 项合同命令，预计数分钟。
2. 冻结同 hash 候选交 t14 独立验证和 t15 全范围 strictBinding 评审，由调度器安排。
3. 后续完成技术 integration；用户解除升级须通过获准加载后的真实命令，当前团队状态保持不变。

# 关键决策与理由
- exact-v1 保留精确文件与尾斜杠目录语义；legacy 不被静默迁移。显式评审范围由新评审绑定，不修补旧快照。
- 宿主命令注册属于用户入口；模型文本、confirmed/user/by 或自造 commandId 不能授予解除权。只有真正成功并持久化的 run/done 才能提交业务审计。
- 技术 integration、用户解除、最终 delivery 顺序分离，预检只忽略 escalated，其他所有阻断保持有效。
- 原 finding 四元组、immutable ledger、独立作者及当前字节审计保留；不清理旧失败、不扩大预算、不恢复坏账本。
- 本轮只写仓库及新临时隔离目录，不部署，不修改现有 profile、宿主、凭证或历史授权。

# 卡点与待确认
- 真实 provider 网络请求、GUI 点击和实账费用未验证；脚本 LLM 组合不能证明这些能力。
- 当前进程未加载新命令或新绑定语义，既有 review 入口仍有旧能力边界；加载需用户另行批准。
- t14/t15 独立结论和后续集成未完成，总体目标尚未完成。无需用户补充信息。

# 涉及文件
- [评审范围](<src/qg-verdict.ts>)
- [开始与结束绑定](<src/tools-guards.ts>)
- [调度领取](<src/scheduler.ts>)
- [成员领取](<src/tool-claim-task.ts>)
- [队长 takeover](<src/tool-reassign-task.ts>)
- [交付审计](<src/qg-delivery.ts>)
- [解除命令](<src/escalation-resolution.ts>)
- [命令注册](<src/index.ts>)
- [状态类型](<src/types.ts>)
- [持久化](<src/state.ts>)
- [范围反例](<scripts/quality-gates-verdict-scope.test.mjs>)
- [解除反例](<scripts/escalation-resolution.test.mjs>)
- [rc.5 场景](<scripts/fixtures/harness-runtime-workflow.mjs>)
- [工作流说明](<docs/team-workflow-improvements.md>)
- [进度](<PROGRESS.md>)
