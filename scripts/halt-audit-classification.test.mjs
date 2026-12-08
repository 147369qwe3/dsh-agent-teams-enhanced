// halt 审计分类：未开始的任务不该被记成「写者队列无法证明静默」。
//
// 这一层要解决的问题：halt 的收尾 pass 以前把每一条 cancelled 的
// implementation/repair 任务都改写成 residual-unknown——连 attempt 为 0、
// 一次都没跑过的任务也一样。于是交付状态里「确实没跑过」和「跑过但抓不到
// 终态快照」长得一模一样，红不再有信息量。
//
// 覆盖：
//   1. 未开始的任务 halt 后保留 cancelUnfinishedTask 判出的 audited-no-execution；
//   2. 真正可能写过的任务（attempt>0 / 有 baseline / 拿过写能力）halt 后仍是
//      residual-unknown，交付仍然阻断——这一条不许被放宽；
//   3. 分类只在一处判定：halt pass 复用 haltShouldRewriteCancelledTask；
//   4. 同一份 agent_teams_status 输出里两个状态可区分；
//   5. 判据函数对非 cancelled / 非实现任务不误伤。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir, readTeam } from '../lib/state.js'
import { haltShouldRewriteCancelledTask, haltTeamWork } from '../lib/tools-lifecycle.js'

const noop = () => {}
const NOW = 1_700_000_000_000

const implementation = (overrides = {}) => ({
  id: 't1',
  subject: 'implement a',
  kind: 'implementation',
  status: 'pending',
  assignee: 'worker-a',
  attempt: 0,
  dependencies: [],
  acceptance: ['works'],
  inScope: ['src/a.ts'],
  writeLifecycle: [{ seq: 1, event: 'created', at: NOW }],
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
})

const startedImplementation = (overrides = {}) => ({
  ...implementation(overrides),
  id: 't2',
  subject: 'implement b',
  status: 'in_progress',
  attempt: 1,
  attemptId: 'att-1',
  writeBaseline: { attempt: 1, scope: ['src/b.ts'], snapshot: {}, owner: 'worker-a' },
  writeLifecycle: [
    { seq: 1, event: 'created', at: NOW },
    { seq: 2, event: 'baseline', at: NOW },
    { seq: 3, event: 'capability-granted', at: NOW, attempt: 1, attemptId: 'att-1' },
  ],
  ...overrides,
})

const teamOf = (tasks) => ({
  id: 'halt-classification',
  name: 'halt-classification',
  captainSessionId: 'captain-halt',
  createdAt: NOW,
  taskSeq: tasks.length,
  members: [],
  tasks,
})

async function harness() {
  const root = await mkdtemp(join(tmpdir(), 'agent-teams-halt-classification-'))
  const stateRoot = join(root, '.agent-teams')
  const captain = {
    id: 'captain-halt',
    status: 'idle',
    session: { header: { cwd: root }, events: [], append: noop },
    options: { provider: 'mock-provider', model: 'mock-model' },
    cancel: noop,
  }
  captain.session.requestHeader = () => ({ config: { provider: 'mock-provider', model: 'mock-model' } })
  const context = {
    on: () => noop,
    effect: (setup) => setup(),
    logger: { warn: noop, debug: noop },
    tools: { register: noop },
    agents: { get: (id) => (id === captain.id ? captain : undefined), list: () => [captain] },
    llm: {
      resolveCallConfig: async (request) => request,
      listModels: async () => [{ id: 'mock-model' }],
      listProviders: () => [{ id: 'mock-provider' }],
    },
    subagents: { followup: async () => {}, registerContinuableSetup: () => noop },
  }
  registerAgentTeamsTools(context, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 1, maxMembers: 8, profiles: {} })
  return { root, stateRoot, captain, context, cleanup: () => rm(root, { recursive: true, force: true }) }
}

