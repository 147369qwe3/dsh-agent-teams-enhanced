# 阶段四 M3：项目回归证据

核对日期：2026-12-10（本地 Windows）

## 结论

t16 执行的类型检查、构建、完整 `verify`、覆盖率门禁、service 测试和 attempt-retention / handoff-envelope 定向测试均通过；另核对了宿主原生 `agentTeams` 服务名占用保护。t8 后续独立复核的 coverage 首次运行失败，随后单独重跑通过；失败详情和未确认的根因见下文。真实 Harness E2E 首轮记录为 8 项通过、3 项失败；t17 只读诊断将三项归为 fixture / 断言漂移，没有发现可归因于产品行为回归的证据。t18 修正 fixture 后，以当前候选产物在 Windows + Harness `0.2.1-rc.2` 上单独重跑这三个场景，三项均通过。此结果仅覆盖三个场景，不代表完整 E2E 套件或兼容矩阵通过；真实模型 API、GUI、其他场景、宿主版本和平台仍未验证。

## 环境与基线

- 工作目录：`D:\dsh开发\agent-teams-plugin`
- 分支与提交：`main`，HEAD=`7589487bbeb627b8c64a96a14e6ffecec2b6945a`，与指定基线 `7589487` 相同；`git rev-list --count 7589487..HEAD` 为 `0`。
- 工具：Node `v24.16.0`、本机 pnpm `12.21.0`、Windows `win32/x64`。本地 pnpm 版本与 Harness CI 中固定的 pnpm `10.33.0` 不同，是环境差异；本记录不把本地结果等同于 CI 矩阵结果。
- 执行前工作树包含前序 M1/M2 工作：`.github/workflows/verify.yml`、`package.json`、`scripts/coverage.mjs`、`scripts/coverage.test.mjs` 及 `docs/stage-4-upstream-learning-evidence.md`。没有丢弃或覆盖这些工作。

## 命令与结果

| 命令 | 结果 | 证据 |
|---|---|---|
| `pnpm typecheck` | 退出码 0；主/客户端两套 `tsc --noEmit` 均通过。 | `%TEMP%\stage4-m3-t16-typecheck.log` |
| `pnpm build` | 退出码 0；执行 clean-build、两套 TypeScript 编译、tsdown 和 git-artifacts 写入。tsdown 打印了 CommonJS 转 ESM 的建议警告，不影响退出结果。 | `%TEMP%\stage4-m3-t16-build.log` |
| `pnpm verify` | 退出码 0；27 组 Node 测试汇总为 786 项、782 pass、0 fail、4 skipped；其余串行验证完成。 | `%TEMP%\stage4-m3-t16-verify.log` |
| `pnpm verify:coverage` | 退出码 0；716 项、715 pass、0 fail、1 skipped；coverage 报告 77 个 source rows，lines 80.22%、branches 79.46%、functions 80.15%，高于门槛。 | `%TEMP%\stage4-m3-t16-coverage.log`；统计范围和门槛依据见 [`scripts/coverage.mjs`](../scripts/coverage.mjs) |
| `pnpm verify:service` | 退出码 0；`scripts/agent-teams-service.test.mjs` 6/6 pass。 | `%TEMP%\stage4-m3-t16-service.log` |
| `node --test scripts/attempt-retention.test.mjs scripts/handoff-envelope.test.mjs` | 退出码 0；14/14 pass。 | `%TEMP%\stage4-m3-t16-retention-envelope.log`；测试代码见 [`scripts/attempt-retention.test.mjs`](../scripts/attempt-retention.test.mjs) 和 [`scripts/handoff-envelope.test.mjs`](../scripts/handoff-envelope.test.mjs) |
| `node --test scripts/activation-guard.test.mjs scripts/agent-teams-service.test.mjs` | 退出码 0；14/14 pass。冲突测试检查 `ctx.get('agentTeams')` 空名判断先于唯一的 `ctx.provide('agentTeams', …)`；service 测试另覆盖只读服务行为。 | `%TEMP%\stage4-m3-t16-activation-service.log`；碰撞保护断言见 [`scripts/activation-guard.test.mjs`](../scripts/activation-guard.test.mjs) |
| `git diff --check` | 退出码 0；无空白错误。 | 本轮末尾复核的命令输出；最终状态见下节 |

