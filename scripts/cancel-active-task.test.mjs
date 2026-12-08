// 取消活跃任务：update_task 对活跃 implementation/repair 任务的取消走统一取消路径
// 覆盖：撤销 attempt、写 lifecycle 审计、生成 cancelledWriteAudit、
// 中断成员执行、旧 attempt 更新被拒、工作型任务仍走旧路径。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir, readTeam } from '../lib/state.js'

const noop = () => {}

function session(workspace, id) {
  return { id, header: { cwd: workspace, version: 4 }, events: [], append: noop }
}

function makeAgent(id, workspace) {
  return {
    id,
    status: 'idle',
    session: session(workspace, id),
    steers: [],
    steer(message) { this.steers.push(message); return true },
    async whenIdle() {},
  }
}

async function fixture(t, options = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'agent-teams-cancel-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const definitions = new Map()
  const interruptions = []
  const captain = makeAgent('captain-cancel', workspace)
  const memberA = makeAgent('member-a', workspace)
  const memberB = makeAgent('member-b', workspace)
  const agents = new Map([
    [captain.id, captain],
    [memberA.id, memberA],
    [memberB.id, memberB],
  ])
  const ctx = {
    on: () => noop,
    effect: (setup) => setup(),
    logger: { warn: noop, debug: noop },
    tools: { register: (definition) => definitions.set(definition.name, definition) },
    agents: { get: (id) => agents.get(id), list: () => [...agents.values()] },
    llm: { resolveCallConfig: async () => undefined, listModels: () => [], listProviders: () => [] },
    subagents: {
      followup: async () => {},
      registerContinuableSetup: () => noop,
      drainChildren: async () => {},
      // `interrupt: 'throws'` reproduces the case this suite exists to pin: the
      // cancellation commits, then the driver refuses the stop.
      interrupt: (id) => { interruptions.push(id); if (options.interrupt === 'throws') throw new Error('busy') },
    },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 1, maxMembers: 8, profiles: {} })
  const stateRoot = join(workspace, '.agent-teams')
  await createTeamDir(stateRoot, {
    id: 'cancel-demo',
    name: 'Cancel Demo',
    captainSessionId: captain.id,
    createdAt: Date.now(),
    phase: 'running',
    taskSeq: 1,
    members: [
      { id: memberA.id, name: 'worker-a', role: 'builder', status: 'idle', joinedAt: Date.now() },
      { id: memberB.id, name: 'worker-b', role: 'builder', status: 'idle', joinedAt: Date.now() },
    ],
    tasks: [{
      id: 't2',
      subject: 'Active implementation',
      kind: 'implementation',
      status: 'in_progress',
      assignee: 'worker-a',
      dependencies: [],
      attempt: 1,
      attemptId: 'attempt-2',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }, {
      id: 't3',
      subject: 'Never started implementation',
      kind: 'implementation',
      status: 'pending',
      dependencies: [],
      attempt: 0,
      writeLifecycle: [{ seq: 1, event: 'created', at: 1 }],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }, {
      id: 't4',
      subject: 'Pending work task',
      kind: 'work',
      status: 'pending',
      dependencies: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }],
  })
  const call = (name, args, agent = captain) => definitions.get(name).execute(args, { agent, signal: new AbortController().signal })
  const readTask = async (id) => (await readTeam(stateRoot, 'cancel-demo')).tasks.find((task) => task.id === id)
  return { stateRoot, call, definitions, captain, memberA, interruptions, readTask }
}

test('member cancels own active implementation task through the unified cancel path', async (t) => {
  const { call, memberA, interruptions, readTask } = await fixture(t)
  const result = await call('agent_teams_update_task', {
    task_id: 't2',
    attempt_id: 'attempt-2',
    status: 'cancelled',
  }, memberA)
  assert.equal(result.status, 'cancelled')

  const task = await readTask('t2')
  assert.equal(task.status, 'cancelled')
  assert.equal(task.attemptId, undefined)
  assert.equal(task.cancelledWriteAudit.state, 'residual-unknown')
  const events = (task.writeLifecycle ?? []).map((event) => event.event)
  assert.ok(events.includes('capability-revoked'), `lifecycle should revoke capability: ${events}`)
  assert.ok(events.includes('cancelled'), `lifecycle should record cancellation: ${events}`)
  assert.equal(interruptions.length, 1)
})

test('stale old attempt update is rejected after cancellation', async (t) => {
  const { call, memberA, readTask } = await fixture(t)
  await call('agent_teams_update_task', { task_id: 't2', attempt_id: 'attempt-2', status: 'cancelled' }, memberA)
  await assert.rejects(
    call('agent_teams_update_task', { task_id: 't2', attempt_id: 'attempt-2', status: 'in_progress' }, memberA),
    /stale attempt|the attempt was revoked/u,
  )
  const task = await readTask('t2')
  assert.equal(task.status, 'cancelled')
})

test('cancellation of a never-started implementation task is audited as no-execution', async (t) => {
  const { call, captain, readTask } = await fixture(t)
  await call('agent_teams_update_task', { task_id: 't3', status: 'cancelled' }, captain)
  const task = await readTask('t3')
  assert.equal(task.status, 'cancelled')
  assert.equal(task.cancelledWriteAudit.state, 'audited-no-execution')
})

test('a refused interrupt is reported to the captain instead of silently losing the member', async (t) => {
  const { call, definitions, memberA, interruptions, readTask } = await fixture(t, { interrupt: 'throws' })
  const result = await call('agent_teams_update_task', { task_id: 't2', attempt_id: 'attempt-2', status: 'cancelled' }, memberA)
  // The cancellation is real either way; what must not happen is a success
  // result that reads as "the member stopped" when the stop was refused.
  assert.equal(result.status, 'cancelled')
  assert.equal(interruptions.length, 1)
  assert.match(result.interrupt_warning ?? '', /could not be interrupted \(busy\)/u)
  const rendered = definitions.get('agent_teams_update_task').output.render({}, result)
    .map((part) => part.text).join('\n')
  assert.match(rendered, /⚠ the task is cancelled and its attempt revoked/u)
  const task = await readTask('t2')
  assert.equal(task.status, 'cancelled')
  assert.equal(task.attemptId, undefined)
})

test('work-kind task cancellation keeps the old path without a cancel audit', async (t) => {
  const { call, captain, readTask } = await fixture(t)
  const result = await call('agent_teams_update_task', { task_id: 't4', status: 'cancelled' }, captain)
  assert.equal(result.status, 'cancelled')
  const task = await readTask('t4')
  assert.equal(task.status, 'cancelled')
  assert.equal(task.cancelledWriteAudit, undefined)
})