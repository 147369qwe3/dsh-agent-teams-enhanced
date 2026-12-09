// Stage 2「四段式交付 + 未决项覆盖」（docs/research-2026-12-05.md:93，
// docs/research-2026-12-04.md:100-101）。
//
// 这一层要解决的问题：团队的收尾以前只报「一句话阻塞原因」，于是低/中级
// finding、被排除的异常、范围缺口在一次 review pass 之后就从最终总结里消失
// ——读者看到「Delivery: ok」，却看不到那条被标了接受风险的 finding。
//
// 覆盖：
//  1. 四段固定（结论 / 依据 / 未决点 / 待用户决定），顺序不变，每段不为空；
//  2. 未解决的低/中 finding 必然出现在未决点，并带一个去向
//     （接受风险 / 推迟并有负责人 / 阻断交付 / 已修复并复核），无负责人写「未指派」；
//  3. 异常也有去向：halted / escalated / cancelled 的写审计缺口 / 评审范围缺口；
//  4. 高/blocker 仍是硬阻断，Delivery 不报 ok，结论文本指名到任务；
//  5. 「本次无未决项」必须带三个现算计数，且手改 team.json 伪造不出来；
//  6. 不新增持久化字段：报告是纯函数产物，team 记录一个字节都不变。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir } from '../lib/state.js'
import { canDeclareDelivery, deliveryReport } from '../lib/qg-delivery.js'
import { findingRevision } from '../lib/qg-findings.js'
import { renderStatus } from '../lib/tools-profile.js'

const noop = () => {}
const OK_CMD = `"${process.execPath}" -e "process.exit(0)"`
const NOW = 1_700_000_000_000
const AUDIT = { artifacts: [{ path: 'src/a.ts', present: true, sha256: 'aa' }] }

const implementation = (overrides = {}) => ({
  id: 't1',
  subject: 'implement a',
  kind: 'implementation',
  status: 'completed',
  assignee: 'worker-a',
  attempt: 1,
  dependencies: [],
  acceptance: ['works'],
  acceptanceResults: [{ criterion: 'works', status: 'passed', evidence: 'probe' }],
  verify: [OK_CMD],
  commandsRun: [{ command: OK_CMD, status: 'passed' }],
  inScope: ['src/a.ts'],
  changedPaths: ['src/a.ts'],
  writeAuthors: ['worker-a'],
  writeAuthorsComplete: true,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
})

const review = (overrides = {}) => ({
  id: 't2',
  subject: 'review a',
  kind: 'review',
  status: 'completed',
  assignee: 'reviewer',
  attempt: 1,
  dependencies: ['t1'],
  acceptance: ['judged'],
  verdict: 'pass',
  reviewedTaskId: 't1',
  reviewedAttempt: 1,
  reviewedArtifacts: [{ path: 'src/a.ts', present: true, sha256: 'aa' }],
  createdAt: NOW + 1,
  updatedAt: NOW + 1,
  ...overrides,
})

const teamOf = (tasks, overrides = {}) => ({
  id: 'four-part',
  name: 'four-part',
  captainSessionId: 'captain',
  createdAt: NOW,
  taskSeq: tasks.length,
  // A verdict only counts when its reviewer is a known member, and a finding is
  // only closed by a review of its exact target attempt: both need a roster.
  members: [
    { id: 'm-worker-a', name: 'worker-a', role: 'developer', status: 'idle', joinedAt: NOW },
    { id: 'm-reviewer', name: 'reviewer', role: 'reviewer', status: 'idle', joinedAt: NOW },
    { id: 'm-worker-b', name: 'worker-b', role: 'developer', status: 'idle', joinedAt: NOW },
  ],
  tasks,
  ...overrides,
})

const lineOf = (report, destination) => report.open_items.find((item) => item.destination === destination)

