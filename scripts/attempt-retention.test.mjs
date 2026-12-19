#!/usr/bin/env node
/**
 * Attempt-retention regression for the wake-up path (upstream 0.1.31 #345/#301).
 *
 * Two guarantees are pinned here:
 *
 * A2-1 — a member that still owns an unfinished task keeps the same attempt
 * number and attempt id across wake-ups. The parked marker is process-local;
 * what the tests observe is the durable record (`team.json`), the scheduler's
 * dispatch calls and the assignment prompt, which is exactly the visible
 * contract from docs/upstream-alignment-r2.md.
 *
 * A2-2 — when a member goes idle with an unfinished attempt, the captain is
 * told once per (member, task, attempt). The notice lives in the durable
 * mailbox with a deterministic id, so repeated idle edges, repeated kicks and
 * a restarted process cannot produce a second copy.
 *
 * The fixture mirrors the probe recorded in the spec: a real temp state root,
 * real `team.json`/mailbox files, a fake context whose `agent/status` handler
 * is driven directly, and a stub `agent` object enough for the scheduler.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installTeamScheduler } from '../lib/scheduler.js'
import {
  CAPTAIN_KEY,
  createTeamDir,
  readMailbox,
  readPendingMailbox,
  readTeam,
  stateLockKey,
  withTeamLock,
  writeTeam,
} from '../lib/state.js'

const SETTLE_MS = 250

function session(workspace) {
  return {
    header: { cwd: workspace, version: 4 },
    events: [],
    append() {},
  }
}

function makeAgent(id, workspace) {
  return {
    id,
    status: 'idle',
    session: session(workspace),
    steers: [],
    steer(message) {
      this.steers.push(message)
      return true
    },
    async whenIdle() {},
  }
}

/**
 * Build one scheduler instance over `workspace`. Each test gets a fresh
 * context, so a "restarted process" is just a second instance.
 */
function makeScheduler(workspace) {
  const agents = new Map()
  const handlers = new Map()
  const dispatches = []
  const warnings = []
  const captain = makeAgent(CAPTAIN_KEY, workspace)
  const member = makeAgent('writerA', workspace)
  agents.set(CAPTAIN_KEY, captain)
  agents.set('writerA', member)

  const ctx = {
    on(event, handler) {
      handlers.set(event, handler)
    },
    agents: { get: (id) => agents.get(id) },
    logger: { debug() {}, info() {}, warn: (message) => warnings.push(message) },
  }

  const scheduler = installTeamScheduler(ctx, {
    stateDir: '.agent-teams',
    dispatch: async (_captainSession, teamId, memberName, text, _signal, mode, attemptId) => {
      dispatches.push({ teamId, memberName, mode, attemptId, text })
      return true
    },
  })

  return { scheduler, agents, handlers, dispatches, warnings, captain, member }
}

async function setup(t, teamOverrides = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'attempt-retention-'))
  const stateRoot = join(workspace, '.agent-teams')
  const team = {
    id: 'fixture',
    name: 'fixture',
    captainSessionId: CAPTAIN_KEY,
    createdAt: 1,
    taskSeq: 1,
    members: [{ id: 'writerA', name: 'writerA', status: 'idle', joinedAt: 1 }],
    tasks: [{
      id: 't1',
      subject: 'task t1',
      description: 't1 description',
      status: 'claimed',
      assignee: 'writerA',
      dependencies: [],
      attempt: 1,
      attemptId: 'attempt-A',
      kind: 'work',
      createdAt: 1,
      updatedAt: 2,
    }],
    ...teamOverrides,
  }
  await createTeamDir(stateRoot, team)
  t.after(async () => {
    await rm(workspace, { recursive: true, force: true })
  })
  return { workspace, stateRoot, team }
}

function emitStatus(director, status) {
  const handler = director.handlers.get('agent/status')
  assert.equal(typeof handler, 'function', 'scheduler must subscribe to agent/status')
  handler({ agent: director.member, status })
}

