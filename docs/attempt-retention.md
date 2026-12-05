# 唤醒后保留 attempt 号（A2）

对应上游 0.1.31 的两条修复：

- `Preserve a member's current task attempt when guidance wakes it, so a status poll cannot deliver the same task again. [#345]`
- `Notify the captain once when a member goes idle with an unfinished attempt. [#301]`

本仓库的实现口径、修复点与回归在 `docs/upstream-alignment-r2.md` §3；这份文档只记录落地后的可见行为、边界和验证方式。

## 1. 可观察口径

调度器是否"保留 attempt"不能只看进程内的 `parkedAttempts`，那个 Map 在每个 scheduler 实例里各有一份，测试和用户都看不到。可见口径是 durable 记录：

- **A2-1**：成员在 attempt 未终结期间被唤醒（guidance、status 轮询、任何 kick），以下三处必须与首次派工时一致：
  1. `agent_teams_status` 返回的 `tasks[].attempt` / `attempt_id`；
  2. 任意 kick 之后的 `team.json`；
  3. 派工提示词里的 `Attempt: N` / `Attempt id: X`。
  正常情况没有新派工，所以 dispatch 次数为 0；只有新进程或新 scheduler 实例第一次观察到该 attempt 时，允许一次冷恢复（见 §5）。
- **A2-2**：captain 邮箱里 `parked-attempt:` 前缀的消息，对同一个 `(memberId, taskId, attemptId)` 至多一条。重复 idle 边、重复 kick、进程重启都不产生第二条；attempt 变了才允许再发一条。

唯一的状态来源是 `team.json` 里的 `task.attempt` / `task.attemptId`。`beginTaskAttempt` 是唯一会自增 attempt 的地方，而它只在调度器决定派工（ticket）时调用；纯唤醒（邮箱 steers、guidance）走 `deliverToMember` 或 `config.dispatch(..., 'steer')`，不经过它。

## 2. 根因

`parkedAttempts`（`src/scheduler.ts:334`）是"这个成员还有一个 parked attempt"的进程内标记：

- idle 边写入（`syncMemberStatus`，`src/scheduler.ts:721-722`）；
- kick 派工时按 `recoverOwned` 读取或改写（`:424`、`:483-484`）。

0.1.30 在 running 边把标记删掉：

```ts
} else {
  parkedAttempts.delete(agent.id)   // pre-fix
}
```

guidance 唤醒会让成员经历一次 running 边。只要之后没有新的 idle 边（成员还开着或 handle 已被 dispose），标记就没了；下一次 kick 把"成员仍有 open attempt"判成 `recoverOwned`，`beginTaskAttempt` 于是 attempt 1→2、换新 attemptId、同一任务被重新派一遍。`agent_teams_status` 内部会 `kickTeam`（`src/tool-status.ts:40`），所以用户轮询一次状态就可能触发。

探针（`docs/upstream-alignment-r2.md` 附录 A）复现：

| 场景 | attempt | attemptId | dispatch |
| --- | --- | --- | --- |
| B：idle→running→（无新 idle 边）→kick，修复前 | 2 | 新 UUID | 1（提示词 `Attempt: 2`） |
| D：同 B，用测试 loader 去掉 running 边的 delete | 1 | `attempt-A` | 0 |

## 3. 修复

**F1，保留标记**（`src/scheduler.ts:742` 附近）：running 边不再删除 `parkedAttempts`，只留注释说明 guidance 可能唤醒成员而不替换 parked attempt。idle 边和派工时的写入逻辑不变。

**F2，只通知一次**（`src/scheduler.ts:615` 的 `notifyParkedAttempt`）：idle 边在 `kickMember` 之后调用。锁内判定：

- team 存在且未 halted / 未 staged；
- 成员仍是 `idle`、不在 stopping；
- 该成员仍有 claimed/in_progress 任务，且有 `attemptId`；
- 这个 attemptId 与 `parkedAttempts` 里的标记一致，且任务不在 `reassigning`。