// 1. 四段固定、顺序固定、每段不为空；「本次无未决项」带三个现算计数。
//    走真实的 agent_teams_status（team.json → audit → 四段），不是直接喂报告。
test('status renders 结论 / 依据 / 未决点 / 待用户决定 in fixed order', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-teams-four-part-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const definitions = new Map()
  const captain = {
    id: 'captain-four-part',
    status: 'idle',
    session: { header: { cwd: root }, events: [], append: noop },
    options: { provider: 'mock-provider', model: 'mock-model' },
  }
  captain.session.requestHeader = () => ({ config: { provider: 'mock-provider', model: 'mock-model' } })
  const ctx = {
    on: () => noop,
    effect: (setup) => setup(),
    logger: { warn: noop, debug: noop },
    tools: { register: (definition) => definitions.set(definition.name, definition) },
    agents: { get: (id) => (id === captain.id ? captain : undefined), list: () => [captain] },
    llm: {
      resolveCallConfig: async (request) => request,
      listModels: async () => [{ id: 'mock-model' }],
      listProviders: () => [{ id: 'mock-provider' }],
    },
    subagents: { followup: async () => {}, registerContinuableSetup: () => noop },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 1, maxMembers: 8, profiles: {} })
  // 真实字节：review 的 reviewedArtifacts 必须绑上 workspace 里真实的 sha256，
  // 否则 audit 判不出「同一个 revision」，报告会走另一条分支。
  await mkdir(join(root, 'src'), { recursive: true })
  const bytes = 'export const a = 1\n'
  await writeFile(join(root, 'src', 'a.ts'), bytes)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const team = teamOf([
    implementation(),
    review({ reviewedArtifacts: [{ path: 'src/a.ts', present: true, sha256: digest }] }),
  ], {
    captainSessionId: captain.id,
    members: [
      { id: 'm-worker-a', name: 'worker-a', role: 'developer', status: 'idle', joinedAt: NOW, provider: 'mock-provider', model: 'mock-model' },
      { id: 'm-reviewer', name: 'reviewer', role: 'reviewer', status: 'idle', joinedAt: NOW, provider: 'mock-provider', model: 'mock-model' },
    ],
  })
  await createTeamDir(join(root, '.agent-teams'), team)
  const status = await definitions.get('agent_teams_status').execute({}, { agent: captain, signal: new AbortController().signal })
  assert.equal(status.delivery.ok, true, 'the fixture must be a declarable delivery')
  assert.deepEqual(Object.keys(status.delivery_report), ['conclusion', 'evidence', 'open_items', 'resolved_items', 'open_summary', 'user_decisions', 'counts'])
  assert.equal(status.delivery_report.open_summary, '本次无未决项（已核查：2 个任务 / 0 条 finding / 0 个异常）')
  assert.deepEqual(status.delivery_report.counts, { tasks: 2, findings: 0, exceptions: 0 })
  assert.deepEqual(status.delivery_report.user_decisions, ['本次无待用户决定'])
  assert.ok(status.delivery_report.evidence.length > 0, '依据 must never be an empty section')
  assert.match(status.closing, /agent_teams_delete/u)
  assert.match(status.closing, /结论 \/ 依据 \/ 未决点 \/ 待用户决定/u)

  const text = definitions.get('agent_teams_status').output.render({}, status).map((part) => part.text).join('\n')
  const at = (needle) => text.indexOf(needle)
  assert.ok(at('Delivery: ok') >= 0)
  assert.ok(at('  结论: ') >= 0, 'the 结论 section must render')
  assert.ok(at('  依据:') > at('  结论: '))
  assert.ok(at('  未决点: ') > at('  依据:'))
  assert.ok(at('  待用户决定: ') > at('  未决点: '))
  assert.match(text, /本次无未决项（已核查：2 个任务 \/ 0 条 finding \/ 0 个异常）/u)
})

// 2. 低 finding 标了接受风险：仍然出现在未决点，去向写「接受风险」，负责人写名字。
//    disposition 只是审计注记（types.ts:73），不改变 gate——所以这条 finding 依旧
//    挡着交付，四段式不得把它升级成「已接受即可交付」。
test('a risk-accepted low finding stays visible with destination 接受风险', () => {
  const finding = { id: 'f1', severity: 'low', problem: 'cosmetic naming', requiredFix: 'rename', disposition: 'risk-acceptance', dispositionReason: 'cosmetic only', resolved: false }
  const team = teamOf([implementation({ findings: [finding] }), review()])
  const result = canDeclareDelivery(team, AUDIT)
  assert.equal(result.ok, false, 'an unresolved finding still blocks the gate')
  assert.ok(result.blockers.some((blocker) => /unresolved \[risk-acceptance: cosmetic only\]/u.test(blocker)))

  const report = deliveryReport(team, result, AUDIT)
  assert.equal(report.open_items.length, 1)
  const row = report.open_items[0]
  assert.equal(row.destination, '接受风险')
  assert.equal(row.owner, 'worker-a')
  assert.equal(row.severity, 'low')
  assert.match(row.problem, /cosmetic naming/u)
  assert.match(report.open_summary, /^未决项 1 条（已核查：2 个任务 \/ 1 条 finding \/ 0 个异常）/u)
  assert.match(report.conclusion, /^交付不成立/u)
})

