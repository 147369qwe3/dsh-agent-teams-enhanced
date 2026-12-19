# T0-ci CI 证据取证（只读取证）

- 取证时间：2026-12-19T12:29+08:00（宿主本地时间）
- 取证者：runtime-verifier（只读；未改 `src/`，未跑构建，未安装宿主 cohort，未发布/推送）
- 工作目录：`D:\dsh开发\agent-teams-plugin`
- 取证对象：GitHub Actions run **50327822939**（repo `147369qwe3/dsh-agent-teams-enhanced`）
  - 事件 `push`、headSha `8d09b973689ce8544c552ac17068baf3ca7189d4`、title `chore(release): bump to 0.1.30-enhanced.28`、createdAt `2026-12-18T15:33:35Z`、结论 `failure`、总时长 13m6s。
- 结论口径：本报告只陈述可复现的 `gh` 输出、artifact 文件内容与仓库路径行号；进程/场景内部无法直接观测的项标 **未验证**。

---

## 0. 结论摘要

1. **失败面**：run 50327822939 的失败全部落在 `Real Harness` 矩阵——17 个 cohort 中 **14 失败 / 3 通过**；终局 `Complete compatibility gate` 因矩阵失败而失败。`build`（Ubuntu 静态检查+候选包）、`Static checks and package (Windows)`、两个 `Desktop package selection` 均 `success`。
2. **失败可分两类，且都不是“包下载 / registry 拉取 / 宿主安装”故障**：候选包全局 sha 一致、install 步骤每 cohort 都成功、`plugin-manager-install` 场景在 0.2.1+ 通过。
   - **A 类（老宿主插件树不激活）**：ubuntu `0.1.2-alpha.2`、`0.1.2-alpha.5`、`0.1.2-rc.1`、`0.1.5-rc.1`、`0.1.5-rc.2`。进程启动即抛
     `Error: dsh: plugin tree failed to load: dsh: 1 entry did not activate` / `cordis:include: Error: cannot get property "root" without inject`，8 个场景全部 exit 1。
   - **B 类（新宿主能加载但成员唤醒/调度挂起）**：`0.2.1-rc.1/rc.2/rc.3`、`0.2.2-rc.1/rc.2`（每版本 ubuntu+windows，共 8 cohort）。`lifecycle/fallback/failure` 场景 **timedOut=true**（90000ms 超时，`memberRequests=0`）；`captain-idle-wakeup` 报 `Captain did not wake after yielding`；`progressive-entry` 断言 `'pending'`≠`'completed'`；`stability` 报 `Timed out: first actual assignment`；`web-approval` 报 `Timed out: Member request starts before checking claimed state`。同 cohort 的 `protocol-compatibility`、`plugin-manager-install` 通过。
3. **历史对照（决定性）**：最后一次成功的 Verify = run **48806857914**（`2026-12-11T14:51:09Z`，headSha `3926b20`，插件版本 `0.1.30-enhanced.23`），该 run 的 **17 个 Real Harness cohort 全绿**，且**包含现在失败的全部宿主版本**（`0.1.2-alpha.2`、`0.2.1-rc.2`、`0.2.2-rc.2` 等在 ubuntu+windows 均通过）。此后 `verify.yml` 的 15 条 run 全部 `failure`。→ **当前失败是 `0.1.30-enhanced.23`→`.28` 之间引入的回归（仓库内插件/夹具侧），不是宿主机本身不支持这些版本。**
4. **需 G0/T1 关注**：`compatibility.json` 的推荐宿主 `0.2.1-rc.2` 恰好落在 B 类失败集；`0.2.0-rc.2` 通过、`0.2.1-rc.1` 起失败 → 回归的触发边界落在“`.23` 之后的插件 + `0.2.1` 起的宿主”这一组合上（具体代码点属 T1/T0-code-audit，见 §10）。

---

## 1. 访问方式与取证环境

```
$ gh --version            # 输出略（GitHub CLI 2.x）
$ gh auth status
  Logged in to github.com account 147369qwe3
  Token scopes: 'gist', 'read:org', 'repo'
```
`repo` scope 足够读取该仓库的 run / job / log / artifact，无需额外凭据。若后续 cohort comparison 需要的 artifact 被 14 天 retention 清掉，则只能读 run 级 job 状态（见 §10）。

---

## 2. 候选包一致性（同一不可变制品贯穿全矩阵）

从每个 cohort 的 `result.json` 读取：

