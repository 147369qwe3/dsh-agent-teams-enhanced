# T0-runtime 运行态身份核验（只读取证）

- 取证时间：2026-12-19T12:10:53+08:00
- 取证者：runtime-verifier（只读；未改 `src/`，未跑构建，未发布/推送）
- 工作目录：`D:\dsh开发\agent-teams-plugin`
- 结论口径：本报告只陈述可复现命令输出与文件行号；进程内无法直接观测的项标 **未验证**。

## 0. 结论摘要

1. **磁盘/候选/远端/版本四处一致**：HEAD = `8d09b97` = `lib/source-commit.txt` = `origin/main`；`package.json` 版本与 stamp 版本同为 `0.1.30-enhanced.28`；候选包与仓库工作树对应文件 **byte-identical**（`sync-candidate --check` exit 0）。
2. **运行宿主已加载 .28 构建（高置信）**：宿主主进程 PID 4352（`DeepSeek Harness.exe`，profile `C:\Users\WMQ\.dsh\profiles\desktop`）启动于 **2026-12-19 11:42:12**（本地），晚于候选 .28 构建完成时间 **2026-12-18 23:22:53**（本地）；运行中的 `agent_teams_status` 报 `Build: 0.1.30-enhanced.28 (built 2026-12-18T15:22:53.233Z)`。旧 `.27` 字节被“启动前已重建、启动后加载”的时间序排除。**真正进程内加载的字节/V8 状态无法直接观测 → 未验证**（见 §2、§6）。
3. **一个真问题（交 G0 / T0-audit）**：**提交里记录的构建身份是过期的**。在 HEAD `8d09b97` 上，已提交的 `lib/source-commit.txt` = `aea78af`（父提交），已提交 stamp 的 `output`= `3ecb8dc…`、`builtAt`= `2026-12-18T15:06:25.637Z`；目前“正确身份”（`8d09b97` / `d68e0d…` / `15:22:53`）**只存在于未提交的工作树**和候选目录。即：干净检出 `8d09b97` 后不做重建，`buildCommit` 会显示 `aea78af` ≠ HEAD。这正是“身份靠 dirty 文件维持”的可复现风险。
4. **工作树比 HANDOFF 自述多一个 dirty 文件**：`git status --short` 有 **3** 个修改：`HANDOFF.md`、`lib/git-artifact-stamp.json`、`lib/source-commit.txt`；HANDOFF.md 第 10 行称“只剩两个构建标识文件 dirty，其它干净”，与实测不符。
5. **`agent_teams_doctor` 工具在本成员会话未暴露**：候选包 `lib/tool-names.js:3` 列出了 `agent_teams_doctor`，说明插件本身有该工具；但本会话可用工具只有 `agent_teams_status/claim_task/send_message/update_task`，无法直接调用 doctor。§1 的 doctor 字段为**按 doctor 相同读盘逻辑、沿 profile junction 复算**所得，非进程内工具输出。

## 1. `agent_teams_doctor` 字段（复算，非进程内直调）

`agent_teams_doctor` 由 `lib/doctor.js` 的 `collectRuntimeDoctor()` 生成（字段定义见 `lib/doctor.js:58-72`；`readBuildCommit` 见 `lib/doctor.js:40-47`；`packageVersion` 见 `lib/doctor.js:228-233`）。本会话无该工具，故用同一读盘语义、对**实际被 profile 链接的模块**复算：

- profile 依赖：`C:\Users\WMQ\.dsh\profiles\desktop\package.json` 中
  `"@local/dsh-agent-teams-enhanced": "link:D:/dsh-data/_agent-teams-candidate/pkg/package"`
- profile 内 `node_modules/@local/dsh-agent-teams-enhanced` 为 **Junction**，Target = `D:\dsh-data\_agent-teams-candidate\pkg\package`
- 复算命令（只读 `node -e`，解析 junction 的 realpath 后读同款文件）：

复算结果：

