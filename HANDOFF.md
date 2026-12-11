# 工作交接

## 目标
阶段四收尾并已发版：审计发现（归档账本声明不实、文档运行口径不符、三条 finding 未关闭）处理到「有证据、有记录、可审计」；把 CI 修到「本机之外也能绿」；把版本抬到 `0.1.30-enhanced.23` 并出可复现产物，tag 与 `main` 对齐。

## 现在到哪了（2026-12-11 22:05）

已完成并提交（`main`）：
- `d753379` `fix(archive): only claim a finding ledger when one exists`：`src/archive-summary.ts` / `lib/archive-summary.js` 的账本行改成只有 `team.findingLedgerHead !== undefined` 才输出（与历史段 `:245` 同条件），`scripts/archive-summary.test.mjs` 补了「没有账本的团队不得声明账本」用例。
- `9abef66` / `09a06a7`：完整补跑结果与三条 finding 的处置写进文档；新增 `docs/stage4-finding-disposition-gap-2026-12-11.md`。
- `abeb8da`：`.22` 发版提交（版本引用、release note、产物戳、HANDOFF），tag `v0.1.30-enhanced.22` 打在这里。
- `14d19fc` `fix(ci): make three suites host-neutral so CI can pass off this machine`：①`scripts/coverage.test.mjs` 不再写死本机 Windows 路径，改用 `fileURLToPath(new URL('..', import.meta.url))` 推仓库根；②`git update-index --chmod=+x scripts/doctor.mjs`（`package.json` 的 `bin` 入口在 Linux 上要可执行，索引里一直是 `100644`）；③`src/worktree.ts:307` 的 `win32LongPath` 只按 Win32 规则处理已带前缀的路径，测试改用 Win32 字面量；④`src/index.ts:254` 的 usage 第 2 条补「显示名必须经 `list_subagent_models` 解析成 provider + 精确 id」。
- 本次发版提交（`.23` 版本引用 + 夹具重发修复 + `release-notes/v0.1.30-enhanced.23.md` + `docs/stage-4-plan-2026-12-10.md` 两条记录 + 本文件）：`2c6fc66`。之后还有 `5c236a2`（记录 CI 证据）与 `84df451`（cohort 抓取重试），`main` 现为 `84df451`；tag `v0.1.30-enhanced.23` 现指向 `84df451`，三者的 `lib/` 字节一致。

验证（都已跑过，不是推断）：
- `pnpm verify` 全链 `VERIFY_EXIT=0`：`84df451` 之前那轮在 `%TEMP%\stage4-verify-20261211g.log`，加重试后那轮在 `%TEMP%\stage4-verify-20261211h.log`（27 个测试文件、784 条 pass、0 条 fail）。
- 完整 Harness（不传 `--scenario`）在 `.23` 产物上 `result.json` `passed: true`，`runs` 11 条逐条通过（含 `stability`、两条 `-cold-restore`、`plugin-manager-install`），报告目录 `%TEMP%\stage4-m3-fullrun-20261211g`；本轮 `stability` 无重发记录。
- CI：`14d19fc` 的 run `48768686596` 首次让 Ubuntu 与 Windows 两个静态 job 同时变绿，并第一次真正跑进 `Real Harness` 矩阵（17 个宿主版本单元，16 绿；唯一红 `0.2.2-rc.1` / `stability` 只重跑该 job 即全绿 ⇒ 抖动）。修复前发布历史里 8 次 CI 全红。
- CI（`.23` 本身）：run `48778367389`（`2c6fc66`，attempt 1）一次全绿——两个静态 job、17 个 `Real Harness` 版本单元（含此前抖动的 `windows-latest` / `0.2.2-rc.1`）、`Complete compatibility gate` 全部 `success`。
- CI（tag 指向的 `5c236a2`）：run `48781498049` attempt 1 红在 `Real Harness (windows-latest, 0.2.1-rc.3)`，`scripts/harness-runtime-verify.mjs:114` 抛 `Registry lacks coherent target @deepseek-ai/dsh-tool-fs@0.2.1-rc.3: HTTP 502`——npm registry 瞬断，同轮其余 20 个 job 全绿，瞬间复查该 URL 也是 200；重跑失败 job（attempt 2）**22 个 job 全绿**。所以这一红是外部基建抖动，不是插件缺陷。
- CI 加固与第二轮：`84df451 fix(ci): retry transient registry failures when capturing the cohort` 给 `exactMetadata` 加了 3 次退避重试（2s/8s/20s），只重试传输错误 / 5xx / 429，404 与身份不符立即失败，每次重试都打日志。run `48795707281`（`84df451`，attempt 1）**22 个 job 全绿**。
- CI（第二轮独立验证）：`669e917`（纯文档）run `48799181887` attempt 1 **22 个 job 全绿**；`29f9273`（纯文档）run `48801777612` attempt 1 **22 个 job 全绿**；`25ddcb1`（纯文档）run `48804039210` attempt 1 **22 个 job 全绿**。同一份 `lib/` 上连着四次独立全绿，达标「两轮都绿」。该脚本不在 `package.json` 的 `files` 里，不进 tarball。
- tag `v0.1.30-enhanced.23` 跟着 `main` 头走：每次把交接/发布说明的 CI 记录补全都会产生新头、新头自己再跑一轮，所以这里只记到 `25ddcb1` 为止——之后只改文档的头不再逐轮写回，`lib/` 与 `2c6fc66` 始终零字节差异这一条不会变。
- `.23` 产物：`%TEMP%\stage4-harness-candidate\local-dsh-agent-teams-enhanced-0.1.30-enhanced.23.tgz`，2,372,155 bytes，SHA-256 `3a05678d6a47812f85d3c352daa3b329e877edee34e9909e983c32550158ef5c`。包内 `release-notes/` 只到 `.22`（产物先冻结、说明后写，包无法携带自身说明），以包外 sha 为准。

