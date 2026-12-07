# 阶段 1：交付可信度需求

> 状态：finding 阻断规则已依据用户明确选择冻结：所有未解决 finding 均阻断交付，defer/risk-acceptance 只能作为审计注记，不能解除阻断；仅有效且绑定正确的后续 review 明确标记 resolved 才能关闭对应 finding。该决定不授权额外的风险例外、角色资格或期限规则。其余技术接口细节仍按第 6 节记录。范围仅限取消的 implementation/repair 残留写入、未解决 review finding 的可审计处置与交付门禁；不实现阶段 2–4。

## 1. 目标、边界与基线

1. 取消的 `implementation` / `repair` 任务不能让已发生或无法排除的写入逃过交付审查。
2. 状态输出须呈现未解决 finding 的内容、处置注记及审计状态和交付影响，而不只给计数；完整的 finding 与处置审计记录须可检索。
3. 交付与处置使用预先定义的确定性规则，不依赖临时 TTY/交互批准。未询问用户绝不等于用户接受风险。
4. 本文不授权 OS 级沙箱、通用高风险操作策略、重启副作用幂等或团队经验复用，也不声称插件可以观察或阻止宿主无法枚举的范围外写入。

基线复核：分支 `main`，HEAD `2ed6c1dd417d24359f6613ac66c5d27ba6cb9b11`，版本 `0.1.30-enhanced.19`。复核时 `git status --short` 仍只有四个未跟踪 Markdown 文件：两篇既有研究笔记和两个阶段 1 文档，没有已跟踪改动；研究笔记不属于本任务。T0 文档 `docs/stage-1-baseline.md` 的 SHA-256（T1 只读复核）为 `4452268553745E8027CA3DFDEB4D895567E0215DE50B50D56684D6A489AF358A`。HEAD 中没有该未跟踪文件的对象可供 Git review-task 的提交/工件绑定，因此不能声称 T0 已有不可变 review artifact identity；此处记录精确工作树哈希和 HEAD 作为可复核锚点，不改写 T0 文档，也不宣称它替代正式的 task-bound review。

T0 基线测试：`node --test scripts/quality-gates-independent-review.test.mjs`，17 通过、0 失败；该测试集不覆盖本阶段所述取消写入和 finding 处置/展示缺口。缺口与路径证据详见 [`docs/stage-1-baseline.md`](docs/stage-1-baseline.md)。下面将代码当前能力作为现状，将拟增机制作为需求，二者不可混称。

## 2. 可由源码确定的现状

- `src/qg-delivery.ts:259-273` 对 cancelled quality task 直接 `continue`；实现/修复审查覆盖只对 completed 写入任务处理（`:283-290`）。scope/changedPaths 校验（`:329-335`）本身不代表有通过的独立 review。此前基线记录的只读探测显示取消的实现任务存在路径改动时仍可能得到 `ok: true`。
- `src/state.ts:241-249` 取消会撤销 `attemptId` 并标记 terminal，但不清除已记录 `changedPaths`，也不证明任务执行器或其他共享工作区写入者已经停止。reassign 路径会撤权后停止旧 member activation，并在 quiescence 成功后再开启下一 attempt（`src/tool-reassign-task.ts:127-180`）；不能把状态更新成功本身当成 cancelled writer 全部静默，也不能假定所有取消入口均共享这段停止流程。
- 新任务由多个创建入口显式初始化 `attempt: 0`（如 `src/tool-create-task.ts:172`、`src/tools-quality.ts:166`）；执行开始时 `beginTaskAttempt` 才递增（`src/state.ts:230-235`）。旧记录字段缺失不等同于数值零。`writeAuthorsComplete` 是作者归因字段，不是“未执行/未写入”的证明。
- 快照读取器区分 absence、hash 与范围缺口：`src/artifacts.ts:143-187,345-376,385-439`；类型与校验见 `src/types.ts:87-116`、`src/qg-guards.ts:66-89`。只有显式 `{present:false}` 且无 unreadable/error、完整枚举无 `gaps` 才是“已证实不存在”；`present:false` 且 `unreadable:true` 不可当作 absence。`present:true` 缺 SHA-256 不合法/不完整。
- scheduler 目前在 verdict 开始时抓 verdict 范围快照（`src/scheduler.ts:471-478`），并非对所有 implementation/repair 尝试都建立写前快照。因此残留检测要求是新增/复用机制必须满足的条件，不能声称当前已有全面写前证据。`claim_task` 与 scheduler 都调用 `beginTaskAttempt`（`src/tool-claim-task.ts:113-114`、`src/scheduler.ts:471-487`），reassign-to-captain 也会开启新 attempt（`src/tool-reassign-task.ts:164-171`）；任何 capability/attempt 发放入口都必须使用统一写前 snapshot/lifecycle 规则。
- Review chain 已有可复用的因果和独立性约束：`src/qg-review-chain.ts:75-101` 检查作者 lineage 与依赖图；`:121-157` 计算明确被审的写入链和依赖中的修复轮次；`:168-183` 只有 completed repair 可替代 failed/cancelled 写入；`:229-254,269-297` 校验 review 目标、依赖、作者完整性/独立性和写入终态。残留修复必须经此链路，而非把 cancelled task 改写为 completed 或挂靠无关 review。
- 当前 `ReviewFinding` (`src/types.ts:50-65`) 只有 id/severity/location/problem/requiredFix/resolved。通过门禁当前只对 high/blocker 未解决项硬阻断（`src/qg-create-completion.ts:338-350`），而本需求冻结为所有 severity 的 unresolved 均阻断。状态工具仅输出 `findings_open` 数量（`src/tool-status.ts:110-156`），文本任务渲染不输出 finding 详情（`src/tools-profile.ts:239-291`）。重试会清空当前 findings（`src/state.ts:197-205`）；须另外保留旧 attempt 的 finding 与处置历史。
- `src/state.ts:1576-1624` 将完整 team 目录移动到 archive；Markdown 摘要有限长，最多列每个 review task 20 项 finding 且全摘要可截断（`src/archive-summary.ts:32-42,234-257`）。摘要不等于完整审计账本。

## 3. 取消写入任务：残留证据、报告与修复审查路径

### 3.1 取消写入的四种唯一状态与 gate 结果

每个 cancelled `implementation` / `repair` 必须在 delivery 审计中且仅能归入下列一种状态。这里的 gate 结果只判定该取消写入项；团队交付仍须通过其他门禁，包括所有 unresolved finding 一律阻断。