```
artifactSha256 = 9e1bf3255ed0c5bd849794c5f18c05cbe53011a04ada1edb9aac61384df2d7e7   （全部 17 cohort 相同）
pluginVersion  = 0.1.30-enhanced.28                                                  （全部相同）
node           = v24.24.0（仅 ubuntu 0.2.1-rc.3 为 v24.22.3）
```
即：所有 cohort 跑的是**同一个候选包**（工作流在 harness job 内先 `assert.equal(sha, EXPECTED_SHA256)`，`.github/workflows/verify.yml:145-153`，该断言步骤均通过后才进入场景）。因此失败**不能**归因于“不同宿主装了不同包”。

---

## 3. Workflow 结构与判据（路径:行号）

- `Real Harness (${{ matrix.os }}, ${{ matrix.host }})` job：`.github/workflows/verify.yml:117-186`；`fail-fast: false`（`:125`），`matrix` 来自 `needs.build.outputs.targets`（`:126`），`HOST_VERSION: ${{ matrix.host }}`（`:157`）。
- 场景执行（`:163-173`）：
  ```
  node scripts/plugin-identity.mjs --lines > "$RUNNER_TEMP/identity.args"
  node scripts/harness-runtime-verify.mjs --host-version "$HOST_VERSION" \
       --artifact candidate.tgz --report-dir "$RUNNER_TEMP/harness-$HOST_VERSION" "${IDENTITY[@]}"
  ```
- 失败也上传 artifact（`:174-185`）：`result.json`、`cohort.json`、`registry-cohort.json`、`*.stdout.log`、`*.stderr.log`、`trace.jsonl`、`cold-trace.jsonl`、`team-evidence.json`。本报告 §5/§6 的逐场景数据即来自这些 artifact。
- 超时口径：单场景进程超时 **90000ms**（`scripts/harness-runtime-scenarios.mjs:193` 与 `:269`）；`plugin-manager-install` 场景超时 **120000ms**（`scripts/harness-runtime-scenarios.mjs:61`）；驱动层默认 `timeoutMs=900000`（`scripts/harness-runtime-verify.mjs:95`，超时后 SIGTERM→5s 后 SIGKILL，`:104`）。
- 终局 gate：`Complete compatibility gate` 的 `Require every job to succeed` 需 `build/windows/harness/desktop` 全 success，矩阵失败即 gate 失败（`.github#13`）。

---

## 4. 失败 job 清单与 annotations

job 表（取 `gh run view 50327822939 --json jobs`，时长按 `completedAt-startedAt` 取整秒）：

| job | 结论 | 时长(s) |
| --- | --- | ---: |
| Static checks (Ubuntu) and candidate package | success | 107 |
| Static checks and package (Windows) | success | 222 |
| Desktop package selection (ubuntu-latest) | success | 15 |
| Desktop package selection (windows-latest) | success | 35 |
| Real Harness (ubuntu-latest, 0.1.5-rc.3) | **success** | 77 |
| Real Harness (ubuntu-latest, 0.1.7-rc.2) | **success** | 86 |
| Real Harness (ubuntu-latest, 0.2.0-rc.2) | **success** | 72 |
| Real Harness (ubuntu-latest, 0.1.2-alpha.2) | failure | 38 |
| Real Harness (ubuntu-latest, 0.1.2-alpha.5) | failure | 38 |
| Real Harness (ubuntu-latest, 0.1.2-rc.1) | failure | 38 |
| Real Harness (ubuntu-latest, 0.1.5-rc.1) | failure | 36 |
| Real Harness (ubuntu-latest, 0.1.5-rc.2) | failure | 46 |
| Real Harness (ubuntu-latest, 0.2.1-rc.1) | failure | 470 |
| Real Harness (ubuntu-latest, 0.2.1-rc.2) | failure | 468 |
| Real Harness (ubuntu-latest, 0.2.1-rc.3) | failure | 457 |
| Real Harness (ubuntu-latest, 0.2.2-rc.1) | failure | 470 |
| Real Harness (ubuntu-latest, 0.2.2-rc.2) | failure | 458 |
| Real Harness (windows-latest, 0.2.1-rc.2) | failure | 495 |
| Real Harness (windows-latest, 0.2.1-rc.3) | failure | 494 |
| Real Harness (windows-latest, 0.2.2-rc.1) | failure | 547 |
| Real Harness (windows-latest, 0.2.2-rc.2) | failure | 544 |
| Complete compatibility gate | failure | 4 |

观察：A 类老宿主 job 约 36–46s 就失败（启动即崩），B 类新宿主 job 约 457–547s（≈多个 90s 场景超时累加），与两类失败形态吻合。