`pnpm verify` 的 4 项跳过均为 Windows 不具备 POSIX 权限语义：3 项 POSIX unreadable/symlink 权限探测，另 1 项标明 “Windows chmod does not enforce POSIX read permissions”。这些是显式跳过，不计为通过。t16 日志中的覆盖门禁单独运行有 1 项同类 skip，t16 日志没有报告失败测试。

### t8 后续独立复核

t8 独立复核在 t16 之后单独执行了以下四条命令。记录来源是阶段四团队归档记录中的 t8 task record。该记录没有提供四条命令对应的日志文件路径，因此这里不补造日志路径。

| 命令 | 运行阶段/批次 | 退出码 | 记录中的结果 |
|---|---|---|---|
| `pnpm typecheck` | 最终单项运行 | 0 | 主、客户端两套 `tsc --noEmit` 通过。 |
| `pnpm verify:coverage` | 后续独立单项重跑 | 0 | 716 tests：715 pass、0 fail、1 项 Windows POSIX `chmod` skip；lines 80.16%、branches 79.28%、functions 80.15%。 |
| `pnpm verify:coverage` | 更早并行批次（历史失败） | 1 | 716 tests 中 714 pass、1 fail、1 skip；异常细节见下文。 |
| `pnpm verify:service` | 最终单项运行 | 0 | 6 tests / 6 pass / 0 fail。 |
| `node --test scripts/attempt-retention.test.mjs scripts/handoff-envelope.test.mjs` | 最终单项运行 | 0 | 14 tests / 14 pass / 0 fail。 |

**coverage 异常（根因未确认）**：t8 记录还说明，较早一次与其他命令并行执行的 coverage 运行退出码为 1：716 tests 中 714 pass、1 fail、1 skip。失败处 `scripts/consult-budget.test.mjs:220` 报 `SyntaxError: Unexpected end of JSON input`，堆栈指向 `lib/state.js:523 readTeam`。随后 `pnpm verify:coverage` 单独重跑退出码 0，但现有记录没有确认早先失败的根因；不能把后续通过说成早先没有失败。

t8 没有重跑 `pnpm build`、完整 `pnpm verify` 或 Harness E2E；这些项目的证据来自其他任务，不属于 t8 的独立复跑。

## 真实 Harness E2E

仓库既有真实 Harness runner 为 [`scripts/harness-runtime-verify.mjs`](../scripts/harness-runtime-verify.mjs)，CI 在 [`verify.yml`](../.github/workflows/verify.yml) 的 harness matrix 中调用它。本轮没有新增或调用 `scripts/verify-runtime-e2e.mjs` 包装；而是用本地候选包启动该 runner。Runner 安装并核对了精确的 `@deepseek-ai/dsh@0.2.1-rc.2` cohort（295 个 DSH package entries），场景通过 Harness CLI 和模型 fixture 执行；这是宿主级集成验证，不是单测或配置检查，但不覆盖真实模型服务、浏览器 GUI、Desktop 或其他平台。

### 首轮结果（历史基线，t16）

这次首轮结果保留作历史记录，不代表修正后的最终状态：Windows / `0.2.1-rc.2` 下 11 项中 8 项通过、3 项失败，runner 退出码 **1**，`result.json` 的 `passed=false`。候选包 SHA-256 为 `1d7aed73ebe1822b398f77865181407e160545f2a1b9af21cc5908a5fe16ece8`，包内插件版本 `0.1.30-enhanced.21`。首轮命令为：

```powershell
pnpm pack --out (Join-Path $env:TEMP 'stage4-m3-t16-candidate.tgz')
$identity = @(node scripts/plugin-identity.mjs --lines)
$args = @(
  'scripts/harness-runtime-verify.mjs',
  '--host-version', '0.2.1-rc.2',
  '--artifact', (Join-Path $env:TEMP 'stage4-m3-t16-candidate.tgz'),
  '--report-dir', (Join-Path $env:TEMP 'stage4-m3-t16-harness-0.2.1-rc.2')
) + $identity
node @args
```