| 状态 | 可证明条件 | 唯一 cancelled-write gate 结果 |
|---|---|---|
| **可证明从未启动** (`audited-no-execution`) | 从任务创建到取消的完整、持久生命周期记录证明从未发放 writer capability、从未创建/开始 attempt generation、从未发生 reassign/handoff/dispatch/owner activation，也没有由此任务启动的 writer。证明必须来自完整的持久化事件/能力记录及可验证的 task 身份/顺序；当前 `attempt`、`attemptId`、status 或 `changedPaths` 字段不能单独证明。 | 该取消写入审计通过；无需 residual repair 或 formal review。只说明没有可归因于该任务的启动/写入，不证明其他 writer 或整个 workspace 干净。 |
| **已启动，稳定且完整的 baseline/final 等同** (`audited-no-delta`) | writer capability 发放前已持久化 task/attempt/frozen-scope 绑定的完整 baseline；撤销能力后已证明所有可触及该 scope 的 writer quiescent 或有可验证隔离；同一冻结 scope 的 final 快照完整、稳定；baseline/final 的完整路径集合、presence 与存在文件的 SHA-256 内容相同；无无法解释的 scope 内写入或 audit gap。 | 该取消写入审计通过；无需 residual repair 或 formal review。输出 `audited-no-delta` 及比较证据。报告的 `changedPaths` 仍须列入审计；冻结 scope 外报告路径或未被任一完整快照覆盖的路径都不满足此状态。 |
| **存在可观察差异** (`residual-detected`) | 在完整稳定比较中，已冻结范围内的路径集合、presence 或文件内容与 baseline 不同，包括新增、修改、删除。 | 阻断交付；保留 cancelled 源任务和审计状态，并建立明确关联该源任务的 `repair`（或按获批任务合同新建 implementation），覆盖完整 affected path 集合，再由独立 completed passing review 审查当前稳定内容后才可解除 residual blocker。启动 repair 前，其作用范围的相关 writer 必须 quiescent，且 residual 必须已明确到足以定义完整范围。 |
| **证据未知/不完整** (`residual-unknown`) | 无法证明从未启动，或缺 baseline/final、缺完整生命周期/能力记录、范围未冻结/不完整、相关 writer 未证实 quiescent、快照不稳定、存在 unreadable/hash 缺失/枚举 gap、快照损坏或路径覆盖不匹配。缺失/legacy `attempt` 也归此类。 | 阻断交付；不得视为零差异或直接放行。保留 cancelled 源任务及 unknown 审计状态。先补可恢复的 quiescence/证据并重跑完整审计；只有因此重新分类为 `audited-no-execution` / `audited-no-delta` 才可通过该项。若所有 writer 已 quiescent/隔离后仍无法恢复完整审计，但能明确定义完整 affected scope，必须以源关联 repair/implementation 重建该范围并由独立 completed passing review 审查；无法证明 quiescence 或无法定义完整范围时不得启动写入性 repair，持续阻断。 |

“可证明从未启动”要求从创建到取消全程可验证且无生命周期事件缺口。源码当前会在取消时清除 `attemptId` / `handoffId`，并且 `activateTaskAttempt` 可以先发放 capability 而不递增 `attempt`；因此 `attempt === 0`（哪怕显式记录）、`attempt ?? 0`、缺字段、空作者清单、没有 `changedPaths` 或 `output` 为空均不能单独证明从未启动。没有完整的持久化生命周期/能力证据时必须归 `residual-unknown`。

不得以 `changedPaths` 单独宣称完整；它是任务自报，既不能保证涵盖所有写入，也不能建立完整文件集合。将其与 baseline/final 路径并集一起核对：若某报告路径在冻结 scope 外，当前比较不能证明任务全范围无差异，归 `residual-unknown` 并阻断。先完成所有相关 writer 的 quiescence，再尝试扩展或补齐审计范围；若原冻结 scope 已无法完整审计，但 residual 影响范围可明确定义，可保留 source 并建立 repair/implementation + 独立 review 重建该完整范围；若无法完整界定则持续阻断。若路径在同一完整冻结范围内、baseline/final 稳定相同，则保留审计记录但不单独构成 residual。

### 3.2 Quiescence 与快照稳定性

- 取消旧 attempt 后，必须等待所有可能修改比较范围的 writer 都已确认停止/空闲，再做最终比较；至少核验任务 owner/attempt 和任何由该任务启动的 writer。共享 workspace 上其他可能触及该范围的并行写入任务也必须 quiesce；若不能枚举完整 writer 集合、等待其停止或以机制证明其写入被隔离在比较范围外，则阻断。把 writer 路径纳入审查不能替代其 quiescence。
- 先撤销旧 `attemptId` 能阻止合法的旧 attempt 更新任务状态，但**不证明**其子会话、外部进程、已发起 I/O 或共享目录写入已停。超时、驱动停止错误、idle 信号缺失、member 状态与实际执行状态不一致都属于 quiescence 未证明，不可强制标 idle 后继续审计。跨任务共享写者不得用 task-local cancellation 盲目终止；须先以完整写者清单和实际停止/隔离证据确认其不再影响该 scope，再对 cancelled task 分类，否则其 residual attribution 保持 unknown/block。
- 在相关 writer 全部 quiescent 后，对同一冻结 scope 做单次 coherent final 审计并与 pre-capability baseline 比较；由读取器重验证文件身份及目录成员稳定性。读取开始前不允许剩余 writer；读取期间若 identity、bytes 或目录成员变化，必须报告 audit gap、阻断并重试完整审计。快照的有效覆盖须报告：baseline/final 路径并集、presence 变化、内容 hash 变化、`changedPaths`、缺失/不可读证据、枚举 gaps。只有路径集合完全相同、每条路径 presence 相同，且所有存在文件 SHA-256 相同，才是“完整稳定等同”；mtime/size 相同不足以证明内容相同，mtime 差异但内容 hash 相同不单独算 residual。目录枚举须有完整性证明，不以两份相同的部分枚举算零差异。
- 合法 absence 条目为 `present:false`、未标 unreadable、无错误原因且范围枚举完整；文件变成不存在/出现要作为路径状态变化报告。不可读条目、缺 SHA-256 的存在文件、缺路径、缺范围覆盖、缺 `ArtifactSnapshot` 或 `ArtifactScopeGap` 都是 unknown。已知不存在与读不到必须在机器状态及人类文本中使用不同标签。
- 同一冻结 scope 中出现 baseline/final 差异时，一律先阻断并记为 `residual-detected`，列出完整 affected path 集合，不能因作者归因不明而降为 no-delta。另核验 writer 与 task 的控制/启动关系，避免把写入错误归给某作者；差异无法可靠归因时须明示 attribution unknown，并由源关联 repair/implementation 与独立 passing review 覆盖这些路径。若 writer 在 final 读取时仍可写、无法形成同一稳定比较区间或路径集不完整，则属于 `residual-unknown`，先完成 quiescence/补证，不能假设为 residual 或 no-delta。工具策略不能替代此检测，也不保证拦截范围外写入。