function settle() {
  return new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
}

async function waitFor(predicate, label, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function taskOf(stateRoot) {
  const team = await readTeam(stateRoot, 'fixture')
  return team.tasks[0]
}

async function parkedMessages(stateRoot) {
  const messages = await readMailbox(stateRoot, 'fixture', CAPTAIN_KEY)
  return messages.filter((message) => message.id.startsWith('parked-attempt:'))
}

test('R1 a parked attempt survives a running edge followed by dispose + kick', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const director = makeScheduler(workspace)

  emitStatus(director, 'idle')
  await waitFor(async () => (await parkedMessages(stateRoot)).length === 1, 'idle edge park')
  emitStatus(director, 'running')
  await settle()
  director.agents.delete('writerA') // the harness disposed the AgentHandle
  await director.scheduler.kickTeam(workspace, 'fixture')

  const task = await taskOf(stateRoot)
  assert.equal(task.attempt, 1)
  assert.equal(task.attemptId, 'attempt-A')
  assert.equal(director.dispatches.length, 0, 'a parked attempt must not be re-dispatched')
})

test('R2 idle → running → idle → kick keeps the attempt (original protection)', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const director = makeScheduler(workspace)

  emitStatus(director, 'idle')
  await waitFor(async () => (await parkedMessages(stateRoot)).length === 1, 'first idle edge')
  emitStatus(director, 'running')
  await settle()
  emitStatus(director, 'idle')
  await waitFor(async () => (await readTeam(stateRoot, 'fixture')).members[0].status === 'idle', 'second idle edge')
  await director.scheduler.kickTeam(workspace, 'fixture')

  const task = await taskOf(stateRoot)
  assert.equal(task.attempt, 1)
  assert.equal(task.attemptId, 'attempt-A')
  assert.equal(director.dispatches.length, 0)
})

test('R3 repeated kicks after a parked idle edge keep the attempt and notify once', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const director = makeScheduler(workspace)

  emitStatus(director, 'idle')
  await waitFor(async () => (await parkedMessages(stateRoot)).length === 1, 'parked notification')
  await director.scheduler.kickTeam(workspace, 'fixture')
  await director.scheduler.kickTeam(workspace, 'fixture')
  await settle()

  const task = await taskOf(stateRoot)
  assert.equal(task.attempt, 1)
  assert.equal(task.attemptId, 'attempt-A')
  assert.equal(director.dispatches.length, 0)
  assert.equal((await parkedMessages(stateRoot)).length, 1, 'one notice per parked attempt')
})

test('R4 a second idle edge for the same attempt does not notify again', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const director = makeScheduler(workspace)

  emitStatus(director, 'idle')
  await waitFor(async () => (await parkedMessages(stateRoot)).length === 1, 'first notice')
  const [first] = await parkedMessages(stateRoot)

  emitStatus(director, 'idle')
  await settle()

  const messages = await parkedMessages(stateRoot)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].id, first.id)
})

test('R5 a new attempt id is allowed one new notice', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const director = makeScheduler(workspace)

  emitStatus(director, 'idle')
  await waitFor(async () => (await parkedMessages(stateRoot)).length === 1, 'first notice')

  const team = await readTeam(stateRoot, 'fixture')
  team.tasks[0].attempt = 2
  team.tasks[0].attemptId = 'attempt-B'
  await writeTeam(stateRoot, team)

  emitStatus(director, 'idle')
  await waitFor(async () => (await parkedMessages(stateRoot)).length === 2, 'second notice')

  const messages = await parkedMessages(stateRoot)
  const ids = messages.map((message) => message.id).sort()
  assert.notEqual(ids[0], ids[1])
  assert.ok(ids.some((id) => id.includes('attempt-A')))
  assert.ok(ids.some((id) => id.includes('attempt-B')))
  assert.equal((await taskOf(stateRoot)).attempt, 2)
})

