# 任务目标

在 `D:\dsh开发\agent-teams-plugin`（`@local/dsh-agent-teams-enhanced`，版本 `0.1.30-enhanced.27`）收掉四件事：**bug A**（`repair` 能用 `sourceGateTaskId` 承接 failed 的 verification/integration）、**运行期自检 `agent_teams_doctor`**、**两条弱断言硬化**、**自动评审到轮次上限直接停机**；并把「重启才生效」这件事从「靠记得手动同步」变成「同步检查按字节说话」。

# 已完成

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

- 清 `D:\dsh-data\_agent-teams-candidate\pkg` 下 9 个 `package.bak-*`（46MB，最老 12-13）。完成后工作树应无未提交改动。

# 下一步

1. **使用者重启 DSH**，然后我调 `agent_teams_doctor` 看真实字段，并核对 `agent_teams_status` 的 `Build:` 行是 `0.1.30-enhanced.27 / 2026-12-17T09:42:44`。预计 2 分钟。
2. 若重启后 doctor 字段与 `lib/git-artifact-stamp.json` 不一致，按 `src/doctor.ts` 的六类字段逐个定位（stamp / gitCommit / outputDigest / memberRoutes / stateDirectory）。预计 10 分钟。
3. 可选遗留：5 处弱断言（ENOTDIR fixture、`unknown` 分支缺「无 .git」前提、`stamp.source` 只校验 64-hex、快照抓不到新建空目录、symlink containment 两个 Windows 账号都 skip），以及原则 6 未覆盖。

# 关键决策与理由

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