# 原则对照表：poteto/brainmaxxing 的 16 条原则 × 本插件

这份表只做一件事：把 16 条原则逐条对到本插件的实现位置，或者明确写出「没有」。
它不评估门禁判定严格度（那是另一条约束：只加承接通道，不动严格度），也不包含第 4 项（按 poteto 实践重写用户流程）。

## 1. 来源与引用

| 项 | 值 |
| --- | --- |
| 索引 | <https://raw.githubusercontent.com/poteto/brainmaxxing/main/brain/principles.md>（HTTP 200） |
| 单条正文 | `https://raw.githubusercontent.com/poteto/brainmaxxing/main/brain/principles/<slug>.md`，16 个 slug 见下表 |
| 抓取日期 | 2026-12-17 |
| 对照的仓库状态 | `ec4d8e43dee639d6f5d94aed3ca16af7b298ecfc`（commit date 2026-02-27T19:47:24Z）。原则正文是 2026-02 的版本，之后上游若改过正文，本表不自动跟随 |
| 本插件侧依据 | 本次会话读过的源文件与 `docs/` 文件，行号按 2026-12-17 的工作区状态 |

索引把 16 条分成五组，顺序为 Core 6 条、Architecture 4 条、Verification 2 条、Delegation 3 条、Meta 1 条。下文按这个顺序排。

16 条正文全部取到，**没有「未取到」条目**。`subtract-before-you-add` 首次请求返回 502，重试后取到；`principle-map` 未取到正文之前没有落笔。

## 2. 判定口径

三档，定义写死在这里，免得后面的「部分覆盖」变成一句含糊的评价。

- **已覆盖**：本插件里有可指认的实现位置（`file:line`），而且这条做法由机制或测试保证，不靠人记得住。
- **部分覆盖**：有可指认的实现位置，但缺一个环节。「差在哪」一栏必须写出缺的那个环节，写不出就不许用这一档。
- **未覆盖**：仓库里找不到对应做法；或最接近的东西在性质上不是这条原则（例如「实现后撤回」不是「先做原型再选」）。

引用行号只写我这次实际读过的位置。行号会随改动漂移，看到对不上时以文件内容为准。

## 3. 结论速览

| # | 原则 | 组 | 判定 | 主要落点 |
| --- | --- | --- | --- | --- |
| 1 | foundational-thinking | Core | 已覆盖 | `src/types.ts:14-35`、`src/state.ts:186`、`package.json:91` |
| 2 | redesign-from-first-principles | Core | 部分覆盖 | `docs/impact-checklist.md:5-15` |
| 3 | subtract-before-you-add | Core | 部分覆盖 | `docs/progressive-loading.md:21`、`docs/quality-gate-hardening.md:421` |
| 4 | outcome-oriented-execution | Core | 部分覆盖 | `package.json:101`、`src/qg-create-completion.ts:451` |
| 5 | experience-first | Core | 部分覆盖 | `src/client/WorkspaceActivity.tsx:131,136`、`src/client/StagingPlanEditor.tsx:81` |
| 6 | exhaust-the-design-space | Core | 未覆盖 | — |
| 7 | boundary-discipline | Architecture | 已覆盖 | `src/qg-paths.ts:25,112`、`src/qg-create-completion.ts:101` |
| 8 | make-operations-idempotent | Architecture | 已覆盖 | `src/escalation-resolution.ts:61,102`、`src/state.ts:446` |
| 9 | migrate-callers-then-delete-legacy-apis | Architecture | 部分覆盖 | `src/qg-kinds.ts:2`、`docs/bug-a-source-gate.md:14` |
| 10 | serialize-shared-state-mutations | Architecture | 已覆盖 | `src/state.ts:96-105`、`src/scheduler.ts:382` |
| 11 | prove-it-works | Verification | 已覆盖 | `src/doctor.ts:247`、`docs/mutation-report.md:22` |
| 12 | fix-root-causes | Verification | 已覆盖 | `docs/bug-a-source-gate.md:1-14`、`docs/attempt-retention.md:23-38` |
| 13 | cost-aware-delegation | Delegation | 部分覆盖 | `src/types.ts:503`、`src/consult.ts:104`、`src/goal-controller.ts:24` |
| 14 | guard-the-context-window | Delegation | 部分覆盖 | `src/persona-briefs.ts:1-8`、`docs/progressive-loading.md:1` |
| 15 | never-block-on-the-human | Delegation | 部分覆盖 | `src/escalation-resolution.ts:50`、`src/index.ts:270` |
| 16 | encode-lessons-in-structure | Meta | 已覆盖 | `docs/impact-checklist.md:19-26`、`src/persona-briefs.ts:8` |

