# 交接：agent-teams 插件（`D:\dsh开发\agent-teams-plugin`）

## 目标

让这个插件「可信」：`agent_teams_status` 能报出跑着的到底是哪一版，派发失败不再静默。`.27` 已上线；上一场列的三条尾巴（UTF-8 守卫 / known-debt 处置 / 派发失败渲染覆盖）已全部落地，整链验证通过，candidate 副本已同步，**尚未提交**，运行态待宿主重启确认。

## 现在到哪了

- 已交付并推送：`33eaca7` 运行态指纹、`53f187a` README 编码修复与徽章守卫、`9fda28a` PROGRESS；`origin/main = 9fda28a`，tag `v0.1.30-enhanced.27` 已推。
- **本轮（2026-12-16 23:25）三条尾巴全部落地**，工作树有 5 个文件未提交（见「下一步」1）。
  - `scripts/readme-version.mjs` 加 `decodeUtf8Strict()`（`TextDecoder('utf-8',{fatal:true})` + U+FFFD 断言），CLI 读取两份 README 走它，失败 exit 1 并打印 `README encoding check failed: ...`；`scripts/readme-version.test.mjs` 加一条用例，12/12。
  - `docs/known-debt-2026-12-16.md` 追加「附记：`runtime-fingerprint` 账本 4 条 finding 的处置」，依据 `finding-dispositions.jsonl` 8 行；F1/F2 非实现缺陷、`readme-utf8-corruption` 由 `53f187a`+t10 闭合（账本无 `resolves` 边，已写明）、`build-version-guard-not-enforced` 是误报。
  - 派发失败渲染**早已存在**（`src/tools-profile.ts:298-304`，`b461262`，`dispatch refused: <reason>` 与 `start failed` 分开），本轮只补回归用例，`scripts/member-delivery-recovery.test.mjs` 10/10。
- 构建链跑通：`tsc` 两次 exit 0、`tsdown` exit 0、stamp 重写后 `Git artifacts match source and build settings.`、**`pnpm verify` exit 0**、`sync:candidate` 294 files（旧版备份 `package.bak-...-20261216-232359`）、`verify:sync-candidate` 4/4。
- 宿主**尚未重启**：`agent_teams_status` 第二行仍是 `Build: 0.1.30-enhanced.27 (built 2026-12-16T14:07:17.907Z)`（重启前字节）。
- 团队 `runtime-fingerprint` 已归档，账本 `escalated`；4 条 finding 的处置已写进 known-debt。**使用者已拍板不重开评审轮**（2026-12-16 23:43），机制原因见 known-debt「为什么不开新一轮评审」：`resolves` 只认同团（`src/qg-findings.ts:127/163-172`），旧团已归档，补边不可能。

## 试过什么

- 同树并发跑 build 与 verify → stamp 被写乱、verify 红 → 改成静默树单跑，别并发。
- 版本守卫写在测试 helper 里 → 评审判无效（证不了真实 verify 路径）→ 挪进 `verifyGitArtifacts()` 本体才过。
- 用 PowerShell 直接写 README → 写坏 UTF-8（`README_ZH.md` 186 个 U+FFFD）→ 只能 `git checkout HEAD --` 后用 node fs 以 utf8 只替换徽章串。
- `agent_teams_update_task` 改已完成任务的 output → 拒（immutable）；`reassign_task` 已 failed 任务 → 拒，只能另开轮。
- review 任务依赖 failed 任务 → 拒；review 缺 `objective` → 拒。
- `agent_teams_status` 在无团队时直接报错 → 建一个空探针团队就能看到首部。
- push 偶发 `Connection was reset` → 循环重试第 1 次就成功。
- push 也会 `Connection timed out after … milliseconds`（exit 128，单次能挂两分多钟）→ 同一条重试循环第 2 次通过。所以推之前别用单次 `git push`，直接写 `for ($i=1; $i-le 4; $i++)` 的循环、失败 `Start-Sleep 5`，并打印 `$LASTEXITCODE`；只看退出码不看输出会白等一轮（输出走 stderr，`*>&1` 才抓得到）。
- 指望 `pnpm verify` 抓出 README 编码坏 → 抓不到（`readFileSync(...,'utf8')` 不抛，只换 U+FFFD）→ 已由 `decodeUtf8Strict()` 补上。
- **别信交接里「`src/tool-status.ts` 渲染没做」**：渲染早在 `src/tools-profile.ts:298-304` 实现，缺的只是断言；照字面重写会造重复实现。核对顺序应是先 `grep dispatch_failure scripts/`，再 `git log -S` 定位实现。
- 只做 `TextDecoder(...,{fatal:true})` 不够：已被替换成 `EF BF BD` 的文件仍是**合法 UTF-8**，fatal 模式不抛 → 必须再断言 U+FFFD 计数为 0。两种坏法各需一道。

