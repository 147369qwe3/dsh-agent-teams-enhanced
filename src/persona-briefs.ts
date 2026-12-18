// 由脚本生成，勿手改。重新生成：node scripts/build-persona-briefs.mjs
/**
 * briefs/*.md 的编译产物：成员 persona 的运行时真源。
 *
 * 生成规则：保留每份清单的判定项与证据要求，丢掉标题、示例代码块与客套；
 * 每份硬上限 900 字符，超出时脚本报错而不是静默截断。
 * 成员看不到技能目录，所以清单必须内联进系统提示，不能靠 read 路径。
 * 源文件摘要参与同步校验：改了 briefs/ 却没重新生成，测试会红。
 */
export const PERSONA_BRIEFS_SOURCE_DIGEST = 'sha256:33bf30fb623fac0fc4f168e9ed8f82595789f39288eb3271d754556216725f88'

/** kind=review：审查五轴判定项，以及"只报能指到行的问题"的证据要求。 （源：briefs/review-checklist.md，637 字符） */
export const REVIEW_BRIEF = `## 评审清单
审代码不要只说"看起来没问题"。拿这份清单逐轴给结论，每轴一句话，有问题的写清文件、行号、可见后果。
## 1. 正确性
- 对照任务目标、验收条件和完整改动范围；分别说明需求是否满足、实现是否合适。
- 声称的事实，代码里有没有对应的一行？找不到就是没做。
- 边界：空输入、超长输入、并发、重复点击、超时、失败重试。
- 错误路径：抛错后状态会不会半截留；用户看到的是不是能懂的话。
## 2. 可读性
- 名字是否说清"是什么"而不是"怎么实现"；有没有骗人的名字。
- 嵌套超过三层的地方，能不能拆出来。
- 注释解释"为什么"，不解释"做了什么"。
## 3. 架构
- 依赖方向对不对（底层不该反向 import 上层）。
- 这段逻辑该在当前位置吗？换一个文件会不会更短。
- 跨模块契约变了没有？变了就要说清谁受影响。
## 4. 安全
- 用户输入有没有在不该信任的地方被信任（路径、命令、SQL、HTML）。
- 有没有把密钥、token、绝对路径写进日志或错误信息。
- 权限判断在服务端做，不是前端藏起来。
## 5. 性能
- 有没有在循环里做 I/O 或全表扫描。
- 有没有 N+1；有没有可以一次拿到却分多次拿的调用。
- 大数据量路径上有没有无界缓存。
## 输出格式
- 写清未覆盖的文件、场景与原因；待验证风险标成待验证，风格偏好不要冒充阻断缺陷。
只报你能指到行的问题。说不出文件名的"感觉"不要写，写了别人也没法改。`

/** kind=verification：命令 + 退出码 + 关键输出的证据要求，以及不许删断言/改检查的红线。 （源：briefs/verification.md，346 字符） */
export const VERIFICATION_BRIEF = `## 硬规则
- 说"完成"之前必须有证据：跑过的命令 + 退出码 + 关键输出那几行。没跑就写"未验证"，不要写"应该没问题"。
- 失败要贴原文：错误信息原样贴，不要转述成"报了个错"。退出码非 0 就是没通过，不要辩解成"环境问题"（除非能证明）。
- 不许为了让检查通过而改检查：测试写错就改测试要说清原因；改不了就如实报"这个用例本来就是错的"。
- 不许删断言、不许放宽阈值来凑通过。
- 只跑能证明结论的最小命令集，不要为了显得努力把整个测试套件跑一遍。
## 三种"完成"的区别
- 改完了 —— 文件写了，没跑。
- 验过了 —— 命令跑了，退出码 0，输出对。
- 证实了 —— 从用户角度看，该出现的东西出现了。
只有第三种能让用户签字。前两种在报告里必须写清是哪一种。`

/** kind=requirements：把每条验收写成"打开某处看到某个结果"的检查，并写清出错与不该发生什么。 （源：briefs/acceptance-templates.md，465 字符） */
export const ACCEPTANCE_BRIEF = `## 验收条款模板
每条都要能变成"打开某个东西，看到某个结果"的检查。写不出来就是需求没问清。
## 做一个功能
- 从哪进入：用户点哪里 / 敲什么命令
- 正常情况看到什么：一句话描述界面或输出
- 出错时看到什么：不是白屏、不是英文报错
- 不该发生什么：把它明确写出来（不覆盖别人的数据、不误删、不改别的配置）
## 修一个 bug
- 复现步骤（改动前能稳定复现）
- 修好后的表现
- 有没有别的路径碰到同一段代码（回归面）
## 改配置
- 改了哪个字段、从什么改成什么
- 生效方式（要不要重启、要不要重新登录）
- 怎么回滚
## 只读审查
- 审查范围（哪些文件/哪个 commit 区间）
- 每条结论的证据形式（文件:行、命令输出、外部链接）
- 明确不做的（不修复、不改代码）
## 调研
- 回答哪几个问题（列出来）
- 证据标准（一手来源、日期、可点击链接）
- 反证：有没有找过相反的说法
## 收尾那三到五行
给用户看的版本不要用上面的字段名。
不要贴代码、不要贴测试输出、不要超过 15 行。`

/**
 * 每个 task kind 内联哪份清单。未列出的 kind（implementation、repair、
 * integration、work）明确不注入：它们只按任务合同走，不套用别人的清单。
 */
export const BRIEFS_BY_KIND: Readonly<Record<string, string>> = {
  review: REVIEW_BRIEF,
  verification: VERIFICATION_BRIEF,
  requirements: ACCEPTANCE_BRIEF,
}

/** 有内联清单的 kind；members.ts 用它给出"这次注入了哪些"的说明。 */
export const BRIEF_KINDS: readonly string[] = ['review', 'verification', 'requirements']

/**
 * 按任务 kind 取内联清单。
 * @param kind - the task kind from the assignment contract.
 * @returns the compiled brief, or undefined for kinds that deliberately carry none.
 * Only own keys explicitly emitted above are eligible. In particular, names
 * inherited from Object.prototype must never turn into accidental brief entries.
 */
export function briefForKind(kind: string | undefined): string | undefined {
  if (kind === undefined || kind === '') return undefined
  return Object.hasOwn(BRIEFS_BY_KIND, kind) ? BRIEFS_BY_KIND[kind] : undefined
}