首轮通过：`lifecycle`、`lifecycle-cold-restore`、`fallback`、`fallback-cold-restore`、`failure`、`captain-idle-wakeup`、`stability`、`plugin-manager-install`。首轮失败：

- `progressive-entry`：fixture 在 `fixture-entry.mjs:47` 期望 14 个工具，实际为 17（`17 !== 14`）。
- `web-approval`：`verifyWorkspaceAudit` 在 `fixture-web-approval.mjs:88` 期望 `before` 为 `{deliverable:true, ok:true}`，实际为 `{deliverable:false, ok:false, stale:true}`，且 `hostBytesRead` 为 0。
- `protocol-compatibility`：`fixture-protocol.mjs:132` 要求 system prompt 匹配 `/the user's goal as description/`，取得的 prompt 不含该短语。

首轮报告为 `%TEMP%\stage4-m3-t16-harness-0.2.1-rc.2\result.json`；逐项 stdout/stderr 及 trace 在同一目录，启动日志为 `%TEMP%\stage4-m3-t16-harness.log`。

t17 对上述失败作了只读诊断：`progressive-entry` 的 14 个工具期望值已落后于当前 17 个工具；`web-approval` 的合成 team 缺少当前交付审核需要的作者、独立 reviewer 和写入作者完整性元数据；`protocol-compatibility` 的字面措辞断言已落后于当前 prompt。t17 将三项判为 fixture / assertion drift，没有找到可归因于产品行为回归的证据。该诊断本身不是修复后验证；下节记录的是当前候选产物上的独立复跑证据。

### 当前候选产物复跑（t18 / t19）

t18 修正三项 fixture 后，t18 与独立审查 t19 分别在当前候选包上重跑了三个 Harness 单场。宿主版本均为 `0.2.1-rc.2`；环境为 Windows `win32/x64`、Node `v24.16.0`，cohort 为 295 个 DSH package entries。候选 tarball `%TEMP%\stage4-m3-t18-candidate-final2.tgz` 大小 2,370,733 bytes，SHA-256 `1d7aed73ebe1822b398f77865181407e160545f2a1b9af21cc5908a5fe16ece8`，包内插件版本 `0.1.30-enhanced.21`。以下每次调用均由 `node scripts/plugin-identity.mjs --lines` 生成完整身份参数：package `@local/dsh-agent-teams-enhanced`、row `agent-teams-enhanced`、state `.agent-teams-enhanced`、route `dsh-agent-teams`、usage `agent-teams:usage`、command `agent-teams`。每份 `result.json` 同时记录 `passed=true`、场景退出码 0、宿主版本、Node/平台和该候选包 SHA-256。

实际运行的 PowerShell 命令（每个场景单独执行；报告目录各自独立）：

```powershell
$artifact = Join-Path $env:TEMP 'stage4-m3-t18-candidate-final2.tgz'
$report = Join-Path $env:TEMP 'stage4-m3-t18-final2-progressive-entry'
$runtime = Join-Path $env:TEMP 'stage4-m3-t16-harness-0.2.1-rc.2\runtime'
$identity = @(node scripts/plugin-identity.mjs --lines)
$args = @('scripts/harness-runtime-verify.mjs','--host-version','0.2.1-rc.2','--artifact',$artifact,'--report-dir',$report,'--runtime-dir',$runtime,'--scenario','progressive-entry') + $identity
node @args; exit $LASTEXITCODE

$artifact = Join-Path $env:TEMP 'stage4-m3-t18-candidate-final2.tgz'
$report = Join-Path $env:TEMP 'stage4-m3-t18-final2-web-approval'
$runtime = Join-Path $env:TEMP 'stage4-m3-t16-harness-0.2.1-rc.2\runtime'
$identity = @(node scripts/plugin-identity.mjs --lines)
$args = @('scripts/harness-runtime-verify.mjs','--host-version','0.2.1-rc.2','--artifact',$artifact,'--report-dir',$report,'--runtime-dir',$runtime,'--scenario','web-approval') + $identity
node @args; exit $LASTEXITCODE

$artifact = Join-Path $env:TEMP 'stage4-m3-t18-candidate-final2.tgz'
$report = Join-Path $env:TEMP 'stage4-m3-t18-final2-protocol-compatibility'
$runtime = Join-Path $env:TEMP 'stage4-m3-t16-harness-0.2.1-rc.2\runtime'
$identity = @(node scripts/plugin-identity.mjs --lines)
$args = @('scripts/harness-runtime-verify.mjs','--host-version','0.2.1-rc.2','--artifact',$artifact,'--report-dir',$report,'--runtime-dir',$runtime,'--scenario','protocol-compatibility') + $identity
node @args; exit $LASTEXITCODE
```