合计：已覆盖 6 条，部分覆盖 9 条，未覆盖 1 条。

---

## 4. 逐条对照

### 4.1 Core

#### 1. foundational-thinking — 已覆盖

- **原意**：先把数据结构和类型定对，再写逻辑；结构层做 DRY，代码层宁可重复三行也不提前抽象；脚手架（CI、lint、测试、共享类型）先搭；搭架子之前先做减法。
- **落点**：`src/types.ts:14`（`TaskStatus`）、`:26`（`TaskKind`）、`:35`（`TASK_KINDS`）、`:317`（`TeamTask`）、`:679`（`TeamState`）。状态迁移写成表，不写成散落各处的判断：`src/state.ts:186`（`TASK_TRANSITIONS`），唯一入口 `src/state.ts:241`/`:263`。脚手架：`package.json:91`（clean-build → tsc → tsdown → git-artifacts）、`package.json:101`（`verify` 长链）、`src/activation-guard.ts:11-14`（「纯函数，可在没有 host 的情况下测这条规则」）。
- **判定**：已覆盖。类型先于逻辑这点由 `src/qg-kinds.ts:2` 自己复述：从 `quality-gates.ts` 机械拆分、行为逐字保留——先有结构边界，逻辑才挪得动。
- **差在哪**：无。「工作区里没有一份文档把这条写成规矩」，但这条原则要求的是结构，不是文档。

#### 2. redesign-from-first-principles — 部分覆盖

- **原意**：新需求当新前提重做设计，不要在旧设计上打补丁；读遍受影响的文件，问「如果从零写，这条需求会变成什么形状」，把变更传导到类型、文档、示例；整体设计、增量交付。
- **落点**：变更传导这件事被写成了清单：`docs/impact-checklist.md:5-15` 的七层表（工具面、队长与成员口径、调度与生命周期、状态与读取面、客户端、交接材料、测试与文档），`:48-54` 的五行动手前自查。
- **判定**：部分覆盖。
- **差在哪**：有「改动会波及哪七层」的清单，没有「这次该重设计还是打补丁」的判据，也没有任何一次重设计的决策记录。想找「从零写会怎样」的痕迹，只能到 `docs/attempt-retention.md:23` 的根因分析里去凑——那是排障，不是重设计。

#### 3. subtract-before-you-add — 部分覆盖

- **原意**：先删再建，默认动作是减法；按实际用法设计，不为猜出来的边缘情况加东西；没有新内容的引用直接删，不留占位。
- **落点**：真发生过的减法：`docs/progressive-loading.md:21`（渐进加载被撤回，`agent_teams_open` 删除）；`docs/quality-gate-hardening.md:421`（「新增测试文件（已按 t14 决定取消）」）；`docs/quality-gate-hardening.md:495`（「已知限制与不做的取舍」）。
- **判定**：部分覆盖。
- **差在哪**：减法是个案判断，没有变成清单上的一个动作——`docs/impact-checklist.md:19-26` 的触发矩阵只回答「必须一起改什么」，不回答「能不能删」。`package.json:101` 的 verify 链只增不减，每加一项能力就多一条子命令，没有退出条件。

#### 4. outcome-oriented-execution — 部分覆盖

- **原意**：优化可验证的终态，不为中间态的稳定写兼容代码；中间态可以破，但必须在计划里、有范围、可回退；最终的验证不能谈。
- **落点**：终态是硬的：`package.json:101`（`verify` 串起 40 余项检查，`prepublishOnly` 也是 `build && verify`）、`src/qg-create-completion.ts:451`（verify 失败必须把任务标成 `failed`，写 `completed` 会被拒）、`src/qg-create-completion.ts:337`（证据不合格就不许完成）。
- **判定**：部分覆盖。
- **差在哪**：兼容路径没有退出条件。`docs/quality-gate-hardening.md` 里三处「向后兼容」段落（`:105`、`:191`、`:288`）说明了旧数据要能读，但没写这些读取分支什么时候删掉；`src/qg-kinds.ts:30` 的 `taskKindOf` 对未知 kind 一律兜底成 `work`，是永久的宽松兼容。

#### 5. experience-first — 部分覆盖

