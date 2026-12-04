# 本阶段开发目标（阶段一、二）

定位：这是私有产品，不再跟随上游版本。本阶段只做两件事——固定当前行为、拆开过大的文件。

不做：不追上游、不动界面、不做效率类优化。

---

## 阶段一：先把自己固定住

目的：拆代码之前，先有一张能验证「没拆坏」的网。

- [x] 从 52 个真实团队中抽取回归样本（含 8 个真正启用过质量门禁的团队）
- [x] 对质量门禁的纯函数做基准快照，结果原样落盘
- [x] 提供一条可重复运行的回归命令
- [x] 验证：故意改一处行为，基准能报出差异（证明网是真的有效，不是恒过）

完成标志：改任何一行代码后，一条命令即可指出与原始行为的差异。

## 阶段二：把挤在一起的文件拆开

目的：解决单文件过大导致的改一处坏另一处。

- [x] `src/tools.ts`（3753 行）按职责拆分 → 主文件 377 行 + 7 个辅助模块 + 16 个单工具文件（最大 330 行）
- [x] `src/quality-gates.ts`（2632 行）按职责拆分 → 出口 28 行 + 13 个职责模块（最大 421 行）
- [x] 每拆一步跑一次阶段一基准（两次拆分后均全绿）
- [x] `pnpm typecheck` 与 `pnpm build` 通过
- [x] 行为完全一致：结果、报错文案、字段顺序均不变（代码逐字搬移；真实数据基准一致）

完成标志：拆出的每个文件不超过 600 行；基准全绿；行为与拆分前一致。

### 拆分后发现的存量问题（非拆分造成，均已用基线版编译产物复测确认；已修复）

1. `scripts/lifecycle-verify.mjs`（含 --modern-harness / --delivery-harness 两个变体）：
   老测试期望「失败任务可以改派重试」，与本产品「终态任务不可改派，须用 supersedes 开新一轮」
   的规则冲突。处理：保留产品规则，测试改走正路（钉住拒绝改派 → 建 supersedes 替代任务 →
   edit_plan 改下游依赖 → 完成替代 → 下游正常派遣）。
2. `scripts/capabilities.test.mjs`：两处旧刻度——协议文案断言停留在增强前
   （`the user's goal as description`），工具数写死 15（现行 16）。处理：文案断言更新为现行
   协议并加钉 supersedes/Closing 两条增强；工具数改为 TEAM_TOOL_NAMES.length 动态取值。

修复后全套验收（pnpm verify）通过。产品行为未变，只更新了测试刻度。

## 阶段三（已完成本轮范围）

学习外部机制，判断见 `STAGE3.md`。实施按用户批准顺序 ③ → ④ → ①，各一次提交：

- [x] ③ 结构化交接单：`reassign_task` 可选 handoff 信封（done/remaining/pitfalls），
  持久化 + 注入继任者提示词 + status 可见；bare reassign 清除旧简报（提交 3f50162）
- [x] ④ 拆任务纪律进协议：阶段结构 / 并行判据（文件不相交）/ 确切路径 / MVP 首切片先验，
  进 qualityPlanningPrompt 与协议第 3 条（提交 8c05f90）
- [x] ① worktree 隔离：只出设计文档 `docs/worktree-design.md`，不实施（大手术，先有落地/合并工序设计）
- [—] goal-loop 验收接入：用户明确搁置，不做任何开发

每步验收：pnpm build → 真实数据基准一致 → pnpm verify 全绿。

## 阶段四（用户批准：②融入 + ①实施）

定位不变：私有产品，不合并上游、不动 UI、不做效率优化。goal-loop 插件本体不搬，
只把"门禁自己重跑检查"这一个机制融入我们插件；worktree 按设计稿实施。
预算约束：积分耗尽前做不完就停手，交接见 `HANDOFF.md`。

- [x] ② 零信任验收重跑：`create` 加 `rerun_checks` 开关（默认关）；verification 交活时
  插件重跑 commandsRun，对不上打回；重跑记录持久化 + status 可见；6 项测试；基准一致
- [x] ① worktree 隔离实施：宿主 cwd 注入点已核实（SubagentStartRequest.cwd）；
  按 `docs/worktree-design.md` 落地：create 开关 + 成员副本 + agent_teams_land
  落地工序（主树重跑验收、失败回滚）+ 归档清理保留未合并分支；8 项测试；基准一致

完成标志：每阶段一次提交；默认关闭时基准逐字一致；pnpm verify 全绿。

---

## 已知事实（2026-12-04 实测）

- 真实团队数据：52 个团队、335 个任务，全部可解析，0 错误
- 真正启用质量门禁的团队：8 个；44 个团队全部为 `work` 任务，门禁从未触发
- 任务类型分布：work 274、review 17、verification 16、implementation 15、repair 8、integration 3、requirements 2
- `verdicts_on_ungated_tasks` 在 7 个团队中累计抓到 12 处（「门禁不再沉默」这条增强真实生效）
