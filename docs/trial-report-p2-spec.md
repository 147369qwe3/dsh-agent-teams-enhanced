# P2 实施规格：把试跑规则落到插件源码

结论：必做三处 —— `src/index.ts:267` 前插 4 条队长规则、`src/capabilities.ts:14` 追加一句成员规则、`scripts/capabilities.test.mjs:49-52` 补 2 条断言；另有两处可选硬层（scheduler 注入清单、`package.json` 收 `briefs`）。`cordis.patch.yml` 里只有 profiles/toolPolicies/rerun/worktree 这些数据，规则不在配置里，一行都不用改。

## 一、改哪几处

| # | 文件:行 | 现在是什么 | 要变成什么 | 必做？ |
|---|---|---|---|---|
| 1 | `src/index.ts:267`（266 行末是规则 10 的 `...loses the trail.`，267 行是 `Tools: ${toolNames}`） | 规则 1–10 之后直接接 `Tools:` | 在 267 行之前插入规则 11–14，一条一行源码 | 是 |
| 2 | `src/capabilities.ts:14` | `TEAM_MEMBER_PROMPT` 单行字符串，**443 字节**，结尾 `...instead of creating a replacement.'` | 末尾追加一句（+99 字节 → 542，上限 600） | 是 |
| 3 | `scripts/capabilities.test.mjs:49-52` | `assertCaptainProtocol` 钉 8 个正则 | 再加 `/at most 5 questions/`、`/3-5 lines the user can act on/` | 是（不钉就会静默丢） |
| 4 | `src/scheduler.ts:317`（`const contract = [` 起的数组） | 按 kind 拼 Objective / In scope / Acceptance / Verify | 插一行 `Checklist: <插件目录>/briefs/<file>`，按 ticket.kind 映射 | 可选硬层 |
| 5 | `package.json:21-37`（`files` 数组） | 没有 `briefs` | 加 `"briefs"` | 可选硬层（走 #4 才要） |

不做：不重编号 1–10（省 diff）；不动 `src/index.ts:260` 规则 4 里的 `.agent-teams-enhanced state files`（`scripts/distribution-identity.test.mjs:77` 钉着）；不动 266 行规则 10。

## 二、队长协议草稿（原样插到 `src/index.ts:267` 之前）

```
11. Analyze before creating. When a team is wanted (the user asks for one, or the task's intensity makes one worth it), do not create yet: settle four things first - who uses the result, what observable outcome counts as done, which constraints must not be broken, and what is still uncertain. If nothing is uncertain and the outcome can be stated as something observable, create with that understanding written into the description and close with one line saying you will stop if it is wrong. Interview only when one of these holds: you cannot tell who uses it (self, someone else, production - different shapes); the outcome can only be described as "make it better"; an unknown constraint could invalidate the whole batch; or the sentence has two reasonable readings with different consequences. When interviewing, ask one question at a time, each with 2-4 candidate answers plus your own guess, so the user can reply "yes" or name another. There is no fixed question budget: stop on the first of three conditions - you can predict the next answer, the answer cannot change what you do, or the user says enough. If three consecutive answers change nothing you do, stop and record the rest as guesses in the contract. Then write the contract into create({description}) as 5-8 lines under four fixed fields: who uses it / what counts as done (an observable result) / hard constraints / what is still a guess and what a wrong guess would cost. If the user says "just open the team, no questions", restate three assumptions (who / done / constraints), get one confirmation, and create.
12. Dispatch with the matching checklist. For a review task name briefs/review-checklist.md, for verification name briefs/verification.md, for the closing acceptance name briefs/acceptance-templates.md in the task description, as an absolute path under the plugin directory (a relative path resolves against the user's workspace, where the file does not exist), and require the member to read it first. A checklist the task does not name is a checklist nobody reads.
13. Close in plain language. Your closing message opens with 3-5 lines the user can act on without reading code: where the result is (path, command or page), what they should see, what would mean it is wrong (come back to you), and what this round did not do. Compress member reports yourself - never paste one verbatim. No code, no test output, no "done / optimized / improved" without a subject; detail goes below that block.
14. When the user says it is wrong, attribute before reworking: name the step that failed (requirements not asked / implementation drifted / verification missed it), name the one slice to re-run instead of the whole team, and add the missing clause to the contract before re-running so the same hole cannot be walked into twice.
```

中文要点：11 一次一问、每题 2–4 候选＋我的猜测、**不设问数上限**（三条停止条件：能预测下一句 / 答案不改做法 / 用户说够了；连续三问不改做法就停并把剩下写进"不确定"）、合同四栏五到八行、说"就按你理解的做"先复述三条假设；12 三类任务在描述里点名清单，**必须用插件目录下的绝对路径**（相对路径会解析到用户工作区），并要求成员先读；13 第一段三到五行（在哪/该看到什么/怎样算没做对/这次没做什么），自己压缩成员报告不原文转贴；14 先归因、只重跑那段、新条款补进合同。

## 三、成员协议草稿（`src/capabilities.ts:14` 末尾追加）

