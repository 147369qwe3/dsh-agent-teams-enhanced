# 任务书：运行态指纹（status 报出「当前加载的版本 + 构建时间」）

状态：待评审／未开工
写于：2026-12-16
来源：2026-12-16 事故——仓库已发 `.25`/`.26`，但 profile 通过 junction 加载的副本停在 `.24`，三天里所有改动都没有进入运行态，而面板与日志都没有任何信号。

## 一、要解决的问题

`agent_teams_status` 目前只说「团队怎么排队」，不说「这套逻辑是哪一版」。于是「代码改完了」和「跑着的是新版」被当成同一件事。今天唯一查出真相的手段是人工比对 junction 指向与进程启动时间，不可复用。

本任务让插件自我介绍：它构建时把版本与构建时刻写进产物，运行时读出来，status 第一行就报。

## 二、可观察的完成标准

1. 任一团队的 `agent_teams_status` 文本视图**第二行**（Team 标题行之后、Loop 行之前）形如：
   `Build: 0.1.30-enhanced.27 (built 2026-12-16T20:05:11.000Z)`
   （首行仍是 Team 标题行：既有回归 `scripts/quality-gates-plan-trail.test.mjs:86-90` 依赖它只出现一次 deliverable。）
2. `agent_teams_status` 的 JSON 返回多一个 `build` 对象，含 `version`、`builtAt`、`source`、`output` 四个字段。
3. 当 `lib/git-artifact-stamp.json` 缺失、损坏或缺字段时，status 仍能正常返回，`build.version` 为 `"unknown"`，插件不因此抛错。
4. `lib/` 里的 stamp 的 `version` 与 `package.json` 的 `version` 不一致时，`pnpm verify` 失败并指出该不一致。

## 三、改动清单（按依赖顺序）

### 1. `scripts/git-artifacts.mjs`

- `current(root)` 的返回值增加两个字段：`version: pkg.version`、`builtAt: new Date().toISOString()`。
- `writeGitArtifactStamp()` 照旧整体写入，因此这两个字段随 `pnpm build` 落进 `lib/git-artifact-stamp.json`。
- **约束**：`verifyGitArtifacts()` 继续只比对 `schema`/`source`/`output`，不得把 `builtAt` 纳入比对——否则每次重建都会因时间戳不同而判 stale。
- 说明写在函数注释里：stamp 自身被排除在 `output` 摘要之外（见 `files(root, 'lib').filter(path => path !== STAMP)`），因此写入时间戳不会造成摘要自指。

### 2. 新增 `src/build-identity.ts`

导出：

```ts
export interface BuildIdentity {
  readonly version: string
  readonly builtAt: string
  readonly source: string
  readonly output: string
}
export function readBuildIdentity(): BuildIdentity
```

- 用 `fileURLToPath(new URL('./git-artifact-stamp.json', import.meta.url))` 定位与自身同目录的 stamp（`package.json` 的 `type` 为 `module`）。
- 读取并解析；任一步失败（文件不存在、JSON 坏、字段缺失或非字符串）→ 返回
  `{ version: 'unknown', builtAt: 'unknown', source: 'unknown', output: 'unknown' }`。
- **绝不 throw**：这个函数在 status 路径上被调用，插件不能因为一个元数据文件读不到而让 status 失败。
- 不做缓存以外的 IO：一次调用只读一次文件；不做 `git` 调用、不发起网络。

### 3. `src/tool-status.ts`

- 在返回对象里增加 `build: { …readBuildIdentity() } as unknown as JsonValue`。
- 位置与现有 `stall: JSON.parse(JSON.stringify(stall)) as JsonValue`（约 L332）并列，便于比对写法。

### 4. `src/tools-profile.ts`

- `renderStatus()`（L202 起，文本视图）在标题行之后、`Loop:` 之前插入一行：
  `Build: ${build.version} (built ${build.builtAt})`。
- `build` 缺字段时按 `unknown` 渲染，不得抛错。

