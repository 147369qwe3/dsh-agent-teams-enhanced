# 任务目标

修复 AgentTeams 质量门禁的两项缺陷：验证任务继承判定路径被 write-style `outOfScope` 错误否决；终态死链上的孤儿 review/verification 长期 pending。实现、独立验证、独立复核与集成收尾均已通过。

# 已完成

- **质量门禁缺陷修复（本轮）**：`src/tools-guards.ts:55-84` 放行继承路径但保留任务自身 inScope/outOfScope 冲突拒绝；`src/qg-review-chain.ts` 增定点孤儿收敛，仅取消 pending/attempt 0/non-reassigning 且链已被终态判死的 review/verification；`src/tool-update-task.ts:277-311` 在终态更新与自动跟随后、写盘前执行，原因和通知落盘、通知幂等，不自动改下游依赖。新增 `scripts/quality-gates-orphan-convergence.test.mjs`（7 例），已加入 `verify:quality-gates`；更正文档用例数为 7。
- **本轮证据**：独立验证 t2 pass：`pnpm verify:quality-gates` 190/187 pass/3 skip/0 fail；`pnpm verify` exit 0；新回归 7/7；旧 `lib` 探针复现两缺陷。独立 review t3 pass（t1 attempt 5），复核者再跑新回归 7/7、范围测试 22/22、`pnpm verify:git-artifact` exit 0。集成 t4 确认 HEAD `cd664fd`，工作区 22 M + 1 ?? 与 t1 changedPaths 23 条一致，diff 22 files, 500+/47-；工作区复核后未变。
- **本轮限制**：未做宿主重载后的真实派发、Web/PTY 真机回归；事件类型白名单可能使 `agent-teams/task-updated` 在当前宿主不显示；自动收敛只覆盖 `update_task` 终态路径。未提交/推送/发布/同步候选包/重载 GUI。执行 `pnpm ship` 后续验证中。

- **bug A + doctor + 硬化 + 原则对照（commit `a7e4f44`，已推送）**
  - bug A：`src/tool-create-task.ts` 的 repair 契约新增 `sourceGateTaskId`（承接未发布 finding 的 failed 门），门禁严格度不变；16 条拒绝文案同步。
  - doctor：新增 `src/doctor.ts`（只读，六类字段：`packageVersion`/`versionMatch`/`gitCommit`/`outputDigest`/`memberRoutes`+`routeDrift`/`stateDirectory` 三字段），越界读一律 `unknown` 而不是猜；`src/doctor.test.ts` + `scripts/doctor-runtime.test.mjs`；`docs/doctor.md` 记录字段语义与「不探测运行中进程」的边界。
  - 硬化：`src/qg-delivery.ts` 的 `unresolvedGates` 只认 `status === 'failed'`；`src/qg-create-completion.ts` 承接要求后继 requirements 的 `round` 严格更大；repair 必须带 `sourceFindingIds` 或 `sourceGateTaskId`（`scripts/quality-gates-repair-scope.test.mjs:204-217`）。
  - 原则对照：`docs/principle-map.md` 16 条原则逐条对到文件行，6 覆盖 / 9 部分 / 1 未覆盖（`exhaust-the-design-space`）。
- **轮数上限改软上限（commit `22cf267`，已推送）**：`ReviewPolicy.autoExtendRounds` 默认 3，`src/qg-follow-up.ts` 只有超过 `maxRounds + autoExtendRounds` 才 escalate，否则继续开轮并在合同里注入「round 超配置上限」的说明；文案与队长协议同步；新增 `scripts/quality-gates-auto-extend.test.mjs` 4 例，并改写 `scripts/quality-gates-tdd.mjs` 里原来「到上限就停」的两条断言。
- **关账（commit `48b57a9`，已推送）**：`HANDOFF.md` 增「关账：gate-hardening」；六条历史 finding 由独立只读子代理（另一模型）复核 PASS；仍弱的 5 处断言如实列出，没当关闭。
- **candidate 按字节同步（commit `66f6455`，已推送）**：`scripts/sync-candidate.mjs --check` 从「比版本号 + 看文件在不在」改成逐文件 sha256，不一致打印 `byte drift: <path>`；新增 `scripts/sync-candidate-drift.test.mjs` 3 例；新增 `pnpm ship` = `build + verify + sync-candidate`。发现并修掉的真事故：candidate 里 `lib/doctor.js` 缺失、`index.js` 53682 字节（仓库 54004），旧 check 却打印 `matches`。
- **验证（干净窗口，无并发 build）**：`pnpm verify` exit 0；`node --test scripts/doctor-runtime.test.mjs` 15 tests / 14 pass / 1 skip；`pnpm verify:sync-candidate` 7/7；`node scripts/lifecycle-verify.mjs` exit 0；`sync-candidate --check` 输出 `byte-identical（296 files）`。
- **文档回写（本轮）**：`docs/mutation-report.md` 回写三个变异缺口的补测落点（`gap 1` `scripts/quality-gates-repair-wiring.test.mjs:351`、`gap 2` 同文件 `:369`、`gap 3` `scripts/quality-gates-repair-scope.test.mjs:204`）。

