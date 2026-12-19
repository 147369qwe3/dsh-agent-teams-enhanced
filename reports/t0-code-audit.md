# T0-code-audit：插件实现、测试与发布链只读审计

- 审计人：repo-auditor（只读成员）
- 审计时间：2026-12-19
- 基线：HEAD `8d09b973689ce8544c552ac17068baf3ca7189d4`，`package.json` version `0.1.30-enhanced.28`
- 范围：只读审计 `src/`、`scripts/`、`docs/`、`package.json`、`compatibility.json`、`.github/workflows/`。**未修改 `src/`、未跑构建、未发布、未推送。**
- 标注约定：每条 finding 附路径:行号；无法在本地静态证实的标 **未验证**。
- 与本报告的关联任务：T0-code-audit（t4）。T0-audit（t3）已另出 `reports/t0-audit.md`。

## 结论速览

| 编号 | 主题 | 严重度 | 判定 |
|---|---|---|---|
| F1 | 零证据落地：`agent_teams_land` 在无任何 verification 证据时仍合并并打 `landedAt/landedCommit` | 高 | 代码成立，与设计/文档“通过才算落地”相悖 |
| F2 | `failed`/`cancelled` 任务也被打上“已落地”标记 | 高 | 代码成立，语义缺陷 |
| F3 | 覆盖率门禁 `verify:coverage` 未接入 `pnpm verify` / `prepublishOnly` | 中 | 代码成立，门禁形同虚设 |
| F4 | 重跑超时清理不完整、且仅 1 条单场景测试覆盖 | 中 | 代码成立（平台边界）+ 测试覆盖不足 |
| F5 | 落地中断后 Git 已合并、账本未标记 → 分叉（与 T3 关联） | 中 | 代码成立，属已知“先排查再重试”边界 |
| F6 | 文档/发布一致性 | 低 | 基本一致；存在少量陈旧描述（rollback 方式） |
| F7 | worktree 落地未强制“依赖先落地”的顺序 | 低 | 代码不校验，靠 captain 人工排序 |
| — | `compatibility.json` 矩阵与 README/release-notes 声明 | — | 一致（非缺陷，附核对） |

---

## 1. 交付链与 “落地（land）” 语义

### F1【高】零证据落地：无 verification 证据仍合并并标记 landed

`agent_teams_land` 的落地流程（`src/tool-land.ts`）：

- 先合并成员分支：`landMemberBranch(...)`（`src/tool-land.ts:74`），回滚逻辑见 `rollbackOrThrow`（`:81-88`）。
- 只挑选“有命令证据”的验证任务重跑：
  - `src/tool-land.ts:89-91`
    ```
    const verifications = fresh.tasks.filter(task => (task.assignee === member.name || verifiesMemberWork(...))
      && task.kind === 'verification' && task.status === 'completed'
      && (task.commandsRun?.length ?? 0) > 0)
    ```
- 只有当 `verifications` 非空时才进入重跑循环（`:92-112`）。**若 `verifications` 为空（成员没有 verification 任务，或验证任务无 `commandsRun`），循环被整体跳过**，随后执行状态写回：`:113-121` 对成员名下**所有终态任务**写 `landedAt/landedCommit` 并计入 `landedTasks`。
- 展示文案仅在 `:52` 追加一句 `(no associated command evidence; this is not a verification pass)`。

**问题：** 合并是**真的**发生了（`:74` 已完成 merge），账本也把任务标成 landed（`:115-121`），但“无命令证据”只体现在展示文字上，**代码并不 fail closed，也不回滚**。这与设计文档声称的“在主工作区重跑 verification 通过才算落地”直接冲突：

- `docs/worktree-design.md:75-79`：“成功后在**主工作区**重跑该任务的 verification 命令，通过才算落地……评审与最终 verification 一律在落地后的主工作区执行。”
- `docs/quality-gates.md:473`：“`agent_teams_land` 在主工作区按 `base: 'workspace'` 重新解析同一目录再重跑一遍；失败则回滚合并”。

