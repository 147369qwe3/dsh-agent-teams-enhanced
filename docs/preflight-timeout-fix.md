# 组队前讨论为什么一直超时：证据、根因与修复

> 结论先行：不是网络或模型不可用，是插件自己给规划调用设了 60 秒**总墙钟**，超时后不重试、不保留另一路已完成的提案，还把失败账本按 goal 原文锁死。四处叠加，才表现成"永远超时、超时后也退不出来"。
> 基线版本：`0.1.30-enhanced.19`，修复落在 `.20`。

## 1. 实测时间线

同一台机器、同一套模型路由，调用 `agent_teams_preflight_discuss` 的墙钟耗时（tool-call 发出 → tool-result 返回，逐条从会话记录算出）：

| 时间（本地） | 会话 | 耗时 | 结果 |
|---|---|---|---|
| 12-05 15:07 | `session-2a02b44c`（D:\dsh开发） | 43.6 s | 成功 |
| 12-05 19:07 | 同上 | 81.0 s | 成功 |
| 12-05 21:01 | 同上 | 60.0 s | 超时 |
| 12-05 22:44 | 同上 | 60.0 s | 超时 |
| 12-05 22:45 | 同上 | 59.1 s | 成功（离墙钟只差 0.9 s） |
| 12-06 00:31 / 00:47 / 00:48 / 00:58 | `session-9b9a0a45`（机械选型） | 60.013–60.023 s | 四次全超时 |

81 秒能成功，说明两路提案并行、整合串行，总时长本来就可能超过 60 秒；59.1 秒成功，说明单次调用经常贴着上限跑。0.013–0.023 秒的"超时"是本地 `setTimeout` 触发，不是网络断开。

## 2. 根因（逐条带源码）

1. **超时算的是总墙钟，不是"卡住多久"。** `src/tool-preflight-discuss.ts:128-130` 在发请求前启动计时器，`timeoutMs = config.preflightTimeoutMs ?? 60000`，模型照常思考也会被切断。
2. **失败不重试。** 旧代码 `callOnce` 一次即定生死，一次 5xx、一次流中断就是整个讨论失败。
3. **一路失败就丢掉另一路。** `results` 里任一 `error` 或空串，直接返回 `discussion_failed`，把已经拿到的另一份完整提案降级成"未完成的讨论草稿"。
4. **失败账本按 goal 原文匹配。** `tool-preflight-discuss.ts:65-66` 与 `:48-49` 要求重试/放弃时 goal 字符串逐字相同，模型复述目标时改个标点就永久卡住。同一会话里 10 次调用有 9 次撞在这三条报错上。
5. **推理档与 token 预算错配。** 旧代码只传 `maxTokens: Math.ceil(8000/4) = 2000`，不传 `reasoningEffort`，于是按住默认最高档推理；多数 OpenAI 兼容实现把推理 token 计入 `max_tokens`，2000 的数字连草稿都挤不出来。四次超时里 16:59 那次单模型调用 60 秒零文本，就是这一条。

## 3. 开源同类怎么设

| 项目 | 单次调用超时 | 重试 | 备注 |
|---|---|---|---|
| openai-python `_constants.py` | `600 s` 总时长 + `5 s` connect | 2 次，0.5→8 s 退避 | 官方 SDK 默认值 |
| litellm `constants.py` | 未传时按 `600 s`（`DEFAULT_REQUEST_TIMEOUT_SECONDS = 6000.0` 作哨兵） | 2 次（`DEFAULT_MAX_RETRIES`），路由 fallback 5 层 | 重试与换路由是库级能力 |
| MetaGPT `configs/llm_config.py` | `timeout = 600` | 无内置重试 | 规划阶段同样是长调用 |
| OpenHands | `LLM_NUM_RETRIES = 4`，5→30 s 退避 | 有 | 文档写明重试预算 |
| LangGraph | 框架不管调用超时 | — | 批准用 `interrupt()` + checkpointer，同一次 run 内可无限期等待 |
| ChatDev v1.1.6 | 无单次超时 | — | 只有 `chat_turn_limit = 10` 兜整体轮数 |

三条可迁移的做法：60 秒比主流小一个量级；重试是默认而非可选项；"等人批准"应该是可恢复状态，不该靠一次 HTTP 调用一直挂着。

## 4. 改了什么

配置项（`src/index.ts`，全部有默认值，老部署无需改配置）：

| 键 | 旧默认 | 新默认 | 含义 |
|---|---|---|---|
| `preflightTimeoutMs` | 60000 | 300000 | 单次调用的总墙钟上限 |
| `preflightIdleMs` | 无 | 150000 | 连续这么久没有新 token 才判卡死 |
| `preflightMaxChars` | 8000 | 8000 | 每条提案/整合结果的可见字符上限 |
| `preflightMaxTokens` | 由字符数推算（2000） | 6000 | 独立 token 预算，留出推理开销 |
| `preflightAttempts` | 无（不重试） | 2 | 单次调用最多尝试次数，0.5→8 s 退避 |
| `preflightReasoningEffort` | 无（按模型默认） | `low` | 规划任务用的推理档；适配器不支持时自动跳过 |

行为改动（`src/tool-preflight-discuss.ts`）：

- 空闲计时器每收到一个 chunk 就重置，卡死与"慢但在动"分开判；两个计时器都终止同一 `AbortSignal.any`。
- 失败按路线重试，任一阶段 `exec.signal` 中止立即停止重试，不重复计费。
- 只要有一路提案成功就继续整合，缺的那一路写进 `unresolved`，不再丢弃已完成的草稿。
- 账本键改成归一化指纹（小写、折叠空白与标点），重试与放弃不再要求 goal 逐字相同；`approve_plan` 仍然要求计划文本精确匹配。
- 清理时对 `iterator.return()` 只等 250 ms，避免忽略取消的 provider 把工具挂住。

## 5. 没做与回滚

- 未做（P1）：整合阶段失败时降级返回"最好的一份草稿"；长调用心跳。现有失败分支仍保留两份原件，够排查。
- 回滚：把 `preflightTimeoutMs` 等键从 profile 配置里删掉即回到默认；代码层面回滚本次提交。
- 真实耗时没有变化——改的是判定阈值和失败处理，不是让模型变快。

## 6. 验证

- `node --test scripts/preflight-discuss.test.mjs`：20 项全过，新增空闲超时、瞬时失败重试、部分成功、goal 指纹漂移四个用例。
- `pnpm verify:consult`：50 项全过。
- `pnpm verify`：整链结果见提交说明。