### 3.3 可放行的修复及 review 链

有已知 residual path 时，不能因为取消任务 terminal 就放行。仅当相关 writer 已 quiescent 且 residual set 可完整界定，才可将残留整理为显式 `repair`（若工作契约本身确需重新实现，也可用新的 `implementation`，须符合经批准的任务合同），保留 cancelled 源任务身份与因果链：关联 `sourceTaskId`/依赖，列出全部 affected path（含删除项和仅存在性变化项）及任务完整 `inScope`，完整记录新 writer/attempt lineage。若 writer 仍可能修改该范围，或 residual set/scope 尚不完整，不得启动修改这些路径的 repair。不要重写旧 cancelled 任务为 completed，也不能用“空 diff”掩盖证据不足。

一条有效 review 必须经现有 review-chain 验证并：

1. 明确目标为 residual repair/新写入任务，并通过依赖闭包等待该任务；repair 源引用 cancelled 写入，不得只加一个旁路依赖。
2. 审查修复覆盖的完整 affected path 集合；审核的实际 `reviewedArtifacts` 必须能表达被删除文件的 `present:false`，且路径、presence/content/hash、目录枚举/gaps 均完整。声明范围内至少含 residual set；有遗漏、被截断/无法读取、无 SHA、当前 attempt 不一致均阻断。
3. reviewer 必须不属于该 repair/relevant write chain 的作者，按既有 reviewer 独立性和 active membership 规则验证；review 需 completed 且 pass，并且 closing verdict 绑定最终稳定的当前 bytes。
4. 若已执行任务满足 §3.1 的完整、稳定 baseline/final 等同，或以完整生命周期证据证明从未启动，则该取消写入状态可分别记为 `audited-no-delta` / `audited-no-execution` 并通过此项 gate；不需要为其生成 repair 或形式 review。此路径只关闭 cancelled-write residual gate，不清除或豁免其他 delivery blocker（特别是任何 unresolved finding）。

任何 `residual-unknown` 不能由 finding 的 defer/risk-acceptance 注记清除，因为这是门禁证据不足，不是风险放行项。取消后若 writer 尚未停止，不得取 final snapshot，也不得启动会改变被审范围的 repair；delivery 暂时阻断，须先完成撤权、等待实际 quiescence，再运行完整比较。若 writer 已 quiescent，但交付审计仍无法恢复完整证据，只有在能够明确定义完整 affected scope 时，才可保留 cancelled 源身份并建立显式 repair/implementation，在该范围重建状态并完成独立 passing review；不能定义完整范围时持续阻断，repair/review 不能假装弥补未知。

## 4. Finding 处置：数据、账本与确定性门禁

### 4.1 稳定身份与 attempt 语义

每个 finding 的门禁对象不是可变的 `(taskId, findingId)` 单键，而是至少绑定：`teamId + reviewTaskId + reviewAttempt + findingId + findingRevision`。`reviewAttempt` 优先用执行 attempt generation（必要时同时用 `attemptId`）；`findingRevision` 必须可比较 finding 内容（severity、file/line、problem、requiredFix、reviewed target/attempt 或等价的 canonical content fingerprint）。重复 id 不得让不同 review attempt 或内容修订共享 disposition。

每个 review attempt 的完整 finding snapshot 是该 attempt 的观察记录，不能取代此前仍未解决的 finding。旧 finding 只有在后续有效 review 用明确的 resolution/supersedes 事件引用其精确 revision 并留下验证证据后，才可从 active unresolved 集合移除；新 attempt 漏报、删除、复用 ID 或把内容改了都不构成解决，原 finding 仍是交付 blocker。新 attempt 中同 id 但内容变化视为新 revision，旧 disposition 不自动继承；即使内容相同，也按不同 `reviewAttempt` 区分并默认不继承。`resolved:true` 仅在有效且 binding 正确的 review 明确关闭该 revision 时生效，不允许借更新、删除或替换对象抹掉先前审计事实。旧 finding 被明确解决/替代后进入历史；finding 原文、解决事件与 disposition 仍留在账本。

“从未启动”不能只依赖取消后 task 当前字段：`activateTaskAttempt` 可先授予 capability 而 `attempt` 尚为 0，取消会清除当前 `attemptId`/handoff 状态。因此判断“无任何 activation/reassign/handoff”必须由可验证的持久生命周期事件/记录证明其从创建到取消没有该类事件；没有完整生命周期证据时—even 若字段值现在显式为 0—仍归 unknown。write-start snapshot 必须在授予 writer capability 前持久化并绑定 task/generation/scope；若无法在此之前完成写前快照，就不得把后续 snapshot 伪称 baseline。

### 4.2 持久化和追加历史

推荐规范账本位置：每个 team 的 state directory 下 `finding-dispositions.jsonl`（即 live `<stateRoot>/<teamId>/finding-dispositions.jsonl`，archive 后相对路径不变）。此为本需求建议的实现接口；如采用不同位置，必须证明同等的原子追加、团队隔离、archive 一并保留及可分页完整读取，并在 T1 review 记录决定。不要仅把处置写在 `TeamTask.findings` 可变字段或 bounded `TaskEvidence`/Markdown 摘要中。

**finding 本身也必须可恢复。** Review attempt 结束并使其 finding 成为质量门禁输入时，先把该 attempt 下完整的原始 finding 列表（含无处置项、resolved 状态、原始文本/定位和 finding revision）持久化为不可变 attempt snapshot/event，再允许任务后续 attempt 覆写 `TeamTask.findings`。处置事件引用这条 finding event。无论 finding 之后已解决、处置被撤回还是新 attempt 覆写当前字段，旧 finding 原文与变更关系始终可读；不得只保存有处置的 findings。

每个 finding 观察、处置注记、解决、替换/撤回写成不可变追加事件，最小字段：唯一事件 ID/单调序号；team/task/review attempt 身份；finding ID、revision/canonical 摘要及原始 finding 内容或可验证引用；事件类型与动作（例如 finding-observed、resolved、defer-note、risk-acceptance-note）；记录理由（调用者提供时）；由系统可验证来源取得的 actor 与系统时间（能力不存在时明确记为 unknown，不得自报）；若替换/撤回先前记录，指向被替代事件并记录原因（如可验证）。不要求创建授权角色、资格类别或期限规则；注记永不改变 gate。禁止静默原地覆盖或删除历史。