| doctor 字段 | 复算值 | 依据 |
| --- | --- | --- |
| modulePath（junction 路径） | `C:/Users/WMQ/.dsh/profiles/desktop/node_modules/@local/dsh-agent-teams-enhanced/lib/doctor.js` | junction 路径 |
| moduleRealPath | `D:\dsh-data\_agent-teams-candidate\pkg\package\lib\doctor.js` | `fs.realpathSync` 解析 junction |
| packageVersion | `0.1.30-enhanced.28` | 候选 `package.json` |
| buildCommit | `8d09b973689ce8544c552ac17068baf3ca7189d4` | 候选 `lib/source-commit.txt`（`lib/doctor.js:40-47`） |
| versionMatch | `true`（`package.json` 版本 === stamp.version，精确串比较，`lib/doctor.js:67`） | 候选两文件 |
| outputDigest | `d68e0da26a29095b680db4b7fe7562ec6fd06c20b71a00f68e8f038f6c05e52d` | 候选 `git-artifact-stamp.json` 的 `output` |
| stamp.version / builtAt | `0.1.30-enhanced.28` / `2026-12-18T15:22:53.233Z` | 候选 `git-artifact-stamp.json` |
| stamp.source | `1ffc27bbaac38565738246decc206c17327ef62c2aed6817bc4781c394f5ec70` | 候选 `git-artifact-stamp.json` |
| stateDirectory | 由 doctor 运行时按 `workspace` 解析 `.agent-teams*`；本报告未复算 | — |

**未验证**：本进程内 `agent_teams_doctor` 工具的真实返回值（尤其 `modulePath` 上报的是 junction 路径还是 realpath、`stateDirectory.readable`、`teamsRead`）。本会话未暴露该工具，无法直调。字段值取自“被链接模块”的磁盘实况，与 doctor 读盘逻辑等价，但不是进程内观测。

## 2. 团队上下文 `agent_teams_status` 的 Build 行

从**当前运行进程内**调用 `agent_teams_status`（工具输出原文）：

```
Build: 0.1.30-enhanced.28 (built 2026-12-18T15:22:53.233Z)
```

- **loaded version** = `0.1.30-enhanced.28`；**loaded builtAt** = `2026-12-18T15:22:53.233Z`（与候选 stamp 完全一致）。
- 该行由 `src/tool-status.ts:337` `build: { ...readBuildIdentity() }` 提供，渲染见 `src/tools-profile.ts:282` `` `Build: ${buildVersion} (built ${buildBuiltAt})` ``；`readBuildIdentity()`（`lib/build-identity.js:35-56`）在**调用时**读模块旁的 `lib/git-artifact-stamp.json`。
- **status 只渲染 version/builtAt，不渲染 buildCommit**；buildCommit 需从 sidecar `lib/source-commit.txt` 取得（= `8d09b97`，见 §1）。
- 注意（HANDOFF.md:17 已提示）：Build 行是“调用时读 stamp 文件”，单靠它**不能**证明进程内 JS 字节是哪个构建（dirty 重建后读盘会显示新版本，而进程仍可能是旧字节）。本报告改用“进程启动时间 vs 候选构建时间”的时间序来消歧，见 §3、§6。

## 3. 运行宿主机与“实际加载哪一份”的判定

- 宿主主进程（CIM `Win32_Process`）：`ProcessId=4352`，`Name=DeepSeek Harness.exe`，`CreationDate=2026/12/19 11:42:12`，命令行含
  `... D:\dsh\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\index.js D:\dsh\resources\app.asar\dsh C:\Users\WMQ\.dsh\profiles\desktop ...`
  → 确认使用 profile `C:\Users\WMQ\.dsh\profiles\desktop`（即 `~/.dsh` junction，对应 `D:\dsh-data\.dsh\profiles\desktop`）。
- 候选包 .28 构建物文件 mtime（本地）：`lib/doctor.js` `2026/12/18 23:22:47`、`lib/index.js` `2026/12/18 23:22:48`、`lib/git-artifact-stamp.json` `2026/12/18 23:22:53`、`lib/source-commit.txt` `2026/12/18 23:22:52`。
- **时间序**：宿主启动 `2026-12-19 11:42:12` **晚于** 候选 .28 构建 `2026-12-18 23:22:53`。启动时 profile 依赖已解析到该 .28 候选 → 启动加载的 JS 应为 .28 构建（非旧 `.27`）。
- 旁证：`.ignored` 下另有一份 `@local/dsh-agent-teams-enhanced` 版本 `0.1.30-enhanced.24`（更旧，pnpm 隔离区），**非**活动链接路径；活动链接为 §1 的 junction → 候选 .28。判定不依赖 `.ignored`。
- **未验证**：V8 进程内实际执行的字节与 `.28` 源逐字节一致（需进程内 doctor/调试器）。以上为时间序 + junction 解析的高置信推断。

