import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateCreateTask } from '../lib/quality-gates.js'
import { createTeamDir } from '../lib/state.js'
import { registerAgentTeamsTools } from '../lib/tools.js'

function teamState(tasks = [], members = []) {
  return {
    id: 'd', name: 'd', captainSessionId: 'captain', createdAt: 0,
    taskSeq: tasks.length, members, tasks,
  }
}

function taskRecord(id, status, kind = 'work') {
  return { id, subject: id, kind, status, dependencies: [], attempt: 0, createdAt: 0, updatedAt: 0 }
}

/**
 * Cancelling a task and recreating it was the normal way to change a plan, and
 * it left the cancelled attempt unexplained: two days of real usage produced a
 * team that cancelled two attempts and re-created both under new ids. A
 * replacement now has to name what it replaced.
 */
test('supersedes: a replacement may only point at a cancelled or failed task', () => {
  const team = teamState([
    taskRecord('done', 'completed'),
    taskRecord('dropped', 'cancelled'),
    taskRecord('broken', 'failed'),
  ])
  const accepted = validateCreateTask(team, { subject: 'redo', kind: 'work', supersedes: ['dropped'] })
  assert.equal(accepted.ok, true, accepted.error)
  assert.deepEqual(accepted.task.supersedes, ['dropped'])
  assert.deepEqual(
    validateCreateTask(team, { subject: 'redo', kind: 'work', supersedes: ['broken'] }).task.supersedes,
    ['broken'],
  )

  const live = validateCreateTask(team, { subject: 'redo', kind: 'work', supersedes: ['done'] })
  assert.equal(live.ok, false)
  assert.match(live.error, /task done is completed; only a cancelled or failed task can be superseded/u)
  assert.match(live.error, /depend on it, or retry it, instead/u)

  const unknown = validateCreateTask(team, { subject: 'redo', kind: 'work', supersedes: ['missing'] })
  assert.equal(unknown.ok, false)
  assert.match(unknown.error, /superseded task "missing" does not exist/u)

  // The tool layer strips blank entries before this check, so a blank id that
  // still reaches the gate is simply an unknown task, not a silent no-op.
  const blank = validateCreateTask(team, { subject: 'redo', kind: 'work', supersedes: ['  '] })
  assert.equal(blank.ok, false)
  assert.match(blank.error, /does not exist/u)
})

test('supersedes: the trail survives the durable JSON boundary and shows in status', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'plan-trail-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    await createTeamDir(root, teamState([taskRecord('c1', 'cancelled')], []))
    const created = await rt.call('create_task', { subject: 'renamed plan step', supersedes: ['c1'] })
    const stored = JSON.parse(await readFile(join(root, 'd', 'team.json'), 'utf8'))
    const record = stored.tasks.find(item => item.id === created.task_id)
    assert.deepEqual(record.supersedes, ['c1'], 'the reload rejected the new field')
    const rendered = rt.render('status', await rt.call('status', {}))
    assert.match(rendered, new RegExp(`replaces c1`, 'u'))
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('closing: a finished team is told to archive, a blocked one is told to fix', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'plan-closing-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    await createTeamDir(root, teamState([taskRecord('w1', 'completed')], []))
    const done = await rt.call('status', {})
    assert.match(done.closing, /delivery is declarable/u)
    assert.match(done.closing, /agent_teams_delete/u)
    assert.match(rt.render('status', done), /Closing: every task is terminal/u)
    // team.deliverable and loop_state both say "deliverable"; the flag line must
    // state it once instead of repeating the same state twice.
    const doneTitle = rt.render('status', done).split('\n')[0]
    assert.equal(
      (doneTitle.match(/deliverable/gu) ?? []).length, 1,
      `the flag line repeats one state: ${doneTitle}`,
    )
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }

  const workspace2 = await mkdtemp(join(tmpdir(), 'plan-closing-blocked-'))
  const root2 = join(workspace2, '.agent-teams')
  try {
    const rt = runtime(workspace2)
    await createTeamDir(root2, teamState([taskRecord('w1', 'cancelled')], []))
    const blocked = await rt.call('status', {})
    assert.match(blocked.closing, /delivery is blocked/u)
    assert.match(blocked.closing, /resume the team only on an explicit user request/u)
  } finally {
    await rm(workspace2, { recursive: true, force: true })
  }

  const workspace3 = await mkdtemp(join(tmpdir(), 'plan-closing-open-'))
  const root3 = join(workspace3, '.agent-teams')
  try {
    const rt = runtime(workspace3)
    await createTeamDir(root3, teamState([taskRecord('w1', 'completed'), taskRecord('w2', 'pending')], []))
    const open = await rt.call('status', {})
    assert.equal(open.closing, undefined, 'an unfinished team must not be told to archive')
  } finally {
    await rm(workspace3, { recursive: true, force: true })
  }
})