### 5. 新增 `scripts/build-identity.test.mjs`

至少四条用例：

1. **正常读取**：指向仓库真实 `lib/git-artifact-stamp.json`，返回的 `version` 等于 `package.json.version`。
2. **版本一致性守卫**：stamp 的 `version ≠ package.json.version` 时，调用方（`verify:build-identity` 或本测试）必须失败并打印两边版本。
3. **降级不抛错**：临时目录里放一个坏 JSON / 缺字段的 stamp，`readBuildIdentity` 返回 `unknown` 四件套，且不 throw。
4. **渲染**：给 `renderStatus` 喂最小 JSON 夹具（含 `build`），输出第二行含 `Build: `；再喂一份不含 `build` 的旧 JSON，仍能渲染且显示 `Build: unknown`。

### 6. `package.json`

- 新增 `"test:build-identity": "node --test scripts/build-identity.test.mjs"`。
- `verify` 链尾在 `verify:sync-candidate` 之后追加 `&& pnpm test:build-identity`。

### 7. 版本与发布元数据

- `package.json` 抬到 `0.1.30-enhanced.27`。
- `README.md`（14 处）、`README_ZH.md`（13 处）引用同步；新增 `release-notes/v0.1.30-enhanced.27.md`。
- `node scripts/readme-version.mjs` 必须输出 match。
- `pnpm build` 重建 `lib/`（含新 stamp）。
- `pnpm sync:candidate` 把产物同步进运行副本，否则功能依旧进不了运行态。

## 四、验收命令（缺一不可）

```
pnpm typecheck
pnpm build
node --test scripts/build-identity.test.mjs
pnpm verify
pnpm sync:candidate
pnpm sync:candidate --check
node -e "import('./lib/build-identity.js').then(m => console.log(m.readBuildIdentity()))"
```

最后一条是**关键风险检查**：必须确认编译产物里的 `import.meta.url` 仍指向 `lib/`，没有被 `tsdown` 重写或内联成错误路径。若输出 `unknown` 四件套，说明路径被改写，本任务未完成。

真机验收（需要重启 DSH）：`agent_teams_status` 首行仍是 Team 标题行，第二行出现 `Build: 0.1.30-enhanced.27`。

## 五、明确不做

- 不做与远端的自动对账（不 `fetch`、不比较 `origin/main`）。
- 不在 status 里调用 `git`。
- 不改客户端 UI 面板。
- 不引入新依赖。
- 不动 `src/persona-briefs.ts`、`src/scheduler-selection.ts`、`src/members.ts` 的既有行为。

## 六、已知风险

| 风险 | 说明 | 处置 |
|---|---|---|
| `import.meta.url` 被构建器重写 | 编译后路径可能不再指向 `lib/`，读到的是 `unknown` | 验收命令里的 `node -e` 检查；失败即返工 |
| stamp 多一个时间戳字段 | 每次 build 产生一行 diff | 可接受；不得把 `builtAt` 纳入 verify 比对 |
| 老安装缺 `build` 字段 | 旧 JSON 客户端可能不认识新字段 | 渲染与读取都按 `unknown` 降级，用例 4 覆盖 |
| 版本号抬升牵连 README 引用 | 漏改会让 `readme-version` 测试失败 | 已列在改动清单第 7 项 |

## 七、工期与形态

- 改动 6 个文件（其中 2 个新增）、约 150–250 行（含测试）。
- 单人直做约半天；若要独立评审，建议 3 人团：
  - `impl`（implementation）：改上述文件、自带测试。
  - `verify`（verification）：跑验收命令并记录命令/退出码/输出，特别盯 `import.meta.url` 那条。
  - `review`（review，reviewedTaskId 指向 impl）：只读审查降级路径与 stamp 语义，不得与 impl 同人。
- 判据：本次改动不涉及运行时行为变更（除多一行输出），风险集中在构建链，因此 **verify 的权重大于 review**。