## 4. 候选包 `package.json` 与 `--check`

- 任务给的 `node lib/cli.js --check`：**不适用** —— 仓库 `lib/cli.js` 与候选 `lib/cli.js` 均不存在（`repo lib/cli.js MISSING` / `cand lib/cli.js MISSING`）。
- 实际等价检查为 `node scripts/sync-candidate.mjs --check`（用法见 `scripts/sync-candidate.mjs:1-10`；`DEFAULT_TARGET = 'D:/dsh-data/_agent-teams-candidate/pkg/package'`）。执行原文：

```
sync-candidate: D:\dsh-data\_agent-teams-candidate\pkg\package matches 0.1.30-enhanced.28 (byte-identical)
[exit=0]
```

- 候选 `package.json`：`name=@local/dsh-agent-teams-enhanced`，`version=0.1.30-enhanced.28`。
- 候选 `lib/git-artifact-stamp.json`：`version=0.1.30-enhanced.28`、`source=1ffc27bb…`、`output=d68e0da2…`、`builtAt=2026-12-18T15:22:53.233Z`。
- 候选 `lib/source-commit.txt`：`8d09b973689ce8544c552ac17068baf3ca7189d4`。
- 交叉：仓库工作树 `lib/git-artifact-stamp.json`、`lib/source-commit.txt` 与候选对应文件 SHA256 **完全相同**（stamp `A95924F2…`，source-commit `3E6BA45E…`）→ 候选 = 仓库工作树这两份。

## 5. 五处证据一致性

| # | 证据 | 实测值 | 与 HEAD 一致？ |
| --- | --- | --- | --- |
| 1 | `git rev-parse HEAD` | `8d09b973689ce8544c552ac17068baf3ca7189d4`（branch `main`） | 基准 |
| 2 | `git status --short` | ` M HANDOFF.md`、` M lib/git-artifact-stamp.json`、` M lib/source-commit.txt`（3 个 dirty） | 见下注 |
| 3 | `package.json` version（`package.json:3`） | `0.1.30-enhanced.28` | 与 stamp.version 一致 |
| 4 | `lib/source-commit.txt:1`（**工作树**） | `8d09b973689ce8544c552ac17068baf3ca7189d4` | ✅ = HEAD |
| 5 | `lib/git-artifact-stamp.json`（**工作树**） | version `0.1.30-enhanced.28` / output `d68e0da2…` / builtAt `2026-12-18T15:22:53.233Z` / source `1ffc27bb…` | 版本一致；output/source 为构建期摘要（无法在不重建下复算 → 未验证其正确性，仅记录值） |

补充：`git ls-remote origin refs/heads/main` = `8d09b973689ce8544c552ac17068baf3ca7189d4`（exit 0），`git status -sb` = `## main...origin/main`（无 ahead/behind）→ 本地 HEAD 与远端一致。

**注（关键）**：第 4/5 行“一致”靠的是**未提交的工作树**。已提交版本（`git show HEAD:lib/source-commit.txt` = `aea78af…`；`git show HEAD:lib/git-artifact-stamp.json` 的 output=`3ecb8dc…`、builtAt=`2026-12-18T15:06:25.637Z`）与 HEAD 自身**不一致**。diff 证据：
- `lib/source-commit.txt`：`-aea78af8…` / `+8d09b973…`
- `lib/git-artifact-stamp.json`：`-output 3ecb8dc…, -builtAt 15:06:25.637Z` / `+output d68e0da2…, +builtAt 15:22:53.233Z`