追加事件必须与 team-state 更新保持可恢复的一致性；若两者不能同一原子事务，明确写入顺序、重试/去重键及不一致检测，任何“team 状态显示已处置但 ledger 无记录”或反向不一致均阻断并显式告警。解析账本时遇到坏 JSON、缺序号/重复事件 ID、单调序列断裂、未知 schema/action、错误引用、缺失文件、部分写入/读取失败时，不能跳过错误行或取一个可用旧记录继续放行；该 finding 状态为 invalid/unknown，门禁阻断，状态显示审计故障。序列号及其连续性是本需求的完整性机制，不是可选配置。

每次新增、修改或取消处置注记均追加新事件。当前注记由同一 finding revision 链中最新**有效且未被有效 supersede/revoke** 的事件决定；校验不能仅凭最大时间戳。已被取代事件保留并显示为历史。resolved finding、旧 attempt/revision、修复任务、原注记均需保留 lineage，防止删除重建或重试造成审计断链。注记的有效性只影响其审计标签，不影响 blocker。

处置注记不得获得授权 gate 的能力；记录主体只使用现有系统可验证的 task/review/caller 身份。不得由 payload 自报 actor，也不在本需求中另设 `defer`/`accept-risk` 的角色、资格或授权等级。若现有记录能力不能提供可信身份，明确标注缺失/未知或不记录该身份；该缺口不影响注记永不解除 blocker 的规则。

### 4.3 状态与完整审计读取

处置注记记录不设自动有效期；不基于日期推断其过期。既有系统明确存储了过期状态时，可按该状态展示，但任何注记（包括标记过期者）都不能解除 unresolved blocker。

每个 finding 的 JSON 和人类可读状态至少展示：ID/revision、严重级别、文件/行、问题、要求修复、resolved 状态、处置注记（无/无效/已标记过期/已撤回/已取代/当前记录）、记录理由及可验证的来源身份/系统时间（仅在现有运行时可提供时）、失效原因及该项对 review/delivery 的实际影响。保留计数，但不得用计数代替条目。无处置必须显式标“未处置”；defer 或 risk-acceptance 注记不得显示为豁免或放行，未解决项一律显示为 delivery blocker。

全量 finding 和 ledger history 必须可按 team/review/finding/attempt 查询并分页检索，不以状态消息或摘要的有限窗口作为唯一证据源。若当前状态/归档摘要因字符或条目上限截断，须标出总数、已显示数、遗漏计数/ID 范围和续读标识，并提供全量继续读取入口；缺页/序号 gap 明确显示且阻断审计完整性。归档摘要必须给出稳定的 team/archive ID 与可直接定位的完整归档 `team.json` 和 ledger 路径/检索接口；分页 API 应有稳定 cursor、连续性校验和可重复查询语义，并能读取被截断项目的全部原始 finding 字段（特别是完整 `requiredFix`）及所有追加/替代事件。不得仅指向可能已截断的摘要或未经核对的局部导出。若定位入口缺失、归档文件缺失、页读取失败/重复/跳号、记录数量与序号不一致，必须显示审计不完整并阻断；不能以“summary 已写出”推断完整记录仍可用。归档摘要不得声称自身完整。审计检查应能从源事件重算“当前处置”和历史状态，并与 delivery gate 使用同一 resolver，避免 JSON、文本与 gate 判定不一致。

### 4.4 严重级别与处置策略

**代码现状**：当前 review completion 对 unresolved `blocker` / `high` 阻断（`src/qg-create-completion.ts:338-350`）；当前模型还没有 finding disposition。实现现状与下表的已选择产品规则不同，不能据现状放行 medium/low unresolved findings。

**已选择的产品政策**：用户明确选择所有 unresolved finding 一律阻断 delivery；defer 与 risk-acceptance 只能作为审计注记，无论记录是否完整或有效，都不解除 blocker。只有后续有效且正确绑定的 review 明确将对应 finding 标为 resolved，才从 active unresolved 集合移除。无临时交互确认；无交互不等于接受风险。

| Finding 状态/严重级别 | 无处置注记 | `defer` 注记 | `risk acceptance` 注记 |
|---|---|---|---|
| `blocker` unresolved | 阻断 | 阻断；注记不豁免 | 阻断；注记不豁免 |
| `high` unresolved | 阻断 | 阻断；注记不豁免 | 阻断；注记不豁免 |
| `medium` unresolved | 阻断 | 阻断；注记不豁免 | 阻断；注记不豁免 |
| `low` unresolved | 阻断 | 阻断；注记不豁免 | 阻断；注记不豁免 |
| severity 未知、缺失或无法解析，且不能证明有效 resolution | 阻断 | 阻断；注记不豁免 | 阻断；注记不豁免 |
| finding 或其所引用的 resolution/disposition 记录缺失（其来源本应提供）、未知、无效、无法读取，或现有数据明确将 finding/记录标记为过期；账本不完整 | 审计无效/未知 → 阻断；不得跳过 | 审计无效/未知 → 阻断；不得跳过 | 审计无效/未知 → 阻断；不得跳过 |
| finding 已由有效且绑定正确的 review 明确 resolved | 不因缺少可选处置注记而重新变为 unresolved | 注记仅供审计 | 注记仅供审计 |

“没有可选注记”与“缺失本应存在或被显式引用的审计记录”须区分。前者不改变有效 review 的 resolution；后者是完整性错误并阻断。处置记录标记过期时，不新增到期计算规则；该注记不能解除任何 unresolved blocker。

### 4.5 finding 记录与解析规则

`defer` 或 `risk acceptance` 若记录，只作可审计注记，不改变 unresolved 状态、delivery blocker 或 pass/fail。此处不设处置白名单、资格分类、授权角色、有效期限或风险例外；这些不是用户选择的一部分，也不能由实现者补定。记录来源身份和时间仅在现有认证调用者与系统记录能力可验证时呈现；不可验证时显示缺失/未知，绝不因此给出放行。

Resolver 必须针对每个 finding 同时判断 finding binding 与 review resolution binding。仅当后续 review 已完成、其绑定的 review/task attempt 与 finding 精确 revision 可验证、review 结果明确关闭该 finding 且所需 artifact/scope evidence 完整有效时，finding 才不再属于 unresolved。单独的 `resolved:true` 或 disposition 记录、未完成/失败 review、错误/陈旧 attempt、revision/target 不匹配、漏报、同 ID 覆盖、缺失字段或无法验证的引用均不能关闭 finding。若无记录/记录损坏/未知状态使系统不能证明有效 resolution，保持 blocker 并报告审计错误。

