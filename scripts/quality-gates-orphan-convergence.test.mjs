/**
 * Regression tests for two defects confirmed by the read-only quality-gate audit:
 *
 * 1. A never-started verification task whose own write-style `outOfScope`
 *    covers the artifact it inherits from the judged write could never be
 *    claimed: `startVerdictBinding` classified the inherited judged paths
 *    against the task's own write boundary. The inherited chain is the
 *    verdict's subject; the task's own `inScope`/`outOfScope` conflict is still
 *    refused.
 *
 * 2. A failed write/review that no live repair supersedes left the
 *    never-started review/verification tasks that depended on it `pending`
 *    forever, and `edit_plan` then refused to touch downstream dependencies.
 *    After the terminal update (and after the automatic follow-up graph is
 *    settled, before persistence) exactly those orphaned verdict tasks become
 *    `cancelled` with an `autoCancelReason`, an explicit output, a session
 *    event and one captain notice; running/attempted/reassigning tasks, tasks
 *    with a live upstream, and tasks already covered by a live repair stay
 *    untouched. Dependencies are never rewritten automatically.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KNOWN_SESSION_EVENT_TYPES } from '@deepseek-ai/dsh-session'
import {
  cancelOrphanVerdictTasks,
  verdictChainFailure,
  verdictScopePatterns,
} from '../lib/quality-gates.js'
import { startVerdictBinding } from '../lib/tools-guards.js'
import { createTeamDir, readMailbox, readTeam, writeTeam } from '../lib/state.js'
import { registerAgentTeamsTools } from '../lib/tools.js'

const EVENT_TYPE = 'agent-teams/task-updated'

const member = name => ({ id: name, name, status: 'idle', joinedAt: 0 })
const artifact = path => ({ path, present: true, sha256: 'a'.repeat(64) })
const teamOf = (tasks, id = 'fixture') => ({
  id, name: id, captainSessionId: 'captain', createdAt: 0, taskSeq: tasks.length,
  members: ['writerA', 'writerB', 'checker'].map(member), tasks,
})

const completedWrite = (id = 'A', owner = 'writerA', paths = ['a.js']) => ({
  id, subject: id, kind: 'implementation', status: 'completed', dependencies: [], assignee: owner,
  writeAuthors: [owner], writeAuthorsComplete: true, attempt: 1, createdAt: 0, updatedAt: 1,
  objective: `write ${paths.join(', ')}`, acceptance: [`${paths.join(', ')} written`], verify: ['node --check a.js'],
  acceptanceResults: [{ criterion: `${paths.join(', ')} written`, status: 'passed' }],
  commandsRun: [{ command: 'node --check a.js', status: 'passed', exitCode: 0 }],
  inScope: paths, changedPaths: paths,
})
const pendingReview = (id, target, more = {}) => ({
  id, subject: id, kind: 'review', status: 'pending', dependencies: [target], reviewedTaskId: target,
  assignee: 'checker', attempt: 0, createdAt: 2, updatedAt: 3,
  objective: 'review', acceptance: ['no blockers'], ...more,
})
const pendingVerification = (id, dependencies, more = {}) => ({
  id, subject: id, kind: 'verification', status: 'pending', dependencies,
  assignee: 'checker', attempt: 0, createdAt: 2, updatedAt: 3,
  objective: 'verify', acceptance: ['works'], verify: ['node --check a.js'], ...more,
})
const taskById = (team, id) => team.tasks.find(task => task.id === id)

function runtime(workspace) {
  const definitions = new Map(); const agents = new Map(); const deliveries = []; const events = []; const steered = []
  const session = {
    header: { cwd: workspace, version: 4, seedLength: 0 }, events: [],
    append(type, data) { events.push({ type, data }) },
    requestHeader() { return { config: { provider: 'fake', model: 'fake' } } },
  }
  const captain = { id: 'captain', status: 'idle', options: { provider: 'fake', model: 'fake' }, session, steer(message) { steered.push(message) }, followup() {}, cancel() {}, whenIdle: async () => {} }
  agents.set(captain.id, captain)
  for (const name of ['writerA', 'writerB', 'checker']) agents.set(name, { ...captain, id: name, status: 'idle' })
  const ctx = {
    effect: setup => setup(), on: () => () => {},
    tools: { register: definition => definitions.set(definition.name, definition) },
    agents: { list: () => [], get: id => agents.get(id) },
    llm: { resolveCallConfig: async config => config, listModels: async () => [] },
    subagents: {
      registerContinuableSetup: () => () => {},
      listChildren: async () => [...agents.keys()].filter(id => id !== 'captain').map(id => ({ id, label: `agent-teams:fixture:${id}` })),
      listDescendants: async () => [],
      followup: async (_parent, id) => { deliveries.push(id); return 'accepted' },
      interrupt() {}, drainContinuableChildren: async () => {},
    },
    logger: { debug() {}, warn() {} },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {}, toolPolicies: {} })
  return {
    ctx, agents, captain, deliveries, events, steered,
    call: (name, args, who = captain) => definitions.get(`agent_teams_${name}`).execute(args, { agent: who, signal: new AbortController().signal }),
  }
}

test('verdict binding: a write-style outOfScope covering an inherited judged artifact no longer vetoes the verdict', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'orphan-binding-'))
  try {
    await writeFile(join(workspace, 'a.js'), 'export const fixture = 1\n')
    const verification = pendingVerification('V', ['A'], {
      outOfScope: ['a.js'], strictBinding: true, scopeSyntax: 'exact-v1',
    })
    const team = teamOf([completedWrite('A'), verification])
    // The inherited judged artifact is the verification's subject even though
    // the task's own write-style boundary forbids editing it.
    assert.deepEqual(verdictScopePatterns(team, verification), ['a.js'])
    startVerdictBinding(workspace, team, verification)
    assert.deepEqual(verification.verdictStartScope, ['a.js'])
    assert.deepEqual(verification.verdictStartSnapshot.artifacts.map(item => item.path), ['a.js'])
    // A task whose *own* inScope contradicts its outOfScope is still refused.
    assert.throws(
      () => startVerdictBinding(workspace, team, { ...verification, inScope: ['a.js'] }),
      /conflicting/,
    )
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('real tools: a verification whose outOfScope covers the inherited artifact can claim its attempt', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'orphan-claim-'))
  const root = join(workspace, '.agent-teams')
  try {
    await writeFile(join(workspace, 'a.js'), 'export const fixture = 1\n')
    const rt = runtime(workspace)
    const verification = pendingVerification('V', ['A'], {
      outOfScope: ['a.js'], strictBinding: true, scopeSyntax: 'exact-v1',
    })
    await createTeamDir(root, teamOf([completedWrite('A'), verification], 'orphan-claim'))
    const claim = await rt.call('claim_task', { task_id: 'V' }, rt.agents.get('checker'))
    assert.equal(claim.status, 'claimed')
    assert.equal(claim.attempt, 1)
    assert.equal(typeof claim.attempt_id, 'string')
    const stored = taskById(await readTeam(root, 'orphan-claim'), 'V')
    assert.equal(stored.status, 'claimed')
    assert.equal(stored.attempt, 1)
    assert.equal(stored.attemptId, claim.attempt_id)
    assert.equal(stored.assignee, 'checker')
    assert.deepEqual(stored.verdictStartScope, ['a.js'])
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('cancelOrphanVerdictTasks: only pending, attempt 0, non-reassigning, structurally dead review/verification tasks are cancelled', () => {
  const failedWrite = {
    ...completedWrite('A'), status: 'failed', output: 'provider 403',
    attempt: 1, writeAuthors: ['writerA'], writeAuthorsComplete: true,
  }
  const liveWrite = {
    id: 'B', subject: 'B', kind: 'implementation', status: 'in_progress', dependencies: [],
    assignee: 'writerB', writeAuthors: ['writerB'], writeAuthorsComplete: true, attempt: 1, attemptId: 'att-b',
    createdAt: 0, updatedAt: 1, objective: 'write b.js', acceptance: ['b.js written'], verify: ['node --check b.js'], inScope: ['b.js'],
  }
  const pendingWrite = {
    id: 'C', subject: 'C', kind: 'implementation', status: 'pending', dependencies: [],
    assignee: 'writerB', attempt: 0, createdAt: 0, updatedAt: 1, objective: 'write c.js', acceptance: ['c.js written'], verify: ['node --check c.js'], inScope: ['c.js'],
  }
  const completedRepair = {
    id: 'P', subject: 'P', kind: 'repair', status: 'completed', dependencies: ['A'], sourceTaskId: 'A',
    assignee: 'writerB', writeAuthors: ['writerB'], writeAuthorsComplete: true, attempt: 1, createdAt: 0, updatedAt: 1,
    objective: 'repair a.js', acceptance: ['a.js fixed'], verify: ['node --check a.js'],
    acceptanceResults: [{ criterion: 'a.js fixed', status: 'passed' }], commandsRun: [{ command: 'node --check a.js', status: 'passed', exitCode: 0 }],
    inScope: ['a.js'], changedPaths: ['a.js'],
  }
  const failedRepair = {
    id: 'P2', subject: 'P2', kind: 'repair', status: 'failed', dependencies: ['A'], sourceTaskId: 'A',
    assignee: 'writerB', writeAuthors: ['writerB'], writeAuthorsComplete: true, attempt: 1, createdAt: 0, updatedAt: 1,
    objective: 'repair a.js', acceptance: ['a.js fixed'], verify: ['node --check a.js'], inScope: ['a.js'],
  }
  const tasks = [
    failedWrite, liveWrite, pendingWrite, completedRepair, failedRepair,
    pendingReview('R1', 'A'),
    pendingVerification('V1', ['A'], { outOfScope: ['a.js'] }),
    pendingReview('RLIVE', 'B'),
    pendingVerification('VWAIT', ['C']),
    pendingReview('RATTEMPT', 'A', { attempt: 1 }),
    pendingVerification('VREASSIGN', ['A'], { reassigning: true }),
    pendingVerification('VREPAIRED', ['A', 'P']),
    pendingReview('RREPAIRED', 'P', { dependencies: ['A', 'P'], assignee: 'checker' }),
    pendingReview('RX', 'MISSING', { dependencies: ['MISSING'] }),
    pendingReview('RDEAD', 'P2'),
    { id: 'W', subject: 'W', kind: 'work', status: 'pending', dependencies: ['R1'], assignee: 'writerB', attempt: 0, createdAt: 0, updatedAt: 0 },
  ]
  const team = teamOf(tasks)
  const cancelled = cancelOrphanVerdictTasks(team, 12345)

  assert.deepEqual(cancelled.map(item => item.taskId), ['R1', 'V1', 'RX', 'RDEAD'])
  assert.deepEqual(cancelled[0], {
    taskId: 'R1', kind: 'review',
    reason: { code: 'dead-dependency', reason: 'review must not depend on failed task "A" and no live repair in this chain supersedes it', blockedBy: ['A'], at: 12345 },
  })
  assert.deepEqual(cancelled[1], {
    taskId: 'V1', kind: 'verification',
    reason: { code: 'dead-dependency', reason: 'verification must not depend on failed task "A" and no live repair in this chain supersedes it', blockedBy: ['A'], at: 12345 },
  })
  assert.equal(cancelled[2].reason.code, 'invalid-lineage')
  assert.deepEqual(cancelled[2].reason.blockedBy, ['MISSING'])
  assert.equal(cancelled[3].reason.code, 'dead-dependency')
  assert.deepEqual(cancelled[3].reason.blockedBy, ['P2'])

  const r1 = taskById(team, 'R1')
  assert.equal(r1.status, 'cancelled')
  assert.equal(r1.updatedAt, 12345)
  assert.deepEqual(r1.autoCancelReason, cancelled[0].reason)
  assert.equal(r1.output, 'Auto-cancelled before start: review must not depend on failed task "A" and no live repair in this chain supersedes it')
  const v1 = taskById(team, 'V1')
  assert.equal(v1.status, 'cancelled')
  assert.equal(v1.output, 'Auto-cancelled before start: verification must not depend on failed task "A" and no live repair in this chain supersedes it')

  // Live, attempted, handoff-quiescing, repaired, already-terminal and non-verdict tasks are untouched.
  for (const id of ['A', 'B', 'C', 'P', 'P2', 'RLIVE', 'VWAIT', 'RATTEMPT', 'VREASSIGN', 'VREPAIRED', 'RREPAIRED', 'W']) {
    const task = taskById(team, id)
    assert.notEqual(task.status, 'cancelled', `${id} must not be auto-cancelled`)
    assert.equal(task.autoCancelReason, undefined, `${id} must not carry a cancellation reason`)
  }
  assert.equal(taskById(team, 'RATTEMPT').attempt, 1)
  assert.equal(taskById(team, 'RREPAIRED').status, 'pending')
  assert.equal(taskById(team, 'VREPAIRED').status, 'pending')
  // Dependencies are never rewritten by the sweep.
  assert.deepEqual(taskById(team, 'W').dependencies, ['R1'])
  assert.deepEqual(v1.dependencies, ['A'])
  // verdictChainFailure exposes the same terminal facts and is undefined for non-verdict tasks.
  assert.equal(verdictChainFailure(team, taskById(team, 'RLIVE')), undefined)
  assert.equal(verdictChainFailure(team, taskById(team, 'W')), undefined)
  assert.equal(verdictChainFailure(team, taskById(team, 'A')), undefined)
  assert.equal(verdictChainFailure(team, { ...taskById(team, 'VWAIT'), dependencies: ['A'] }).code, 'dead-dependency')
  // Idempotent: a second sweep cancels nothing.
  assert.deepEqual(cancelOrphanVerdictTasks(team, 12346), [])
})

test('real tools: a failed implementation cancels its orphaned pending review/verification, leaves the rest pending, notifies the captain and unblocks edit_plan', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'orphan-tools-'))
  const root = join(workspace, '.agent-teams')
  const patched = []
  try {
    for (const path of ['a.js', 'b.js']) await writeFile(join(workspace, path), 'export const fixture = 1\n')
    const rt = runtime(workspace)
    const activeWrite = (id, owner, path, attemptId) => ({
      id, subject: id, kind: 'implementation', status: 'in_progress', dependencies: [], assignee: owner,
      writeAuthors: [owner], writeAuthorsComplete: true, attempt: 1, attemptId,
      createdAt: 0, updatedAt: 1, objective: `write ${path}`, acceptance: [`${path} written`], verify: [`node --check ${path}`], inScope: [path],
    })
    const completedRepair = {
      id: 'P', subject: 'P', kind: 'repair', status: 'completed', dependencies: ['A'], sourceTaskId: 'A',
      assignee: 'writerB', writeAuthors: ['writerB'], writeAuthorsComplete: true, attempt: 1, createdAt: 5, updatedAt: 6,
      objective: 'repair a.js', acceptance: ['a.js fixed'], verify: ['node --check a.js'],
      acceptanceResults: [{ criterion: 'a.js fixed', status: 'passed' }], commandsRun: [{ command: 'node --check a.js', status: 'passed', exitCode: 0 }],
      inScope: ['a.js'], changedPaths: ['a.js'],
    }
    const work = (id, deps) => ({ id, subject: id, kind: 'work', status: 'pending', dependencies: deps, assignee: 'writerB', attempt: 0, createdAt: 0, updatedAt: 0 })
    const tasks = [
      activeWrite('A', 'writerA', 'a.js', 'att-a'),
      activeWrite('B', 'writerB', 'b.js', 'att-b'),
      completedRepair,
      pendingReview('RV', 'A'),
      pendingVerification('VV', ['A'], { outOfScope: ['a.js'], strictBinding: true, scopeSyntax: 'exact-v1' }),
      pendingVerification('ALIVE', ['B']),
      pendingReview('ALIVE_R', 'B'),
      pendingVerification('REPAIRED', ['A', 'P']),
      work('W', ['RV']),
      work('W2', ['VV']),
    ]
    const team = { id: 'orphan', name: 'orphan', captainSessionId: 'captain', createdAt: 0, taskSeq: tasks.length, members: ['writerA', 'writerB', 'checker'].map(member), tasks }
    await createTeamDir(root, team)

    // The state a failure used to leave behind (this is what old code kept):
    // a failed judged write with pending verdict tasks still waiting on it
    // blocks every edit_plan of the downstream graph. Reproduced in an
    // isolated workspace so the two fixtures do not share a state root.
    const stuckWorkspace = await mkdtemp(join(tmpdir(), 'orphan-stuck-'))
    try {
      for (const path of ['a.js', 'b.js']) await writeFile(join(stuckWorkspace, path), 'export const fixture = 1\n')
      const stuckRt = runtime(stuckWorkspace)
      const stuckTasks = JSON.parse(JSON.stringify(tasks))
      stuckTasks[0].status = 'failed'; stuckTasks[0].output = 'provider 403'
      await createTeamDir(join(stuckWorkspace, '.agent-teams'), { ...team, id: 'stuck', name: 'stuck', tasks: stuckTasks })
      await assert.rejects(
        stuckRt.call('edit_plan', { operations: [{ action: 'update_task', task_id: 'W', dependencies: [] }] }, stuckRt.captain),
        /review must not depend on failed task "A"/,
      )
    } finally {
      await rm(stuckWorkspace, { recursive: true, force: true })
    }

    // Capture session events for this process only: the installed harness does
    // not declare agent-teams/* in its vocabulary, so the emitter skips them
    // unless the vocabulary contains the type.
    if (!KNOWN_SESSION_EVENT_TYPES.has(EVENT_TYPE)) {
      KNOWN_SESSION_EVENT_TYPES.add(EVENT_TYPE)
      patched.push(EVENT_TYPE)
    }

    const writerA = rt.agents.get('writerA')
    const result = await rt.call('update_task', { task_id: 'A', attempt_id: 'att-a', status: 'failed', output: 'provider 403' }, writerA)
    assert.equal(result.task_id, 'A')
    assert.equal(result.status, 'failed')
    assert.equal(result.auto_cancelled.length, 2)
    assert.match(result.auto_cancelled[0], /RV \(review\): review must not depend on failed task "A"/)

    const saved = await readTeam(root, 'orphan')
    const rv = taskById(saved, 'RV'); const vv = taskById(saved, 'VV')
    for (const [task, kind] of [[rv, 'review'], [vv, 'verification']]) {
      assert.equal(task.status, 'cancelled')
      assert.equal(task.attempt, 0)
      assert.equal(task.attemptId, undefined)
      assert.deepEqual(task.autoCancelReason, {
        code: 'dead-dependency',
        reason: `${kind} must not depend on failed task "A" and no live repair in this chain supersedes it`,
        blockedBy: ['A'],
        at: task.autoCancelReason.at,
      })
      assert.equal(typeof task.autoCancelReason.at, 'number')
      assert.equal(task.output, `Auto-cancelled before start: ${task.autoCancelReason.reason}`)
      assert.equal(task.updatedAt, task.autoCancelReason.at)
    }

    // Everything that still has a live path is left untouched (the scheduler
    // may already have handed pending work to idle fixture members, so only
    // the cancellation state is asserted).
    for (const id of ['ALIVE', 'ALIVE_R', 'REPAIRED', 'B', 'P']) {
      const task = taskById(saved, id)
      assert.notEqual(task.status, 'cancelled', `${id} must stay live`)
      assert.equal(task.autoCancelReason, undefined, `${id} must not carry a cancellation reason`)
      assert.ok(!(task.output ?? '').startsWith('Auto-cancelled'), `${id} must not look auto-cancelled`)
    }
    // Dependencies are not rewritten: the captain replans them.
    assert.deepEqual(taskById(saved, 'W').dependencies, ['RV'])
    assert.deepEqual(taskById(saved, 'W2').dependencies, ['VV'])

    // One durable captain notice naming both cancellations and the next step.
    const mail = await readMailbox(root, 'orphan', 'captain')
    const notice = mail.find(message => typeof message.content === 'string' && message.content.includes('Auto-cancelled 2 never-started verdict tasks'))
    assert.ok(notice, JSON.stringify(mail))
    assert.match(notice.content, /RV \(review: review must not depend on failed task "A"/)
    assert.match(notice.content, /VV \(verification: verification must not depend on failed task "A"/)
    assert.match(notice.content, /blocked by A/)
    assert.match(notice.content, /edit_plan/)

    // One event per cancelled task, on the captain's session.
    const cancelledEvents = rt.events.filter(event => event.type === EVENT_TYPE && event.data.status === 'cancelled')
    assert.deepEqual(cancelledEvents.map(event => event.data.taskId).sort(), ['RV', 'VV'])
    for (const event of cancelledEvents) {
      assert.equal(event.data.teamId, 'orphan')
      assert.match(event.data.output, /^Auto-cancelled before start: /)
    }

    // With the orphaned verdict tasks terminal, edit_plan can now repoint the
    // downstream dependencies that waited on them.
    const edited = await rt.call('edit_plan', {
      operations: [
        { action: 'update_task', task_id: 'W', dependencies: [] },
        { action: 'update_task', task_id: 'W2', dependencies: [] },
      ],
    }, rt.captain)
    assert.equal(edited.status, 'running')
    const replanned = await readTeam(root, 'orphan')
    assert.deepEqual(taskById(replanned, 'W').dependencies, [])
    assert.deepEqual(taskById(replanned, 'W2').dependencies, [])
    assert.equal(taskById(replanned, 'RV').status, 'cancelled')
    assert.equal(taskById(replanned, 'VV').status, 'cancelled')
  } finally {
    for (const type of patched) KNOWN_SESSION_EVENT_TYPES.delete(type)
    await rm(workspace, { recursive: true, force: true })
  }
})

test('real tools: a failed review with verdict=reject cancels orphaned dependents; a needs_revision follow-up rewires them to the new repair/recheck instead', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'orphan-review-'))
  const root = join(workspace, '.agent-teams')
  try {
    for (const path of ['a.js', 'c.js']) await writeFile(join(workspace, path), 'export const fixture = 1\n')
    const rt = runtime(workspace)
    const writeA = completedWrite('A', 'writerA', ['a.js'])
    const writeC = completedWrite('C2', 'writerA', ['c.js'])
    const reviewReject = {
      id: 'R', subject: 'R', kind: 'review', status: 'in_progress', dependencies: ['A'], reviewedTaskId: 'A',
      assignee: 'checker', attempt: 1, attemptId: 'att-r', reviewedAttempt: 1, reviewedArtifacts: [artifact('a.js')],
      createdAt: 3, updatedAt: 4, objective: 'review a.js', acceptance: ['no blockers'],
    }
    const reviewNeedsRevision = {
      id: 'R2', subject: 'R2', kind: 'review', status: 'in_progress', dependencies: ['C2'], reviewedTaskId: 'C2',
      assignee: 'writerB', attempt: 1, attemptId: 'att-r2', reviewedAttempt: 1, reviewedArtifacts: [artifact('c.js')],
      createdAt: 3, updatedAt: 4, objective: 'review c.js', acceptance: ['no blockers'],
    }
    const tasks = [
      writeA, writeC, reviewReject, reviewNeedsRevision,
      pendingReview('RV', 'A', { dependencies: ['R'] }),
      pendingVerification('VV', ['R']),
      pendingVerification('VV2', ['R2']),
    ]
    const team = { id: 'review-fail', name: 'review-fail', captainSessionId: 'captain', createdAt: 0, taskSeq: tasks.length, members: ['writerA', 'writerB', 'checker'].map(member), tasks }
    await createTeamDir(root, team)

    const checker = rt.agents.get('checker')
    const rejected = await rt.call('update_task', {
      task_id: 'R', attempt_id: 'att-r', status: 'failed', verdict: 'reject', output: 'wrong approach',
      findings: [{ id: 'F1', severity: 'high', problem: 'wrong approach', requiredFix: 'rewrite a.js', file: 'a.js' }],
    }, checker)
    assert.equal(rejected.status, 'failed')
    assert.deepEqual([...rejected.auto_cancelled].sort(), [
      'RV (review): review must not depend on failed task "R" and no live repair in this chain supersedes it',
      'VV (verification): verification must not depend on failed task "R" and no live repair in this chain supersedes it',
    ])

    const afterReject = await readTeam(root, 'review-fail')
    assert.equal(taskById(afterReject, 'R').status, 'failed')
    assert.equal(taskById(afterReject, 'RV').status, 'cancelled')
    assert.equal(taskById(afterReject, 'VV').status, 'cancelled')
    assert.equal(taskById(afterReject, 'RV').autoCancelReason.code, 'dead-dependency')
    assert.equal(taskById(afterReject, 'VV').autoCancelReason.code, 'dead-dependency')
    // An unrelated live review and its verification are not orphaned by the
    // reject of another chain's review.
    const r2AfterReject = taskById(afterReject, 'R2')
    assert.notEqual(r2AfterReject.status, 'cancelled')
    assert.equal(r2AfterReject.autoCancelReason, undefined)
    const vv2AfterReject = taskById(afterReject, 'VV2')
    assert.notEqual(vv2AfterReject.status, 'cancelled')
    assert.equal(vv2AfterReject.autoCancelReason, undefined)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('real tools: a needs_revision failure rewires dependents to the new repair/recheck round, so they are not auto-cancelled', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'orphan-revision-'))
  const root = join(workspace, '.agent-teams')
  try {
    await writeFile(join(workspace, 'c.js'), 'export const fixture = 1\n')
    const rt = runtime(workspace)
    const writeC = completedWrite('C2', 'writerA', ['c.js'])
    const reviewNeedsRevision = {
      id: 'R2', subject: 'R2', kind: 'review', status: 'in_progress', dependencies: ['C2'], reviewedTaskId: 'C2',
      assignee: 'writerB', attempt: 1, attemptId: 'att-r2', reviewedAttempt: 1, reviewedArtifacts: [artifact('c.js')],
      createdAt: 3, updatedAt: 4, objective: 'review c.js', acceptance: ['no blockers'],
    }
    const tasks = [writeC, reviewNeedsRevision, pendingVerification('VV2', ['R2'])]
    const team = { id: 'review-revision', name: 'review-revision', captainSessionId: 'captain', createdAt: 0, taskSeq: tasks.length, members: ['writerA', 'writerB', 'checker'].map(member), tasks }
    await createTeamDir(root, team)
    const revision = await rt.call('update_task', {
      task_id: 'R2', attempt_id: 'att-r2', status: 'failed', verdict: 'needs_revision', output: 'one bug left',
      findings: [{ id: 'F2', severity: 'high', problem: 'bug', requiredFix: 'fix c.js', file: 'c.js' }],
    }, rt.agents.get('writerB'))
    assert.equal(revision.status, 'failed')
    assert.deepEqual(revision.auto_cancelled ?? [], [])
    assert.match(revision.follow_up, /Automatic quality follow-up for R2/)

    const afterRevision = await readTeam(root, 'review-revision')
    const vv2 = taskById(afterRevision, 'VV2')
    assert.notEqual(vv2.status, 'cancelled')
    assert.equal(vv2.autoCancelReason, undefined)
    const repair = afterRevision.tasks.find(task => task.kind === 'repair' && task.sourceTaskId === 'C2')
    const recheck = afterRevision.tasks.find(task => task.kind === 'review' && task.reviewedTaskId === repair?.id)
    assert.ok(repair, 'needs_revision should have opened a repair round')
    assert.ok(recheck, 'needs_revision should have opened a re-check round')
    assert.deepEqual(vv2.dependencies, [recheck.id])
    const mail = await readMailbox(root, 'review-revision', 'captain')
    assert.ok(!mail.some(message => typeof message.content === 'string' && message.content.includes('Auto-cancelled')))
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('cancelOrphanVerdictTasks: a cancelled orphan strands downstream verdicts in the same sweep (fixed point, review before verification)', () => {
  // A failed non-write task X kills a pending review R1 (dead-dependency); the
  // verification V2 that depends on R1 only becomes dead *after* R1 is
  // cancelled. V2's own write lineage reaches only the healthy write B (X is not
  // a write), so V2 is not dead on the first pass. A single array-order pass
  // would miss it; the sweep must iterate to a fixed point.
  const failedWork = { id: 'X', subject: 'X', kind: 'work', status: 'failed', output: 'provider 403', dependencies: [], assignee: 'writerB', attempt: 1, createdAt: 1, updatedAt: 2 }
  const healthyWrite = completedWrite('B', 'writerB', ['b.js'])
  const reviewR1 = pendingReview('R1', 'B', { dependencies: ['B', 'X'] }) // judges healthy B, dead-ends on failed work X
  const verificationV2 = pendingVerification('V2', ['R1'])
  const downstreamWork = { id: 'W', subject: 'W', kind: 'work', status: 'pending', dependencies: ['V2'], assignee: 'writerB', attempt: 0, createdAt: 5, updatedAt: 5 }
  // Deliberately list the verification before its upstream review so a
  // single-pass implementation would miss it.
  const team = teamOf([failedWork, healthyWrite, verificationV2, reviewR1, downstreamWork])
  const cancelled = cancelOrphanVerdictTasks(team, 4242)

  assert.deepEqual([...cancelled.map(item => item.taskId)].sort(), ['R1', 'V2'])
  assert.equal(taskById(team, 'R1').status, 'cancelled')
  assert.equal(taskById(team, 'V2').status, 'cancelled')
  // R1 dies on its failed work dependency X; V2 dies on the now-cancelled R1
  // (transitive) — V2's blockedBy names R1, not the deeper X.
  assert.equal(taskById(team, 'R1').autoCancelReason.code, 'dead-dependency')
  assert.deepEqual(taskById(team, 'R1').autoCancelReason.blockedBy, ['X'])
  assert.equal(taskById(team, 'V2').autoCancelReason.code, 'dead-dependency')
  assert.deepEqual(taskById(team, 'V2').autoCancelReason.blockedBy, ['R1'])
  // The failed non-write task is not a verdict task and stays untouched.
  assert.equal(taskById(team, 'X').status, 'failed')
  // Downstream non-verdict work is untouched and its dependency is not rewritten.
  assert.equal(taskById(team, 'W').status, 'pending')
  assert.deepEqual(taskById(team, 'W').dependencies, ['V2'])
  // Idempotent: the second sweep cancels nothing further.
  assert.deepEqual(cancelOrphanVerdictTasks(team, 4243), [])
})