## 关键决策

- `builtAt` 不进 verify 摘要、`version` 进 —— 否则每次 build 都让 verify 变红，形成死锁。
- 演示「版本不一致必须变红」只在 `%TEMP%` 副本里做，绝不碰真实 `lib/git-artifact-stamp.json`。
- README 修复走最小 diff（各 1/1 行），不整篇重排，避免再引入编码风险。
- 账本 4 条 finding 不再开新一轮评审，改为写进 known-debt 记处置理由 —— 已由使用者拍板确认（机制上补边不可能，非仅成本考虑）。
- UTF-8 守卫放在 CLI 的读取处（`checkReadmeVersions()` 只收字符串，看不到字节；而 `verify:readme` 第一步就跑这个 CLI，所以它才是真实路径）。
- 派发失败的文本渲染不重写，只补用例：重写等于在 `src/` 里制造第二份实现。
- known-debt 用「附记」追加而非新建文件：同一天、同类「无法闭合的账本债务」，两份文件会让人以为有两套口径。

## 证据与数字

- `pnpm verify` exit 0：`Git artifacts match source and build settings.`、`README version references match 0.1.30-enhanced.27`；readme-version 11/11、build-identity 4/4、sync-candidate 4/4。
- 重启后实测 status 第 2 行 `Build: 0.1.30-enhanced.27 (built 2026-12-16T14:07:17.907Z)`（evt 15060 / 15072）。
- `README.md` 23244B / 297 行、`README_ZH.md` 19327B / 234 行，严格 UTF-8、U+FFFD=0（t10 终审）。
- t10 终审 pass，绑定 HEAD `53f187a`；candidate 副本 `.27`、294 files。
- 未验证：浏览器 UI 徽章、重启后的其他运行行为。
- 本轮新增：`readme-version` 12/12；守卫红灯实测（`%TEMP%` 副本追加 `EF BF BD` → exit 1，输出点名文件名与计数，副本已删）；`member-delivery-recovery` 10/10；`pnpm verify` 全链 exit 0；`sync:candidate` 294 files。

## 你的偏好

- 独立审查只读取证、不改文件；中文、结论前置、逐条带文件行号。
- 审批策略是「从不询问」，别反复要批准；但开团仍停在 staged 等 Web 批准。
- 大段纯文字交给免费模型（`tools/fish.mjs`），别在主对话硬读。
- 中文默认按 humanizer-zh；改文件只在被要求时写回。
- 别写"已完成/已优化"这种没有下文的词，要说清楚在哪、怎么看、什么算没做对。
- 出事故要立刻说清是谁改的、怎么修的（这次 README 编码事故是主控改坏的）。

## 下一步

1. ~~提交并推送本轮改动~~ 已做（四笔：`ba31cc9` / `1d1e58d` / `96b87ef` / `bcb8fa5`，`push` 一次成功）。
2. ~~重启后核对 `Build:` 行~~ 已做：实测 `Build: 0.1.30-enhanced.27 (built 2026-12-16T15:18:29.456Z)`，与本轮构建时间一致，说明 candidate 副本被加载。
3. ~~待使用者拍板是否重开 review 轮~~ 已定：不重开（2026-12-16 23:43）。known-debt 附记 + PROGRESS.md 即处置记录；`readme-utf8-corruption` 无边一事已按已知债务登记，不再追溯。

## 起手命令

读 HANDOFF.md，先跟你核对现状和计划，我确认后再开工

## 封版（2026-12-16 23:47）

这一程到此结束：`origin/main = b200ad5`，工作树干净（`## main...origin/main`），宿主加载的是 `built 2026-12-16T15:18:29.456Z` 的字节，candidate 副本与仓库逐字节一致。

这一程留下的四笔，按落地顺序，每笔都能对上 commit：

- `c8b31dc` 派发三修 —— 投递失败不再静默回滚（写进 `member.lastDispatchFailure` 并在状态里显示），纯目录型 `inScope` 被拒，`scope-preview` 支持按目录展开。
- `33eaca7` 运行态指纹 —— `agent_teams_status` 第二行报 `Build: <version> (built <时间>)`，JSON 也带这四个字段；`builtAt` 故意不进摘要，否则每次 build 都会让 verify 变红。
- `53f187a` + `ba31cc9` README —— 先把被写坏的两份文件从 HEAD 恢复，再只替换版本串与徽章；随后把 UTF-8 变成硬校验，坏字节或替换字符直接 exit 1。
- `1d1e58d` / `96b87ef` / `bcb8fa5` / `b200ad5` —— 派发失败渲染的回归用例、账本 4 条 finding 的书面处置、构建戳与交接进度重写，以及「为什么补不上 `resolves` 边」的机制说明。

