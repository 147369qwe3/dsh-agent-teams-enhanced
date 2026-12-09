# 工作交接

## 目标
把这个 DSH 多智能体团队插件（本仓库，私有增强版）打磨到「自己用着不坑」：计划先审、质量门禁、零信任重跑、worktree 隔离、交付证据可审计。功能已经收口，剩下的是可做可不做的收尾与扩展。

## 现在到哪了
- 工作区干净，`main` 与 `origin` 同步在 `0b88aec`；`origin` 是私有仓库 `github.com/147369qwe3/dsh-agent-teams-enhanced`，做完一次提交就 push（远端是唯一备份）。
- 今天收口两笔：`d7f221c`（只读 `agentTeams` 服务）、`0b88aec`（交接文档）；再往前 `39c5f89` 核销了 goal-loop 补丁移植。
- 最近动过：`src/service.ts`（新）、`src/index.ts`（`ctx.provide('agentTeams', …)`）、`scripts/agent-teams-service.test.mjs`（新）、`package.json`（新增 `verify:service` 并接进 `verify` 链）。
- 没有卡住的活。四条遗留里，两条已了、两条在等你决定：发布、归档冻结审计。
- 前端进程还在旧代码上：新服务要重启一次 DSH 才生效。

## 试过什么
- 以为 goal-loop 那三个补丁只活在安装副本里 → 查 `fsutil reparsepoint query`（报 Error 4390，不是 junction）+ 24 个文件逐个 SHA256 与仓库一致 + `git log -S INVALID_TOOL_OUTPUT`，补丁在仓库基线 `2dbd9c8` 内 → 核销，不用移植。
- 想一口气做全套服务（含 `createTask` / `updateTask`）→ 读 goal-loop 调用点（`lib/index.js:400-478`）发现它缺 `createTask` 就降级成建议 → 先只做只读版，写操作留作另一次设计。
- 服务里成员判定一开始没查 `isRunning` → 测试暴露「staged 团队也能当成员」→ 改成 staged 一律不暴露板子。
- 测试 fixture 直接抄最小字段 → `createTeamDir` 报 `task "t1": createdAt`、`members[0] is not a valid member record` → 补 `createdAt/updatedAt/kind` 与 `joinedAt` 才通过（下个会话写 fixture 会再碰上）。
- PowerShell 里 `pnpm xxx 2>&1 | Select-Object` 会把 node 的 stderr 包成 NativeCommandError 并报 exit 1，看着像失败 → 改用 `cmd /c "pnpm xxx > log 2>&1"` 读 `$LASTEXITCODE`，那才是真退出码。
- 历史教训一：M1「深路径删不掉」假设被推翻，普通 `rm` 能删 368 字符深树 → 不修。
- 历史教训二：B「把重审绑到 HEAD 让面板变绿」作废 → 团队已归档、没有反向归档路径、代码字节不会变，做了只是让措辞对上 HEAD。

## 关键决策
- 服务只给读（`tryMembership` / `listTasks` / `listMembers`），不给 `createTask` / `updateTask`：我们的创建与改派带着质量契约校验、tool policy 收窄、改派时撤销 attempt 这串不变量，外部调用者直接写就是绕过它们。
- `staged` 团队不算成员：计划没批就暴露板子，别人可能往不可认领的任务上派活。
- 不发布：你选私有自用。顺带一个事实——`LICENSE` 是 MIT、署名上游作者（程序员阿江 / Relakkes），MIT 允许再分发，条件是保留版权声明，所以公开不是法律问题，是选择问题。
- 归档时不冻结交付审计结论（选项 C）：等触发条件，不主动做；B 方案已在 `53f26cd` 落地，理由与备选在 `docs/archive-audit-freeze-2026-12-09.md`。
- goal-loop 补丁不移植：前提失效（补丁本就在仓库里）。

## 证据与数字
- `pnpm verify` 全量在 `d7f221c` 上 EXIT=0，含新增 `verify:service` 6/6；`pnpm typecheck` 0、`pnpm build` 0、`node scripts/git-artifacts.mjs` 0（`Git artifacts match source and build settings.`）。
- 服务测试 6 条全过：lead/成员/陌生人、裸 session id、staged 不暴露、字段形状、归档+坏 `team.json`、无状态目录。
- 安装副本与仓库 24 个文件 SHA256 逐一致；`fsutil` 报 `Error 4390`。
- 取证包核对：[evt 4001] 最后请求与我对得上（「回到前面四个待做」）；[evt 4360]/[evt 4372] 就是上面那两次 fixture 校验报错。
- 未验证：重启后 goal-loop 是否真的从「service not mounted」切到能 collect，没有实测。

## 你的偏好
- 汇报用大白话：干了什么、卡在哪、下一步，别写完成汇报腔。
- 一个阶段一次 commit；每次提交后 `git push`。
- 猜的标「未验证」，分清「官方明确说了」和「我推断的」。
- 交接只写没落地的，已进代码的只记路径和提交号。
- 只读审查：只读取证、不改文件、结论前置、逐条带文件行号。
- 正在跑的任务先让它跑完，别中途抢活。
- 小活自己干，别为凑人头开团；开团前把「派谁、为什么不是别人」讲清。

## 下一步
1. 重启一次 DSH（关掉当前 app 再开），让 `d7f221c` 的 `ctx.provide('agentTeams', …)` 生效；怎么算成：开新会话跑 `/goal-loop`，dispatch 不再报 service 未挂载（具体表现未验证，需你实际点一次）。
2. 想接 goal-loop 的写操作：先读 `src/service.ts` 文件头那段「为什么不做写」的注释，按里面三个不变量设计适配层，改 `src/service.ts`，验收是新测试能证明「外部调用者绕过不了质量契约」。
3. 归档冻结审计（选项 C）按兵不动；要动就先读 `docs/archive-audit-freeze-2026-12-09.md` 第 4、6 节，再决定做不做。
4. 真要发布：先定 scope 名（现在 `@local/…`），改 `package.json` 的 `name` 与 `publishConfig`，补一份发布清单后再谈；现在是「还没定」。
5. 下一阶段想做什么（都是闲聊，没定）：a) `rerun_checks` 失败原因回灌到 repair 任务草稿；b) 面板上「交付阻断」一键导出成 Markdown；c) 成员之间直接互发补丁文件；d) 先自己用两周，看真卡点在哪再动手。

## 起手命令
读 HANDOFF.md，先跟你核对现状和计划，我确认后再开工