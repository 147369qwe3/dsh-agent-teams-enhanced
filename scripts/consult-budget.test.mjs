#!/usr/bin/env node
/**
 * Consulting a budget: token accounting, envelope revisions, and the surfaces
 * that have to show a bound the captain declared.
 *
 * The pure predicates are covered by `consult.test.mjs`; these cases pin what
 * those predicates are wired to — that a spent token budget ends a task
 * terminally, that a finished turn is billed to the consult that bounded it
 * exactly once, that an envelope can be revised while a task is still pending
 * and never after, and that `status` reports the bound instead of a raw count
 * the member cannot actually read.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendMailbox,
  createMessage,
  createTeamDir,
  markMailboxDelivered,
  readConsultTrace,
  readTeam,
  writeTeam,
} from '../lib/state.js'
import { installTeamScheduler } from '../lib/scheduler.js'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { consultConsumptionOf, consultDispatchGate } from '../lib/consult.js'
import { sumAssistantUsage } from '../lib/harness-compat.js'

const member = (name, overrides = {}) => ({ id: name, name, status: 'idle', joinedAt: 0, ...overrides })

function envelope(overrides = {}) {
  return {
    version: '0.1.0',
    references: ['t1'],
    outputSchema: { type: 'object' },
    budget: { maxTurns: 3 },
    trace: { reasonCode: 'normal' },
    ...overrides,
  }
}

function task(id, overrides = {}) {
  return {
    id,
    subject: `task ${id}`,
    description: `${id} description`,
    status: 'pending',
    assignee: 'writerA',
    dependencies: [],
    attempt: 0,
    createdAt: 0,
    updatedAt: 1,
    kind: 'work',
    ...overrides,
  }
}

function teamOf(tasks, members = [member('writerA')]) {
  return { id: 'fixture', name: 'fixture', captainSessionId: 'captain', createdAt: 0, taskSeq: tasks.length, members, tasks }
}

function agent(id, workspace, holder) {
  return {
    id,
    status: 'idle',
    options: { provider: 'fake', model: 'fake' },
    session: {
      header: { cwd: workspace, seedLength: 0 },
      ownEvents: () => holder.events,
      append() {},
      requestHeader() { return { config: { provider: 'fake', model: 'fake' } } },
    },
    steer() {}, followup() {}, cancel() {}, whenIdle: async () => {},
  }
}

/**
 * Runtime with a live `agent/status` channel: the billing of a finished turn
 * only happens on that edge, so a stub that swallows handlers cannot prove it.
 */
function runtime(workspace) {
  const definitions = new Map()
  const handlers = new Map()
  const dispatches = []
  const captainHolder = { events: [] }
  const memberHolder = { events: [] }
  const captain = agent('captain', workspace, captainHolder)
  const writerA = agent('writerA', workspace, memberHolder)
  const agents = new Map([[captain.id, captain], [writerA.id, writerA]])
  const ctx = {
    effect: setup => setup(),
    on(name, fn) { handlers.set(name, fn); return () => handlers.delete(name) },
    tools: { register: definition => definitions.set(definition.name, definition) },
    agents: { list: () => [...agents.values()], get: id => agents.get(id) },
    llm: { resolveCallConfig: async config => config, listModels: async () => [] },
    subagents: {
      registerContinuableSetup: () => () => {},
      listChildren: async () => [],
      listDescendants: async () => [],
      followup: async () => 'accepted',
      interrupt() {},
      drainContinuableChildren: async () => {},
    },
    logger: { debug() {}, warn() {}, info() {} },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {}, toolPolicies: {} })
  return {
    ctx,
    captain,
    writerA,
    memberHolder,
    dispatches,
    handlers,
    definitions,
    call: (name, args, who = captain) => definitions.get(`agent_teams_${name}`).execute(args, { agent: who, signal: new AbortController().signal }),
    render: (name, args, value) => definitions.get(`agent_teams_${name}`).output.render(args, value),
    scheduler: () => installTeamScheduler(ctx, {
      stateDir: '.agent-teams',
      dispatch: async (_captain, _teamId, memberName, text) => { dispatches.push({ memberName, text }); return true },
    }),
    // `agent/status` handlers are fire-and-forget (`void syncMemberStatus(...)`),
    // so the dispatch has to be awaited on its effect, never on the emit.
    status: async (status, settled) => {
      agents.get('writerA').status = status
      await handlers.get('agent/status')({ agent: agents.get('writerA'), status })
      if (settled === undefined) return
      for (let waited = 0; waited < 2000; waited += 10) {
        if (await settled()) return
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.fail('the member status edge never settled')
    },
  }
}