当 finding 本身缺失/未知/无法解析，或其 resolution binding 不完整、无效、部分读取、陈旧或不符时，不能跳过记录或回退旧状态；状态明示原因并阻断 delivery。处置注记缺失时明确呈现“无注记”，它不能为 unresolved finding 开放放行；如账本/历史事件读取损坏或不完整，审计结果本身阻断。注记无效或绑定不符时不得作为豁免依据，并须如实显示；有效 review 已明确关闭且正确绑定的 finding 不因不存在可选注记而重新变成 unresolved。状态视图与 delivery 使用同一 resolver 和状态截点。没有 TTY、无人操作或暂时无法取得身份不改变此判定。

## 5. 向后兼容与迁移

- 旧任务没有 disposition ledger/identity 字段：原样读取，但所有当前 unresolved findings 视作“未处置/无有效记录”并阻断；不能因 legacy status 的 high-only 检查自动视为已接受或已解决。不得伪造 actor、时间、attempt、finding revision 或批准事件。
- 若旧 review `attempt` 缺失，显示“attempt 未知”并阻断要求特定 attempt 处置或审查的路径；禁止 `?? 0` 推导其为第一轮。既有 `present:false` 只有满足第 3.2 的 absence 完整性条件才可复用；否则归 unknown。
- 新 schema 必须校验写入和持久化读取；非法字段、未知枚举、重复 ID、过期状态记录（若已有该状态）、cross-task/review 引用、部分 ledger 均保留为可诊断失败，不静默清洗成通过。本文不新增 disposition 有效期限或过期计算规则。读旧文件可兼容，不等于放松 gate。
- 修复新 finding 应保留旧 finding/处置并生成明确 resolution/obsolescence 链接；不能仅用相同 `id` 覆盖历史。退役/归档须整体保留 team state 和全量 ledger。

## 6. 已冻结的取消审计接口边界与其他实现记录

Finding 的阻断政策和 cancelled write 的四态/零差异规则已确定。下列接口顺序是必须满足的需求，不是可由实现选择弱化的建议；负责人应在实现前将具体 API/字段/错误路径映射到这些边界，并由独立 reviewer 检查。其他存储/查询细节仍可在不改变 gate 的前提下选择。

1. **Writer capability 发放前的 baseline 与生命周期记录**：每个 `implementation`/`repair` attempt 在发放可写 capability、dispatch、claim 或任何可启动 writer 的动作之前，先将 baseline 持久化并绑定 `teamId + taskId + generation/attempt + frozen scope`（以及可得的 `attemptId`/owner）；范围必须由 task 合同或明确冻结路径集合确定，空/未定义 scope 不可充作“完整零差异范围”。同时持久化有序 lifecycle/capability 事件，使创建、capability 发放/撤销、attempt 开始/结束、dispatch、reassign/handoff 和 writer 身份能从完整记录重建。baseline 或 lifecycle 写入失败时，不得发放 capability/派发 writer。该规则适用于 scheduler、`claim_task`、reassign/takeover 及任何其他启动入口；不允许某入口绕过统一的 pre-capability hook。若受取消任务启动的并行 writer 会与同一冻结 scope 的快照重叠，baseline/final 必须以覆盖相同写入时间窗的审计 epoch/snapshot cohort 绑定这些 writer；无法确定它们在该期间对文件的写入归属时，归 `residual-unknown`，不能把共享差异强归任何一个 task。
2. **Never-started 的证明源**：只有完整、连续且持久的 task lifecycle/capability 记录证明从创建到取消完全没有 capability 发放、attempt generation、dispatch/owner activation、reassign/handoff 或关联 writer，才是 `audited-no-execution`。`attempt === 0` 只能作为辅助一致性字段，不能单独作证；缺事件、legacy 无事件、序列断裂、存储错误或来源不可验证均为 `residual-unknown`。
3. **取消、撤权、Quiescence、final 顺序**：先持久化 capability revocation/cancel；随后枚举所有能够触及该 frozen scope 的 attempt/owner/child/并行 writer 并等待真实 quiescence；若共享 workspace 另有 writer，须证明它们已停止或机制上隔离于比较范围之外。只有停止状态逐一可验证且 writer 集合完整，才可读取 final。若未 quiesce、超时、错误或状态未知，不取可放行 final snapshot，直接 `residual-unknown`/block。不得以 task terminal、`attemptId` 已清空或成员 idle 单字段替代 quiescence 证据。
4. **稳定 final snapshot 与四态 resolver**：quiescence 之后对同一冻结 scope 取完整稳定 final，覆盖路径集合、presence、存在文件内容 SHA-256 和目录枚举完整性；任何读取中变化须报告 gap 并重试完整读取，不能把两份部分快照相等视为 `audited-no-delta`。同一 resolver 必须按 §3.1 产生四种状态及唯一 gate 结果：`audited-no-execution` 通过 cancelled-write 项；`audited-no-delta` 通过该项且不要求 repair/review；`residual-detected` 阻断并要求源任务关联 repair/implementation + 独立 review；`residual-unknown` 阻断，先补 quiescence/审计证据，只有在 writer 已停且证据仍不可恢复、完整范围可界定时，才允许源关联 repair/review 重建并审查该范围，范围不可界定则持续阻断。
5. **实现映射和仍待选的非政策接口**：实施者须明确每个生命周期事件在哪些持久化字段/记录中写入、读回、校验完整性及排序；能力发放前 baseline 和 lifecycle 事件如何原子或可恢复地持久化；cancel 的全部入口如何统一调用 revocation/quiescence；其他任务/外部 writer 如何识别为 task-owned、已存在共享 writer 或无法确定；snapshot cohort/epoch 如何绑定 writer cohort 及前后一致的时间窗；无法枚举时如何以隔离证明取代；stable snapshot 如何记录 scope/hash/gap，并由 delivery 使用同一 resolver。接口名称/结构可按实现选定，但上述失败结果不可变更。另可选择 disposition ledger 的最终文件名/格式/原子追加恢复、查询与分页 API、finding revision canonical fingerprint、状态输出上限及 snapshot/ledger/task-state 的恢复协议；这些细节不得改变任何 unresolved finding 阻断规则、取消写入四态结果或审计可检索性。

不得将尚未命名的代码级 API/字段扩张为等待风险放行权限、角色或期限批准；severity matrix、audited-no-delta 无正式 review、以及未知/不完整即阻断的规则均已冻结，不可由实现者变更。

