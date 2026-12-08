# Stage 2：四段式交付 + 未决项覆盖（2026-12-08）

计划来源 `D:\dsh开发\dsh-acl-recovery\clean-plan.txt`（Stage 2）。本轮同时收掉 Stage 1 留下的四条尾巴
（已 land 为 `2428bc3`），并把 Stage 2 的实现 land 进主工作区。

版本保持 `0.1.30-enhanced.20`，未发布、未打 tag、未 push（仓库无 remote）。

## 做了什么

`Delivery` / `Closing` 从「一行结论 + 若干 blocker 文本」改成固定四段：
**结论 / 依据 / 未决点 / 待用户决定**。段名与顺序是常量 `DELIVERY_SECTIONS`（`src/qg-delivery.ts:549`），
渲染层按这个顺序逐段打印（`src/tools-profile.ts:236` 起）。

| 位置 | 内容 |
|---|---|
| `src/qg-delivery.ts` | `deliveryReport`（`:607`）汇总四段；`findingDestination`（`:600`）把一条 finding 归到四种去向；`canDeclareDelivery`（`:385`）的硬阻断判据不变 |
| `src/tool-status.ts` | 返回 `delivery_report` 结构；计数每次从 state 现算，`status` 前后不写回 `team.json` |
| `src/tools-profile.ts` | 渲染四段；每条未决点必须带去向与负责人，负责人空值写「未指派」 |
| `scripts/four-part-delivery.test.mjs` | 新增 9 例，接入 `verify:issue-regressions` |

没有新增持久化字段：`src/types.ts`、`src/state.ts` 的字段集合未动，未决点是每次从 finding 台账与任务状态
现算的视图，不落盘。

### 三条关键行为

1. **低/中 finding 必现，不挑条。** 未决点来自对 `findingRecords(team)` 的全量遍历，没有 severity 或
   disposition 过滤；去向由 `findingDestination` 四选一——`接受风险`（写入方声明 risk-acceptance）、
   `推迟并有负责人`（defer）、`阻断交付`（高/blocker 或没有 disposition 的低/中）、`已修复并复核`（closed）。
   已关闭的 finding 不消失，显示为「已修复并复核」并带关闭者来源。
2. **blocker 硬阻断。** `canDeclareDelivery` 对未解决 finding 一律按 blocker 处理，四段式只负责把它
   说清楚，不把它降级成一段文字；高/blocker 的结论会带出涉及的 task 与 attempt。
3. **空未决项带计数。** 没有未决点时打印
   `本次无未决项（已核查：N 个任务 / M 条 finding / K 个异常）`，三个数字从 state 现算
   （`src/qg-delivery.ts:735-738`），不是常量、不读任何持久化的未决点字段。

### 未决项覆盖怎么挡作假

- 未决点不是写入方自报的清单。`finding` 台账由质量门在评审/修复时写入，`deliveryReport` 只遍历它；
  伪造一个 `delivery_report`（比如 0/0/0）不会改变输出，计数仍按 state 重算。
- 关闭的 finding 需要能被证明是「谁复核关闭的」，所以已关闭项保留在输出里，而不是直接删掉。
- 已知边界（评审 t9 记录，未登记为 finding）：手改 `team.json` 可以把 finding 写进 `findings` 而不写
  `findingHistory`，此时 `findingRecords` 看不见它；写入侧拒绝这种状态，能改文件的人也可以直接删掉
  那条 finding，所以风险记为 low。

## 四条尾巴的处置（Stage 1 遗留，land 于 `2428bc3`）

| 尾巴 | 处置 | 证据（`093115b`） |
|---|---|---|
| progressNotes 没有条数上限 | 上限 20 条；第 21 条**拒绝**而不是淘汰最旧，旧笔记引用不动 | `PROGRESS_NOTE_MAX_COUNT = 20`（`src/state.ts:334`），`appendTaskProgressNote`（`:394`）到顶抛 `already holds N progress notes; the trail is capped at 20, so this note was refused` |
| 读侧不校验 2048 | 单条长度与条数校验都进了 `isTeamTask`；`readTeam` / `readTeamSync` 经 `coerceTeamState` 走同一处，无绕过读点 | `PROGRESS_NOTE_MAX_CHARS = 2048`（`:322`），`isTaskProgressNote`（`:337-343`），`isTeamTask`（`:1718`） |
| null 被当成省略 | 只有 `undefined` 算省略；`null`、数字等非字符串一律拒绝 | 校验在 `src/state.ts:372-373`，报错 `progress_note must be a string; omit the parameter when this update has no note` |
| 陈旧分支不可达 | 派工提示只剩「earlier attempt」一种措辞；没有笔记时改用独立文案，两者互斥 | `src/scheduler.ts:281`（有陈旧笔记）、`:290-291`（无笔记），`assignmentPrompt` 在 `:323-325` 二选一 |