- **原意**：用户体验就是产品本身；敢说不要，少而精；先做原型再定；抠过渡、对齐、间距、反馈、错误态；收紧核心回路。
- **落点**：客户端有可指认的体验细节：`src/client/WorkspaceActivity.tsx:131`（错误条带重试按钮，`role="alert"`）、`:136-138`（载入骨架 + 空态标题/正文）；`src/client/StagingPlanEditor.tsx:81-82`（反馈区分 `alert`/`status` 与 `aria-live`）、`:158`（不可用态）、`:175`（loading 期间禁用）、`:345-347`（模型目录部分失败仍可用 + 重试）；`src/client/ActivityPanel.tsx:146`（四种任务状态各自保留文案与颜色）。
- **判定**：部分覆盖。
- **差在哪**：体验只出现在 client 层，host 侧没有同一套口径。`docs/impact-checklist.md:51` 把「错误文案、locale」列为最容易漏的一层，但那是提醒，不是标准；也没有任何一次「为了体验删掉一个功能」的先例——工具面仍在长。

#### 6. exhaust-the-design-space — 未覆盖

- **原意**：没有先例的决定，先做 2–3 个互相竞争的方案/原型，比过再落定；适用于新交互、多方案并存、靠手感定的产品决策。不适用于机械改动、目标明确的修复、只有一个可行解的场景。
- **落点**：无。
- **判定**：未覆盖。
- **差在哪**：仓库里没有原型、对照实现或方案比较记录。最接近的两处性质不对：`docs/mutation-report.md` 是对「检查能力」做变异探查（验证手段，不是设计探索）；`docs/progressive-loading.md:21` 是先做了一版再撤回（实现后撤回，不是先做原型再选）。

### 4.2 Architecture

#### 7. boundary-discipline — 已覆盖

- **原意**：校验、类型收窄、错误处理只放在系统边界（入参、配置、外部 API、协议）；系统内部信任类型，不重复校验；业务逻辑做成纯函数，外壳薄而机械。
- **落点**：路径分类是纯函数：`src/qg-paths.ts:11`（`parseScopeEntry`）、`:25`（`classifyScopePath`）、`:112`（`classifyChangedPath`）、`:144`（`inScopeOverlap`）、`:174`（`normalizeRerunDir`）；任务校验是单一入口：`src/qg-create-completion.ts:101`（`validateCreateTask`）带 `:152`–`:186` 的逐条拒绝理由；持久化读取处的边界校验：`src/state.ts:1571`（`describeTeamStateDefect`）、`:1440`（读取时校验 consult 预算字段）；预算判定也做成纯函数：`src/consult.ts:104`（`evaluateConsultBudget`）。
- **判定**：已覆盖。
- **差在哪**：无。边界在这几处是能指出来的一行（`export function` + 返回值里的 `ok: false` + 具体理由），不是一句约定。

#### 8. make-operations-idempotent — 已覆盖

- **原意**：凡是操作，都收敛到正确状态，跑几次、从哪开始都一样；自愈锁、按内容清理、收敛启动。测试就问三事：跑两次？崩在任意点？重跑是否同一终态？
- **落点**：命令式副作用按 `commandId` 去重：`src/escalation-resolution.ts:61`/`:102`（同一 `commandId` 再来，返回既有记录，不重复落盘）、`:27`（决策摘要绑当前 team+audit 字节，防止同一命令换个内容重放）；账本按事件 id 重放：`src/state.ts:462`（`reconcileFindingLedger`）；写入是临时文件 + rename：`src/state.ts:446`、`:1269`（`atomicWriteText`）。Windows 目标被独占打开时重试 rename，仍失败就保留旧文件并报错，不再原地直写。
- **判定**：已覆盖。
- **差在哪**：无。去重键是内容（`commandId` + 摘要），不是「跑过一遍」的标记。

#### 9. migrate-callers-then-delete-legacy-apis — 部分覆盖

- **原意**：新 API 是正确设计时，同一波里迁移调用方并删掉旧 API；不留长期双路径；适配是例外且限时；测试改断言新契约，只保护旧实现细节的测试直接删。
- **落点**：真做过：`src/qg-kinds.ts:2`（从 `quality-gates.ts` 机械拆分，调用方跟着换，行为逐字保留）、`docs/progressive-loading.md:1`（工具面从 14+1 收缩、`agent_teams_open` 删除）、`docs/quality-gate-hardening.md:421`（新增测试文件按决定取消）。
- **判定**：部分覆盖。
- **差在哪**：并存的通道没有删除计划。`docs/bug-a-source-gate.md:14` 写明 `sourceGateTaskId` 是「新增字段，不替代 `sourceTaskId`」——旧通道（`sourceFindingIds`）与新的承接通道长期共存；`src/qg-kinds.ts:30` 的 `'work'` 兜底、`src/qg-kinds.ts:48` 的可见状态集合都留了宽松分支，没有「旧字段什么时候下线」的约定。