## 7. 对独立 reviewer（t14）意见的闭环及当前要求

T14 的结构化结果记录了一个 blocker finding `R1`，没有 2 High + 5 Medium 结构化 findings；其 acceptance 中要求的“2 High 与 5 Medium”是审查类别/检查范围，不是可从结果文件逐条引用的七个 finding ID/严重度。本节逐项回应能够识别的审查主题，并记录后续用户明确选择如何处理 R1；不补造并不存在的 finding 名单。

**T26 正式后续轮次（requirements round 5）**：当前任务图将 T26 关联为失败的 T18（requirements round 4）的更高轮次跟进。此记录不改写 T18 的 `needs_revision` 结果，也不重新解释 T19、T20 或 T21 的既有结论。T19 已通过并记录用户明确选择：所有 unresolved finding 均阻断，`defer`/`risk acceptance` 仅为审计注记，不能豁免；只有有效且正确绑定的 completed review 明确解决精确 finding revision 才能关闭。T20 的独立复核通过了这一策略；T21 的通过结论涉及取消写入四态规则，其中完整稳定的 `audited-no-delta` 可通过取消写入项而无需 repair/formal review，不改变 finding 阻断政策。T26 仅重申这些已通过且已授权的要求，不增加角色、风险资格、期限、非阻断例外或阶段 2–4 内容，也不依赖临时交互批准。

- **取消任务修复与 review 链（审查主题已具体化）**：residual set → 保留 cancelled 源任务 → 明确 source/dependency 的 repair → repair 完整 affected path（含删除/absence）、当前 bytes 与独立 completed passing review。未知 residual 无 disposition 旁路。参见 §§3.1–3.3、AC-1/3。
- **writer quiescence（审查主题已具体化）**：撤销 capability 后等待并枚举所有影响 frozen scope 的真实 writer idle；未停止、状态未知或无法证明范围隔离时，禁止取得可放行 final comparison；读取期间漂移使 audit invalid。参见 §§3.1–3.2、AC-1。
- **`present:false` 与 unreadable（审查主题已具体化）**：known absence 要求无 unreadable/error、路径身份有确定结果且完整覆盖/枚举无 gaps；伴 unreadable、缺 hash、缺 path/覆盖、enumeration gap 为 unknown/block。参见 §§2、3.2、AC-7。
- **legacy `attempt`（审查主题已具体化）**：never-started 仅由从任务创建到取消完整、连续、持久的 lifecycle/capability 事件证明从未发放 capability、开始 generation、dispatch、owner activation 或 reassign/handoff；`attempt === 0` 不是单字段证明。missing/default-inferred attempt 或生命周期事件缺失/不完整均为 unknown。参见 §§2、3.1、4.1、6、AC-2。
- **finding 历史/current item（审查主题已具体化）**：每次 review attempt 的完整 finding 原文（含 `requiredFix`）先持久化，之后 retry 才可覆盖 task 字段；处置事件绑定 exact attempt/revision，追加不覆盖，新 attempt 不自动继承；当前项依有效 supersede/revoke 链确定。参见 §§4.1–4.2、5、AC-4。
- **archive 截断与完整记录定位（审查主题已具体化）**：有稳定 team/archive 标识与可直接定位的 full archive team state/ledger 路径或全量读取 API；摘要标明总数/截断/遗漏并可 continuation，分页连续性可验证，必须恢复完整原 finding（包括完整 `requiredFix`）和事件；缺页、缺原文或不完整档案明确阻断。参见 §§4.2–4.3、AC-6/7。
- **T14 blocker R1（被后续用户明确政策取代）**：T14 指出当时缺少 medium/low 与 defer/risk-acceptance 处置的 gate 矩阵及授权字段；随后用户明确选择所有 unresolved finding 一律阻断，defer/risk-acceptance 仅作审计注记、不解除 blocker。§4.4 已按此给出 blocker/high/medium/low/未知 severity 的逐行确定结果；不再要求 risk disposition 的放行资格、角色或期限授权。该政策修订不得扩展成阶段 2–4，也不得创建任何非阻断例外。

## 8. 可验收条件与回归矩阵

“有效放行”均指同一 resolver 同时给出可核验状态 JSON、人类文本和 delivery 判定；缺证据时错误与 blocker 可见且不能 panic/降级 pass。

验收条件：

- **AC-1 残留完整性**：所有 cancelled implementation/repair 必须归入 §3.1 四种唯一状态，并按对应 gate 结果处理。所有已启动/可能启动的写入须有 capability 发放前持久化且 task/attempt/frozen-scope 绑定的 baseline、覆盖同一 writer 时间窗的审计 cohort、真实 quiescence/隔离证明与同 scope 稳定完整 final；新增/修改/删除均可识别。unknown、不可读、缺哈希、缺快照、未 quiesce 或枚举不完整必定阻断。
- **AC-2 从未启动分类**：只有完整、连续、可验证且持久的 lifecycle/capability 记录证明从创建到取消无 capability 发放、generation/dispatch/activation、reassign/handoff 或关联 writer 时，才可记 `audited-no-execution`；`attempt === 0` 不是单字段证明。缺字段、记录 gap、legacy 来源不明与没有 changedPaths 均归 unknown/block。
- **AC-3 修复与 review**：`residual-detected` 必须保留 cancelled 源身份、关联显式 repair/implementation、定义完整 affected path 集并由独立 completed passing review 覆盖当前稳定 bytes 后方可解除。`residual-unknown` 先阻断；可补的 quiescence/证据缺口须先修复并重跑审计。若 writer 已 quiescent 仍不能恢复完整审计，但能明确界定完整审查范围，则必须以源关联 repair/implementation + 独立 completed passing review 重建并审查该范围后才可解除；未 quiesce 时不得启动写入性 repair 或 final comparison。若范围无法完整界定，持续阻断，repair/review 不得伪装消除未知。任何缺路径/不独立/stale binding 阻断。`audited-no-execution` 与完整稳定 `audited-no-delta` 均通过 cancelled-write 项，无需 repair/formal review，不影响其他 blockers。
- **AC-4 Finding 身份/历史**：每个 attempt 的完整 finding 原文先于 retry 被覆写而持久化；action 记录引用精确 finding revision；事件追加不可覆盖，旧/无效/撤回状态可查询，新 attempt 不自动继承。
- **AC-5 处置门禁**：`blocker`、`high`、`medium`、`low` 与未知 severity 的 unresolved finding 均阻断；无处置、`defer` 或 `risk acceptance` 注记（无论有效、无效或缺失）均不能解除阻断。只有后续有效且 binding 正确的 review 明确关闭精确 finding revision 后，该项才不再 unresolved。finding 或 resolution 的缺失/未知/无效、无关或陈旧绑定均不得放行；无效或无法读取的 disposition 记录不能解除 unresolved blocker，若既有数据明确将 finding 或 disposition 记录标为过期，也不能据此放行。本需求不添加基于日期的过期计算规则。无交互确认不构成 accept。
- **AC-6 状态一致与审计**：状态 JSON、文本、delivery 结果基于同一 resolver，呈现每个 finding 内容、处置注记与审计状态、可用的理由/身份/系统时间和实际 gate 影响；完整 finding+event 可分页检索，summary truncation 不丢失源记录或伪称完整。
- **AC-7 兼容与失败安全**：旧/损坏/不完整状态可诊断且不伪造字段、不崩溃、不静默跳过审计记录；不能证实的残留或处置一律可见并阻断。
- **AC-8 范围与审计边界**：实现不得扩展阶段 2–4、不得增加高风险操作策略或 OS 级沙箱，不得引入依赖临时交互确认的批准路径；finding 的 disposition 仅作审计注记，不能改变 AC-5 的阻断结果。取消写入残留、writer quiescence、稳定完整快照与 repair/independent-review 规则仍按 §§3.1–3.3 验收。

