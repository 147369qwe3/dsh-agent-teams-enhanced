# 工作交接

## 目标
阶段四收尾并已发版：审计发现（归档账本声明不实、文档运行口径不符、三条 finding 未关闭）处理到「有证据、有记录、可审计」，随后把版本抬到 `0.1.30-enhanced.22` 并出可复现产物。

## 现在到哪了（2026-12-11 17:33）

已完成并提交（`main`）：
- `d753379` `fix(archive): only claim a finding ledger when one exists`：`src/archive-summary.ts` 与 `lib/archive-summary.js` 的账本行改成只有 `team.findingLedgerHead !== undefined` 才输出（与历史段的 `:245` 同条件），`scripts/archive-summary.test.mjs` 补了「没有账本的团队不得声明账本」用例。
- `9abef66` / `09a06a7`：把完整补跑结果与三条 finding 的处置写进文档；新增 `docs/stage4-finding-disposition-gap-2026-12-11.md`。
- 本次发版提交：版本 `0.1.30-enhanced.21` → `.22`（`package.json`、`README.md`、`README_ZH.md`、`ENHANCED.md` 共 31 处引用，以及把版本当断言的 `scripts/distribution-identity.test.mjs:22`、`scripts/release-metadata.test.mjs:46`），新增 `release-notes/v0.1.30-enhanced.22.md`，`docs/stage-4-plan-2026-12-10.md` 补 `.22` 复跑口径，重建并刷新 `lib/git-artifact-stamp.json`。
- Tag：`v0.1.30-enhanced.22`。
- 验证：`pnpm verify` 全链 `VERIFY_EXIT=0`（首轮卡在 `verify:git-artifact`：版本号一改旧产物戳即失效，`pnpm build` 后重新通过）。Harness 完整运行（不传 `--scenario`）在 `.22` 产物上 `result.json` `passed: true`，`runs` 11 条逐条通过，报告目录 `%TEMP%\stage4-m3-fullrun-20261211c`。
- 候选产物：`%TEMP%\stage4-harness-candidate\local-dsh-agent-teams-enhanced-0.1.30-enhanced.22.tgz`，2,370,941 bytes，SHA-256 `74ff64e2bdb9704cf876730aa09e8a39f5d154dc2b5caea9b8f24ac7f83ff6cf`。

现状：
- 本机 profile 里这个插件是 `link:D:\dsh开发\agent-teams-plugin`，没有换成 tarball 安装；**宿主模块启动时加载，要重启 DSH 才吃到这次的 `lib/` 改动**。
- 没有发布到 npm（`private: true`，本地私有构建）。
- 三条 finding 仍以「已知缺口、有意不关闭」记录在文档里，账本里不做伪造的 `resolved`。

## 试过什么（别再踩）
- 用「新开一个 review 团队去关旧团队的 finding」走不通：`lib/qg-create-completion.js:295-300` 要求 `resolves.taskId` 是本团队任务、`attempt` 一致、finding 按 id+revision 命中；已归档团队的 finding 不可被引用。
- 手工往归档账本追加 `resolved` 属于伪造批准事件，`docs/stage-1-requirements.md:71,125` 明令禁止。
- `--prefer-online` 不是 `scripts/harness-runtime-verify.mjs` 的参数，传了会直接报 `Unknown or duplicate argument`。
- 旧报告目录 `%TEMP%\stage4-m3-t16-harness-0.2.1-rc.2` 已报废（runtime 里只有 `lib/types`，没有 `bin.js`/`package.json`），跑测用全新 `--report-dir`。runtime 目录可以复用（本次就复用了 `%TEMP%\stage4-m3-fullrun-20261211\runtime`）。
- `pnpm build` 在 pwsh 下打印 exit code 1 是 tsdown 的 stderr 触发 NativeCommandError，不是构建失败；以 `node scripts/git-artifacts.mjs` 输出 `Git artifacts match source and build settings.` 为准。
- **PowerShell 5.1 别碰中文文件**：`Get-Content`/`Set-Content` 按 ANSI(CP936) 解码再重编，会把 UTF-8 内容变成不可逆乱码（本次把两份归档 summary 弄坏过，只能从 `team.json` 用 `archiveSummaryMarkdown` 重生成）。批量改写一律用 node 脚本。
- 没有账本的归档共 12 份（16 份里 4 份有）；重出时别指望只差一行 —— 其中 7 份还带旧措辞 `open work: none — every task reached a terminal status`，会被一起改写，本次因此没有动它们。

## 关键决策
- 修生成器而不是补账本：声明必须从真实状态推导，不能由文档单独声称。
- 三条 finding 走「记录缺口 + 说明关闭条件」，不伪造关闭。
- 文档口径统一为代码实际路径：8 基础 + 最多 2 冷恢复 + 条件性 1 install probe = 10–11 条；14 条是错的。
- 发版只 bump 构建序号（上游仍是 `0.1.30`，`enhanced.N` 走 `next` 预览通道），不升上游。
- 不改 profile 的 `link:` 安装形态：日常改动即时生效比 tarball 可复现更重要，tarball 只当发布快照。

## 证据与数字
- `scripts/harness-validation.mjs:9-13` 十个必需场景；`:204-219` 条件性 install probe 与「每个必需场景恰好一条 run」；`scripts/harness-runtime-scenarios.mjs:43` 八个基础名、`:195-227` 执行、`:265-273` 额外冷恢复不计入。
- `lib/state.js:410` 账本路径、`:504` `findingLedgerHead`、`:454` 头部校验；`lib/tool-delete.js:82` 调用点。
- 归档目录现状：16 个，其中 `stage4-finalization`、`stage-4-private-engineering`、`stage4-readonly-audit` 等；`.agent-teams/` 在 `.gitignore:4`，归档改动只在磁盘。
- 仍缺的外部证据：真实 provider 凭据与线上模型、浏览器交互、其他操作系统、原生终端执行、在线用户数据迁移（`result.json.unverified`）。

## 你的偏好
- 大白话说清现状、卡点、下一步；确认问题尽量简明，别反复问已确认的事。
- 私有自用，不公开；上游是学习对象。
- 结论区分已核实 / 推断 / 未知，不把推断说成事实。
- 改动集中在文档与记录时不必强行开团。

## 下一步
1. **重启 DSH** 让 `.22` 的 `lib/` 生效；重启后可验一次归档动作，确认新生成的 summary 不再出现 `canonical finding ledger` 行。
2. 若要把产物交给别人或归档：直接用上面那个 tgz（sha 已记录），不需要重新打包。
3. 若哪天要补外部证据，优先「真实 provider 凭据下的最小运行」，其余（浏览器、其他 OS）等有环境再说。

## 起手命令
读 HANDOFF.md，先跟我核对现状，我确认后再动手