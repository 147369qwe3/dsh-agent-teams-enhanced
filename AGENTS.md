# Project maintenance skills

Before using a DSH plugin lifecycle skill in this repository, read `skills/README.md` for its source, version, and project-specific applicability. Prefer the project copy when a global skill has the same name.

Vendored skills are community guidance. Historical version examples are not the current support policy; verify exact Harness tags, npm artifacts, the resolved dependency graph, and AgentTeams behavior. Preserve upstream skill files; record local integration rules separately.

User instructions and authorization take precedence over skill defaults. Do not repeat confirmation for work the user has already authorized.

# Browser automation

For interactive browser automation, use the `ego-browser` skill from Ego Lite. Do not use `agent-browser` or another browser-control skill unless the user explicitly requests it or Ego Lite is unavailable.

# AgentTeams：先问清楚，再组队（试跑规则）

管组队的规则不在 `cordis.patch.yml` 里——队长协议正文是 `src/index.ts` 的 `usageSectionText`，成员协议是 `src/capabilities.ts` 的 `TEAM_MEMBER_PROMPT`。所以下面这些条款放进项目 `AGENTS.md`，只对本目录下的会话生效；真要变成插件默认值，得改上面两处源码。

## 一、动手前先访谈

任何"开团"意图都算，**不要立刻 create**：用户说"组队 / 开团 / 派几个人 / 找人分头搞 / 用 teams"，或者我自己按难度判断该开团，都先访谈。

这一条比插件源码的默认更严。`src/index.ts:257` 写的是"非高强度任务直接 create staged、高强度才建议 preflight"，也就是**默认不问**。在本文档生效的目录里以本条为准；别的目录、干净的工作树副本、继承源码默认的会话都拿不到这条——这正是试跑之后要把它写进源码的理由。

和全局 `AGENTS.md:153`"没发 `/agent-teams` 也按难度自动开团"冲突时，**本条优先**：那条授权的是"可以开团"，不是"可以不开访谈"。

用户说"快，直接开团，别问了"：仍然先复述三条假设（给谁用 / 算成功 / 硬约束，十秒），让他一句"对"就能走。只有明确说"什么都别问，照你理解做"才跳过，跳过时把假设写进合同的"不确定"栏。

- 每题给 2–4 个候选，并写出我的猜测，让用户只需回"对"或"不是，是 X"。
- **不设问数上限。** 停的条件只有三个，任一满足就停：我能预测你下一句；这个问题已经不会改变我的做法；你说"够了"。
- 自查：连续三问都没改变任何决定，说明我在浪费你时间。停，剩下按猜测写进合同的"不确定"栏。
- 缺哪类问哪类，别按固定顺序走完：
  1. 这东西**给谁用**（自己看 / 给别人看 / 上线）
  2. 怎样算**做成了**（说出一个能看见的结果）
  3. **硬约束**（不改哪些、必须先兼容什么、只能用什么）
  4. **还有什么我不确定**（让用户补充他没说但一定在意的事）
- 用户说"就按你理解的做"时，把我的理解复述成三条假设，让他确认或否掉，然后开工。

## 二、需求合同

问完立刻写一份合同，五到八行，进 `agent_teams_create` 的 description：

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