# 当前正在做

- 无进行中的实现工作。本轮代码已提交并推送（`5b32cf2`），`pnpm ship` exit 0，候选包 297 文件已同步；等待宿主重启后做运行态核对。

# 下一步

1. **重启 DSH** 后调 `agent_teams_doctor` 核对 `buildCommit` 与 `gitCommit`，再看一眼 `agent_teams_status` 的 `Build:` 行是否为本轮构建；预计 2 分钟。
2. 重启后造一条带 write-style `outOfScope` 的 verification 任务（可临时验证），确认派发不再被旧插件规则拒绝；预计 5 分钟。若仍被拒，说明宿主加载的还不是新字节，先查 `sync-candidate --check`。
3. 可选遗留：`docs/known-debt-2026-12-16.md` 已改 7 用例；`src/tools-guards.ts:66` 的恒假分支与 `agent-teams/task-updated` 事件白名单仍是非阻断遗留。

# 关键决策与理由

- **不顺手改旁支问题**：t3 与 t4 均通过后只更正 known-debt 中 6→7 的计数；事件白名单、`tools-guards.ts:66` 恒假分支是非阻断遗留，避免超出本轮已复核范围。

- **软上限默认 3 而不是去掉上限**：完全无上限会让「反复 needs_revision」变成无限烧钱；软上限保留「继续开轮」这个动作，只在真正超过两倍预算时才停，并由使用者决定是否再放宽。
- **escalate 时不静默**：`src/qg-loop.ts:192-201` 改成明确写出「hard ceiling + 两条恢复动作」，因为原来的停机表现是「成员全 idle、界面进行中 0」，看不出原因。
- **不重开团队补 `R3-1` 的账本边**：`src/qg-findings.ts:127` 只认同团的 `resolves`，旧团已归档，补边不可能；代码与测试证据齐全，记进 known-debt 而不是再烧一轮。
- **关账用独立只读子代理而不是自己复核**：团队已在 17:41 归档，重开会打断；另起一个禁用写盘与 build 的审查者，等价于独立评审，且不与我的实现同源。
- **`--check` 必须比对字节**：只比版本号会在「同版本、改过代码」时给出假绿——这正是宿主一直加载旧 `lib/` 的原因。
- **每次改完走 `pnpm ship`**：build + verify + sync 一条命令，保证重启前 candidate 与仓库 byte-identical；否则 `pnpm verify` 会红在 `verify:sync-candidate`。
- **变异测试贴着既有测试文件写**：`gap 1/2/3` 与 `quality-gates-repair-wiring` / `repair-scope` 同文件，因为它们是同一套门禁语义，散开会让下一个维护者找不到。

# 卡点与待确认

- **运行态仍未验证**：candidate 已 byte-identical，但宿主未重启；doctor 的注册、字段真实值、UI 徽章都要重启后才有证据。
- **symlink containment 用例在本机两个 Windows 账号都被 skip**：CI 层没有绿灯覆盖，只有一次手工行为复现。
- **5 处弱断言**：见「下一步 3」，未修。
- **`R3-1` 账本边缺失**：已定不补。

# 涉及文件

- `src/doctor.ts`、`src/doctor.test.ts`、`docs/doctor.md`
- `src/tool-create-task.ts`、`src/tool-amend-task.ts`、`src/qg-delivery.ts`、`src/qg-create-completion.ts`、`src/qg-follow-up.ts`、`src/qg-review-chain.ts`、`src/qg-loop.ts`、`src/profiles.ts`、`src/index.ts`、`src/types.ts`
- `scripts/doctor-runtime.test.mjs`、`scripts/quality-gates-auto-extend.test.mjs`、`scripts/quality-gates-tdd.mjs`、`scripts/quality-gates-repair-wiring.test.mjs`、`scripts/quality-gates-repair-scope.test.mjs`
- `scripts/sync-candidate.mjs`、`scripts/sync-candidate-drift.test.mjs`、`scripts/sync-candidate.test.mjs`、`package.json`
- `docs/mutation-report.md`、`docs/principle-map.md`、`docs/quality-gates.md`、`HANDOFF.md`、`PROGRESS.md`
- `lib/*.js`、`lib/git-artifact-stamp.json`（构建产物）
- `D:\dsh-data\_agent-teams-candidate\pkg\package`（宿主实际加载的副本）