/**
 * The captain assigned a write task to a read-only member twice; the member
 * only noticed at evidence time. The planner is told at creation instead.
 */
test('policy check: a restricted member is told the task needs tools it cannot see', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'plan-policy-'))
  const root = join(workspace, '.agent-teams')
  // `deny` is never empty in a persisted filter: the captain-only deny list is
  // always part of it, so this mirrors a real record.
  const reader = {
    id: 'm1', name: 'reader', status: 'idle', joinedAt: 0,
    toolPolicy: 'read-only', toolFilter: { allow: ['read', 'glob', 'grep'], deny: ['agent_teams_delete'] },
  }
  try {
    const rt = runtime(workspace)
    await createTeamDir(root, teamState([], [reader]))
    const runsCommands = await rt.call('create_task', {
      subject: 'run the regression suite',
      kind: 'verification',
      assignee: 'reader',
      objective: 're-run the suite the implementer claims',
      acceptance: ['the same commands pass here'],
      verify: ['node --test tools/rehearsal.test.mjs'],
    })
    assert.match(runsCommands.policy_check, /"reader" is restricted to \[read, glob, grep\]/u)
    assert.match(runsCommands.policy_check, /must run its verify commands/u)
    assert.match(rt.render('create_task', runsCommands), /Tool policy check: "reader"/u)

    // A task that needs neither writes nor commands stays quiet: the check is
    // about a real mismatch, not about a member having any policy at all.
    const reading = await rt.call('create_task', {
      subject: 'summarize the walkthrough',
      kind: 'verification',
      assignee: 'reader',
      objective: 'summarize',
      acceptance: ['a summary exists'],
    })
    assert.equal(reading.policy_check, undefined)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('policy check: an unrestricted member and an unassigned task get no warning', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'plan-policy-none-'))
  const root = join(workspace, '.agent-teams')
  const free = { id: 'm2', name: 'free', status: 'idle', joinedAt: 0 }
  try {
    const rt = runtime(workspace)
    await createTeamDir(root, teamState([], [free]))
    const assigned = await rt.call('create_task', {
      subject: 'write the fix',
      kind: 'implementation',
      assignee: 'free',
      objective: 'apply the fix',
      acceptance: ['the fix is applied'],
      inScope: ['tools/'],
      verify: ['node --test tools/rehearsal.test.mjs'],
    })
    assert.equal(assigned.policy_check, undefined)
    const unassigned = await rt.call('create_task', { subject: 'loose end' })
    assert.equal(unassigned.policy_check, undefined)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

/** Minimal real tool host, the same shape the strict-evidence suite uses. */
function runtime(workspace) {
  const definitions = new Map()
  const captain = { id: 'captain', status: 'idle', options: { provider: 'fake', model: 'fake' }, session: { header: { cwd: workspace, seedLength: 0 }, events: [], append() {}, requestHeader() { return { config: { provider: 'fake', model: 'fake' } } } }, steer() {}, followup() {}, cancel() {}, whenIdle: async () => {} }
  const ctx = {
    effect: setup => setup(), on: () => () => {},
    tools: { register: definition => definitions.set(definition.name, definition) },
    agents: { list: () => [], get: id => id === 'captain' ? captain : undefined, listChildren: async () => [], listDescendants: async () => [] },
    llm: { resolveCallConfig: async config => config, listModels: async () => [] },
    subagents: { registerContinuableSetup: () => () => {}, listChildren: async () => [], listDescendants: async () => [], followup: async () => 'accepted', interrupt() {}, drainContinuableChildren: async () => {} },
    logger: { debug() {}, warn() {} },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {}, toolPolicies: {} })
  return {
    definitions,
    call: (name, args) => definitions.get(`agent_teams_${name}`).execute(args, { agent: captain, signal: new AbortController().signal }),
    render: (name, value) => definitions.get(`agent_teams_${name}`).output.render({}, value).map(part => part.text).join('\n'),
  }
}