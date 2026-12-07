# Stage 1：成员进度笔记（2026-12-07）

计划来源 `D:\dsh开发\dsh-acl-recovery\clean-plan.txt`（Stage 1）。本轮只做「成员进度笔记」，
**Stage 2（四段式交付 + 未决项覆盖）尚未开始**。

版本保持 `0.1.30-enhanced.20`，未发布、未打 tag、未 push（仓库无 remote）。

## 做了什么

成员在 `agent_teams_update_task` 时可以附带一段进度笔记（做到哪 / 下一步 / 卡在哪）。
笔记只追加、带作者与 attempt，改派或 captain 接管时自动进接班人的派发提示，`status` 里能看到最新一条。

| 位置 | 内容 |
|---|---|
| `src/types.ts` | `TaskProgressNote`（note/author/at/attempt/attemptId）、`TeamTask.progressNotes`（只追加，改派不清除） |
| `src/state.ts` | `PROGRESS_NOTE_MAX_CHARS = 2048`、`parseProgressNote`（锁外、任何状态变更前校验）、`appendTaskProgressNote`、`latestProgressNote`；`isTeamTask` 增加读盘 durable 校验，坏数据在读到时就被挡下 |
| `src/tool-update-task.ts` | `progress_note` 参数；非终态路径在质量门放行之后才落笔记（被拒的更新不留记录）；终态任务可补记且不改 output/verdict；结果新增 `progress_note_count` |
| `src/tool-status.ts` | 任务行给 `progress_notes` 计数与 `latest_progress_note`（作者/时间/attempt）；**没有笔记的任务不出现这两个字段** |
| `src/tool-reassign-task.ts` | 结果回传最近一条笔记，并标注它写在本 attempt 之前 |
| `src/scheduler.ts` | `DispatchTicket.progressNote` + `progressNoteLine`：接班人派发提示里带上最近一条；陈旧笔记明写 `written under an earlier attempt; no note exists for attempt N yet, so verify the state before relying on it` |
| `scripts/member-progress-notes.test.mjs` | 新增 7 例，接入 `verify:issue-regressions` |

一处防御值得单独记：笔记进提示词前用 `replace(/\s+/gu, ' ').trim()` 压平成一行——只折叠空白，
非空白字符一字不改、不截断。目的是防止成员在笔记里写一行 `Kind: review` 伪造契约行。
测试里断言带三行伪造内容的笔记渲染后仍只有一行 `Kind`。

## 怎么验的

| 关卡 | 谁 | 结果 |
|---|---|---|
| 实现 | `impl`（私有 worktree） | 分支 `teams/stage1-progress-notes-c/impl`，HEAD `32a98df`，17 文件 +733/−21 |
| 独立评审 | `reviewer`（主工作区，只读） | **pass**，无阻塞；确认构建产物确由该源码产出（除 `lib/client.js` 外逐字节一致） |
| 独立验证 | `verifier`（主工作区 + 临时 detach 副本） | **PASS**，AC1–AC6 全绿；`pnpm install --offline --frozen-lockfile` 18.1s 未联网 |
| land | captain | `a00210d`，land 内重跑 impl 的 verify 命令通过 |
| 主工作区复验 | captain | 见下 |

主工作区（land 之后）实测，退出码逐个记录：

- `pnpm typecheck` 0
- `pnpm build` 0 —— 且构建后 `git status` 仍为空，说明提交里的 `lib/client.js` 与 stamp 在 main 路径下可复现
- `node --test scripts/member-progress-notes.test.mjs` 0（7 tests / 7 pass / 0 fail）
- `pnpm verify:issue-regressions` 0（162 tests / 162 pass / 0 fail）
- `pnpm verify:quality-gates` 0（149 tests / 146 pass / 0 fail / 3 POSIX-skip）
- `node scripts/git-artifacts.mjs` 0