文档对“verification 失败 → 回滚”有明文（`:110` 亦如此实现），但对“**根本没有 verification 证据**”这一路径没有任何门禁——`docs/teams-comparison-followup-2026-12-18.md:8` 也承认“零项在工具展示中明确不算验证通过”，即**仅展示层**声明，未落到 land 的通过判定。若团队未开启 `rerun_checks`（`docs/quality-gates.md:468`），`verifications` 可能天然为空，此缺陷即为常规路径。

**建议（供 G0/T2）：** land 在合并前应判定“可交付证据集是否为空”：空集时必须拒绝落地（或至少不回滚地明确标记 `landedWithoutVerification` 并阻断交付门），不能让 `landedAt` 在零证据下被写入。T2 的“零证据语义”应覆盖此路径。

### F2【高】`failed` / `cancelled` 任务被打上“已落地”标记

`src/tool-land.ts:115-121` 的落地标记条件是：

```
if (task.assignee === member.name && TERMINAL_TASK_STATUSES.includes(task.status)) {
```

而 `TERMINAL_TASK_STATUSES`（`src/types.ts:23`）为：

```
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ['completed', 'failed', 'cancelled']
```

即：成员名下**失败或取消**的任务也会被写 `landedAt/landedCommit` 并计入 `landedTasks`。“landed（工作已并入主树）”这一语义只应作用于 `completed` 的实现/修复任务；把失败/取消的 attempt 也标成“已落地”，会让下游（状态展示、交付账本、审计）误以为失败工作已进入主线，且会污染 `landed_tasks` 计数。

**建议：** 落地标记应限定 `task.status === 'completed'`（或进一步限定 `kind ∈ {implementation, repair, integration}`），失败/取消任务不参与 landed 计数。

### F5【中】落地中断后的 Git/账本分叉（Git 已合并、landed 未标记）

两条“事后不自动回滚、保留现场”的路径：

- `src/tool-land.ts:103-107`：重跑抛错（例如 `RerunCleanupError` 清理未确认）时，代码**不回滚**，直接抛 `land for <成员> stopped during verification <id>: ... Main workspace may contain merge <commit>; stop landing and inspect Git and team state.`
- `src/tool-land.ts:122-129`：`writeTeam` 写状态失败时，Git 已合并，抛 `merged Git at <commit>, but team state could not be confirmed ... reconcile Git HEAD with team task landedCommit before retrying.`

这两处都会留下“**Git 已合并、账本无 landed 标记**”或“合并提交在、`landedCommit` 未落”的状态。该边界文档有登记（`docs/teams-comparison-followup-2026-12-18.md:23-24`：先查 `git rev-parse HEAD` / `git status --short`，再查 `landedCommit`，不手工 `reset --hard`），但**没有自动对账工具**。这正是 T3“Git/ledger interruption reconciliation”应覆盖的范围。本报告仅确认现象与出处，不代为断言具体修复方案。

### F7【低】worktree 落地未强制“依赖先落地”的顺序

`docs/worktree-design.md:79` 要求“落地顺序由 captain 按依赖链排：先落被依赖者，后落依赖者”。但 `src/tool-land.ts` 的 `verifiesMemberWork`（`:17-29`）只沿依赖边找到相关实现，**并不校验被依赖任务是否已 `landed`**。顺序完全依赖 captain 人工保证，代码层无约束。属设计取舍，非缺陷，但 G0 若要“可信落地”可考虑加校验。

---

## 2. 质量门与 `verify` 链

### F3【中】覆盖率门禁存在但未接入主链

- `package.json` scripts 定义了 `verify:coverage = node scripts/coverage.mjs`。
- 但 `verify`（`package.json` scripts，长串 `pnpm verify:* && node ...`）与 `prepublishOnly = pnpm build && pnpm verify` **都没有包含 `verify:coverage`**；`ship = pnpm build && pnpm verify && node scripts/sync-candidate.mjs` 同样没有。

结果：`docs/stage-4-plan-2026-12-10.md:44` 所说的“覆盖率门禁（行/分支门槛）”实际上**不会被任何发布前命令触发**，除非手动单独跑。这属于“门禁声明与执行链脱节”，建议 G0 决定是否把 `verify:coverage` 接入 `verify`（需先确认阈值是否已稳定，避免误伤）。

