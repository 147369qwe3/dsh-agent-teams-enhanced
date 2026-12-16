# 改动影响面清单与 surfacing 约定

这份文档回答两件事：改这个插件之前，先判断会波及哪几层；改完之后，凭什么算"真的做出来了"。它不是流程说明，是一张能动手的清单。

## 1. 七层，以及"只改一层"会怎样

| 层 | 主要路径 | 漏掉这一层的表现 |
| --- | --- | --- |
| 工具面 | `src/tool-*.ts`、`src/tools*.ts`、`src/tool-names.ts` | 工具能调用，但 `scripts/activation-guard.test.mjs` 的名单断言先红；成员侧根本看不到它 |
| 队长与成员口径 | `src/index.ts`（`usageSectionText`）、`src/capabilities.ts`（`TEAM_MEMBER_PROMPT`） | 能力存在，却没人被要求用；成员照旧口径干活 |
| 调度与生命周期 | `src/scheduler.ts`、`src/members.ts`、`src/harness-compat.ts` | 工具路由正常，任务不落盘、成员起不来，而且报错指向别处 |
| 状态与读取面 | `src/tool-status.ts`、`src/state.ts`、`src/service.ts` | 做了但看不见，只能靠翻 turn 日志猜 |
| 客户端 | `src/client/ActivityPanel.tsx`、`activity-model.ts`、`ActivityPanel.module.css`、`locales.ts` | host 侧已生效，界面上仍是旧行为（或反过来：界面显示了一个不存在的状态） |
| 交接材料 | `briefs/review-checklist.md`、`briefs/verification.md`、`briefs/acceptance-templates.md` | 任务描述里"读那份清单"变成死链，成员自己编标准 |
| 测试与文档 | `scripts/*.test.mjs`、`scripts/verify.mjs`、`docs/*.md` | 能跑、没人核；文档描述的能力和实际行为错位 |

## 2. 触发矩阵：这次改动 → 必须一起碰

| 改动类型 | 必须一起改 | 常见漏项 |
| --- | --- | --- |
| 新增 / 删除工具 | `tool-names.ts`、新的 `tool-*.ts`、`tools.ts` 注册、`scripts/activation-guard.test.mjs` | 漏掉"成员名单 ⊆ 全量"这条结构断言所覆盖的部分 |
| 改任务 / 成员状态机 | `scheduler.ts`、`state.ts`、`tool-status.ts`、`client/activity-model.ts` | 只改 host，面板不显示新状态 |
| 新增配置项 | `types.ts`、`tools.ts`、`templates/*`、`cordis.patch.yml`，并跑 `node scripts/cordis-patch.mjs` | 漏重生成 patch，装出来的版本里没有这个配置 |
| 改成员启动条件 | `members.ts`、`harness-compat.ts`、`scheduler.ts` | 只覆盖成功路径，能力缺失那条路径没有用例 |
| 改交付 / 质量门 | `qg-*.ts`、`quality-gates.ts`、`scripts/quality-gates*.test.mjs`、`docs/quality-gates.md` | 契约改了文档没改，成员按旧契约被拒 |
| 改界面 | `client/ActivityPanel.tsx`、`activity-model.ts`、`locales.ts`、`scripts/workspace-activity.test.mjs`、`scripts/client-harness-migration.test.mjs` | 只改 TSX，locale 文案与模块样式停在旧状态 |

## 3. surfacing 约定

一条新能力或新状态，只有同时出现在下面四处才算"做出来了"：

1. **队长口径** —— `src/index.ts` 的 `usageSectionText` 里有一句写清什么情况下用它。
2. **成员口径** —— 若这件事与成员有关，`src/capabilities.ts` 的 `TEAM_MEMBER_PROMPT` 同样要有一句。
3. **可读状态** —— `tool-status` 的输出里能看到它的现状；确实不适用的，要写明"不适用"而不是留空。
4. **界面** —— `ActivityPanel` 至少显示它的关键字段；显示不了的，在 `locales.ts` 里说明为什么看不见。

再加两条硬要求：

- **有一条测试真的会红**。断言返回 200 或"不抛错"不算数，要断言触发条件和拒绝文案。
- **`docs/` 里留一句能指回去的话**，写清这条能力的边界：不能用它做什么。

## 4. 反面教材（都真发生过，不是设想）

- `members.ts` 的 legacy 能力校验改过了，但 `scripts/verify:member-spawn-recovery` 里的假 host 仍带着 `prepareContinuable`。结果是真机红、CI 绿——测试替真机兜了底。改 `harness-compat.ts` 时，假 host 要么一起改，要么被显式标成旧 host 语义。
- `src/artifacts.ts` 的展开上限从 200 调到 500，两个用例还在按 200 造输入，红在"预期抛错但没抛"。数字改了，断言没改，看起来像回归，其实是断言过期。
- 工作树的 CRLF 与 `.gitattributes` 的 `text=auto eol=lf` 冲突，逐字节比对用例红。真因是行尾，不是内容——先怀疑数字，再看编码。

## 5. 动手前的五行自查

- 这次会动到几个文件？≥3 个，就按"实现 → 验证 → 独立复核"分开，不要让作者自己判自己。
- 有没有一处是"看不见的"？状态字段、错误文案、locale 最容易漏。
- 现有测试里有没有断言把我要改的那个数写死了？上限、名单长度、字节数。
- 假 host 或 fixture 会不会替我兜底，让真机问题在 CI 里变绿？
- 文档里哪一句会因为这次改动变成假的？