边界输入实测（verifier 在干净副本里跑，不是读代码推断）：2049 字符 → `progress_note is 2049 characters; keep one progress note within 2048`；
`''` 与 `'   \n\t \r\n  '` → `progress_note must not be blank; omit the parameter...`；
`42` / `null` / `['a']` → `invalid arguments: "progress_note" must be a string`；恰好 2048 接受。

## 与计划的偏差（都记在这里，不藏在过程里）

1. **基线不是计划写的 `41668bc`**。中间三轮门禁修复（`9f5f73d` → `d4d0e28` → `d08bcce`）把它推进了；
   本轮从 `d08bcce` 开始。本团用的 `rerun_timeout_ms` 正是 `d4d0e28` 加的，回退基线会让这个能力不存在。
2. **验证顺序**：计划写「verifier 与 reviewer 都在 land 之前并行」，但成员在隔离 worktree 里，
   main 上没有 impl 的代码。实际做法是两者都基于分支 `teams/stage1-progress-notes-c/impl` 取证
   （ref 与主仓库共享），verifier 用 `git worktree add --detach` 开临时副本。
   所以 t4 的 land 后主工作区复验不是重复劳动：前者证明「改动本身没问题」，后者证明「合进 main 之后没问题」。
3. **`impl` 没有复跑 build**（担心 worktree 路径参与 `lib/client.js` 的 CSS 类名哈希、制造无关产物）。
   reviewer 与 verifier 各自在干净副本里补跑了 build，结论一致。

## 仍需处理的（没有在这次修）

1. **`progressNotes` 没有条数上限**。成员每推进一次追加一条，`team.json` 只增不减。
   长跑团队的状态文件会持续变大，现在没有任何截断或归档。
2. **读侧不校验 2048**：`isTaskProgressNote` 只在写入时卡长度，手改 `team.json` 塞超长笔记能过校验。
3. `parseProgressNote` 把 `null` 当省略处理（参数层会先拒，目前无害）。
4. `'written under this attempt'` 分支在正常派工路径不可达（只有改派才写陈旧标记）。

以上四条都不阻塞 Stage 1，且都不该在没人拍板时顺手改——它们改变的是持久化体积与校验强度。

## 未开始

Stage 2：四段式交付（结论 / 依据 / 未决点 / 待用户决定）+ 未决项覆盖。按计划它必须在本阶段集成与
主工作区复验被接受之后才开始，并且要从本阶段的 main 提交起一个新 worktree。

## 团队 Delivery 仍然 blocked，原因不是代码

四个任务全部终态，代码已 land 并提交，但 `agent_teams_status` 报 `Delivery: blocked`：

```
t1: no passing independent review covers its current attempt and all paths
    (the recorded bytes no longer match ... src/types.ts changed (sha256 d9649f74 -> 6d874161) ...)
t2 (review) verdict covers a revision that no longer exists
t3 (verification) verdict covers a revision that no longer exists
```

**根因**：字节绑定是按**团队工作区路径**取哈希的。t2/t3 的评审者与验证者按设计留在主工作区
（`worktree:false`），评审发生在 land **之前**——那一刻主工作区的 17 个文件还是 `d08bcce` 的老版本，
`scripts/member-progress-notes.test.mjs` 甚至还不存在（门禁原文就写了 `was absent when recorded and now exists`）。
land 之后主工作区换成了 `32a98df` 的内容，哈希自然全变，于是两条终态判决被判成「覆盖的是旧字节」。

这是隔离模式下的一条结构性矛盾：**在 land 之前给主工作区的评审者做判决，判决必然绑不住被审的字节**。
评审本身没有偷工：reviewer 用 `git diff main..teams/stage1-progress-notes-c/impl` 审了全部 17 个文件并复跑了 build，
verifier 用 `--detach` 临时副本跑了 7/7、29/29、162/162。但它们记录哈希的位置是主工作区。

按门禁给的补救路径只有一条：**对当前字节重做一轮 review 与 verification**（此时主工作区已是落盘后的内容）。
是否值得为此再跑两名成员，取决于要不要让这个团队的 `Delivery` 变为 ok——代码与提交不受影响。