### F3b（附注）`verify` 链极长、串行

`package.json` 的 `verify` 串联约 40 个子步骤（`verify:workflow` … `verify:doctor`），`prepublishOnly` 依赖整条。此为可维护性观察，非缺陷；但任一子步骤 flaky 都会阻断发布，是 CI 稳定性风险来源之一（与 T0-ci 的失败归因相关）。

---

## 3. 重跑超时与进程树清理

### F4【中】跨平台清理不完整 + 测试覆盖不足

`src/rerun.ts`（184 行）关键实现：

- 超时值：`RERUN_TIMEOUT_MS = 120_000`（`:33`），`MIN 5_000 / MAX 900_000`（`:40-41`），`resolveRerunTimeout` 夹逼（`:165`）。
- 子进程：`spawn(command, { shell: true, cwd, windowsHide: true, stdio: 'ignore', detached: process.platform !== 'win32' })`（`:114`）。
- 超时处理（`:119` 起）：
  - Windows：`spawn('taskkill', ['/PID', pid, '/T', '/F'])`，限时 5 秒（`:127-135`）。
  - 非 Windows：对 detached 进程组 `process.kill(-child.pid, 'SIGKILL')`（`:138`）。
  - 等待 `close` 最多 5 秒（`:140-144`）；成功 resolve(null)，失败 `reject(new RerunCleanupError('rerun timed out; process-tree cleanup is unconfirmed: ...'))`（`:149`）。

**缺口：**
1. **POSIX**：清理依赖“进程组”。若子孙进程 `setsid`/脱离原会话组，组信号无法命中，会逃逸（原理性边界，非本文可复现）。
2. **Windows**：`taskkill` 失败或超时（非零退出）时只能报“清理未确认”，无二次兜底。
3. **测试覆盖不足**：唯一覆盖文件 `scripts/rerun-process-tree.test.mjs`（18 行）只有**单一场景**（父→子，子进程 6 秒后写标记，timeout 5000，断言 `exitCode=null` 且 1.8 秒后标记不存在）。**没有**：`taskkill` 失败注入、POSIX 路径测试、killer 未结束的故障注入、跨平台矩阵。`scripts/rerun-checks.test.mjs` 覆盖退出码比对但不覆盖进程树清理。

**建议（供 G0/T4）：** T4 应至少补 `taskkill` 失败注入与 POSIX 分支测试，并在文档标注“清理未确认 → 保留现场不 reset”的边界（该边界已在 `src/tool-land.ts:103-107` 落地）。注意“跨平台超时测试可能 flaky”是团队已登记的风险。

---

## 4. 测试覆盖盘点

- 测试文件总数：`scripts/*.test.mjs` 共 **100** 个（`Get-ChildItem scripts -Filter *.test.mjs` 计数）。
- worktree/land 覆盖：`scripts/worktree-isolation.test.mjs`（465 行）覆盖：成功（`verified_tasks=1`、`landedAt` 写入）、验证失败→回滚（`landedAt` 未写）、独立 verifier 失败、回滚未确认（`index.lock` → "Rollback failed or is unconfirmed"）、`landed` 字段持久化校验、worktree 开关默认值、无隔离时拒绝 worktree 标志、reader 拒绝落地。
- **未覆盖**：F1 的“零证据落地”、F2 的“失败/取消任务被打 landed 标记”。即上文两个高严重度缺陷**没有对应用例**——改动这些代码时现有测试不会报警。
- rerun 相关仅 `rerun-checks.test.mjs` + `rerun-process-tree.test.mjs` 两个文件（见 F4）。

---

## 5. 文档 / 发布一致性