邮件 id 由 `(memberId, taskId, attemptId)` 序列化得到（`parked-attempt:[...]`），发信前先读 captain 邮箱，同 id 已存在就直接返回——去重靠 durable 邮箱，不靠进程内状态，所以进程重启也不会重复。

`steer` 在 team lock 外调用（`mailboxPrompt` 收到的 receipt 一并传给 `steerCaptainReport`）。成功则锁内 `markMailboxDelivered`，失败则 `releaseMailboxDelivery` 保留 pending，下一轮 idle 或成员回合还能读到。事件侧同时发一条 `agent-teams/message-sent`。

`syncMemberStatus` 末尾（`src/scheduler.ts:751`）把两步包在同一个 `if (status === 'idle')` 里，`kickMember` 抛错时给 warning，不影响其余状态同步。

## 4. 回归矩阵

`scripts/attempt-retention.test.mjs` 用临时工作区、真实 `team.json` 与邮箱文件，驱动假的 `agent/status` 事件：

| 用例 | 钉住的行为 | 关键断言 |
| --- | --- | --- |
| R1（`:155`） | idle 边 park 后 running 边、handle dispose、再 kick | attempt 1、`attempt-A`、dispatch 0 |
| R2（`:172`） | idle→running→idle→kick（原有保护） | attempt 1、dispatch 0 |
| R3（`:190`） | park 后连续 kick 两次 | attempt 不变、dispatch 0、通知 1 条 |
| R4（`:207`） | 同一 attempt 再来一次 idle 边 | 仍 1 条，id 不变 |
| R5（`:223`） | attempt 改为 2、`attempt-B` 后 idle 边 | 第 2 条，两条 id 不同 |
| R6（`:246`） | 新 scheduler 实例冷恢复 | 第一次 kick attempt 2、dispatch 1；第二次不再增 |
| R7（`:260`） | 任务 completed（终态）后 idle 边 | 无通知、无 dispatch |
| R8（`:277`） | `reassigning = true` 后 idle 边 | 无通知 |
| R9（`:291`） | steer 成功 | 恰好 1 次 steer、`deliveredAt` 有值、`readPendingMailbox` 空、receipt 含 `[Source task t1, attempt_id attempt-A` |
| R9b（`:310`） | steer 抛错 | `deliveryClaimedAt` 为空、消息仍在 `readPendingMailbox` |

变异验证（临时 loader 改 `lib/scheduler.js`，不提交）：

- 只把 running 边的 `parkedAttempts.delete(agent.id)` 加回去：R1 失败（attempt `2`，期望 `1`），其余 9 项通过——R1 确实抓的是旧 bug。
- 只删 `notifyParkedAttempt` 调用：R1、R2、R3、R4、R5、R9、R9b 失败（依赖通知的同步点等不到消息），R6、R7、R8 通过——通知断言不是空跑。

运行：

```sh
corepack pnpm build
node --test scripts/attempt-retention.test.mjs
```

`package.json` 里的 verify 接线由集成收口负责，本阶段不动。

## 5. 边界

- **冷恢复只发生一次**：进程重启后 `parkedAttempts` 为空，第一次 kick 会把 attempt 自增一次并正常派工（R6）。之后标记就位，不会继续加。这是"新进程看不到旧标记"的已知代价，不是反复旋转。
- **不通知的情形**：任务已进入终态；任务在 `reassigning`；成员已不是 idle；team 已 halt/stage；成员没有 open attempt。
- **captain 不在线**：通知留在邮箱 pending，等 captain 下次回合；不会因为 steer 失败而重复发。
- **同一 attempt pool 里再派工**：调度器决定派新任务时仍走 `beginTaskAttempt`，attempt 自增，属正常语义。
- **没改的文件**：`src/members.ts`、`src/tool-claim-task.ts`、`src/tool-update-task.ts` 在本轮实现中未改动——`steerCaptainReport`、`deliverToMember` 已满足需要；若后续要改 lead 解析或消息体，先更新本文档的追踪表。