const usageEvent = (turn, inputTokens, outputTokens) => ({
  type: 'assistant/message',
  data: { turn, usage: { inputTokens, outputTokens } },
})

test('usage sums only assistant turns after the watermark', () => {
  const events = [
    { type: 'user/message', data: {} },
    usageEvent(1, 10, 5),
    usageEvent(1, 3, 2),
    usageEvent(2, 100, 0),
    { type: 'assistant/message', data: { turn: 3 } },
  ]
  assert.deepEqual(sumAssistantUsage(events, 0), { tokens: 120, turns: 3 },
    'a step without usage must not erase the tokens of the steps that had it')
  assert.deepEqual(sumAssistantUsage(events, 3), { tokens: 100, turns: 2 },
    'the watermark did not move the measurement window')
  assert.deepEqual(sumAssistantUsage(events, Number.NaN), { tokens: 120, turns: 3 },
    'an invalid watermark must read from the start rather than silently return nothing')
})

test('a token budget is enforced before turns and refuses unknown dimensions', () => {
  const bounded = envelope({ budget: { maxTurns: 3, tokenBudget: 500 } })
  assert.equal(consultDispatchGate(bounded, { turns: 1, tokens: 120 }).reasonCode, 'normal')
  const spent = consultDispatchGate(bounded, { turns: 1, tokens: 900 })
  assert.equal(spent.ok, false)
  assert.equal(spent.reasonCode, 'tokenExceeded')
  assert.match(String(spent.detail), /900.*500/u, 'the refusal does not name the numbers')

  // Turns are the cheaper limit to reason about, so they win the tie.
  assert.equal(consultDispatchGate(envelope({ budget: { maxTurns: 1, tokenBudget: 1 } }), { turns: 1, tokens: 9 }).reasonCode, 'turnExceeded')

  const unmeasured = consultConsumptionOf(task('t1', { attempt: 2 }))
  assert.deepEqual(unmeasured, { turns: 2 }, 'an unmeasured task must not claim zero tokens')
  assert.deepEqual(consultConsumptionOf(task('t1', { attempt: 2, tokensConsumed: 0 })), { turns: 2, tokens: 0 },
    'a measured zero must stay distinct from "never measured"')
})