**故意留着的两件事，不是遗漏**：`readme-utf8-corruption` 缺 `resolves` 边（跨团不认，`src/qg-findings.ts:127/163-172`）；独立第三方对当前字节的只读复核没有做，known-debt 里已标注守护红灯实测属主控自证。

**下次开工从「现在到哪了」读起**。若这份文件被改写而你觉得描述和现实对不上，先跑 `git log -1` 和 `git status --short`，以仓库为准，不以本文为准。

## 关账：gate-hardening（2026-12-17）

这一团（bug A 承接通道 / 运行期 doctor / 弱断言硬化 / 原则对照）在代码层收敛，记录层按选项 B 收口。

**独立终审（只读，另一模型，未改文件）**：对当前字节 `22cf267` 逐条复核六条历史 finding，全部 PASS → CLOSED。

- `R1` `src/doctor.ts:267-273` 只在 `readdirSync` 成功后才判 readable；fixture `scripts/doctor-runtime.test.mjs:270-280`。
- `R2` 收集层 `:302-308` + 真实工具层 `:388-406` 都锁定 gitCommit / stamp 四值 / versionMatch / memberRoutes / routeDrift。
- `R3` 全仓无 `stampSha256`，`outputDigest` 见 `src/doctor.ts:56,90`、`docs/doctor.md:11`、工具描述 `src/doctor.ts:309`。
- `T10-R2-1` `isLegalRef` `:109-125` + `resolveLooseRef` `:144-163` 双 containment + `readGitCommit` `:166-190`；测试 `:176-193`（越界不读）、`:197-227`（19 种非法 ref）。
- `R3-1` `:401-404` 接受 `'unknown'` 或 40 位小写 hex，其他值拒。
- `T16-R2-TOOL-STAMP` `:393-399` 对 `lib/git-artifact-stamp.json` 四字段 deepEqual，`:400` `outputDigest === stamp.output`。

**干净窗口复验**（无并发 build）：`pnpm build` exit 0、`pnpm verify` exit 0、`node --test scripts/doctor-runtime.test.mjs` 15 tests / 14 pass / 0 fail / 1 skip、`node scripts/lifecycle-verify.mjs` exit 0。

**仍然弱的断言**（复核者点名，不算关闭）：ENOTDIR fixture 无法区分 `readdirSync` 与 `isDirectory()`（旧实现同样回 false）；`R3-1` 的 `unknown` 分支没有「无 .git」前提，退化实现仍绿；symlink containment 用例在本机两个 Windows 账号都被 skip；`stamp.source` 只校验 64-hex；快照函数只记文件、新建空目录抓不到。

**未验证**：doctor 工具在真实 DSH 会话里加载后的行为、浏览器 UI 徽章。

**同轮新增**：轮数上限从硬墙改软上限（`22cf267`），`reviewPolicy.autoExtendRounds` 默认 3，达到 `codeMaxRounds` 后继续开轮而不是直接 `escalated` 停摆。
## 重启即带走：candidate 按字节同步（2026-12-17）

**问题**：profile 用 `link:D:/dsh-data/_agent-teams-candidate/pkg/package`，但 `scripts/sync-candidate.mjs --check` 只比对**版本号 + 文件存在**，同版本不同字节时报 `matches`。结果：`lib/doctor.js`、`sourceGateTaskId`、`autoExtendRounds` 都已在仓库里，candidate 与宿主加载的仍是 12-16 的旧字节，重启也不会带上。

**改法**：
- `--check` 改为 `copySetFiles()` 逐文件 sha256 比对，报 `byte drift: <path>`；`matches ... (byte-identical)` 才算通过。
- 复制后也做同一比对，缺文件或不一致直接抛错。
- 新增 `scripts/sync-candidate-drift.test.mjs` 3 例（同版本改字节、完全一致、文件消失）。
- 新增 `pnpm ship` = `pnpm build && pnpm verify && node scripts/sync-candidate.mjs`；`verify:sync-candidate` 扩到两个测试文件。

**用法**：改完代码 → `pnpm ship` → 重启 DSH。重启前 candidate 与仓库必须 byte-identical，否则 verify 直接红。

**已验证**：`node scripts/sync-candidate.mjs` 后 `--check` 输出 byte-identical（296 files）；candidate 里 `lib/index.js` 54004 字节、stamp `2026-12-17T09:42:44.881Z`，与仓库一致；`pnpm verify` 全绿。

**未验证**：宿主真正加载后的 doctor 注册与 UI 徽章 —— 只能在重启后验（candidate 没有 node_modules，peer 依赖由宿主提供，脱离宿主无法单独 import）。