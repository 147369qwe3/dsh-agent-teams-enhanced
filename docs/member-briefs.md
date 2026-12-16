# 成员清单注入（persona briefs）

成员被派生出来时，系统提示里会带上这个任务的判定清单。清单不是让成员自己去 `read` 一个路径拿到的，而是编译期从 `briefs/*.md` 压出来、内联进 persona 的。

原因只有一条：**成员看不到技能目录**。`briefs/` 是本仓库的开发资料，不在 `package.json` 的 `files` 白名单里，装了插件的机器上根本没有这份文件。从前任务描述写「评审类 → `read briefs/review-checklist.md`」，成员读不到就只能按要求自拟标准——这比没有要求更糟，因为报告看起来像是照清单做的。

## 注入规则

| 任务 kind | 内联的清单 | 生成的常量 |
|---|---|---|
| `review` | `briefs/review-checklist.md` 的判定项 | `REVIEW_BRIEF` |
| `verification` | `briefs/verification.md` 的命令与证据要求 | `VERIFICATION_BRIEF` |
| `requirements` | `briefs/acceptance-templates.md` 的验收写法 | `ACCEPTANCE_BRIEF` |
| `implementation` / `repair` / `integration` / `work` | 不注入 | — |

- 选哪一份，使用 `src/scheduler-selection.ts` 的共享任务选择规则：若成员刚被派活/正在恢复，优先取 scheduler 已打开并指派给他的 claimed/in-progress task；否则按与 scheduler 完全相同的 ready-task 规则选择——只考虑依赖已满足、未处于 reassigning、且 review 资格通过的 pending task，优先明确指派给该成员的任务，再回退到未指派任务。这样较早的阻塞任务不会遮住后续实际派发任务的 kind。没有 open 或 ready task 时不注入任何清单——那时还没有可对应的任务 kind。
- 未注入的 kind 不会静默。persona 里会明写一句 `kind=… carries no compiled checklist`，说明该任务的合同（objective / inScope / acceptance / verify）本身就是全部要求，不再叠加别人的判定轴。
- 只有 `BRIEFS_BY_KIND` 中显式编译出来的自有键才能命中清单；`__proto__`、`toString`、`constructor` 等 `Object.prototype` 继承名称都按无清单处理，不会意外变成有效 kind。
- 注入的内容带一句边界说明：内联的这份是权威副本；任务描述里出现 `review-checklist` / `verification` / `acceptance-templates` 这类路径时，指的就是这段文字，读不到路径不算阻塞，也不许自己另编一份清单。

注入只动 `src/members.ts`，`src/capabilities.ts` 的 `TEAM_MEMBER_PROMPT` 没动：那段提示被 `scripts/capabilities.test.mjs` 逐字锁定，且有 600 字节上限，去改它要连带改测试、收益为零。persona 里的那句边界说明已经覆盖了它「读清单」的旧措辞。

## 生成

```bash
node scripts/build-persona-briefs.mjs           # 重新生成 src/persona-briefs.ts
node scripts/build-persona-briefs.mjs --check   # 只检查是否过期，过期退出码 1
```

`src/persona-briefs.ts` 是生成物，首行写着「由脚本生成，勿手改」。手工改它没有意义：下一次生成会覆盖。

编译规则（`compressBrief`）是机械的，所以 diff 可读、结果可复现：

- 保留每个小节下的判定项、编号规则和证据要求；
- 丢掉文档标题、代码块（示例与输出模板）、引用块（给用户看的文案模板）、空小节；
- 只引出一个被删示例的收尾句（`……写成：`）会连引句一起丢掉，免得 persona 里挂着一个空冒号。

每份有硬上限 **900 字符**（`MAX_BRIEF_CHARS`，按 JS 字符串长度算）。当前实测：review 555、verification 346、requirements 465。超出时脚本报错，不会静默截断——截断会把判定项从中间切断，比整段没有更容易误导。

改 `briefs/*.md` 是允许的（那是唯一真源），但要跟着跑一次生成。忘了跑，`scripts/persona-briefs.test.mjs` 会红：生成文件里存着源文件的 sha256 摘要，测试同时比对整份渲染结果和摘要。

## 测试

```bash
pnpm build                                    # 测试从 lib/ 导入，先构建
node --test scripts/persona-briefs.test.mjs
```

覆盖：review 成员提示里含 review 判定项、verification 含命令与退出码要求、work 一类不含任何清单正文且明说没有、`__proto__` / `toString` / `constructor` 等继承键不命中清单且 persona 明示无清单、生成物与 `briefs/*.md` 同步（改源不改生成物 → 红）、每份不超预算、kind → 常量路由正确。

`scripts/persona-briefs.test.mjs` 还没有接进 `pnpm verify`（`package.json` 不在本次改动范围内），要长期守住同步，得由维护者把它加进 verify 链。

## 边界与约束

- **不新增运行时读文件**：`briefs/` 只在构建期被脚本读一次，运行时没有 `fs` 读清单的路径，`files` 白名单也没加 `briefs`。
- **不改 `briefs/*.md` 原文**：三份清单是唯一真源，压缩逻辑适配它们，反过来不行。
- persona 在派生时冻结：成员的 persona 与 `runtimeSetup` 保存的是当时的结果。成员被复用到另一种 kind 的任务时，persona 不会重新生成；那种情况下任务消息里的合同（以及 `assignmentPrompt` 里按 kind 写的描述）仍是成员的实际依据。
- 新增一个有清单的 kind：在 `scripts/build-persona-briefs.mjs` 的 `PERSONA_BRIEF_SOURCES` 里加一行（kind、导出名、md 路径、一句话摘要），跑生成，再在测试的映射断言里补上。