#### 10. serialize-shared-state-mutations — 已覆盖

- **原意**：找出共享可变状态，用结构强制串行（锁文件、顺序阶段、独占所有权）；靠约定和意图不管用；串行做不到就消除共享（工作树、独立目录、独立文件）。
- **落点**：进程内每团队一条 promise 队列：`src/state.ts:9`（注释：「All mutations run through an in-process per-team queue」）、`:96-97`（`locks` map）、`:105`（`withTeamLock`）；成员级串行：`src/scheduler.ts:382`（`serializeMember`）；调度器的读写都在锁内：`src/scheduler.ts:424`/`:479`；跨 workspace 的共享账本也点名要串行：`src/state.ts:1352`。串行做不到就消除共享：`src/qg-create-completion.ts:245`（`inScope` 重叠直接拒绝创建，理由就写着「serialize these tasks or split the paths」）。
- **判定**：已覆盖。
- **差在哪**：无。锁是进程内的（`src/state.ts:96` 的注释自己说了），跨进程靠 `:1352` 的约定；这属于已知边界，不算缺环节。

### 4.3 Verification

#### 11. prove-it-works — 已覆盖

- **原意**：每个产出都要验真身，不能靠代理信号（mtime、新鲜度、自述、「能编译」）；验证失败先怀疑观测手段；委派时信产物（diff、文件内容、运行时）不信总结。
- **落点**：运行期身份自检：`src/doctor.ts:247`（`collectRuntimeDoctor`）、`:43-64`（报告字段：载入路径、stamp、git commit、版本比对、产物摘要、成员路由、状态目录），`:293`（文本渲染），工具入口 `:298`/`:307`（`agent_teams_doctor`，只读），验证脚本 `package.json:131`；对检查能力本身做变异探查：`docs/mutation-report.md:22`、`:25`；证据只认产物字节：`src/artifacts.ts:459`（`digestWorkspacePaths`）、`src/qg-delivery.ts:413`（`canDeclareDelivery`）、`:580`（交付四段固定）。另外 `docs/attempt-retention.md:42-45` 的探针对照 B/D 两组，专门验证「同一件事跑两次是不是同一个观测量」。
- **判定**：已覆盖。
- **差在哪**：无。doctor 只验载入身份与注册，不验业务行为——这也在报告中写明，不是偷偷放过。

#### 12. fix-root-causes — 已覆盖

- **原意**：不用症状补丁；先复现，问 why 问到 bedrock；grep 同型问题一次修完，不只修这一个实例；卡住就加日志不猜；只在重启后出现的 bug 先怀疑残留状态。
- **落点**：`docs/bug-a-source-gate.md:1-14` 是 t19 形状的 failed verification 走 repair 的根因修法（新增 `sourceGateTaskId` 通道，而不是放松门禁判定），拒绝条件写在 `:16-23`；`docs/attempt-retention.md:23-38` 把「attempt 丢失」追到 `src/scheduler.ts:334` 的 parked 状态与 running 边的删除，`src/state.ts:462` 的账本重放、`src/scheduler.ts:742` 的 F1 修点是同一个根因的两端；结构级防复发：`src/activation-guard.ts:33`/`:46`/`:64`（双载入在 mount 之前就被拒，且不产生副作用）。
- **判定**：已覆盖。
- **差在哪**：无。

### 4.4 Delegation

#### 13. cost-aware-delegation — 部分覆盖

