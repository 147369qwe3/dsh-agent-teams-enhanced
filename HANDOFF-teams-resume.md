# 交接单：briefs-blast-install 团队，等批准状态

写给下一个会话的队长。读这份就够，不要重查我已核对过的事实（见 §3）。

## 1. 一句话目标

把 AgentTeams 改到"不懂代码的人也能用"的第三批：装包命令、影响面清单、briefs 清单落成运行时真源。这一批已经建好团队，但停在"暂存等批准"，一个成员都没派发。

## 2. 现在卡在哪

- 团队 `briefs-blast-install` 已建于 `.agent-teams\briefs-blast-install`，`approval=required`，**仍是暂存态**。
- 4 名成员全部 `idle/unspawned`，5 个任务全部 `pending`，没有任何 attempt。
- 使用者报告"团队插件出了点问题"，但在 `agent_teams_status` 里**看不到任何错误**：没有 halt、没有 failed、没有 finding，只有"等批准"这一条正常状态。所以问题大概率在 Web 端，不在团队数据。
- 可观察的旁证：本会话的 Web GUI 端口从 `52159` 变成 `60575`，说明桌面端重启过。重启后暂存计划可能没跟着恢复。
- 另一个可疑点：4 个成员身上都有 `capability drift overridden — executionPromptDigest=overridden (declared null, actual …)`。成因是 `agent_teams_create` 的 `plan.members` **不接受 executionPrompt 字段**，我是建团后用 `edit_plan` 的 `update_member` 补的；插件把"声明 null、实际有值"记成了漂移。多数情况下是提示而非故障，但如果批准按钮因此点不动，这就是第一个要查的地方。

## 3. 已核对的事实（直接用，别重查）

- 仓库 HEAD `268a0d6`，与 `origin/fix-model-route-discovery` 同步；未提交改动只有 `HANDOFF.md` 本身。
- 冗余工作树已删：`git worktree remove .agents\worktrees\feat-req-closure --force`，exit 0；分支 `feat-req-closure`（f15c9d4）保留。
- profile junction：`D:\dsh-data\.dsh\profiles\desktop\node_modules\@local\dsh-agent-teams-enhanced` → `D:\dsh-data\_agent-teams-candidate\pkg\package`。
- 该目录 `lib/index.js` 与仓库 `lib/index.js` SHA256 同为 `4D34E56A7C6448A3990DDB683324C04CBD14EB9947A31D40181F2F6F20AE7D8F` → 新版（含队长协议 11–14 条）确实在跑。
- `package.json`：name `@local/dsh-agent-teams-enhanced`，version `0.1.30-enhanced.24`，private，type module；`files` 数组第 21–37 行**不含 briefs**。
- `briefs/` 下已有三份文件（acceptance-templates.md 1388 B、review-checklist.md 1646 B、verification.md 1188 B），但 `src/` 里 grep `briefs` 零命中、`files` 不含、已装目录下也没有 → "落成文件"只落一半。
- `src/scheduler.ts:314-321` 已内嵌 review / verification / integration 三段清单；报告 §4 认定的第 4 类增量（影响面分析 blast-radius）**代码里没有**。
- 现有 `scripts/check-install-channel.mjs` 探的是 npm 发布通道（对 private 本地包直接拒绝），`docs/desktop-install-policy/README.md` 讲 pnpm 11 的发布等待期 → 装包命令要从零写。
- `PROGRESS.md` 仍是上一个验证纠错任务的进度，**已过时**，本批结束时该刷成这摊事。

## 4. 使用者的决定（已确认，别重问）

- 三项全选：补影响面分析、briefs 落成仓库文件、技能筛选表定稿（只给队长用）。
- 整体顺序 1 → 2 → 4 → 3：删工作树 → 过审查报告 → 装包命令 → 清单落文件。
- 这一批要**开 dev-general 团**，不接受队长自己顺序做。
- 硬约束：**真正覆盖 profile 前必须先给预演**，用户没点头不装。

## 5. 团队与任务图（原样可复用）

成员（都继承主会话模型，未单独指定）：

| 成员 | 专家 | 职责 |
|---|---|---|
| impl | engineering-backend-architect | 唯一写代码：`scripts/install-desktop.mjs`、briefs 运行时接入、影响面清单、重建 lib |
| briefs-writer | engineering-technical-writer | 只写 `briefs/*.md` |
| verifier | 无（engineering 74 位里没有测试/QA 类专家） | 纯执行：复跑命令 + 三个反例，只记录不改 |
| reviewer | engineering-code-reviewer | 只读评审 t2，必须给文件行号、后果、改法 |

任务（t1→t5 串行，质量门开着：4 gated + 1 work）：

- **t1** work，briefs-writer：定稿三份正文 + 新增 `briefs/blast-radius.md`
- **t2** implementation，impl，deps t1：装包命令 + briefs 运行时读取（缺失回退内嵌）+ review 工单加影响面段 + `files` 加 briefs + 注册 `install:desktop` + 同步队长协议第 12 条
  - inScope `src/ scripts/ package.json lib/ docs/`；outOfScope `briefs/ cordis.patch.yml templates/`；verifyWrites `lib/`
  - verify：`pnpm typecheck` / `pnpm build` / `node --test scripts/install-desktop.test.mjs` / `node scripts/install-desktop.mjs --check` / `pnpm verify:capabilities` / `node --test scripts/quality-gates-work-order.test.mjs`
- **t3** verification，verifier，deps t2：复跑 + 反例（目标非 junction、目标不存在、仓库脏）+ 临时夹具跑一次 `--apply`
- **t4** review r1，reviewer，deps t3，`reviewedTaskId=t2`
- **t5** integration，verifier，deps t4

## 6. 下一步（二选一）

**A. 沿用这个团队**（优先）：新会话在同一工作区，`agent_teams_status` 应能直接看到它。让使用者在 Web 面板点批准；若面板不显示这队，说明重启把暂存态丢了，转 B。

**B. 重开会话重组建**：`agent_teams_delete` 归档旧的，按 §5 的表重建。重建时**注意两个坑**：
- `create` 的 `plan.members` 没有 `executionPrompt` 字段，只能建团后用 `edit_plan` 的 `update_member` 补；
- `inScope` / `outOfScope` **只接受工作区相对路径**，传绝对路径会报
  `SCOPE_PATH_INVALID: <path>; Use a workspace-relative file or a directory with a trailing slash.`（我这次踩过，`D:\dsh-data\.dsh\profiles` 被拒后才把"不改 profile"挪进 nonGoals）。

## 7. 新会话开场句（可直接粘）

> 读 `HANDOFF-teams-resume.md`。团队 `briefs-blast-install` 停在暂存等批准，先把 `agent_teams_status` 的结果和我对一遍，再决定沿用还是重建。这一批的硬约束是：真正覆盖 profile 前必须先给我看预演。

## 8. 这一轮没做的事

- 没批准计划、没派发任何成员、没执行 `--apply`、没碰 profile 目录。
- `HANDOFF.md` 保留为未提交状态（那是上一批的交接，别覆盖）。