test('R6 a fresh scheduler cold-recovers once, then keeps the attempt', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const director = makeScheduler(workspace) // new process: no parked marker yet

  await director.scheduler.kickTeam(workspace, 'fixture')
  await waitFor(async () => director.dispatches.length === 1, 'cold recovery dispatch')
  assert.equal((await taskOf(stateRoot)).attempt, 2, 'one cold recovery bumps the attempt')

  await director.scheduler.kickTeam(workspace, 'fixture')
  await settle()
  assert.equal((await taskOf(stateRoot)).attempt, 2)
  assert.equal(director.dispatches.length, 1, 'the parked marker stops a second bump')
})

test('R7 a finished task produces no parked notice and no re-dispatch', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const director = makeScheduler(workspace)

  const team = await readTeam(stateRoot, 'fixture')
  Object.assign(team.tasks[0], { status: 'completed', verdict: 'pass', attemptId: undefined, handoffId: undefined })
  await writeTeam(stateRoot, team)

  emitStatus(director, 'idle')
  await settle()
  await director.scheduler.kickTeam(workspace, 'fixture')
  await settle()

  assert.equal((await parkedMessages(stateRoot)).length, 0)
  assert.equal(director.dispatches.length, 0)
})

test('R8 a reassigning task is not announced as parked', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const director = makeScheduler(workspace)

  const team = await readTeam(stateRoot, 'fixture')
  team.tasks[0].reassigning = true
  await writeTeam(stateRoot, team)

  emitStatus(director, 'idle')
  await settle()

  assert.equal((await parkedMessages(stateRoot)).length, 0)
})

test('R9 an accepted notification is steered once and marked delivered', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const director = makeScheduler(workspace)

  emitStatus(director, 'idle')
  await waitFor(async () => director.captain.steers.length === 1, 'captain steer')
  await waitFor(
    async () => (await parkedMessages(stateRoot))[0]?.deliveredAt !== undefined,
    'notification delivered'
  )

  const [message] = await parkedMessages(stateRoot)
  assert.equal(message.deliveredAt !== undefined, true, 'accepted notice is marked delivered')
  assert.equal((await readPendingMailbox(stateRoot, 'fixture', CAPTAIN_KEY)).length, 0)

  const text = director.captain.steers[0].content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
  assert.match(text, /\[Source task t1, attempt_id attempt-A/)
  assert.match(text, /parked/)
})

test('R9b a failed steer leaves the notification pending for the next turn', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const director = makeScheduler(workspace)
  director.captain.steer = () => {
    throw new Error('captain offline')
  }

  emitStatus(director, 'idle')
  await waitFor(async () => (await parkedMessages(stateRoot)).length === 1, 'parked notification')
  await settle()

  const [message] = await parkedMessages(stateRoot)
  assert.equal(message.deliveryClaimedAt, undefined)
  const pending = await readPendingMailbox(stateRoot, 'fixture', CAPTAIN_KEY)
  assert.equal(pending.some((entry) => entry.id === message.id), true)
})

test('R10 scheduler and model-facing tools share the canonical team queue', async (t) => {
  const { workspace, stateRoot } = await setup(t)
  const aliasWorkspace = `${workspace}-alias`
  await symlink(workspace, aliasWorkspace, process.platform === 'win32' ? 'junction' : 'dir')
  t.after(async () => {
    await rm(aliasWorkspace, { recursive: true, force: true })
  })
  const director = makeScheduler(workspace)

  let lockEntered = false
  let kick
  const holding = withTeamLock(stateLockKey('team', stateRoot, 'fixture'), async () => {
    lockEntered = true
    let kicked = false
    kick = director.scheduler.kickTeam(aliasWorkspace, 'fixture')
    kick.then(() => { kicked = true }, () => { kicked = true })
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(kicked, false, 'scheduler must wait behind a tool-held team lock, even through a path alias')
  })

  await waitFor(() => lockEntered, 'tool lock entry')
  await holding
  await kick
})