- **原意**：每条委派边界都要有预算：先估回合数（setup/读完/实现/验证/提交）再决定派不派；把上下文前置，避免子代理重新发现；范围硬性封顶；协调本身有回合税，委派不是免费的。
- **落点**：预算落在工具面上，都是硬数字：`src/types.ts:503`（累计 token「重启就重置的预算不是预算」）、`:741`（`rerun_checks` 单命令 5_000–900_000）、`src/consult.ts:104`（回合/token/费用三重判定，`:156-161` 注明只实现运行期那一半）、`src/goal-controller.ts:24`/`:60`（轮次、修复、重规划、截止时间、token 预算）、`src/tools-types.ts:34`/`:36`/`:40`（preflight 的墙上时间/空闲/停顿/输出 token 上限）。
- **判定**：部分覆盖。
- **差在哪**：预算在工具面上，不在「要不要派、派几个」这个决策点上。委派成本只有事后指标（`src/harness-compat.ts:470` 的 `sumAssistantUsage`、`run-metrics` 相关模块），没有事先估算，也没有「这次该不该派」的检查表；`src/consult.ts:104` 明确表示费用维度只实现了一半（无账单价格，`src/goal-controller.ts:48` 直接抛 `COST_BUDGET_UNSUPPORTED`）。

#### 14. guard-the-context-window — 部分覆盖

- **原意**：上下文不可再生，每个 token 要值回票价；大负载外抛给子代理，主上下文只留摘要；不读用不上的东西；高频使用的内容内联在技能文件里；阶段规模限量、范围封顶。
- **落点**：成员口径的上下文是编译产物、有同步校验：`src/persona-briefs.ts:1`（「由脚本生成，勿手改」）、`:3`（`briefs/*.md` 是成员 persona 的运行时真源）、`:8`（改了 briefs 没重新生成就红）、`:99`（`briefForKind`）；派活清单本身 `briefs/review-checklist.md`、`briefs/verification.md`、`briefs/acceptance-templates.md`；分配语里对依赖产出有预算：`src/scheduler.ts:54-56`。
- **判定**：部分覆盖。
- **差在哪**：真正的上下文分层没有实现，方向还反着。`docs/progressive-loading.md:1` 记的是渐进加载被撤回、工具集常驻（`src/tool-names.ts:2-3` 现在多了 `agent_teams_doctor`），没有「大 payload 外抛、主上下文留摘要」的机制——成员自己去读多少文件、读多少字，没有任何上限；`src/scheduler.ts:54-56` 只约束拼进 prompt 的依赖产出量，不约束成员之后的读取。

#### 15. never-block-on-the-human — 部分覆盖

- **原意**：人是异步监督者，代理不许停下来等人；先推进再呈现，只有真歧义才问，让系统自己能恢复；不可逆动作（强推、删生产数据、对外发消息）仍然要确认；产品方向由人定，执行不许阻塞。
- **落点**：不可逆动作确实卡在人：`src/escalation-resolution.ts:50`（只有 owning human session 能 resolve escalation，子代理直接拒）、`:12`（命令 `agent-teams-resolve-escalation`）、`:36`（必须带核过的摘要和理由）。
- **判定**：部分覆盖。
- **差在哪**：默认口径是「不清楚就问」，与这条原则相反。`src/index.ts:270` 的队长规则 11 要求开团前先分析、只有歧义才问（这正是本仓库 `AGENTS.md`「开团前先分析」条款的落地）；「不许停等人类」没有任何检查点或告警，只靠队长自觉。

### 4.5 Meta

#### 16. encode-lessons-in-structure — 已覆盖

- **原意**：反复出现的修法写进机制（lint 规则、元数据标记、运行期检查、脚本），而不是写进「请记得」；同一句要求写第二遍就该结构化，然后把那句话删掉；记录 → 路由（一次性进笔记、反复进技能/lint、系统性进原则）→ 闭环。
- **落点**：触发矩阵：`docs/impact-checklist.md:19-26`（改什么 → 必须一起动哪些文件；「新增/删除工具」直接点名 `scripts/activation-guard.test.mjs` 的名单断言）；生成物与源同步由测试保证：`src/persona-briefs.ts:8`；数字/上限类回归写进反面教材：`docs/impact-checklist.md:42-46`（假 host 兜底让 CI 绿、`artifacts.ts` 上限 200→500 断言过期）；issue 号钉在代码注释里：`src/qg-kinds.ts:50-57`（issue #175A 的三路因果）。
- **判定**：已覆盖。
- **差在哪**：无。

## 5. 没写进来的东西

- 不评门禁严格度。这张表里没有「门禁该更严/更松」的判断，也没有因此修改任何判定。
- 不含第 4 项（按 poteto 四条实践重写用户流程）。用户明确不做。
- 行号来自 2026-12-17 的工作区。若某行对不上，先看文件——`src/qg-kinds.ts`、`src/doctor.ts`、`docs/impact-checklist.md` 都是近期改过的文件。