// 3. 中级 finding 标了推迟但没人负责：写「未指派」，并把「指定负责人」列进待用户决定。
test('a deferred medium finding without an owner shows 未指派 and needs a user decision', () => {
  const finding = { id: 'f2', severity: 'medium', problem: 'error path untested', requiredFix: 'add test', disposition: 'defer', dispositionReason: 'next round', resolved: false }
  const team = teamOf([implementation({ assignee: undefined, writeAuthors: ['worker-a'], findings: [finding] }), review()])
  const result = canDeclareDelivery(team, AUDIT)
  const report = deliveryReport(team, result, AUDIT)
  const row = lineOf(report, '推迟并有负责人')
  assert.ok(row !== undefined, 'the deferred finding must be listed')
  assert.equal(row.owner, '未指派')
  assert.ok(report.user_decisions.some((decision) => /没指定负责人/u.test(decision)))
  assert.match(report.open_summary, /^未决项 1 条/u)

  // 渲染层同样不得把负责人留空：一行里必须出现「负责人 未指派」。
  const text = renderStatus({
    team_name: 'four-part',
    viewer: 'captain',
    members: [],
    tasks: [],
    captain_inbox: [],
    member_inbox: [],
    member_inboxes: {},
    mailbox_warnings: [],
    mailbox_warning_count: 0,
    delivery: { ok: false, blockers: ['blocked'] },
    delivery_report: report,
  })
  assert.match(text, /- \[推迟并有负责人\] t1 attempt 1 · medium · 负责人 未指派: f2@/u)
})

// 4. 高 finding 未解决：硬阻断不变，Delivery 不报 ok，结论指名到任务。
test('an unresolved high finding is still a hard block named in the conclusion', () => {
  const finding = { id: 'f3', severity: 'high', problem: 'drops the second write', requiredFix: 'serialize', resolved: false }
  const team = teamOf([implementation({ findings: [finding] }), review()])
  const result = canDeclareDelivery(team, AUDIT)
  assert.equal(result.ok, false)
  assert.ok(result.blockers.some((blocker) => /t1 attempt 1 finding f3@/u.test(blocker)))

  const report = deliveryReport(team, result, AUDIT)
  assert.equal(lineOf(report, '阻断交付').severity, 'high')
  assert.match(report.conclusion, /t1/u)
  assert.equal(report.counts.findings, 1)
})

