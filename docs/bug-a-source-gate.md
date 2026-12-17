# Bug A：失败验证任务的 repair 承接

## 问题

失败的 verification/integration 任务可能没有发布 findings。原先 repair 的创建契约只接受 `sourceTaskId + sourceFindingIds`，因此这类失败没有合法的 repair 输入；直接再派一个 implementation 或 verification 任务也不会关闭失败门，交付状态会一直卡在 failed gate。

## 规则

repair 仍然必须有 `sourceTaskId`，且 source 只能是 implementation 或 repair。它现在有两条互斥的事实来源：

- `sourceFindingIds`：修复一个 gate 发布的 findings；
- `sourceGateTaskId`：承接一条实际存在、kind 为 verification 或 integration、status 为 `failed` 的 gate。

`sourceGateTaskId` 是新增字段，不替代 `sourceTaskId`。这样既保留写入任务的 lineage/review 约束，也让无 finding 的失败验证可以获得后续 repair。该字段同时进入持久化读取校验与 delivery 图判断：只有 repair 明确指向 failed gate，`unresolvedGates` 才会把它视为 follow-up。

## 拒绝条件

门禁判定严格度没有放宽：

- gate 不存在、kind 不是 verification/integration、状态不是 `failed`，创建都会拒绝，并在错误中指出具体 gate 和状态；
- 只有 `sourceTaskId` 的空壳 repair 仍然拒绝；
- repair 不能依赖 failed/cancelled 任务，否则永远无法 claim；
- requirements 的后续承接仍要求严格更大的 round，同轮任务不能清除失败门。

## 测试证据

`scripts/quality-gates-repair-wiring.test.mjs` 覆盖了无 finding 的承接、gate 存在性/kind/status、delivery 清灯与错误替代形状，以及 mutation 报告的 M2/M3；`scripts/quality-gates-repair-scope.test.mjs` 覆盖了 M4 的空壳 repair 拒绝和既有 AC4 拒绝路径。对 `lib/` 做 mutation drill 时，四个变异均先使对应测试失败，恢复实现后全部通过。