现状：
- 本机 profile 里这个插件是 `link:D:\dsh开发\agent-teams-plugin`，没有换成 tarball 安装；**宿主模块启动时加载，要重启 DSH 才吃到新的 `lib/`**。归档行的修复已经在重启后实测过：新建 `probe-no-ledger` 团队再删掉，生成的 `summary.md` 里不再出现 `canonical finding ledger`。
- 没有发布到 npm（`private: true`，本地私有构建）。
- 三条 finding 仍以「已知缺口、有意不关闭」记录在文档里，账本里不做伪造的 `resolved`。

## 试过什么（别再踩）
- **等待救不回被吸收的 followup**：`stability` 冷投递那步把 `commands` 队列里最后一条命令卡住（`1 !== 0`），把等待从立刻断言放到 30 秒仍然失败；原因是 followup 落在队长正在收尾的轮次上被那一轮吸收，消息根本没有变成新的模型请求。正确做法是「队列还非空就再发一次 followup」（现已实现，并记 `stability-command-rearmed` 到 trace）。
- 用「新开一个 review 团队去关旧团队的 finding」走不通：`lib/qg-create-completion.js:295-300` 要求 `resolves.taskId` 是本团队任务、`attempt` 一致、finding 按 id+revision 命中；已归档团队的 finding 不可被引用。
- 手工往归档账本追加 `resolved` 属于伪造批准事件，`docs/stage-1-requirements.md:71,125` 明令禁止。
- `--prefer-online` 不是 `scripts/harness-runtime-verify.mjs` 的参数，传了会直接报 `Unknown or duplicate argument`。单场景复跑用 `--scenario stability`。
- 旧报告目录 `%TEMP%\stage4-m3-t16-harness-0.2.1-rc.2` 已报废（runtime 里只有 `lib/types`，没有 `bin.js`/`package.json`）；跑测用全新 `--report-dir`，`--runtime-dir` 可以复用（`%TEMP%\stage4-m3-fullrun-20261211\runtime`）。
- 下载 Actions job 日志不能直接 `curl api.github.com/.../jobs/<id>/logs` 拿正文：它返回 `302` + 一个带签名的临时地址，必须跟跳转（`curl -L` 或 `Accept: application/vnd.github+json` 后再请求 `location`），否则拿到 0 字节，看起来像 job 没日志。
- 单个 `Real Harness` 单元红在 `Registry lacks coherent target ...: HTTP 502` 时不要急着改代码——那是 npm registry 瞬断。`scripts/harness-runtime-verify.mjs` 的 `exactMetadata` 现已内置 3 次退避重试（`84df451`），但重试耗尽仍会失败，那时重跑失败 job 即可。
- 用 `Get-ChildItem -Recurse` 扫 harness 报告目录会因 session 目录名超 MAX_PATH 刷几十条 `DirIOError`，看起来像真失败；要读就直取 `$report\stability\stderr.log` 这类具体路径，或改用 node。
- 用 7 位 sha 跟 GitHub API 返回的完整 sha 做 `-eq` 比较永远不匹配（白等 9 分钟）；比就用 `-like '14d19fc*'`。
- **PowerShell 5.1 别碰中文文件**：`Get-Content`/`Set-Content` 按 ANSI(CP936) 解码再重编，会把 UTF-8 内容变成不可逆乱码（本次把两份归档 summary 弄坏过，只能从 `team.json` 用 `archiveSummaryMarkdown` 重生成）。批量改写一律用 node 脚本；`write` 工具写的是真 UTF-8，可以放心用。
- `git rev-list --count --all` / `git tag -l` 之类的版本判断别看 7 位 sha 手抄，直接 `git rev-parse`。
- 没有账本的归档共 12 份（16 份里 4 份有）；重出时别指望只差一行 —— 其中 7 份还带旧措辞 `open work: none — every task reached a terminal status`，会被一起改写，本次因此没有动它们。