// 5. 被一次通过且覆盖当前字节的评审关闭的 finding：不是消失，而是标成「已修复并复核」。
test('a finding closed by a passing review is reported as 已修复并复核', () => {
  const finding = { id: 'f4', severity: 'low', problem: 'typo in message', requiredFix: 'fix typo' }
  const revision = findingRevision(finding)
  // 真实流程里，finding 活在 findingHistory 而不是 findings 里：resolved 事件
  // 从 observations 里排除，只由下面那条 review 的 resolves 认领。
  const observed = { eventId: 'e1', seq: 1, attempt: 1, at: NOW, actor: 'reviewer', action: 'observed', revision, finding: { ...finding, resolved: false } }
  const resolved = {
    eventId: 'e2', seq: 1, attempt: 1, at: NOW + 1, actor: 'reviewer', action: 'resolved', revision,
    finding: { ...finding, resolved: true, resolves: { taskId: 't1', attempt: 1, findingId: 'f4', revision } },
    resolvingReviewTaskId: 't2', resolvingReviewAttempt: 1,
  }
  const team = teamOf([
    implementation({ findingHistory: [observed] }),
    review({
      findingHistory: [resolved],
      findings: [{ ...finding, resolved: true, resolves: { taskId: 't1', attempt: 1, findingId: 'f4', revision } }],
    }),
  ])
  const result = canDeclareDelivery(team, AUDIT)
  assert.equal(result.ok, true, `a properly closed finding must not block delivery: ${result.blockers.join('; ')}`)

  const report = deliveryReport(team, result, AUDIT)
  assert.equal(report.open_items.length, 0)
  assert.equal(report.resolved_items.length, 1)
  assert.equal(report.resolved_items[0].destination, '已修复并复核')
  assert.match(report.resolved_items[0].detail, /closed by t2 attempt 1/u)
  assert.match(report.open_summary, /^本次无未决项（已核查：2 个任务 \/ 1 条 finding \/ 0 个异常）$/u)
  // 关闭的 finding 不会「凭空消失」：它出现在未决点段里，标着已修复并复核。
  const text = renderStatus({
    team_name: 'four-part',
    viewer: 'captain',
    members: [],
    tasks: [],
    captain_inbox: [],
    member_inbox: [],
    member_inboxes: {},
    mailbox_warnings: [],
    mailbox_warning_count: 0,
    delivery: { ok: true, blockers: [] },
    delivery_report: report,
  })
  assert.match(text, /- \[已修复并复核\] t1 attempt 1 · low: f4@[0-9a-f]+: typo in message; requiredFix: fix typo; closed by t2 attempt 1/u)
})

// 6. 异常也有去向：halted / escalated / cancelled 写审计缺口 / 评审范围缺口。
test('halted, escalated, cancelled-write and scope gaps all land in 未决点', () => {
  const cancelled = {
    id: 't3',
    subject: 'cancelled write',
    kind: 'implementation',
    status: 'cancelled',
    assignee: 'worker-b',
    attempt: 1,
    inScope: ['src/b.ts'],
    changedPaths: ['src/b.ts'],
    writeAuthors: ['worker-b'],
    cancelledWriteAudit: { state: 'residual-unknown', reason: 'the writer may have run' },
    createdAt: NOW + 2,
    updatedAt: NOW + 2,
  }
  const gapped = review({
    id: 't4',
    reviewedTaskId: 't1',
    reviewedAttempt: 1,
    reviewedGaps: [{ pattern: 'src/*.ts', reason: 'cap reached' }],
  })
  const team = teamOf([implementation(), review(), cancelled, gapped], { halted: true, escalated: true })
  const result = canDeclareDelivery(team, AUDIT)
  assert.equal(result.ok, false)
  const report = deliveryReport(team, result, AUDIT)
  const refs = report.open_items.map((item) => `${item.ref}|${item.category}|${item.problem}`).join('\n')
  assert.match(refs, /team\|exception\|团队处于 halted/u)
  assert.match(refs, /team\|exception\|团队处于 escalated/u)
  assert.match(refs, /t3\|exception\|cancelled implementation: write audit is unproven \(the writer may have run\)/u)
  assert.match(refs, /t4\|scope-gap\|t4 的评审范围未覆盖 src\/\*\.ts/u)
  assert.ok(report.open_items.every((item) => item.destination === '阻断交付'))
  assert.ok(report.user_decisions.some((decision) => /halted/u.test(decision)))
  assert.ok(report.user_decisions.some((decision) => /t3: 是否接受这次取消留下的未知写入风险/u.test(decision)))
  // workspace audit 的缺口也是未决点，而不是被当成干净读。
  const gappedReport = deliveryReport(team, result, { ...AUDIT, gaps: [{ pattern: 'src/a*.ts', reason: 'unreadable directory' }] })
  assert.ok(gappedReport.open_items.some((item) => item.ref === 'workspace audit' && item.category === 'scope-gap'))
})