**annotations**：除 GitHub 的 “Node.js 20 actions are deprecated” 提示外，失败 job 的公开 annotation 只有
`X Process completed with exit code 1.`，对应各失败 job 的步骤 **“Install an exact host cohort and exercise the published entry”**。真正的错误文本需从 artifact 的 `*.stderr.log` 读取（见 §6）。

---

## 5. 逐 cohort 场景矩阵（来自各 artifact 的 `result.json`）

记号：`P`=pass，`F`=fail；`TO`=该场景进程 timedOut；`memReq`=memberRequests。

| cohort | 结果 | lifecycle | fallback | failure | captain-idle | progressive | web-approval | protocol | stability | pm-install |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ubuntu 0.1.5-rc.3 | **PASS** | P(14/6) | P(13/7) | P(6/1) | P | P | P | P | P | —（无该场景）|
| ubuntu 0.1.7-rc.2 | **PASS** | P(15/6) | P(14/7) | P(6/1) | P | P | P | P | P | — |
| ubuntu 0.2.0-rc.2 | **PASS** | P(14/6) | P(14/7) | P(6/1) | P | P | P | P | P | — |
| ubuntu 0.1.2-alpha.2 | fail | F | F | F | F | F | F | F | F | — |
| ubuntu 0.1.2-alpha.5 | fail | F | F | F | F | F | F | F | F | — |
| ubuntu 0.1.2-rc.1 | fail | F | F | F | F | F | F | F | F | — |
| ubuntu 0.1.5-rc.1 | fail | F | F | F | F | F | F | F | F | — |
| ubuntu 0.1.5-rc.2 | fail | F | F | F | F | F | F | F | F | — |
| ubuntu 0.2.1-rc.1 | fail | F **TO**(10/0) | F **TO**(8/0) | F **TO**(8/0) | F | F | F | **P** | F | 未见该 run |
| ubuntu 0.2.1-rc.2 | fail | F **TO**(10/0) | F **TO**(8/0) | F **TO**(8/0) | F | F | F | **P** | F | **P** |
| ubuntu 0.2.1-rc.3 | fail | F **TO**(10/0) | F **TO**(8/0) | F **TO**(8/0) | F | F | F | **P** | F | **P** |
| ubuntu 0.2.2-rc.1 | fail | F **TO**(10/0) | F **TO**(8/0) | F **TO**(8/0) | F | F | F | **P** | F | **P** |
| ubuntu 0.2.2-rc.2 | fail | F **TO**(10/0) | F **TO**(8/0) | F **TO**(8/0) | F | F | F | **P** | F | **P** |
| windows 0.2.1-rc.2 | fail | F **TO** | F **TO** | F **TO** | F | F | F | **P** | F | **P** |
| windows 0.2.1-rc.3 | fail | F **TO** | F **TO** | F **TO** | F | F | F | **P** | F | **P** |
| windows 0.2.2-rc.1 | fail | F **TO** | F **TO** | F **TO** | F | F | F | **P** | F | **P** |
| windows 0.2.2-rc.2 | fail | F **TO** | F **TO** | F **TO** | F | F | F | **P** | F | **P** |

补充：通过 cohort 另有 `lifecycle-cold-restore`、`fallback-cold-restore` 两个冷恢复场景均 pass（表内省略）。`cohortCount`（安装到的宿主内插件文件数）随宿主版本递增：0.1.2-alpha.2=215、0.1.5-rc.3=231、0.1.7-rc.2=273、0.2.0-rc.2=278、0.2.1-rc.1=293、0.2.1-rc.2=295、0.2.1-rc.3=296、0.2.2-rc.2=326。
**异常点（未验证）**：ubuntu `0.2.1-rc.1` 的 `result.runs` 缺 `plugin-manager-install` 条目（8 个场景而非 9 个），而 0.2.1-rc.2 及以后均有该场景；原因未核实（可能与 fixture/版本差异有关，交 T1 关注）。

---

## 6. 两类失败归类（含原始错误）

### A 类：老宿主插件树无法激活（ubuntu ≤ 0.1.5-rc.2，5 个 cohort）