## 关键决策
- 修生成器而不是补账本：声明必须从真实状态推导，不能由文档单独声称。
- 三条 finding 走「记录缺口 + 说明关闭条件」，不伪造关闭。
- 文档口径统一为代码实际路径：8 基础 + 最多 2 冷恢复 + 条件性 1 install probe = 10–11 条；14 条是错的。
- 夹具修「驱动契约」而不是改产品：冷投递那步的重发是夹具自己该做的（人也会重发一次），并留 trace 让竞态可见；不把它当成产品缺陷去改插件。
- `.23` 只为让 tag 与 `main` 对齐；`enhanced.N` 仍走 `next` 预览通道，上游版本不动。
- 不改 profile 的 `link:` 安装形态：日常改动即时生效比 tarball 可复现更重要，tarball 只当发布快照。

## 证据与数字
- `scripts/harness-validation.mjs:9-13` 十个必需场景；`:204-219` 条件性 install probe 与「每个必需场景恰好一条 run」；`scripts/harness-runtime-scenarios.mjs:43` 八个基础名、`:184` 把夹具拷成 `fixture-stability.mjs`、`:195-227` 执行、`:265-273` 额外冷恢复不计入。
- `lib/state.js:410` 账本路径、`:504` `findingLedgerHead`、`:454` 头部校验；`lib/tool-delete.js:82` 调用点。
- `scripts/fixtures/harness-runtime-stability.mjs` 的 `run()`：重发上限 5 次、每次 10 秒，重发记 `stability-command-rearmed`。
- 归档目录现状：16 个；`.agent-teams/` 在 `.gitignore:4`，归档改动只在磁盘。
- 仍缺的外部证据：真实 provider 凭据与线上模型、浏览器交互、其他操作系统、原生终端执行、在线用户数据迁移（`result.json.unverified`）。

## 你的偏好
- 大白话说清现状、卡点、下一步；确认问题尽量简明，别反复问已确认的事。
- 私有自用，不公开；上游是学习对象。
- 结论区分已核实 / 推断 / 未知，不把推断说成事实。
- 改动集中在文档与记录时不必强行开团。
- 要「两轮都绿」才算稳，不认单次通过。

## 下一步
1. 若还要再发一版：直接改版本引用 → `pnpm build` → `node scripts/git-artifacts.mjs` → `pnpm verify` → `pnpm pack --pack-destination <dir>` → 完整 Harness（全新 `--report-dir`）→ commit → tag → push。
2. 想把产物交给别人或归档：直接用上面那个 tgz（sha 已记录），不需要重新打包。
3. 若哪天要补外部证据，优先「真实 provider 凭据下的最小运行」，其余（浏览器、其他 OS）等有环境再说。

## 起手命令
读 HANDOFF.md，先跟我核对现状，我确认后再动手