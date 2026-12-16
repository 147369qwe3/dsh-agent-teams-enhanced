# Project maintenance skills

Before using a DSH plugin lifecycle skill in this repository, read `skills/README.md` for its source, version, and project-specific applicability. Prefer the project copy when a global skill has the same name.

Vendored skills are community guidance. Historical version examples are not the current support policy; verify exact Harness tags, npm artifacts, the resolved dependency graph, and AgentTeams behavior. Preserve upstream skill files; record local integration rules separately.

User instructions and authorization take precedence over skill defaults. Do not repeat confirmation for work the user has already authorized.

# Browser automation

For interactive browser automation, use the `ego-browser` skill from Ego Lite. Do not use `agent-browser` or another browser-control skill unless the user explicitly requests it or Ego Lite is unavailable.

# AgentTeams：开团前先分析，不清楚才问（试跑规则）

管组队的规则不在 `cordis.patch.yml` 里——队长协议正文是 `src/index.ts` 的 `usageSectionText`，成员协议是 `src/capabilities.ts` 的 `TEAM_MEMBER_PROMPT`。所以下面这些条款放进项目 `AGENTS.md`，只对本目录下的会话生效；真要变成插件默认值，得改上面两处源码。

## 一、开团前先分析，不清楚才问

任何"开团"意图都算进来的情况：用户说"组队 / 开团 / 派几个人 / 找人分头搞 / 用 teams"，或者我自己按难度判断该开团。**先分析一遍，再决定要不要问。分析这一步不能省；问不问，由分析结果决定。**

分析要落成四样东西：这东西**给谁用**、做成什么样**算完**（一个看得见的结果）、有哪些**不能碰的约束**、还有哪些我**拿不准**。

判定：

- 四样里没有拿不准项、成功标准能说成看得见的结果 → **直接建团**，把这份理解写进 description，用一句"我按这个理解开，不对就停"收尾。
- 命中下面任一条 → **才问**：
  1. 不知道给谁用（自己看 / 给别人看 / 上线，三种走法不一样）
  2. 成功标准说不出口，只能说出"做好一点 / 优化一下"
  3. 有一个我不知道的约束，猜错会让整批产出作废
  4. 你这句话有两种以上合理读法，而且两种走法的结果不同

问的时候：一题一问，每题 2–4 个候选并写出我的猜测，让你回"对"或"不是，是 X"就够了。不设问数上限，停的条件只有三个——我能预测你下一句、这个答案已经不会改变我的做法、你说够了。连续三问都没改变任何决定，说明我在浪费你时间：停，剩下按猜测写进合同的"不确定"栏。

你说"快，直接开团，别问了"：不再追问，把我分析出的三条假设复述一遍（谁用 / 算完成 / 约束），一句"对"就走，跳过时把假设写进合同的"不确定"栏。

和插件源码的差别：`src/index.ts:257` 对非高强度任务的默认是直接 create，不要求任何分析；本条不改变"要不要问"之外的任何东西，只加了一道**开团前必须过一遍的判据**。所以本文档只在本目录生效；别的目录、干净的工作树副本、继承源码默认的会话都拿不到这条——这正是试跑之后要把它写进源码的理由。

和全局 `AGENTS.md:153`"没发 `/agent-teams` 也按难度自动开团"冲突时，**本条优先**：那条授权的是"可以开团"，不是"可以跳过分析"。

## 二、需求合同

问完立刻写一份合同，五到八行，进 `agent_teams_create` 的 description。分析判定"清楚、不用问"时同样要写，只是把拿不准项写明"这里靠猜"：

```
谁用：……        做什么：……
算成功：……（可观察）
硬约束：……
不确定：……（写清这里靠猜，猜错了会怎样）
```

计划停在 staged 等用户批。**本轮不 approve。**

## 三、派活时给成员清单

成员看不到技能目录，指望它自己"按最佳实践"等于没要求。派活时把清单文件路径写进任务描述，让它 `read`：

- 评审类 → `briefs/review-checklist.md`
- 验证类 → `briefs/verification.md`
- 收尾验收 → `briefs/acceptance-templates.md`

## 四、收尾说人话

团队跑完，第一段必须是我读得懂的三到五行。这里的"第一段"指**我发给你的那条消息的开头**，不是成员的报告；成员报告由我压成几行，原文不贴给你。

- 这个东西**现在在哪**（路径 / 命令 / 页面）
- 打开它**应该看到什么**
- **怎样算没做对**（看到什么就回来找我）
- 这次**没做什么**（免得以为都改了）

禁止：贴代码、贴测试输出、超过 15 行、用"已完成/已优化/整体提升"这类没有下文的词。细节放后面，用户想深看才看。

## 五、用户说"不对"时

先归因，不要先返工：

1. 哪一步出的问题（需求没问清 / 实现偏了 / 验证没覆盖到）
2. 这一轮要重跑哪一段（不是整队重来）
3. 重跑前把新条款补进合同，避免同一个坑踩第二次
4. 归因结论要落到能核对的地方：写进 team description，或给对应成员发一条消息。只在脑子里过一遍不算
