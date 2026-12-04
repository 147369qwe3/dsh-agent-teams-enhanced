#!/usr/bin/env node
/**
 * Slice C runtime integration: consult envelopes reached from a tool, bounded at
 * dispatch, and traced to disk.
 *
 * These cases exist because the pure functions in `consult.test.mjs` prove only
 * that the predicates are right. What was missing — and what this file pins
 * down — is that a declared envelope actually reaches a member, that a task
 * which may not spend another turn ends as a terminal task instead of a silent
 * skip, and that the trace survives the process.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendConsultTrace, createTeamDir, readConsultTrace, readTeam, writeTeam } from '../lib/state.js'
import { assignmentPrompt, installTeamScheduler } from '../lib/scheduler.js'
import { registerAgentTeamsTools } from '../lib/tools.js'

const member = name => ({ id: name, name, status: 'idle', joinedAt: 0 })
const teamOf = tasks => ({
  id: 'fixture',
  name: 'fixture',
  captainSessionId: 'captain',
  createdAt: 0,
  taskSeq: tasks.length,
  members: [member('writerA')],
  tasks,
})

function envelope(overrides = {}) {
  return {
    version: '0.1.0',
    references: ['t1'],
    outputSchema: { summary: { type: 'string' } },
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
    status: 'completed',
    assignee: 'writerA',
    dependencies: [],
    attempt: 1,
    createdAt: 0,
    updatedAt: 1,
    output: `${id} output`,
    kind: 'work',
    ...overrides,
  }
}

function runtime(workspace) {
  const definitions = new Map()
  const agents = new Map()
  const dispatches = []
  const captain = {
    id: 'captain',
    status: 'idle',
    options: { provider: 'fake', model: 'fake' },
    session: {
      header: { cwd: workspace, seedLength: 0 },
      events: [],
      append() {},
      requestHeader() { return { config: { provider: 'fake', model: 'fake' } } },
    },
    steer() {},
    followup() {},
    cancel() {},
    whenIdle: async () => {},
  }
  agents.set(captain.id, captain)
  agents.set('writerA', { ...captain, id: 'writerA' })
  const ctx = {
    effect: setup => setup(),
    on: () => () => {},
    tools: { register: definition => definitions.set(definition.name, definition) },
    agents: { list: () => [], get: id => agents.get(id) },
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
    dispatches,
    call: (name, args, who = captain) => definitions.get(`agent_teams_${name}`).execute(args, { agent: who, signal: new AbortController().signal }),
    scheduler: dispatch => installTeamScheduler(ctx, {
      stateDir: '.agent-teams',
      dispatch: async (_captain, _teamId, memberName, text) => {
        dispatches.push({ memberName, text })
        return dispatch === undefined ? true : dispatch
      },
    }),
  }
}

test('consult trace survives the process and tolerates a torn line', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'consult-trace-'))
  const root = join(workspace, '.agent-teams')
  try {
    assert.deepEqual(await readConsultTrace(root, 'missing-team'), [], 'an absent trace file reads as empty, not an error')
    await appendConsultTrace(root, 't', [])
    assert.deepEqual(await readConsultTrace(root, 't'), [], 'an empty append writes nothing')

    await appendConsultTrace(root, 't', [
      { taskId: 't1', attempt: 0, reasonCode: 'normal', at: 1, parentSession: 'captain', childAttempt: 'attempt-1' },
      { taskId: 't1', attempt: 1, reasonCode: 'turnExceeded', at: 2 },
    ])
    const records = await readConsultTrace(root, 't')
    assert.equal(records.length, 2)
    assert.equal(records[0].event, 'consult-trace')
    assert.equal(records[0].teamId, 't')
    assert.equal(records[0].parentSession, 'captain')
    assert.equal(records[0].childAttempt, 'attempt-1')
    assert.equal(records[1].reasonCode, 'turnExceeded')

    const file = join(root, 't', 'consult-trace.jsonl')
    const { appendFile } = await import('node:fs/promises')
    await appendFile(file, '{"event":"consult-trace","teamId":"t","taskId":\n', 'utf8')
    assert.equal((await readConsultTrace(root, 't')).length, 2, 'a torn trailing line must not lose the readable prefix')
    assert.match(await readFile(file, 'utf8'), /turnExceeded/u, 'the trace is a real file, not an in-memory only record')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('create_task refuses a malformed envelope before anything is persisted and keeps a valid one', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'consult-create-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    await createTeamDir(root, teamOf([]))
    const before = await readFile(join(root, 'fixture', 'team.json'), 'utf8')

    await assert.rejects(
      rt.call('create_task', { subject: 'bounded', consult_envelope: { version: '0.1.0' } }),
      /not a valid consult envelope/u,
      'an envelope missing references/outputSchema/budget was accepted',
    )
    await assert.rejects(
      rt.call('create_task', { subject: 'bounded', consult_envelope: { ...envelope(), version: '9.9.9' } }),
      /not a valid consult envelope/u,
      'an unknown envelope version was accepted',
    )
    assert.equal(await readFile(join(root, 'fixture', 'team.json'), 'utf8'), before,
      'a refused envelope wrote team state anyway')

    const created = await rt.call('create_task', { subject: 'bounded', description: 'narrow', consult_envelope: envelope({ references: ['t1', 't2:0'], budget: { maxTurns: 2, deadline: '2030-01-01T00:00:00Z' } }) })
    const stored = (await readTeam(root, 'fixture')).tasks.find(item => item.id === created.task_id)
    assert.equal(stored.consultEnvelope.version, '0.1.0')
    assert.deepEqual(stored.consultEnvelope.references, ['t1', 't2:0'])
    assert.equal(stored.consultEnvelope.budget.maxTurns, 2)
    assert.equal(stored.consultEnvelope.budget.deadline, '2030-01-01T00:00:00Z')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('the assignment prompt states the envelope before the evidence it scopes', () => {
  const ticket = {
    taskId: 't3',
    memberName: 'writerA',
    memberId: 'writerA',
    attempt: 0,
    attemptId: 'attempt-3',
    recoveredOwned: false,
    subject: 'bounded consult',
    description: 'consult description',
    kind: 'work',
    consultEnvelope: envelope({ references: ['t1', 't2:0'], budget: { maxTurns: 2, tokenBudget: 5000 } }),
    dependencyOutputs: [{ id: 't1', subject: 'first', output: 'first evidence' }],
  }
  const prompt = assignmentPrompt(ticket, '.agent-teams', 'fixture')
  const envelopeAt = prompt.indexOf('Consult envelope')
  const evidenceAt = prompt.indexOf('Completed dependency results')
  assert.ok(envelopeAt !== -1, 'the envelope block is missing from the prompt')
  assert.ok(evidenceAt !== -1)
  assert.ok(envelopeAt < evidenceAt, 'the envelope was stated after the evidence it restricts')
  assert.match(prompt, /t1, t2/u, 'declared references are not named')
  assert.match(prompt, /turns <= 2/u)
  assert.match(prompt, /tokens <= 5000/u)
  assert.match(prompt, /\{"summary":\{"type":"string"\}\}/u, 'the output schema is not passed to the member')
  assert.match(prompt, /Not available yet.*t2/u, 'a referenced task with no completed result is not flagged')

  const plain = assignmentPrompt({ ...ticket, consultEnvelope: undefined }, '.agent-teams', 'fixture')
  assert.ok(!plain.includes('Consult envelope'), 'a task without an envelope was given a consult block')
})

test('an exhausted consult fails terminally with a trace instead of being skipped', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'consult-gate-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    const bounded = task('t1', {
      status: 'pending',
      attempt: 0,
      dependencies: [],
      consultEnvelope: envelope({ budget: { maxTurns: 0 } }),
    })
    await createTeamDir(root, teamOf([bounded]))
    const scheduler = rt.scheduler()
    await scheduler.kickTeam(workspace, 'fixture', rt.captain)

    assert.equal(rt.dispatches.length, 0, 'a task that may not spend a turn was dispatched anyway')
    const after = (await readTeam(root, 'fixture')).tasks[0]
    assert.equal(after.status, 'failed', 'the refusal left the task pending, where it would be retried forever')
    assert.match(String(after.output), /turnExceeded/u, `the failure does not name the reason: ${after.output}`)
    assert.equal(after.attempt, 0, 'a refused dispatch still consumed an attempt')
    assert.equal((await readTeam(root, 'fixture')).members[0].status, 'idle')

    const trace = await readConsultTrace(root, 'fixture')
    assert.equal(trace.length, 1, 'the refusal left no trace')
    assert.equal(trace[0].reasonCode, 'turnExceeded')
    assert.equal(trace[0].taskId, 't1')

    // A deadline in the past refuses the same way, with its own reason code.
    const expired = task('t2', {
      status: 'pending',
      attempt: 0,
      consultEnvelope: envelope({ budget: { maxTurns: 3, deadline: '2000-01-01T00:00:00Z' } }),
    })
    const current = await readTeam(root, 'fixture')
    current.tasks = [expired]
    current.members = [member('writerA')]
    await writeTeam(root, current)
    await scheduler.kickTeam(workspace, 'fixture', rt.captain)
    assert.equal((await readTeam(root, 'fixture')).tasks[0].status, 'failed')
    assert.ok((await readConsultTrace(root, 'fixture')).some(record => record.reasonCode === 'deadlineExceeded'),
      'an expired deadline was not traced')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('a delivered consult sees only its declared references and is traced as normal', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'consult-deliver-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    const referenced = task('t1', { output: 'referenced evidence' })
    const offScope = task('t2', { output: 'off-scope evidence' })
    const bounded = task('t3', {
      status: 'pending',
      attempt: 0,
      dependencies: ['t1', 't2'],
      consultEnvelope: envelope({ references: ['t1'] }),
    })
    await createTeamDir(root, teamOf([referenced, offScope, bounded]))
    await rt.scheduler().kickTeam(workspace, 'fixture', rt.captain)

    assert.equal(rt.dispatches.length, 1, 'the bounded task was not dispatched')
    const prompt = rt.dispatches[0].text
    assert.match(prompt, /referenced evidence/u, 'declared evidence is missing from the assignment')
    assert.ok(!prompt.includes('off-scope evidence'), 'an undeclared dependency leaked into a bounded consult')

    const trace = await readConsultTrace(root, 'fixture')
    assert.equal(trace.length, 1)
    assert.equal(trace[0].reasonCode, 'normal')
    assert.equal(trace[0].childAttempt, (await readTeam(root, 'fixture')).tasks[2].attemptId,
      'the trace does not name the attempt it opened')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})