原始 stderr（`harness-ubuntu-latest-0.1.5-rc.2/lifecycle.stderr.log` 前 6 行）：
```
file:///home/runner/work/_temp/harness-0.1.5-rc.2/runtime/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js:1545
		throw new Error(`${binName}: ${stage}: ${detail}${stack}`, { cause });
		      ^
Error: dsh: plugin tree failed to load: dsh: 1 entry did not activate
cordis:include: Error: cannot get property "root" without inject
      at async file:///home/runner/work/_temp/harness-0.1.5-rc.2/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js:168:23
Node.js v24.24.0
```
- 这是**进程启动期插件树加载失败**，导致 8 个场景全部拿不到产品标记、`requests=0`、`memberRequests=0`、exit 1。
- `install.stdout` 显示安装正常（见下），故失败发生在装好之后、`dsh` 启动加载插件的阶段。

### B 类：新宿主能装能加载，但成员唤醒/调度挂起（0.2.1-rc.1 起的 8 个 cohort）

`harness-ubuntu-latest-0.2.1-rc.2` 各场景 stderr / result：
- `lifecycle`：`result.exit = {code:0, timedOut:true}`，assertions 中 `pluginToolsVisible=true` 但 `memberExecuted=false`、`secondWake=false`、`taskTerminal=false`；`requests=10, memberRequests=0`。
- `captain-idle-wakeup.stderr.log`：`Error: Captain did not wake after yielding; no further driver followup was sent`
- `progressive-entry.stderr.log`：
  ```
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  + actual - expected
  + 'pending'
  - 'completed'
      at .../progressive-entry/home/profiles/headless/fixture-entry.mjs:90:20
  ```
- `stability.stderr.log`：`AssertionError [ERR_ASSERTION]: Timed out: first actual assignment`（`fixture-stability.mjs:21:39` / `:99:5`）
- `web-approval.stderr.log`：`AssertionError [ERR_ASSERTION]: Timed out: Member request starts before checking claimed state`
- 同 cohort 的 `protocol-compatibility`（exit 0）与 `plugin-manager-install`（pass）正常。

### 归类表

| 证据维度 | 观测 | 归类 | 依据 |
| --- | --- | --- | --- |
| 候选包 sha | 17 cohort 全同 `9e1bf…` | **排除**“包下载/包不一致” | §2 |
| install 步骤 | 每 cohort `added 519–614 packages`，stderr 仅 npm warn，无 E404/网络错 | **排除**“registry/宿主安装失败” | `install.stderr.log` 全为 warn（如 `node-domexception` deprecated、allowScripts 提示 koffi/node-pty/protobufjs/@deepseek-ai/dsh-subprocess-local）|
| plugin-manager-install 场景 | 0.2.1+ 通过（pnpm v10.33.0 从 candidate.tgz 装、dsh initialized profile web） | **排除**“宿主安装/打包缺陷” | result.runs |
| 老宿主启动 | `plugin tree failed to load` / `cannot get property "root" without inject` | **宿主 API 契约 / 插件激活兼容**（A 类） | §6-A |
| 新宿主运行 | 装/加载 OK，但成员唤醒与场景推进挂起（timedOut、`memberRequests=0`、断言 pending≠completed） | **插件运行时成员唤醒/调度**（B 类，宿主版本放大） | §6-B |
| 时序重复性 | 同一 B 类错误在 4 个宿主版本 × 2 OS 完全复现；同版本曾于 .23 全绿 | 回归，非偶发/时序抖动 | §7 |

初判（供 G0，不作定论）：失败根因在**仓库内插件代码**——A 类是插件对老宿主 `inject.root` 契约的使用在 `.23→.28` 后不再被老宿主满足；B 类是插件在 `0.2.1+` 宿主上的成员唤醒路径挂起。两者都以“同一候选包 + 多宿主”稳定复现，排除环境抖动。

---

## 7. 历史通过 cohort 对比（关键判据）

最后一次成功 run：
```
run 48806857914 | 2026-12-11T14:51:09Z | headSha 3926b20 (package 0.1.30-enhanced.23)
17 个 Real Harness cohort 全部 ✓，含：
  ubuntu 0.1.2-alpha.2 / alpha.5 / rc.1 / 0.1.5-rc.1 / rc.2 / rc.3 / 0.1.7-rc.2 / 0.2.0-rc.2
  ubuntu+windows 0.2.1-rc.1 / rc.2 / rc.3 / 0.2.2-rc.1 / rc.2
```
即**现在失败的每一个宿主版本，在 .23 时都曾通过**。`gh run list --workflow verify.yml` 显示此后 15 条 run 全 `failure`（2026-12-16 起；早的几条十余秒即失败，晚的（12-18）是完整 harness 失败）。→ 回归发生在 `.23` 之后。

---

## 8. 回归范围（git，只读）