t7 评审（绑 `2428bc3` 字节）判 pass，t10 独立验证 4/4 PASS；两套新测试 `progress-notes-tails` 6/6、
`member-progress-notes` 36/36。

## 安全批次（t14–t17）一并 land

`093115b` 还带了本轮后段修掉的四个落盘/边界问题：取消活跃写任务走统一取消路径（撤销 attempt、写
`cancelledWriteAudit`、真正中断执行）、worktree 成员名越界守卫、邮箱单条 64 KiB 与 100 条上限、
`rerun_timeout_ms` 与 create_task 依赖校验前移到任何目录/状态/事件写入之前。t19 复评（绑 `093115b`
字节）判 pass。

## 验证记录（2026-12-08，主工作区）

land：主工作区 fast-forward `2428bc3..093115b`（32 个文件，+1833/−60，6 个新测试文件）。

| 命令 | 退出码 | 实测输出 |
|---|---|---|
| `pnpm typecheck` | 0 | 无报错 |
| `pnpm build` | 0 | 构建后 `git status` 为空，说明提交里的 `lib/` 产物在 main 路径下可复现 |
| `pnpm verify:issue-regressions` | 0 | tests 180 / pass 180 / fail 0（23.3s） |
| `node scripts/git-artifacts.mjs` | 0 | `Git artifacts match source and build settings.` |

分支内新增测试分布：`four-part-delivery` 9、`cancel-active-task` 4、`halt-audit-classification` 3、
`worktree-member-name` 5、`mailbox-limits` 5、`precheck-before-commit` 2，全部由
`verify:issue-regressions` 覆盖。

## 为什么这个团队的 Delivery 仍然 blocked

**这一段是现状，不是已解决。**

t2–t6 在空转约 15 小时后被 halt 取消。被取消的实现/修复任务带
`cancelledWriteAudit = residual-unknown` 的写审计缺口：它们可能已经动过工作区，但取消发生时没有留下
可核验的写入证据。四段式交付只保证这类缺口出现在「未决点」里并带一个去向（阻断交付），
`canDeclareDelivery` 仍把它当 blocker，所以 `Delivery: blocked`。

本轮没有权限去放宽它，也没有放宽。唯一的例外是 `audited-no-execution`——未开始的任务能证明
从未执行，不阻断；这一点由 t12 修 halt 误伤时补上，t13 复评确认没有顺带放宽真拦截。

遗留 low 风险（如实列出，未登记为 finding）：

- 重复 halt 会把历史 `residual-unknown` 记录的 reason 文本刷新成 drain 文案，state 与阻断不变，
  但「字节原样」在 reason 层不成立（t13 R1，pre-existing）。
- `src/members.ts:1141-1147` 的 interrupt 失败只 warn，取消后执行可能仍在跑；t19 把 F2 归入
  「接受风险」并要求后续承接。
- 评审 t9 的三处低风险（finding 台账可被手改漂移、defer 的负责人取源任务 assignee、closed 归因只按
  id+revision 匹配）已在对应评审报告里记录，不在本文重复展开。

## 与计划的偏差

1. **land 是 fast-forward，不是独立 land 提交。** 主工作区从 `2428bc3` 直接快进到 `093115b`，
   分支历史原样进入 main，没有额外的合并提交。
2. **t8 的实现提交不是单个 `3fac52b`。** 本轮后续修复（t12、t14–t17）都落在同一个 impl 分支上，
   land 的是分支 tip `093115b`，`3fac52b` 只是 Stage 2 的第一笔。
3. **`lib/client.js` 的路径相关差异没有出现。** 在 worktree 里 `pnpm build` 会让 CSS 类名前缀随
   工作区路径变化；在主工作区里构建后 `git status` 为空，说明提交的字节在 main 路径下可复现。