test('a cost ceiling is refused at declaration because nothing can enforce it', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'consult-cost-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    await createTeamDir(root, teamOf([]))
    const before = await readFile(join(root, 'fixture', 'team.json'), 'utf8')
    await assert.rejects(
      rt.call('create_task', { subject: 'costed', consult_envelope: envelope({ budget: { maxTurns: 2, costBudget: 0.5 } }) }),
      /costBudget.*tokenBudget/su,
      'a budget the runtime cannot measure was accepted and would only look bounded',
    )
    assert.equal(await readFile(join(root, 'fixture', 'team.json'), 'utf8'), before)

    const created = await rt.call('create_task', { subject: 'tokenised', consult_envelope: envelope({ budget: { maxTurns: 2, tokenBudget: 500 } }) })
    assert.equal(created.task_id, 't1')
    assert.equal((await readTeam(root, 'fixture')).tasks[0].consultEnvelope.budget.tokenBudget, 500)
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('a spent token budget ends the task terminally with a trace', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'consult-token-gate-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    const bounded = task('t1', {
      consultEnvelope: envelope({ budget: { maxTurns: 3, tokenBudget: 500 } }),
      tokensConsumed: 1200,
    })
    await createTeamDir(root, teamOf([bounded]))
    await rt.scheduler().kickTeam(workspace, 'fixture', rt.captain)

    assert.equal(rt.dispatches.length, 0, 'a task that already spent its budget was dispatched anyway')
    const after = (await readTeam(root, 'fixture')).tasks[0]
    assert.equal(after.status, 'failed', 'the refusal left the task pending, where it would be retried forever')
    assert.match(String(after.output), /tokenExceeded/u, `the failure does not name the reason: ${after.output}`)
    assert.equal(after.attempt, 0, 'a refused dispatch still consumed an attempt')
    const trace = await readConsultTrace(root, 'fixture')
    assert.equal(trace.length, 1)
    assert.equal(trace[0].reasonCode, 'tokenExceeded')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('a finished turn is billed once to the consult that bounded it', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'consult-bill-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    const bounded = task('t1', {
      status: 'in_progress',
      attempt: 1,
      attemptId: 'attempt-1',
      consultEnvelope: envelope({ budget: { maxTurns: 3, tokenBudget: 500 } }),
    })
    await createTeamDir(root, teamOf([bounded], [member('writerA', { status: 'working' })]))
    rt.scheduler()
    const memberStatus = async expected => {
      const fresh = await readTeam(root, 'fixture')
      return fresh?.members[0]?.status === expected ? fresh : false
    }

    // The process starts with no watermark, so the first idle edge adopts the
    // current length and bills nothing: a restart must not charge the whole log.
    await rt.status('running', () => memberStatus('working'))
    await rt.status('idle', () => memberStatus('idle'))
    assert.equal((await readTeam(root, 'fixture')).tasks[0].tokensConsumed, undefined,
      'the first observed idle edge billed history it never supervised')

    rt.memberHolder.events.push(usageEvent(1, 10, 5), usageEvent(2, 100, 200))
    await rt.status('running', () => memberStatus('working')) // the member picks the task up again
    await rt.status('idle', async () => (await readTeam(root, 'fixture')).tasks[0].tokensConsumed === 315)
    assert.equal((await readTeam(root, 'fixture')).tasks[0].tokensConsumed, 315,
      'the finished turn was not billed to its consult')

    // The same events replayed on a later edge must not be counted twice.
    await rt.status('running', () => memberStatus('working'))
    await rt.status('idle', async () => (await readTeam(root, 'fixture')).members[0].status === 'idle')
    assert.equal((await readTeam(root, 'fixture')).tasks[0].tokensConsumed, 315,
      'the watermark did not advance, so the same turn was billed again')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('an envelope can be revised while pending and never once the task started', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'consult-revise-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    // A staged plan is the only window in which a task is genuinely still
    // pending: approving the team dispatches it on the spot.
    const planned = {
      ...teamOf([task('t1', { status: 'completed', output: 'evidence' }), task('t2')], [member('writerA', { id: '' })]),
      phase: 'staged',
    }
    await createTeamDir(root, planned)

    await rt.call('edit_plan', { operations: [{ action: 'update_task', task_id: 't2', subject: 'revised', consult_envelope: envelope({ references: ['t1'], budget: { maxTurns: 1 } }) }] })
    let stored = (await readTeam(root, 'fixture')).tasks[1]
    assert.equal(stored.consultEnvelope.references[0], 't1')
    assert.equal(stored.consultEnvelope.budget.maxTurns, 1)

    await rt.call('edit_plan', { operations: [{ action: 'update_task', task_id: 't2', subject: 'revised', clear_consult_envelope: true }] })
    stored = (await readTeam(root, 'fixture')).tasks[1]
    assert.equal(stored.consultEnvelope, undefined, 'the envelope was not cleared')

    // Once a consult has run, widening what it could read would rewrite the
    // evidence its finished turn was judged on.
    const started = await readTeam(root, 'fixture')
    started.tasks[1] = { ...started.tasks[1], status: 'in_progress', attempt: 1, attemptId: 'a1' }
    await writeTeam(root, started)
    await assert.rejects(
      rt.call('edit_plan', { operations: [{ action: 'update_task', task_id: 't2', subject: 'revised', consult_envelope: envelope() }] }),
      /already started/u,
      'a started consult had its evidence boundary widened',
    )
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('status reports the bound and the mail it withholds', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'consult-status-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    const bounded = task('t3', {
      status: 'in_progress',
      attempt: 1,
      attemptId: 'a1',
      consultEnvelope: envelope({ references: ['t1'], budget: { maxTurns: 3, tokenBudget: 500 }, allowedTools: ['read_file'] }),
      tokensConsumed: 120,
    })
    const state = teamOf([task('t1', { status: 'completed', output: 'evidence' }), bounded], [member('writerA', { status: 'working' })])
    await createTeamDir(root, state)
    await writeTeam(root, state)

    const inside = { ...createMessage('captain', 'writerA', 'INSIDE'), taskId: 't1' }
    const outside = { ...createMessage('captain', 'writerA', 'OUTSIDE'), taskId: 't3' }
    for (const message of [inside, outside]) await appendMailbox(root, 'fixture', 'writerA', message)
    await markMailboxDelivered(root, 'fixture', 'writerA', [inside.id, outside.id])

    const status = await rt.call('status', {})
    const row = status.tasks.find(item => item.id === 't3')
    assert.deepEqual(row.consult.references, ['t1'])
    assert.equal(row.consult.max_turns, 3)
    assert.equal(row.consult.tokens, 120)
    assert.equal(row.consult.token_budget, 500)
    assert.deepEqual(row.consult.allowed_tools, ['read_file'])
    // `status` reconciles a task whose attempt has no live writer, so the turn
    // count has to agree with whatever attempt the record now carries.
    assert.equal(row.consult.turns, (await readTeam(root, 'fixture')).tasks[1].attempt)
    assert.equal(status.member_inboxes.writerA.count, 1, 'status counted mail the envelope withholds')
    assert.equal(status.member_inboxes.writerA.held_back, 1)

    const text = rt.render('status', {}, { ...status, members: [], tasks: status.tasks, captain_inbox: [], member_inbox: [] })[0].text
    assert.match(text, /consult t1 · turns \d+\/3 · tokens 120\/500/u, 'the task line does not state the bound')
    assert.match(text, /Member inbox writerA \(1 \(1 held back by the consult envelope\)\)/u, 'the inbox line hides what was withheld')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('an unmeasured budget prints a placeholder instead of inventing a zero', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'consult-unmeasured-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    const state = teamOf([task('t9', {
      status: 'pending',
      attempt: 0,
      consultEnvelope: envelope({ references: ['t1'], budget: { maxTurns: 5, tokenBudget: 1000 } }),
    })], [member('writerA')])
    await createTeamDir(root, state)
    await writeTeam(root, state)

    const status = await rt.call('status', {})
    const row = status.tasks.find(item => item.id === 't9')
    assert.equal(row.consult.tokens, undefined, 'an unsampled task must not report a token count')

    const text = rt.render('status', {}, { ...status, members: [], tasks: status.tasks, captain_inbox: [], member_inbox: [] })[0].text
    // The regression this pins: the ceiling used to be appended on its own, so an
    // unsampled task rendered as "turns 0/5/1000" — two counters glued together.
    assert.match(text, /consult t1 · turns \d+\/5 · tokens —\/1000/u, 'the unmeasured budget is rendered as a number')
    assert.doesNotMatch(text, /\d+\/\d+\/\d+/u, 'the budget still renders as a slash-joined triple')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})