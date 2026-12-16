# 任务目标

在 `D:\dsh开发\agent-teams-plugin`（`@michengai/dsh-agent-teams-enhanced` 插件）完成三件事：修复批准后派发静默失败的三个缺陷、让 `agent_teams_status` 首部报出运行态构建标识（运行态指纹）、并把这份构建同步到实际加载该插件的 candidate 副本。

# 已完成

- **派发三修（commit `c8b31dc`）**：`src/scheduler.ts` 的派发失败不再静默回滚（写入 `member.lastDispatchFailure` 并在状态里显示）；`src/tool-create-task.ts` / `src/tool-amend-task.ts` 拒绝纯目录型 `inScope`；`src/scope-preview.ts` 支持按目录展开。
- **运行态指纹（commit `33eaca7`）**：`src/build-identity.ts` 运行期从 `.js` 同目录读回构建标识（`fileURLToPath(new URL('./git-artifact-stamp.json', import.meta.url))`，降级路径一律 `unknown` 不抛）；`scripts/git-artifacts.mjs` 构建期写入 `lib/git-artifact-stamp.json`（`version/builtAt/source/output/schema`），并在 `verifyGitArtifacts()` 内显式比较 stamp.version 与 package.json.version、`builtAt` 不参与摘要；`lib/tools-profile.ts` 在标题行之下渲染 `Build: 0.1.30-enhanced.27 (built ...)`，`src/tool-status.ts` 的 JSON 增加 `build` 四字段。
- **徽章守卫**：`scripts/readme-version.mjs` 新增 `findShieldVersionBadges()`（解 `--` 编码、剥颜色后缀）并纳入检查；`README.md:11` / `README_ZH.md:11` 徽章对齐 `0.1.30--enhanced.27`；`scripts/readme-version.test.mjs` 11/11 通过。
- **编码事故已修复**：一次以非 UTF-8 写入把两份 README 写坏（`README.md` 13 个 U+FFFD、`README_ZH.md` 186 个 U+FFFD、行数 234→172）。已 `git checkout HEAD --` 恢复并用 `fs.readFileSync/writeFileSync('utf8')` 只替换徽章串；复核：两文件合法 UTF-8、U+FFFD=0、LF 换行、`git diff --numstat` 各 1/1 行。
- **验证证据**：`pnpm build` exit 0；`pnpm verify` exit 0（`Git artifacts match source and build settings.`、`README version references match 0.1.30-enhanced.27`、`build-identity` 4/4、`sync-candidate` 4/4）。
- **运行态实测（编译产物）**：`node -e "import('./lib/build-identity.js').then(m => console.log(m.readBuildIdentity()))"` 打出 `version 0.1.30-enhanced.27 / builtAt 2026-12-16T13:48:51.023Z / source / output`，不是 `unknown`；用编译版 `renderStatus` 喂真实 build 对象，第 2 行即 `Build: ... (built ...)`。

# 当前正在做

- 收尾已完成：`53f187a`（README 编码修复 + 徽章 + scripts + PROGRESS）已提交并推送到 `origin/main`；`pnpm sync:candidate` 已把 `.27`（builtAt 14:07:17.907Z）复制进 candidate 副本；review2 终审 r5 对 `53f187a` 判 pass（README 严格 UTF-8、U+FFFD=0、297/234 行，version 守卫与 builtAt 排除均成立，工作树 porcelain 前后为空）。

# 下一步

1. `pnpm sync:candidate`（把 `0.1.30-enhanced.27` 复制进 `D:\dsh-data\_agent-teams-candidate\pkg\package`），然后整机重启 DSH 才会加载新字节 —— 预计 1 分钟。
2. 提交并推送 `0.1.30-enhanced.27` 的剩余改动到 `origin/main`。
3. 让 review2 在静默树上对最终字节终审一次（t9 已判 needs_revision，原因是 README 编码，不是功能）；只有 pass 才能对外称"验证通过"。

# 关键决策与理由

- **指纹的 builtAt 必须排除在 `verify` 摘要之外**：否则每次 `pnpm build` 都会让 `pnpm verify` 变红，形成"构建即失败"的死锁。故 stamp 里的 `version` 参与校验、`builtAt` 只用于显示。
- **版本不一致守卫放进 `verifyGitArtifacts()` 本体而非测试 helper**：helper 只能证明测试自己断言过，不能证明真实 verify 路径会红；放进本体后 `pnpm verify` 单跑也会因版本错位失败。
- **不手改真实 `lib/git-artifact-stamp.json` 演示失败**：会污染工作树并让后续 verify 脏跑；演示一律用 `%TEMP%` 副本。
- **并发写与本树验证不可混跑**：`scripts/git-artifacts.mjs` 自己是 source 摘要输入，同树并发 build/verify 必然脏跑（t2 首次失败即此），故验证轮要求"静默树"。

# 卡点与待确认

- candidate 副本已更新但**运行中的 host 仍是旧字节**，`status` 首行/第二行要在重启 DSH 后才能看到；这一点未验证。
- 团队账本里 t2 的两条 finding（F1 外部写 stamp、F2 mtime 口径）由 review2 判定为非实现缺陷，但账本状态需以最终 `agent_teams_status` 为准，不在本文件宣告"交付通过"。

# 涉及文件

- `src/build-identity.ts`
- `src/tool-status.ts`
- `src/tools-profile.ts`
- `src/scheduler.ts`
- `src/tool-create-task.ts`
- `src/tool-amend-task.ts`
- `src/scope-preview.ts`
- `scripts/git-artifacts.mjs`
- `scripts/build-identity.test.mjs`
- `scripts/readme-version.mjs`
- `scripts/readme-version.test.mjs`
- `scripts/sync-candidate.mjs`
- `README.md`
- `README_ZH.md`
- `lib/git-artifact-stamp.json`
- `lib/*.js`（构建产物）
- `release-notes/v0.1.30-enhanced.27.md`
- `docs/task-runtime-fingerprint.md`