| 场景 | 输入/故障注入 | 预期状态与门禁 |
|---|---|---|
| never-started cancellation | 从 task 创建到取消有完整连续 lifecycle/capability 记录；无 capability 发放、generation、dispatch、owner activation、reassign/handoff 或关联 writer | 唯一结果 `audited-no-execution`，该取消写入项通过且无需 repair/formal review；不声称其他 writer/整仓干净。仅 `attempt=0` 或创建记录字段不够 |
| legacy/missing lifecycle or attempt | 生命周期事件/能力记录缺失、断序或不可验证；attempt 缺失/非数值/默认推断；即便 `changedPaths` 为空 | 唯一结果 `residual-unknown`，交付阻断；不以 `??0`、作者 complete 标志或无 changedPaths 放行 |
| cancelled, complete no-delta | 任务执行过；capability 发放前 task/attempt/frozen-scope baseline 已持久化；撤权后所有相关 writer 证实 quiescent；scope 完整、final 稳定，路径集/presence/SHA-256 内容完全相等且无 gaps | 唯一结果 `audited-no-delta`，该取消写入项通过且无需 repair/formal review；与 never-started 状态不同，不影响其他 blockers |
| residual add/change/delete | 对冻结 scope 分别新增、修改、删除；存在性 false↔true | 唯一结果 `residual-detected`：精确列 affected path 与类型/摘要；取消任务不被跳过；保留源任务且需第 3.3 完整 repair+independent review 才可解除该 blocker |
| changedPaths without byte delta | `changedPaths` 有项但完整稳定快照中最终路径集合/presence/SHA-256 与 baseline 完全相同（例如已恢复） | 纳入 audit set 并解释当前审计；唯一结果 `audited-no-delta`，不因 self-report 单独升为 residual，无需 repair/formal review |
| missing/incomplete snapshots | 缺 baseline/final、空/漂移 scope、pattern escape、directory cap/gap、enumeration 不一致、missing path record，或无法证明 writer 全部 quiescent | 唯一结果 `residual-unknown` 并 block；显示每个 gap/错误原因。先补证并验证 quiescence；未 quiesce 时不取 final 或启动写入性 repair。只有 writer 已停止后证据仍不可恢复且完整范围可界定，才源关联 repair/review 重建该范围；无法界定则持续阻断 |
| absence vs unreadable | 明确 ENOENT 且完整目录枚举；对照权限拒绝、symlink escape、IO error、`present:false, unreadable:true` | 前者是 known absent；其余是 unreadable/unknown 且 block，不可折为相同状态 |
| missing hash / unstable read | `present:true` 无 sha256，读取期间 bytes/identity/目录成员变化、最终重验证失败 | schema/audit invalid，block；不得由 mtime 或 task self-report 替代 SHA 内容核验 |
| writer not quiescent | 取消后 child/attempt 未 idle、停止超时、quiescence error，或共享 scope 仍有可能写入者 | 不做可放行的 final comparison；报告 writer id/state 并 block。复测确认全部停止后再取稳定最终快照 |
| repair/review lineage | residual repair 未连 cancelled source、遗漏被删路径、无依赖、旁路 review、作者重复 reviewer、review stale/wrong attempt、artifact 缺少 | 对每一种关系/缺项分别阻断；正确修复链、完整路径和当前 bytes 由独立 reviewer pass 后才可解除 residual blocker |
| severity matrix | blocker/high/medium/low/未知 severity，分别无处置、defer 注记、risk-acceptance 注记；记录完整/无效/缺失 | 所有 unresolved 项均阻断；处置注记从不解除 blocker；未知或无效证据阻断。仅有效且 binding 正确的后续 review 明确解决指定 finding revision 后移出 unresolved 集合 |
| finding identity across retries | 同 ID 同/异内容、同/异 attempt、resolved 后重提；旧 disposition / replay / supersede | old attempt/revision 的处置不能错误套用新 revision；历史事件不删除，resolver 选择唯一 current event；歧义/冲突 block |
| malformed or explicitly expired records | finding/resolution 证据缺失/未知/无效，或既有系统明确将注记标为过期，错误 binding、坏 JSON/重复 event/断序/文件缺失/部分读取 | 显示具体审计错误并阻断；不得跳过坏行或回退旧事件放行。defer/risk-acceptance 注记无论有效性均不能解除 unresolved blocker |
| identity and no TTY | caller 自报 actor、系统无法提供可验证身份、TTY/input disabled | 不采信 payload actor；可信身份缺失如实标为 unknown（若可记录），不得因此放行。无临时交互确认，unresolved finding 仍阻断 |
| status and resolver parity | 多个 findings、有效/无效 dispositions、全量大于输出上限 | JSON + 文本各项显示内容/处置/效力/原因和 delivery 影响；显示计数与页游标、遗漏范围；三种视图判定由同 resolver 生成 |
| archive beyond summary | findings >20/task、summary 超 24,000 字符、history 多事件、归档读取损坏或缺页 | 摘要标 total/shown/truncated 并提供 full archive + ledger 的分页路径；必须可检索全部事件；损坏、缺页不可宣称完整且须保留 blocker/警告 |
| legacy state / no TTY | 旧 findings 无处置，旧 attempt missing，TTY/input disabled | 兼容读取；旧 unresolved finding 按未处置处理并阻断；无临时 prompt/交互也不会被误判接受 |