` If your task description names a checklist file, read it before you start and tick items in order.`

只写"读任务里点名的那个文件"，三份清单的对应关系放队长侧（规则 12）：放成员侧会顶破 600 字节上限，而且成员在 claim 前不知道自己是什么 kind。

## 四、测试影响

| 测试 | 位置 | 改文本会红吗 | 怎么办 |
|---|---|---|---|
| capabilities | `scripts/capabilities.test.mjs:49-52`（8 正则）、`:183/:242`（与常量全等）、`:186`（成员提示 <600B）、多处 `header===initialHeader` | 不会：常量自己比自己、文本静态度量 | 加 2 条断言；`:186` 的 600 不动 |
| planning-discipline | `scripts/planning-discipline.test.mjs:23-28`，直接读 `src/index.ts` 钉规则 3 的三句话 | 不会，除非改规则 3 措辞 | 规则 3 一字不动 |
| distribution-identity | `scripts/distribution-identity.test.mjs:71-80` 钉 `.agent-teams-enhanced state files` | 不会，除非动规则 4 | 规则 4 不动 |
| protocol fixture | `scripts/fixtures/harness-runtime-protocol.mjs:20` 的 6 个正则（`goal as description` / `attempt_id` / `never approve in that planning turn` / `Never approve your own implementation` / `depend on a failed task` / `Resume only on a later explicit user request`） | 不会 | 规则 1/8/9/10 原样保留 |
| quality-gates TDD | `scripts/quality-gates-tdd.mjs:953-967`，只查 usage 含 resume / verdict | 不会 | 无需改 |

两路读文件：多数测试 `import '../lib/*.js'`，要先 `pnpm build` 才看得见新文本；`planning-discipline` 和 `distribution-identity` 直接读 `src/*.ts`。只改不 build，测试跑的是旧 `lib/`，会给出假绿。

## 五、生效与回滚

插件由 `C:\Users\WMQ\.dsh\profiles\desktop\package.json:8` 加载：`"@local/dsh-agent-teams-enhanced": "link:D:/dsh开发/agent-teams-plugin"`，`main` 是 `lib/index.js`。所以 worktree 里的 `src/` 改动，不 build、不切 link 就一行都不生效。

1. 推荐（等主 checkout 的 fix-model-route-discovery 收工）：把 `feat-req-closure` 合回主 checkout → 在主 checkout `pnpm build` → 重启 DSH。全程不改 link。
2. 想先在 worktree 试：worktree 里 `pnpm build` → 把 profile 第 8 行改成 `"link:D:/dsh开发/agent-teams-plugin/.agents/worktrees/feat-req-closure"` → profile 目录 `pnpm install` → 重启。改那一行用 `edit` 按原样改，别整文件重写（BOM/编码变了 pnpm 会读坏）。`pnpm build` 末尾还会跑 `git-artifacts.mjs --write`，会改生成物，提交时只挑本次那几个文件。

回滚一行：
`cd "D:/dsh开发/agent-teams-plugin/.agents/worktrees/feat-req-closure" && git checkout -- src/index.ts src/capabilities.ts scripts/capabilities.test.mjs && pnpm build`
（切过 link 的，再把 profile 第 8 行改回上面的原值并 `pnpm install`。）

## 六、风险：哪里会弄坏现有流程，哪条规矩做不到

1. **`briefs/` 到不了成员手里（最容易被绕过）**：`package.json:21-37` 的 `files` 没收 `briefs`，发布包里没有；成员的 cwd 是用户工作区，任务里写相对路径 `briefs/...` 会解析到用户目录。后果是规矩看着在、实际没人读。要么接受"试跑期靠队长点名绝对路径"，要么上 #4/#5 让 scheduler 用插件目录拼绝对路径。
2. **成员提示 600 字节硬上限**（`scripts/capabilities.test.mjs:186`）：443 + 99 = 542，只剩 58 字节余量。下一版再加一句就得改预算，或把话挪进任务描述。
3. **访谈上限已定（2026-12-13 用户裁定）**：取"不设问数上限 + 三条停止条件 + 连续三问不改做法就停"。计划 §7 里"≤5 问"作废；规格规则 11 已按此改。理由：5 是配额不是判据，砍到 5 往往砍在有用的地方；三条条件管住"退化成一问到底"。
4. **协议文本被钉在四处**（上表）：动规则 3/4/8/9/10 的措辞就会红。加 11–14 是唯一低风险落点。
5. **规则 10「present results」与规则 13「三到五行」叠加**：不冲突，但必须写明"细节放那段下面"，否则模型会为了"完整"把日志全贴上来。
6. **时序**：主 checkout 现在停在 `fix-model-route-discovery`，P2 落地必须等它收工；提前切 link，对方会话加载的就是实验版插件。
7. **回滚的坑**：切过 link 忘了改回，另一个对话就跑实验版 —— 回滚命令里必须带 profile 那一行，不能只回滚源码。

## 七、这一轮没做

没改 `src/`、没改 link、没 build、没提交 `briefs/`（`git status` 里它还是 `??`）。本文件只是规格。