// 7. 被后续完成写入接替的 cancelled 记录：显示为「已修复并复核」，不再算阻断。
test('a cancelled record superseded by a completed write is reported as 已修复并复核', () => {
  const cancelled = {
    id: 't3',
    subject: 'cancelled write',
    kind: 'implementation',
    status: 'cancelled',
    assignee: 'worker-b',
    attempt: 1,
    inScope: ['src/a.ts'],
    changedPaths: ['src/a.ts'],
    writeAuthors: ['worker-b'],
    cancelledWriteAudit: { state: 'residual-unknown' },
    createdAt: NOW + 2,
    updatedAt: NOW + 2,
  }
  const cover = implementation({ id: 't4', supersedes: ['t3'], dependencies: [] })
  const team = teamOf([implementation(), review(), cancelled, cover])
  const result = canDeclareDelivery(team, AUDIT)
  const report = deliveryReport(team, result, AUDIT)
  assert.ok(!report.open_items.some((item) => item.ref === 't3'), 'the covered record must not stay open')
  const row = report.resolved_items.find((item) => item.ref === 't3')
  assert.ok(row !== undefined)
  assert.equal(row.destination, '已修复并复核')
  assert.match(row.detail, /written again by t4/u)
  assert.equal(report.counts.exceptions, 1)
})

// 8. 三个计数从 state 现算：team 记录里就算被人塞了一份「本次无未决项」的假报告，
//    也不会被采信（报告是纯函数产物，读不到任何持久化字段）。
test('the three counts are computed from state and cannot be forged in the record', () => {
  const team = teamOf([implementation(), review(), { id: 't5', subject: 'w', kind: 'work', status: 'completed' }], {
    delivery_report: { counts: { tasks: 0, findings: 0, exceptions: 0 }, open_summary: '本次无未决项（已核查：0 个任务 / 0 条 finding / 0 个异常）' },
  })
  const snapshot = JSON.stringify(team)
  const result = canDeclareDelivery(team, AUDIT)
  const report = deliveryReport(team, result, AUDIT)
  assert.equal(report.counts.tasks, 3)
  assert.match(report.open_summary, /已核查：3 个任务 \/ 0 条 finding \/ 0 个异常/u)
  // 6. 不新增持久化字段：算一遍报告不改动团队记录，也不会把它写进输出。
  assert.equal(JSON.stringify(team), snapshot, 'reporting must not mutate the durable record')
})

// 9. 没有质量任务、没有 finding 的最小团队同样有完整四段（不整段省略）。
test('a minimal team still reports all four sections with explicit empty wording', () => {
  const team = teamOf([{ id: 't1', subject: 'chore', kind: 'work', status: 'completed' }])
  const result = canDeclareDelivery(team, AUDIT)
  const report = deliveryReport(team, result, AUDIT)
  assert.equal(report.open_summary, '本次无未决项（已核查：1 个任务 / 0 条 finding / 0 个异常）')
  assert.deepEqual(report.user_decisions, ['本次无待用户决定'])
  assert.ok(report.evidence.length >= 4)
  assert.ok(report.conclusion.length > 0)
})


// 10. 取消写入记录一旦阻断，必须同时说清怎么解：inScope 是具体文件时可以靠
//     supersedes 覆盖；是目录或 glob 时没有覆盖路径，也要把这一点说明白。
test('a residual-unknown blocker names its way out, or says no cover exists', () => {
  const cancelled = (overrides) => ({
    ...implementation(),
    status: 'cancelled',
    cancelledWriteAudit: { state: 'residual-unknown', reason: 'the writer may have run' },
    ...overrides,
  })
  const fileScoped = canDeclareDelivery(teamOf([cancelled({})]), AUDIT)
  assert.equal(fileScoped.ok, false, 'a cancelled write record must stay a blocker')
  assert.ok(
    fileScoped.blockers.some((line) => /cancelled write evidence is not sufficient/u.test(line)),
    `blocker lost: ${JSON.stringify(fileScoped.blockers)}`,
  )
  assert.ok(
    fileScoped.warnings.some((line) => line.includes('supersedes') && line.includes('changedPaths')),
    `no exit hint beside the blocker: ${JSON.stringify(fileScoped.warnings)}`,
  )

  const directoryScoped = canDeclareDelivery(teamOf([cancelled({ inScope: ['src/'] })]), AUDIT)
  assert.equal(directoryScoped.ok, false)
  assert.ok(
    directoryScoped.warnings.some((line) => /no completed write task can cover/u.test(line)),
    `a directory scope must say it has no cover: ${JSON.stringify(directoryScoped.warnings)}`,
  )
})
