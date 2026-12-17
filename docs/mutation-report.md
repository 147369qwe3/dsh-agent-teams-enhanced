# 门禁变异测试记录

日期：2026-12-17。目的：回答一个问题 —— 现有门禁测试，到底能不能抓住「判定被改错」？不做这一步就改门禁，等于在没有网的情况下翻跟头。

## 方法

变异测试的标准做法是「故意改坏一行，看测试是否报警」。这里有一个本地事实必须先说清：

**测试脚本 import 的是编译产物**，不是源码。`scripts/quality-gates-independent-review.test.mjs:6` 就是 `from '../lib/quality-gates.js'`；`lib/` 被 git 跟踪（213 个文件，其中 90 个 js），`.gitignore` 只忽略 `node_modules/`、`*.tsbuildinfo`、`.DS_Store`、`.agent-teams/`、`/artifacts/harness-0.2.1-rc.1/`、`*.log`。

所以只改 `src/*.ts` 再跑测试，**一个字节都不会变**：第一次试跑 8 个变异全部「漏抓」，原因就是这个，不是测试太弱。要让变异生效只有两条路 —— 改 `lib/` 里的产物，或者改 `src/` 后先 `tsc`。本记录采用前者，改完立即用原文还原，每轮结束核对 `git status --short` 为空。

电池（16 个文件，实测 6.3 秒，基线全绿）：11 个 `quality-gates-*.test.mjs`，加 `quality-loop-summary`、`archive-summary`、`rerun-checks`、`delivery-gates-followup`、`four-part-delivery`。

## 结果

| 变异 | 位置 | 把什么改坏 | 结果 | 抓住它的测试 |
|---|---|---|---|---|
| M1 | `src/qg-delivery.ts:132` | 承接复跑只认 `repair` → 改成认 `review` | 抓住 | `CORE-A: a failed write superseded by a completed repair may be reviewed; an active one may not` |
| M2 | `src/qg-delivery.ts:156` | 未解决门只算 `failed` → 改成「非 completed」 | **漏抓** | 无（见缺口一） |
| M3 | `src/qg-delivery.ts:135` | requirements 轮次 `>` → `>=` | **漏抓** | 无（见缺口二） |
| M4 | `src/qg-create-completion.ts:150` | repair 不再要求至少一条 `sourceFindingId` | **漏抓** | 无（见缺口三） |
| M5 | `src/qg-create-completion.ts:158` | repair 的来源不再限于写入类任务 | 抓住 | `F5: a repair must fix an implementation or a repair, never a verdict` |
| M6 | `src/qg-create-completion.ts:188` | repair/review 可以依赖 failed/cancelled 上游 | 抓住 | `CORE-A`（同上，另一条断言） |
| M7 | `src/qg-create-completion.ts:280` | 去掉「无 verdict 不许完成」 | 漏抓，但不是洞 | 下一行 `verdict !== 'pass'` 仍然拦得住 |
| M8 | `src/qg-create-completion.ts:133` | rerun_checks 下空 verify 链也放行 | 抓住 | `rerun_checks teams cannot create a verification task with an empty verify chain` |

结论：8 个里 4 个被抓住，3 个是真缺口，1 个是双保险（M7 拆掉一道还有第二道，没有开洞）。
三个缺口已补测（见下节「补测落点」），补完后这三个变异点再变一次会被测试挡住。

## 三个覆盖缺口（已于 2026-12-17 补测）

**缺口一 · 取消的门被当成未解决。** `unresolvedGates` 只把 `status === 'failed'` 的门算作「未解决」。变异后 `in_progress` 和 `cancelled` 也会被算进去。后果是团员被中途取消的验证任务会一直压着交付，而且报出来的理由是「有未解决的门」，看不出那门已经作废。建议补一条断言：一个 `cancelled` 的 verification 不出现在 `unresolvedGates` 里，`in_progress` 的也不出。

**缺口二 · 同轮 requirements 被当成承接。** 承接判定要求后续 requirements 的 `round` 比被承接的那道**更大**。改成 `>=` 后，同一轮新起的 requirements 就能把一道红灯抹掉 —— 这正是我们在 bug A 里要防的那类「换个形状重新开一张就假装解决了」。建议补一条断言：`round` 相同的 requirements 不算承接。

**缺口三 · 空壳 repair 无测试。** 契约要求 repair 必须带 `sourceTaskId` 和至少一条 finding。把 finding 要求删掉，16 个文件的电池一声不响。这意味着「修了什么」这件事目前可以空着交差。建议补一条断言：只有 `sourceTaskId`、没有 `sourceFindingIds` 的 repair 必须被拒，并且错误文案要说明缺的是 finding。

### 补测落点

| 缺口 | 测试 | 断言要点 |
|---|---|---|
| 一（M2） | `scripts/quality-gates-repair-wiring.test.mjs:351` `gap 1: a cancelled or in-progress verification is not an unresolved gate` | `cancelled` / `in_progress` / `claimed` 三种门都不进 `unresolvedGates`，只有 `failed` 进（`:358-362`） |
| 二（M3） | `scripts/quality-gates-repair-wiring.test.mjs:369` `gap 2: a requirements task of the same round does not take over a failed requirements gate` | 同轮 requirements 不解除红灯，只有 round 更大才解除（`:381-391`） |
| 三（M4） | `scripts/quality-gates-repair-scope.test.mjs:204` `gap 3: a shell repair (sourceTaskId only) is refused, naming both legitimate sources` | 只带 `sourceTaskId` 的 repair 被拒，错误文案同时点出 `sourceFindingId` 与 `sourceGateTaskId`（`:215-217`） |

## M7 为什么不算缺口

`validateCompleteUpdate` 里是两道判断连着写：先 `verdict === undefined` 返回错误，再 `verdict !== 'pass'` 返回错误。拆掉前一道，`undefined !== 'pass'` 照样拦。属于防御式冗余，删一道不影响正确性。真要清理，是删掉其中一道的重复，而不是补测试。

## 局限（写清，免得被当成保证）

- 变异都在 `lib/` 上做，测的是**产物**的行为；`src/` 与 `lib/` 是否会漂移，靠 `clean-build` 的产物指纹与 `verify`，不靠本记录。
- 只做了单行文本变异，没做语义级变异（比如把整个函数换成恒真）。8 个样本是小样本，不能推出「门禁整体抗变异」。
- 电池只覆盖 16 个文件，不是全部 94 个测试脚本；`domain-*`、`client-*` 这些没有参与。
- 三个缺口在 bug A（`sourceGateTaskId`）那一步一起补了测试，落点见上表；本节的变异结论是按补测**之前**的电池得出的，不因补测而失效——它记录的正是「当时电池拦不住」这件事。
- 补测只覆盖这三处断言，不代表 8 个变异点之外的门禁行为也被同样的电池守住。