```
$ git diff --stat 3926b20ff1ebb1dd2195d8018921024d258b0168 HEAD -- src scripts
 119 files changed, 7564 insertions(+), 365 deletions(-)
```
主要改动文件（摘）：`src/members.ts`(+373/-…)、`src/index.ts`(+153)、`src/scheduler.ts`、`src/qg-review-chain.ts`(+166)、`src/tool-land.ts`、`src/tool-update-task.ts`、`src/rerun.ts`、`src/quality-gates.ts`、`scripts/sync-candidate.mjs` 等。
`src/members.ts` 与 `src/scheduler.ts`（成员唤醒/调度）与 B 类现象最相关，`src/index.ts`（插件激活/inject）与 A 类最相关——**具体行级根因不在本报告结论内**，交 T0-code-audit 与 T1 定位。

---

## 9. 最短复现命令（Phase 1 只读，未执行；供 T1 使用）

单 cohort 复现（需联网装宿主 + 用已打包候选包，属 Phase 2 动作）：
```bash
# 前置：仓库根已 pnpm build 并 pnpm pack 得到 candidate.tgz；node scripts/plugin-identity.mjs --lines > identity.args
node scripts/harness-runtime-verify.mjs \
  --host-version 0.2.1-rc.2 \
  --artifact candidate.tgz \
  --report-dir /tmp/harness-0.2.1-rc.2 \
  $(cat identity.args)
# 观察：/tmp/harness-0.2.1-rc.2/result.json 的 exit.timedOut 与 lifecycle.stderr.log
```
A 类复现把 `--host-version` 换成 `0.1.5-rc.2`（应复现 `plugin tree failed to load`）。
CI 内定位错误文本无需本地复跑：直接 `gh run download 50327822939 -n harness-ubuntu-latest-0.2.1-rc.2` 读 `*.stderr.log`。

---

## 10. 无法取证 / 未验证清单（明确）

1. **green run 48806857914 的 artifact 单包下载失败**：`gh run download` 命中 blob 存储网络超时
   （`dial tcp 28.0.0.61:443: connectex: A connection attempt failed…`）。故对 green run 只用到 run 级 job 状态（全 ✓）与 headSha/版本，**未取到其 result.json**；不影响“同一宿主版本曾全绿”这一结论（job 结论即证据）。
2. **B 类场景“卡在哪一个请求”未验证**：`lifecycle` 场景是被 90s 超时 SIGTERM/SIGKILL 杀死，`lifecycle.stderr.log` 为空，超时只能从 `result.json.exit.timedOut=true` 读出。要定位卡点需 `trace.jsonl` 逐事件或本地复跑（Phase 2）。
3. **A 类 `cannot get property "root" without inject` 对应插件的哪一处 `inject` 声明未验证**：错误来自 `@deepseek-ai/dsh-app-boot/lib/index.js:1545` 的插件树加载器，指向“某个 entry 未激活”；条目级诊断（哪个 entry）需读插件 `cordis.patch.yml`/激活日志，属 T0-code-audit/T1。
4. **windows 部分场景 `exit.code` 为空**：`result.json` 中 windows 的 lifecycle/fallback/failure `exit.code` 为空值（signal 终止），仅 `timedOut=true` 可比对；不影响分类。
5. **`0.2.1-rc.1` 缺 plugin-manager-install 场景的原因未验证**（见 §5 异常点）。

---

## 11. 给 G0 的要点

- **CI 是红的，且是“回归”不是“环境”**：同一不可变候选包、同一批宿主版本，在 `.23` 全绿、在 `.28` 全红；`verify.yml` 连续 15 条 failure。HANDOFF.md 只声称本地 `pnpm verify` 绿，未覆盖 CI（HANDOFF.md:54 亦承认“CI 未验证”）——**不能用本地 verify 代替 CI 结论**。
- **失败可分两桶、分开修**：A 类（老宿主插件树不激活，5 cohort，启动即崩）与 B 类（新宿主成员唤醒挂起，8 cohort，90s 超时）根因不同；`compatibility.json` 推荐的 `0.2.1-rc.2` 正落在 B 类，属于必须优先修复的回归（而非“支持矩阵边缘”）。
- **不是包/registry/安装问题**，T1 的“CI 最小修复”应聚焦插件激活契约与成员唤醒/调度路径，而非重试下载或放宽矩阵。
- **建议 G0 明确**：本轮 T1 的验收是否要求“17 cohort 全绿”，还是先收敛到“推荐宿主 + windows 关键 cohort 转绿”；以及 `0.2.1-rc.1` 缺 `plugin-manager-install` 场景这一异常是否纳入 T1（详见 §5）。