| 场景 | 结果 | 场景报告与日志 |
|---|---|---|
| `progressive-entry` | t18 的 `result.json` 记录 `passed=true`、`exit.code=0`；t19 独立审查也报告该场复跑 exit 0。 | `%TEMP%\stage4-m3-t18-final2-progressive-entry\result.json`、`%TEMP%\stage4-m3-t18-final2-progressive-entry\progressive-entry.stdout.log`（`PROGRESSIVE_ENTRY_OK`）、`%TEMP%\stage4-m3-t18-final2-progressive-entry\progressive-entry.stderr.log`（空）；报告另含 trace、`cohort.json` 和候选 artifact 副本。 |
| `web-approval` | t18 的 `result.json` 记录 `passed=true`、`exit.code=0`、`byteAuditSnapshot=true`；t19 独立审查也报告该场复跑 exit 0。 | `%TEMP%\stage4-m3-t18-final2-web-approval\result.json`、`%TEMP%\stage4-m3-t18-final2-web-approval\web-approval.stdout.log`（`WEB_APPROVAL_OK`）、`%TEMP%\stage4-m3-t18-final2-web-approval\web-approval.stderr.log`（空）；报告另含 trace、`cohort.json` 和候选 artifact 副本。 |
| `protocol-compatibility` | t18 的 `result.json` 记录 `passed=true`、`exit.code=0`；t19 独立审查也报告该场复跑 exit 0。 | `%TEMP%\stage4-m3-t18-final2-protocol-compatibility\result.json`、`%TEMP%\stage4-m3-t18-final2-protocol-compatibility\protocol-compatibility.stdout.log`（`PROTOCOL_COMPATIBILITY_OK`）、`%TEMP%\stage4-m3-t18-final2-protocol-compatibility\protocol-compatibility.stderr.log`（仅 Node `stripTypeScriptTypes` 实验性警告，无失败）；报告另含 trace、`cohort.json` 和候选 artifact 副本。 |

`t18` 三份报告均有当前候选 SHA、宿主版本、插件 identity、平台与 Node 版本记录；`t19` 是独立审查阶段在该候选产物上的复跑记录，三场也均为 exit 0。t18/t19 的范围只包括 Windows / `0.2.1-rc.2` 上这三个单场及各自的 plugin-manager-install 候选安装核对。不能据此称完整 Harness E2E 或兼容矩阵通过。未覆盖其他 Harness 场景、其他宿主版本、其他 OS / 架构、真实模型/API 凭证、浏览器交互/GUI、原生终端执行及真实用户数据迁移。首轮 8/11 结果仍作为历史基线保留，当前三场复跑不改写该历史记录。

## 与基线的差异与遗留风险

t16 首轮运行与后续单场复跑使用的 Harness 版本、Windows 环境和候选包 SHA 均已记录；当前复跑只验证了 `progressive-entry`、`web-approval`、`protocol-compatibility`。t17 的只读诊断认定首轮这三项失败来自 fixture / 断言漂移，t18 只改对应三个 fixture 并重跑三场；t19 独立审查也报告三场复跑均 exit 0。现有证据没有显示这三项是已证实的产品回归。该结果不覆盖剩余 Harness 场景、完整 CI 兼容矩阵、其他宿主版本或平台、真实模型服务/API、GUI 和真实用户数据迁移，因此不能宣称完整 E2E 或矩阵通过。

遗留风险：本地 Harness 运行使用 pnpm `12.21.0`，不同于 CI 固定的 pnpm `10.33.0`；尚无本地正式 CI 矩阵结果可记录。Linux coverage threshold 也没有单独本地基线样本，仍需以 CI 运行结果确认。