即“当前正确的构建身份”是**提交后重建、未提交**的两份 dirty 文件；`8d09b97` 这个提交记录的是父提交 `aea78af` 的构建身份。此与 HANDOFF.md:19/28/55 描述的“先提交再重建、保留 dirty 是正常”一致，但也意味着：**干净克隆 `8d09b97` 后 `buildCommit` 会是 `aea78af`**，身份不可自证。

## 6. 未验证清单（明确）

1. **进程内 `agent_teams_doctor` 直调输出**：本会话未暴露该工具，§1 值为复算，非工具实返；`modulePath` 实际上报形式、`stateDirectory.readable/teamsRead` **未验证**。
2. **进程内实际执行的 JS 字节 = .28 源**：只能靠“启动晚于构建”的时间序高置信推断，**未逐字节验证**。
3. **`stamp.output` / `stamp.source` 摘要正确性**：需 `pnpm build` 重算，Phase 1 不跑构建，**未验证**（仅记录现值，并与候选一致）。
4. **`lib/source-commit.txt` 与 `stamp.source` 的对应关系**：`source` 是构建期源码摘要、`source-commit.txt` 是提交号，二者算法不同，本报告不推导其等价性。

## 7. 附：关键原始命令与输出

```
$ git rev-parse HEAD
8d09b973689ce8544c552ac17068baf3ca7189d4
$ git status --short
 M HANDOFF.md
 M lib/git-artifact-stamp.json
 M lib/source-commit.txt
$ git ls-remote origin refs/heads/main
8d09b973689ce8544c552ac17068baf3ca7189d4	refs/heads/main
$ node scripts/sync-candidate.mjs --check
sync-candidate: D:\dsh-data\_agent-teams-candidate\pkg\package matches 0.1.30-enhanced.28 (byte-identical)
[exit=0]
```

Profile junction / doctor 复算（`node -e`，只读）：

```
{
  "junctionPath": "C:/Users/WMQ/.dsh/profiles/desktop/node_modules/@local/dsh-agent-teams-enhanced/lib/doctor.js",
  "moduleRealPath": "D:\\dsh-data\\_agent-teams-candidate\\pkg\\package\\lib\\doctor.js",
  "packageRoot": "D:\\dsh-data\\_agent-teams-candidate\\pkg\\package",
  "packageVersion": "0.1.30-enhanced.28",
  "stamp": {
    "schema": 1,
    "source": "1ffc27bbaac38565738246decc206c17327ef62c2aed6817bc4781c394f5ec70",
    "output": "d68e0da26a29095b680db4b7fe7562ec6fd06c20b71a00f68e8f038f6c05e52d",
    "version": "0.1.30-enhanced.28",
    "builtAt": "2026-12-18T15:22:53.233Z"
  },
  "buildCommit": "8d09b973689ce8544c552ac17068baf3ca7189d4",
  "versionMatch": true,
  "outputDigest": "d68e0da26a29095b680db4b7fe7562ec6fd06c20b71a00f68e8f038f6c05e52d"
}
```

宿主主进程（CIM）：

```
ProcessId=4352  Name=DeepSeek Harness.exe  CreationDate=2026/12/19 11:42:12
CommandLine: "D:\dsh\DeepSeek Harness.exe" --expose-internals ...\dsh-desktop-host\lib\index.js D:\dsh\resources\app.asar\dsh C:\Users\WMQ\.dsh\profiles\desktop ...
```

## 8. 给 G0 的要点

- 运行态**已加载 .28 构建**（高置信，时间序 + Build 行 + junction 指向候选）；HANDOFF 里“可能仍是旧 .27”的担忧**在本机当前进程上不成立**（除进程内字节未逐字验证外）。
- 需要 G0/T0-audit 关注的**真问题**是**可复现性**：`8d09b97` 提交内记录的是父提交 `aea78af` 的构建身份，正确身份只靠未提交 dirty 文件；干净检出无法自证 `buildCommit`。这与“本地提交须排除 `lib/git-artifact-stamp.json`、`lib/source-commit.txt`”的约束叠加，是 T1–T4 落地时要处理的一致性风险。
- 工作树 dirty 文件为 **3 个**（含 `HANDOFF.md`），与 HANDOFF.md 自述“两个”不符，交 T0-audit 核对 HANDOFF.md 修改来源。