// 1. 未开始的任务 halt 后保留 audited-no-execution；真正可能写过的仍是 residual-unknown。
test('halt preserves audited-no-execution for never-started tasks and residual-unknown for started ones', async (t) => {
  const { root, stateRoot, captain, context, cleanup } = await harness()
  t.after(cleanup)
  const neverStarted = implementation()
  const started = startedImplementation()
  await createTeamDir(stateRoot, teamOf([neverStarted, started]))

  const result = await haltTeamWork({
    ctx: context,
    stateRoot,
    teamId: 'halt-classification',
    captain,
    signal: new AbortController().signal,
  })
  assert.equal(result.cancelledTasks, 2)

  const halted = await readTeam(stateRoot, 'halt-classification')
  const tasks = halted.tasks
  assert.equal(tasks.find((task) => task.id === 't1').cancelledWriteAudit?.state, 'audited-no-execution')
  assert.equal(tasks.find((task) => task.id === 't2').cancelledWriteAudit?.state, 'residual-unknown')

  // 未开始的证明链：恰好 created + cancelled，没有 capability-revoked。
  const neverStartedLifecycle = tasks.find((task) => task.id === 't1').writeLifecycle ?? []
  assert.equal(neverStartedLifecycle.filter((event) => event.event === 'created').length, 1)
  assert.equal(neverStartedLifecycle.filter((event) => event.event === 'cancelled').length, 1)
  assert.equal(neverStartedLifecycle.some((event) => event.event === 'capability-revoked'), false)

  // 真正可能写过的任务：写作审计仍是 residual-unknown，且带原因。
  const startedAudit = tasks.find((task) => task.id === 't2').cancelledWriteAudit
  assert.equal(typeof startedAudit.reason, 'string')
  assert.ok(startedAudit.reason.length > 0)
})

// 2. 同一份 status 输出里两个状态可区分；交付只被真正可能写过的任务阻断。
test('agent_teams_status shows both cancellation classes in one output', async (t) => {
  const { root, stateRoot, captain, context, cleanup } = await harness()
  t.after(cleanup)
  await createTeamDir(stateRoot, teamOf([implementation(), startedImplementation()]))

  await haltTeamWork({ ctx: context, stateRoot, teamId: 'halt-classification', captain, signal: new AbortController().signal })

  const definitions = new Map()
  // 重新注册一个收集定义的 context，走真实的 status 渲染。
  const collect = { ...context, tools: { register: (definition) => definitions.set(definition.name, definition) } }
  registerAgentTeamsTools(collect, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 1, maxMembers: 8, profiles: {} })
  const status = await definitions.get('agent_teams_status').execute({}, { agent: captain, signal: new AbortController().signal })

  const rows = status.tasks
  assert.equal(rows.find((row) => row.id === 't1').cancelled_write_audit?.state, 'audited-no-execution')
  assert.equal(rows.find((row) => row.id === 't2').cancelled_write_audit?.state, 'residual-unknown')

  const blockers = status.delivery?.blockers ?? []
  assert.equal(status.delivery?.ok, false)
  assert.equal(blockers.some((blocker) => blocker.startsWith('t1:')), false)
  assert.equal(blockers.some((blocker) => blocker.includes('t2:') && blocker.includes('cancelled write evidence is not sufficient')), true)
  assert.equal(blockers.some((blocker) => blocker.includes('audited-no-execution lacks a consistent never-started lifecycle proof')), false)
})

// 3. 判据函数直接覆盖：audited-no-execution 不重写，其他取消要重写；非实现/非取消不动。
test('haltShouldRewriteCancelledTask classifies only cancellable implementation and repair tasks', () => {
  const neverStarted = { status: 'cancelled', kind: 'implementation', cancelledWriteAudit: { state: 'audited-no-execution', scope: [] } }
  const started = { status: 'cancelled', kind: 'implementation', cancelledWriteAudit: { state: 'residual-unknown', scope: [] } }
  const repairStarted = { status: 'cancelled', kind: 'repair', cancelledWriteAudit: { state: 'residual-unknown', scope: [] } }
  const pending = { status: 'pending', kind: 'implementation' }
  const review = { status: 'cancelled', kind: 'review', cancelledWriteAudit: { state: 'residual-unknown', scope: [] } }

  assert.equal(haltShouldRewriteCancelledTask(neverStarted), false)
  assert.equal(haltShouldRewriteCancelledTask(started), true)
  assert.equal(haltShouldRewriteCancelledTask(repairStarted), true)
  assert.equal(haltShouldRewriteCancelledTask(pending), false)
  assert.equal(haltShouldRewriteCancelledTask(review), false)
})