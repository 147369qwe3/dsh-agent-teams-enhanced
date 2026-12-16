# 任务目标

在 `D:\dsh开发\agent-teams-plugin`（`@michengai/dsh-agent-teams-enhanced` 插件）把 `.27` 之后的三条尾巴收掉：README 的 UTF-8 硬校验、运行态指纹账本 4 条 finding 的处置记录、派发失败在状态文本里的回归覆盖；然后 build + verify + `sync:candidate`，让 candidate 副本与源码同源，等使用者重启 DSH 验证运行态。

# 已完成

- **派发三修（commit `c8b31dc`）**：`src/scheduler.ts` 的派发失败不再静默回滚（写入 `member.lastDispatchFailure` 并在状态里显示）；`src/tool-create-task.ts` / `src/tool-amend-task.ts` 拒绝纯目录型 `inScope`；`src/scope-preview.ts` 支持按目录展开。
- **运行态指纹（commit `33eaca7`）**：`src/build-identity.ts` 运行期从 `.js` 同目录读回构建标识；`scripts/git-artifacts.mjs` 构建期写入 `lib/git-artifact-stamp.json` 并显式比较 `stamp.version` 与 `package.json.version`；`src/tools-profile.ts` 在标题行之下渲染 `Build: ...`；`src/tool-status.ts` 的 JSON 增加 `build` 四字段。
- **徽章守卫（commit `53f187a`）**：`findShieldVersionBadges()` 纳入 `checkReadmeVersions()`；两份 README 徽章对齐 `0.1.30--enhanced.27`。
- **编码事故已修复（commit `53f187a`）**：`git checkout HEAD --` 恢复后用 `fs` 以 utf8 只替换徽章串；复核两文件合法 UTF-8、U+FFFD=0、行数 297/234。
- **UTF-8 硬校验（本轮）**：`scripts/readme-version.mjs` 新增 `decodeUtf8Strict()`——`new TextDecoder('utf-8',{fatal:true})` 解码，非法字节抛错，再断言无 U+FFFD（已经丢掉字符的文件仍是合法 UTF-8，fatal 模式抓不到）；CLI 读取两份 README 改走它，失败打印 `README encoding check failed: ...` 并 exit 1。`scripts/readme-version.test.mjs` 加一条用例（合法中文、非法字节 `8b 8a`、字面 U+FFFD 三种），`readme-version` 12/12。
- **守卫红灯已实测（本轮，`%TEMP%` 副本）**：把 `rv-guard` 副本的 `README.md` 追加 `EF BF BD` 后跑真实 CLI，输出 `README encoding check failed: README.md contains 1 U+FFFD replacement character(s) ...`、exit 1；副本已删除，真实工作树未碰。真实树 CLI exit 0、打印 `README version references match 0.1.30-enhanced.27`。
- **known-debt 处置（本轮）**：`docs/known-debt-2026-12-16.md` 追加「附记：`runtime-fingerprint` 账本 4 条 finding 的处置」，依据 `.agent-teams/archive/runtime-fingerprint/finding-dispositions.jsonl`（8 行）：F1（外部写 stamp）、F2（mtime 口径）、`readme-utf8-corruption`（`53f187a` 修复 + t10 复核，账本内无 `resolves` 边）、`build-version-guard-not-enforced`（误报，t8 已 resolved）。
- **派发失败渲染覆盖（本轮）**：文本渲染**先前已存在**于 `src/tools-profile.ts:298-304`（commit `b461262`，契约 `dispatch refused: <reason>`，与 `start failed` 分开），本轮只补回归用例：`scripts/member-delivery-recovery.test.mjs` 加一条断言「有拒绝的行打印 `dispatch refused`、无拒绝的行不出现该串」，10/10 通过。**未改 `src/`。**
- **构建与验证（本轮）**：`clean-build` + `tsc -p tsconfig.json` + `tsc -p tsconfig.client.json` 均 exit 0；`tsdown` exit 0（`lib/client.js` 273.47 kB）；`git-artifacts.mjs --write` 后 `node scripts/git-artifacts.mjs` 打印 `Git artifacts match source and build settings.`；**`pnpm verify` exit 0**（整链，末三项 `verify:git-artifact` / `sync-candidate` 4/4 / `build-identity` 4/4 全绿）；`pnpm sync:candidate` exit 0（`0.1.30-enhanced.27 -> 0.1.30-enhanced.27`，294 files，旧版备份到 `package.bak-0.1.30-enhanced.27-20261216-232359`）；`pnpm verify:sync-candidate` 4/4。