除上述情境外，实施前的独立评审至少检查：quiescence 是否覆盖所有 cancellation entry points；snapshot 绑定 task attempt/冻结路径；取消修复 review 是否严格用现有 source/dependency lineage；同一 finding resolver 是否用于状态/显示/gate/archive；账本故障是否 fail closed；实现是否遵守所有 unresolved finding 均阻断及处置注记不得豁免的既定规则。

## 9. 方案 A 的实施边界（2026-12-07）

用户选定方案 A：旧团队只归档留档，不宣称关闭；本阶段在一个新的实现任务里收紧既有 resolver，并把可证明的边界写死。以下记录本轮实际实现与**未**实现的内容，避免下游把部分实现误读为全量承诺。

### 9.1 200 路径上限与工作区

- 团队工作区固定为 `D:\dsh开发`；实现范围是 57 条显式路径，全部以 `agent-teams-plugin/` 前缀、相对团队工作区。
- `MAX_EXPANDED_ARTIFACTS = 200` 是硬预算：显式路径与目录展开共享同一预算，超出即产生 gap，写能力发放（claim）会因 gaps 拒绝。实现轮禁止通配符与目录 scope；若必须覆盖目录，只能使用展开后小于 200 的目录尾斜杠，并在 claim 前用同一快照函数自检 `gaps` 为空。
- 证据链新增 `lib/workspace-audit.js`（`auditTeamWorkspace`）与 `lib/artifacts.js` 的 `snapshotWorkspacePaths` 同一套 200-cap 语义；`agent-teams-plugin/lib/git-artifact-stamp.json` 随 build 更新，用于复核生成物与源码一致。
- 历史教训：`lib/**` 是字面量而非 glob，曾被当成“已绑定”的幻影路径；现在 `qg-findings`/`qg-delivery` 显式拒绝通配 scope，目录 scope 必须先枚举为具体文件再绑定。

### 9.2 AC-1 / AC-2 的降级

- **AC-1（残留完整性）**：本轮只保留两种可判定状态——`audited-no-execution`（created/cancelled 连续、无 grant/baseline/revoke）与 `residual-unknown`（fail closed，附原因）。`audited-no-delta` 与 `residual-detected` 不再由当前宿主 API 证明：没有 workspace 租约、没有 writer 枚举/写入事件 API，drain 只覆盖已知 child activation（`src/harness-compat.ts:730-754`），因此不存在能证明“writer cohort 已 quiescent”的生产者。任何声称完成 quiescence 或 final comparison 的 audit 记录都会被 `validatedCancelledWriteError` 以“cannot be proven from the host APIs”拒绝；`writer-quiescent` 事件仍保留在类型中供未来宿主 API 使用，但当前实现不写入。
- **AC-2（从未启动）**：`attempt === 0` 不是单字段证明；分类只依赖从任务创建到取消的完整、连续、持久的 lifecycle/capability 记录，且取消任务不得保留 baseline/capability。缺记录、断序、legacy 来源不明一律 `residual-unknown`。
- 宿主 API 缺口（需要平台侧新增，插件无法自查）：workspace 级租约/代际、writer 生命周期事件、可枚举 agent→workspace 的注册表、可等待的 quiescence API。缺这些时，AC-1 的 no-delta/detected 与 AC-2 的“关联 writer 未启动”都只能 fail closed。

### 9.3 ledger 崩溃与截断

- 读路径 fail closed：截断行、坏 JSON、`ledgerSeq` 缺口、重复 `eventId`、`teamId` 不匹配、head 不匹配都让 `readTeam` 返回 `findingLedgerError`，`writeTeam` 与交付判定拒绝继续。
- 修复只做 `truncate-to-head`：`scripts/legacy-finding-ledger-repair.mjs --truncate-to-head [--apply]` 先校验前 `head` 行（JSON、序号、teamId），再删除 head 之后未提交的尾部；dry-run 只报告，`--apply` 备份为 `<ledger>.pre-truncate.bak` 后原子替换。它不新增事件、不合成 resolution、不修改 team.json。
- 明确的非承诺：不承诺断电级持久（无 fsync/fdatasync），不承诺在 ledger 与 team.json 之间做两阶段提交；崩溃窗口由“head 不匹配即 fail closed + truncate-to-head”覆盖，而不是由数据库语义覆盖。
- 进程级故障注入（AC-5）：测试在真实进程边界 `SIGKILL` 一个刚 append 完 ledger、尚未写 team.json 的子进程，断言 `readTeam` 报 head mismatch、`truncate-to-head` 可恢复；不使用 sleep 猜测时序。

### 9.4 AC-3 / AC-4 的实现

- **AC-3（状态/归档）**：`status` 输出顶层 `finding_history`，按 `(ledgerSeq ?? MAX_SAFE_INTEGER, taskId, seq)` 稳定排序，支持 `findings_cursor` + `findings_limit` 分页，返回 total/shown/resolved/withdrawn/superseded/next_cursor/has_more。归档摘要新增 `archive id`、canonical team.json 与 canonical `finding-dispositions.jsonl` 路径，以及 `## Finding disposition history` 段（ledger head、resolved/withdrawn/superseded 计数、最多 50 条事件、明确标注派生与非完整）。
- **AC-4（finding 关闭）**：只有 `review.reviewedTaskId === source.task.id` 的 completed review 能关闭该 finding；`sourceTaskId` 与 `dependencies` 不再构成绑定旁路；review 必须绑定 source 的当前 attempt 与 artifacts、无 gaps。新增可审计的 `withdraws`（撤回自己历史中的未解决项）与 `supersedes`（精确取代旧 revision，旧事件标 `superseded`、新 revision 记 `observed`），两者都要求精确引用、只能作用于本 task 历史，并在完成 verdict 时再次校验。被 supersede/withdraw 的旧事件仍保留在 ledger，不在 status/resolution 中重复出现。
- 旧团队 `stage1-delivery-confidence` 只归档、不宣称任何 finding 已关闭；本阶段产出不得被解读为旧团队的合法放行。

### 9.5 验证

- `pnpm build`；`pnpm verify:quality-gates`；`node --test scripts/archive-summary.test.mjs scripts/attempt-retention.test.mjs scripts/quality-gates-work-order.test.mjs scripts/quality-gates-independent-review.test.mjs scripts/legacy-finding-ledger-repair.test.mjs`；`node scripts/readme-version.mjs`。
- 版本号、README 与 `docs/research-*.md` 不在本轮范围内。
