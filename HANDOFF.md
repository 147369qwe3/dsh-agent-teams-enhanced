## 目标

继续修好 AgentTeams“旧验证失败后，即使另一次验证通过仍无法交付”的问题，保留真实失败历史和独立验收证据。

## 现在到哪了

- 四项功能已加载到当前 DSH：模型诊断、长期多轮指挥执行、范围预览、耗时用量复盘；实现说明见 [功能文档](<docs/team-workflow-improvements.md>)，加载证据见 [加载记录](<docs/workflow-candidate-load-validation.md>)。
- 原团队 `teams-workflow-improvements` 的 13 条 finding 已全部关闭；仍有三项交付阻断：`escalated`、t5 集成未完成、t19 失败验证未被合法替代。不要报告整体已交付。
- 纠错方案已冻结，但纠错代码尚未实现。详细设计在 [纠错交接](<D:/dsh开发/verification-correction-handoff.md>)；其中“副本仍在准备”已过时，以 [隔离完成记录](<D:/dsh开发/agent-teams-verification-correction/ISOLATION-HANDOFF.md>) 为准。
- 原仓库分支 `fix-model-route-discovery`，HEAD `a304b53d551af3828a3c8b2ba411304b63cc4280`；收尾前查到 132 项未提交改动，尚未 commit/push。本轮只覆盖本文件，未补做提交或验证。[PROGRESS.md](<PROGRESS.md>) 仍停在 t13 阶段，不能据它判断当前进度。
- 自动创建的会话 `sb-82d9a581-5be1-48e6-b432-83323ce5dd07` 已请求取消，但未核实是否完全停止；原团队尚未暂停或归档，t5 attempt2 仍为 in_progress。用户准备自行新建会话，不要自动重启开发。

## 试过什么

- 修复模型路由发现 → 已提交 `a304b53d551af3828a3c8b2ba411304b63cc4280` → 后续从这个提交加上当前未提交成果继续，不能只用旧 HEAD 重建。
- 在旧运行入口做正式评审 → 开始快照漏继承文件 → 获批加载候选后用新评审重新绑定，旧快照保留，不能补填。
- 直接验证 t16，同时把 t18 评审作为依赖 → t19 解析出四个 write 目标，无法唯一绑定 → 保留失败，别把普通排序依赖当验证来源。
- 新建唯一依赖 t16 的 t21，并声明 supersedes t19 → t21 通过但仍不能解除 t19 阻断，且两份验收合同不同 → 普通 supersedes 不足以证明重验了原合同。
- 用 integration 关联旧失败 → 现有规则只承认后续 repair → 放弃造无意义修复或故意失败，改走 t23 的正式纠错设计。
- 在原目录实现纠错 → 会改变旧验收要求保持的候选字节 → 改用 [独立副本](<D:/dsh开发/agent-teams-verification-correction/>)，旧目录保持冻结。
- 在副本运行 `pnpm-native.exe exec tsc --version` → 意外触发依赖维护和包装器变化 → 已留下差异证据；后续用直接 Node 入口，不再用 pnpm exec/run。
- 搜索会话级 `/close` → 未找到，只有退出整个应用的另一入口 → 没有执行应用退出；用户随后给出的本次交接指令已取代继续查找命令。

## 关键决策

- 原工作区保留旧候选和团队证据；新代码在独立副本开发，避免新构建破坏旧验收对象。
- 不删除失败任务、不补造 finding 来源、不改旧快照、不清除 escalated；只通过公开工具和真实用户命令推进。
- 下一份纠错候选必须重新构建、独立验证和评审；旧包加载批准只适用于旧 hash，不能沿用。
- t23 设计要求新验证逐字重验旧合同，并保留被移出依赖的字节和作者证据；详细接口与范围只引用 [纠错交接](<D:/dsh开发/verification-correction-handoff.md>)，这里不另抄一份。
- 当前用户只要求写本文件；此前要求的 commit、上传、停止后台工作尚未完成，后续先核对计划再处理。

## 证据与数字

- 取证失败：首次扫描识别到原会话，但“最后请求”仍是上一条收尾请求；按明确 session 重试后报 `handoff-scan failed: no log for -session session-6745bb70-e873-4264-b044-55b5981b00b8`，不采用包内条目作事实证据；以下依据已有文件和工具结果。
- 已加载候选 SHA-256：`6711ea1c40ae0756730e81ea03b4417d46778c82edc7d9a3d666f70dc7f4e048`；t14 独立执行 17 条命令全通过，专项 80 项、功能 34 项通过；真实 rc.5 组合覆盖当前会话三轮、指定执行成员四轮。真实 provider、GUI 人工操作、实账费用未验证。
- t18 正式绑定 141 项、t20 正式绑定 142 项；账本 26 个事件，13 条 finding 全闭；t21 绑定 t16 attempt2 的 131 项工件。最近 status 仍显示三项交付阻断。
- 独立副本基线 `972759d65a7f69bc496b08dfdaaf29b326afa488`；最近 Git 检查干净，开发文件 1107 个。隔离证据在 [证据目录](<D:/dsh开发/isolation-evidence-20261212-2248/>)，不等于纠错实现已完成。
- 原仓库远端 `https://github.com/147369qwe3/dsh-agent-teams-enhanced.git`；最近检查为 76 个已跟踪文件修改、56 个未跟踪文件。没有本轮 commit/push 成功记录。

## 你的偏好

- 用大白话说清“实装了吗、卡在哪、下一步做什么”，别只堆任务号和门禁术语。
- 指挥执行要能长期、多轮、少人工干预，不能退化成单轮交接。
- 新会话由用户自己创建；不要再悄悄开一个让用户找不到的会话。
- 用户希望成果 commit、需要时上传备份；本次尚未执行，别写成完成。
- 先读交接，核对现状和计划，用户确认后再开工。
- 本轮只写本文件，不改其他文件、不跑验证、不补做实现。

## 下一步

1. 先与用户核对两件事：先提交备份现有成果，还是先处理纠错；继续开发应进入 [独立副本](<D:/dsh开发/agent-teams-verification-correction/>)。确认后再执行任何收尾或开发动作。
2. 获确认后在旧目录跑 `git status --short`、`git log -1 --oneline`，通过 `agent_teams_status` 核对原团队，通过会话工具核对取消请求；看到实际状态再决定停止派发、提交和推送，不把旧 in_progress 当通过。
3. 开始纠错前读 [纠错交接](<D:/dsh开发/verification-correction-handoff.md>) 和 [隔离完成记录](<D:/dsh开发/agent-teams-verification-correction/ISOLATION-HANDOFF.md>)；方案从副本新增 `src/verification-correction.ts` 入手，正式暂存完整实现→独立验证→评审→集成任务图，等 Web 批准；不要修改原目录源码。
4. 验证时先把设计里的 pnpm 命令换成实际 Node 入口；例如在副本运行 `node .\node_modules\typescript\bin\tsc --noEmit -p tsconfig.json`。完整命令链须从副本现有脚本确认后冻结，不能只凭这条例子宣称通过；完成标准是新候选双 rc.5 组合、纠错公开入口及拒绝反例均通过，再请求用户批准精确 hash 加载。
5. 新版获批加载后，由原 owner 会话走真实纠错 check/authorize，新增重验原合同的验证及独立评审，再完成 t5 和用户解除升级。不能用现有 t21 冒充新纠错证据。

## 起手命令

读 HANDOFF.md，先跟你核对现状和计划，我确认后再开工