# 当前正在做

- 三条尾巴已全部落地并在静默树上跑完整链，工作树改动未提交（见「涉及文件」）。**运行中的 host 仍是重启前的字节**，`agent_teams_status` 第二行要等使用者重启 DSH 才反映这一轮构建。

# 下一步

1. 提交并推送本轮 5 个文件（`scripts/readme-version.mjs`、`scripts/readme-version.test.mjs`、`scripts/member-delivery-recovery.test.mjs`、`docs/known-debt-2026-12-16.md`、`lib/git-artifact-stamp.json`）——若不提交，下一次 build 会让 stamp 与 HEAD 漂移。预计 2 分钟，push 失败按交接里的经验循环重试一次。
2. 请使用者重启 DSH，确认 `agent_teams_status` 第二行是 `Build: 0.1.30-enhanced.27 (built <新时间戳>)`。预计 1 分钟。
3. ~~待使用者拍板是否重开 review 轮~~ 已定：不重开（使用者选方案 A）。理由已写进 known-debt：`resolves` 只认同团（`src/qg-findings.ts:127/163-172`），旧团已归档，补边不可能。剩一条：`readme-utf8-corruption` 无边一事按已知债务登记。

# 关键决策与理由

- **`builtAt` 不进 verify 摘要、`version` 进**：否则每次 `pnpm build` 都让 `pnpm verify` 变红，形成「构建即失败」死锁。
- **版本守卫放进 `verifyGitArtifacts()` 本体而非测试 helper**：helper 只能证明测试自己断言过，证明不了真实 verify 路径会红。
- **UTF-8 守卫放 CLI 读取处**：`checkReadmeVersions()` 只收字符串，看不到字节；校验必须在 `readFileSync` 与检查之间，且 `verify:readme` 第一步就跑这个 CLI，所以它是真实路径。
- **fatal 解码 + U+FFFD 断言两条都要**：只做 fatal 抓不到「已经被替换成 EF BF BD」的文件（那正是 12-16 事故的形态），只做 U+FFFD 抓不到非法字节。
- **不碰真实 `lib/git-artifact-stamp.json` 演示失败**：红灯演示一律在 `%TEMP%` 副本做。
- **`dispatch_failure` 的文本渲染不重写**：`src/tools-profile.ts` 早已实现，重写等于制造重复实现；本轮只补用例。
- **known-debt 追加而非新建文件**：同一天、同一类「无法闭合的账本债务」，两份记录分文件会让读者以为有两套口径；用「附记」+ 顶部一行指引说明覆盖范围，不动原 14 条的结构。
- **并发写与本树验证不可混跑**：`scripts/git-artifacts.mjs` 自己是 source 摘要输入，同树并发 build/verify 必然脏跑。

# 卡点与待确认

- **运行态未验证**：candidate 副本已更新到本轮字节，但 host 未重启，`status` 第二行仍是上一次构建的时间戳。
- **账本 4 条 finding 是否重开评审**：已定不重开（2026-12-16 23:43，使用者选方案 A）；机制原因与证据边界已写进 `docs/known-debt-2026-12-16.md`。
- **守卫红灯的实测是主控自证**：未经独立第三方复核；真实树 CLI exit 0，这一点已实测。
- **本轮改动未提交**：不影响 verify 结果，但会让下一次 `pnpm build` 的 stamp 与 HEAD 不一致。

# 涉及文件

- `scripts/readme-version.mjs`
- `scripts/readme-version.test.mjs`
- `scripts/member-delivery-recovery.test.mjs`
- `docs/known-debt-2026-12-16.md`
- `lib/git-artifact-stamp.json`
- `HANDOFF.md`
- `src/tools-profile.ts`（只读核对，未改）
- `src/tool-status.ts`（只读核对，未改）
- `.agent-teams/archive/runtime-fingerprint/finding-dispositions.jsonl`（处置证据来源）
- `src/build-identity.ts`
- `src/scheduler.ts`
- `scripts/git-artifacts.mjs`
- `scripts/build-identity.test.mjs`
- `scripts/sync-candidate.mjs`
- `README.md`
- `README_ZH.md`
- `lib/*.js`（构建产物）
- `release-notes/v0.1.30-enhanced.27.md`
- `docs/task-runtime-fingerprint.md`
