## 目标

让已合并、已升到 `.28`、已推送的 AgentTeams 增强插件真正被运行中的 DSH 加载并核对；质量门禁欠账是另一条可选线，本轮没动。

## 现在到哪了

- 代码已 ff-only 合并 `aea78af`，版本升到 `0.1.30-enhanced.28`，HEAD 与 `origin/main` 都是 `8d09b97`；已推送。
- 构建与候选已对齐：候选目录 298 文件 `--check` byte-identical；`agent_teams_doctor`（读磁盘）报 `versionMatch: true`、`buildCommit: 8d09b97`。
- 运行中的 DSH 在最终同步后没有重启；按启动时间推断仍加载旧 `.27` 字节（未验证它当前具体报哪个 build），页面/状态可能仍是旧代码。
- 工作区只剩两个构建标识文件 dirty：`lib/git-artifact-stamp.json`、`lib/source-commit.txt`；其它干净。
- 质量门禁欠账未清：`.26` 发布说明记录 14 条交付阻断；Case A「claim 成功、verdict 绑定字段未验证」仍在 `docs/followup-2026-12-17-upstream-contract-fixes.md` 里。本轮没改。

## 试过什么

- 只同步候选目录 + 刷新页面，不重启 DSH → 宿主进程仍跑启动时加载的旧字节；刷新只换 UI。结论：必须重启。
- 用版本号判断新旧 → `.27` 同时对应 `4b90d41` 和 `aea78af` 两次不同构建；版本号分不清。结论：看 `buildCommit`/stamp，`.28` 只是给合并后构建贴的标签。
- 用 `agent_teams_doctor` 判断运行中代码 → 它读磁盘副本的 stamp；同步完立即跑会报新版本，但进程里仍是旧 JS。结论：重启后再用 `status`/`doctor` 交叉核对。
- 把 `builtAt`、同步文件数写死在 release note → 每次 amend/rebuild 都过期，改了三次；最后改成「以 stamp 为准」。结论：不要再把会变的构建数字写死。
- 提交后再提交两个构建标识文件来「清干净」→ 会让 HEAD 前进而 stamp 仍指旧提交，哈希再次错位。结论：保留 dirty 是正常的，不要为干净而提交。
- 后台跑 `pnpm verify` 看首个 exit code 1 就判失败 → 是 PowerShell 把 pnpm 的 stderr 警告当错误；干净重跑 exit 0。结论：看末尾 `all checks passed` 和最终状态。
- 在主线仓库找 `aea78af` → 对象库没有，它只在 `D:\codex-dsh-teams`；fetch 后 ff-only 合并成功。结论：已合入，不要重复 merge/cherry-pick。
- 把 `claim_task` 成功当成 verdict 已绑定 → 返回里没有 `verdictStartScope` 字段；只能记「claim 成功、绑定未验证」。结论：要独立 reviewer 再取证，别宣称质量门通过。

## 关键决策

- 升 `.28` 而不是继续叫 `.27`：两次构建同版本无法区分；`.28` 只给 `aea78af` 合并后的构建贴标签，代码行为不变。
- 从 Codex 克隆 `D:\codex-dsh-teams` fetch 后 ff-only 合并，不 cherry-pick/rebase：保留原提交 `aea78af`，历史线性且无冲突。
- 先构建、再提交、再重建、再同步；不把提交后的两个构建标识文件再提交：避免 stamp 指向旧 HEAD。
- release note 不锁 `builtAt`/文件数，指向 `lib/git-artifact-stamp.json`：构建会重写这些值，写死必过期。
- 只推提交，不打 tag、不发布 npm：这是 `private: true` 的本地增强 fork；用户只授权了 push。

## 证据与数字

- `git ls-remote origin refs/heads/main` = `8d09b973689ce8544c552ac17068baf3ca7189d4`；push 输出 `efcb1e8..8d09b97 main -> main`；本地 `git status -sb` 无 ahead/behind。
- HEAD `8d09b97`；stamp：`version 0.1.30-enhanced.28`、`builtAt 2026-12-18T15:22:53.233Z`、`source 1ffc27...`、`output d68e0d...`；`lib/source-commit.txt` = `8d09b97...`。
- 候选同步 298 文件，`--check` 报 `matches 0.1.30-enhanced.28 (byte-identical)`；`agent_teams_doctor` 报 `versionMatch: true`、`buildCommit: 8d09b97`、state dir readable、0 teams。
- 全量 `pnpm verify` 在 `1551aa3` 上 exit 0、`all checks passed`；最终 `8d09b97` 只改发布说明、源码摘要未变，补跑 `verify:git-artifact`、`verify:readme`、`verify:release`、`test:build-identity`、`verify:doctor` 全过；没有在 `8d09b97` 上重跑全量。
- 取证包 `session-0ab2bfbb-c679-486d-bd68-de200dd5cf4f` 的「最后请求」是「那就推送吧…」，与最后一句一致；它的「未完成」段多是合并前/Case A 的旧状态，已被后续提交覆盖，别照抄。

## 你的偏好

- 中文、大白话、先结论；不要长报告、术语堆砌。
- 简单问题直接答；说「不用深入」就停，不要扩大调查。
- 改动前先分析；不确定就问，一题一问；能自己判断就别反复确认。
- 不要自动开团；要组队先说清能力、人数和理由，文件所有权切干净。
- 长任务写 `PROGRESS.md`/`HANDOFF.md`；整份覆盖，不建时间戳副本。
- 已授权的事不重复确认；但 push/发布这类远端动作，要用户明确说「推」再做。
- 升版本要同步所有活引用；旧版本只留在历史文档、旧发布说明和测试里。
- 交付分清「验证过」和「未验证」，不要把没跑的说成通过。

## 下一步

- 先确认用户是否已重启；没重启就请用户重启。然后跑 `agent_teams_doctor`，确认 `version 0.1.30-enhanced.28`、`buildCommit 8d09b97`；再跑 `agent_teams_status` 看 `Build:` 行，两处一致才算加载成功。
- 跑 `git status -sb` 和 `git ls-remote origin refs/heads/main`：两边都应是 `8d09b97`，工作区只允许两个构建标识文件 dirty；若用户问 CI，去 GitHub Actions 看（未验证），不要用本地全量 verify 代替。
- 不要提交 `lib/git-artifact-stamp.json` / `lib/source-commit.txt`；它们记录的是 `8d09b97` 的构建。要清工作树先问用户，且提交后必须再 build 一次。
- 若用户要接质量门禁线：先读 `docs/followup-2026-12-17-upstream-contract-fixes.md` 和 `release-notes/v0.1.30-enhanced.26.md` 的「已知边界」，复算 14 条交付阻断；先别改代码、别开团。
- 不要重跑 fetch/merge、不要重新升版；这些已落地。新需求再开新线。

## 起手命令

读 HANDOFF.md，先跟你核对现状和计划，我确认后再开工