- `compatibility.json:3` `recommendedHost = "0.2.1-rc.2"`；`supportedHosts` 含 `0.2.2-rc.2 / 0.2.2-rc.1 / 0.2.1-rc.3`（preview）、`0.2.1-rc.2`（recommended）、及若干 legacy（`:5-93`）。
- README 侧：`README.md:34`、`:60`、`README_ZH.md:34` 声明 recommended 仍为 `0.2.1-rc.2`、preview 为 0.2.2-rc.2/0.2.2-rc.1/0.2.1-rc.3——与 `compatibility.json` **一致**。
- release-notes：`release-notes/v0.1.30-enhanced.28.md:18` 明确“桌面 0.3.0-rc.3 只算 smoke，不扩大 compatibility.json”；`docs/teams-comparison-followup-2026-12-18.md:27`、`:31-32` 同口径（“不能凭 smoke 直接扩大完整支持矩阵”）。因此矩阵**不含 0.3.x** 是**已披露的设计选择**，非文档不一致。
- 但须标注：`0.3.0-rc.3` 的 smoke 证据仅在文档中描述，**CI 与 `compatibility.json` 均不覆盖该版本**（未验证于 CI）。

### F6【低】陈旧描述：回滚方式

`docs/worktree-design.md:7-8` 写“reset `--hard` ORIG_HEAD 无损”，而实现回滚用的是 `rollbackLand(workspace, beforeHead, merge.commit)`（`src/tool-land.ts:81-88`）——恢复目标是合并前 `beforeHead` 而非 `ORIG_HEAD`。属文档陈旧描述（不改变行为结论），建议随 T3 一并校正。

---

## 6. CI 工作流（`.github/workflows/verify.yml`）

- 触发：`pull_request`、`push: [main]`、`workflow_dispatch`、`workflow_call`（`:3-8`）；`permissions: contents: read`（`:20-21`）。
- `build`（Ubuntu）：`runs-on: ubuntu-latest`，`timeout-minutes: 20`（`:26-27`），产出 `hosts/targets/artifact_name/artifact_sha256` 输出（`:28-30`、`:9-18`）。
- `windows`：`runs-on: windows-latest`，含“Git for Windows 行尾”演练与 `npx --yes pnpm@12.15.0 pack`（`:81-114`）。
- `harness`：矩阵 `include: fromJSON(needs.build.outputs.targets)`（`:126-127`），`runs-on: matrix.os`，`HOST_VERSION: matrix.host`（`:155-157`），上传 `result/cohort/registry-cohort/stdout/stderr/trace/cold-trace/team-evidence` 等 artifact（`:174-185`）。
- `desktop-install-policy`：`matrix.os: [ubuntu-latest, windows-latest]`（`:188-194`）。
- 汇总 `verified` 门：`needs: [build, windows, harness, desktop-install-policy]`，断言各 `result == success` 并跑 `harness-validation.mjs --reports --sha256`（`:216-250`）。

> CI 运行 `50327822939` 的具体失败归因由 T0-ci（`reports/t0-ci.md`）负责；本节只做静态审计，**未**对运行日志下结论。

---

## 7. 未验证 / 边界声明

- 所有“运行期行为”结论均基于**静态代码阅读**；未执行任何构建或测试（Phase 1 只读约束）。F1/F2/F3/F4 的“代码路径成立”为静态判定，**实际运行时是否触发**取决于团队配置（如 `rerun_checks` 是否开启、是否存在 verification 任务），标注 **未验证于运行时**。
- `0.3.0-rc.3` smoke 的实测结果 **未验证于 CI**。
- CI run `50327822939` 的日志与 artifact 可访问性 **未验证**（见 T0-ci）。

## 8. 给 G0 的优先修复建议（仅建议，不代替 G0 决策）

1. **P1（F1+F2，交付信任根）**：land 零证据必须 fail-closed；landed 标记限定 `completed`。建议优先于 T2。
2. **P2（F5，T3）**：land 中断后的 Git/账本对账——至少提供只读对账命令 + 明确"停止落地"，不自动 reset。
3. **P3（F4，T4）**：补 `taskkill` 失败注入与 POSIX 清理用例，降低跨平台 flaky。
4. **P4（F3）**：评估是否将 `verify:coverage` 接入 `verify`（需先稳定阈值，避免误伤发布）。
5. 文档类（F6）随对应任务顺手校正。
