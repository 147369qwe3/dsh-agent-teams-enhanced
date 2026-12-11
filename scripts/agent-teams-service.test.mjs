/**
 * Private `agentTeamsEnhanced` service: the read-only board surface a host
 * plugin can use without colliding with DSH's native `agentTeams` service.
 *
 * The contract under test is the one goal-loop's dispatcher actually calls:
 * `tryMembership` / `listTasks` / `listMembers` are synchronous and must never
 * throw, because goal-loop probes them on every gate evaluation and turns a
 * throw into "the gate is broken" rather than "no team".
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createAgentTeamsService, provideAgentTeamsService, AGENT_TEAMS_SERVICE_KEY } from '../lib/service.js'
import { archiveTeamDir, createTeamDir } from '../lib/state.js'

const STATE_DIR = '.agent-teams-enhanced'

/** A caller as DSH hands it to a tool handler: id plus session cwd. */
function agent(sessionId, workspace) {
  return { id: sessionId, session: { header: { cwd: workspace } } }
}

function team(overrides = {}) {
  return {
    id: 'alpha',
    name: 'alpha',
    captainSessionId: 'lead-session',
    createdAt: 1,
    taskSeq: 3,
    phase: 'running',
    members: [
      { id: 'member-session', name: 'writer', status: 'working', joinedAt: 1 },
      { id: 'gone-session', name: 'retired', status: 'removed', joinedAt: 1 },
    ],
    tasks: [
      { id: 't1', subject: 'write it', kind: 'work', status: 'completed', dependencies: [], attempt: 0, createdAt: 1, updatedAt: 2 },
      { id: 't2', subject: 'check it', kind: 'work', status: 'in_progress', assignee: 'writer', dependencies: ['t1'], attempt: 0, createdAt: 1, updatedAt: 2 },
    ],
    ...overrides,
  }
}

async function fixture() {
  const workspace = await mkdtemp(join(tmpdir(), 'agent-teams-service-'))
  const stateRoot = join(workspace, STATE_DIR)
  return { workspace, stateRoot }
}

test('service: the captain is the lead, a working member is a member, a stranger is neither', async () => {
  const { workspace, stateRoot } = await fixture()
  try {
    await createTeamDir(stateRoot, team())
    const service = createAgentTeamsService({ stateDir: STATE_DIR })

    assert.deepEqual(service.tryMembership(agent('lead-session', workspace)), {
      role: 'lead',
      teamId: 'alpha',
      name: 'alpha',
    })
    assert.deepEqual(service.tryMembership(agent('member-session', workspace)), {
      role: 'member',
      teamId: 'alpha',
      name: 'writer',
    })
    // removed members and unrelated sessions are not members
    assert.equal(service.tryMembership(agent('gone-session', workspace)), undefined)
    assert.equal(service.tryMembership(agent('stranger', workspace)), undefined)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('service: a bare session id cannot resolve a workspace, so it is not a member', async () => {
  const { workspace, stateRoot } = await fixture()
  try {
    await createTeamDir(stateRoot, team())
    const service = createAgentTeamsService({ stateDir: STATE_DIR })
    assert.equal(service.tryMembership('lead-session'), undefined)
    assert.deepEqual(service.listTasks('lead-session'), [])
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('service: a staged plan exposes no board until it is approved', async () => {
  const { workspace, stateRoot } = await fixture()
  try {
    await createTeamDir(stateRoot, team({ id: 'staged', name: 'staged', phase: 'staged' }))
    const service = createAgentTeamsService({ stateDir: STATE_DIR })
    assert.equal(service.tryMembership(agent('lead-session', workspace)), undefined)
    assert.equal(service.tryMembership(agent('member-session', workspace)), undefined)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('service: listTasks carries the fields a foreign dispatcher needs', async () => {
  const { workspace, stateRoot } = await fixture()
  try {
    await createTeamDir(stateRoot, team())
    const service = createAgentTeamsService({ stateDir: STATE_DIR })

    assert.deepEqual(service.listTasks(agent('lead-session', workspace)), [
      { id: 't1', subject: 'write it', status: 'completed' },
      { id: 't2', subject: 'check it', status: 'in_progress', assignee: 'writer', blockedBy: ['t1'] },
    ])
    // members read the same board
    assert.deepEqual(
      service.listMembers(agent('member-session', workspace)),
      [{ name: 'writer', status: 'working' }],
    )
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('service: an archived team is history, and a corrupt record does not hide the live board', async () => {
  const { workspace, stateRoot } = await fixture()
  try {
    await createTeamDir(stateRoot, team({ id: 'old', name: 'old', captainSessionId: 'old-lead' }))
    await archiveTeamDir(stateRoot, 'old')
    // A corrupt team.json sitting beside a healthy one: the reader skips it.
    await mkdir(join(stateRoot, 'broken'), { recursive: true })
    await writeFile(join(stateRoot, 'broken', 'team.json'), '{ not json', 'utf8')
    await createTeamDir(stateRoot, team({ id: 'live', name: 'live' }))

    const service = createAgentTeamsService({ stateDir: STATE_DIR })
    assert.equal(service.tryMembership(agent('old-lead', workspace)), undefined, 'archived captain is not the lead of anything')
    assert.deepEqual(
      service.listTasks(agent('lead-session', workspace)).map((t) => t.id),
      ['t1', 't2'],
      'the healthy team still answers',
    )
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('service: with no state root the surface answers empty instead of throwing', () => {
  const service = createAgentTeamsService({ stateDir: STATE_DIR })
  assert.equal(service.tryMembership(agent('lead-session', 'C:/definitely/not/here')), undefined)
  assert.deepEqual(service.listTasks(agent('lead-session', 'C:/definitely/not/here')), [])
  assert.deepEqual(service.listMembers(agent('lead-session', 'C:/definitely/not/here')), [])
  assert.equal(service.tryMembership(undefined), undefined)
})

test('service: private key coexists while native agentTeams is registered but still loading', async () => {
  const host = new Context()
  let markRegistered
  let releaseNative
  const registered = new Promise(resolve => { markRegistered = resolve })
  const nativeReady = new Promise(resolve => { releaseNative = resolve })
  const nativeFiber = host.plugin({ async apply(ctx) {
    ctx.provide('agentTeams', { native: true })
    markRegistered()
    await nativeReady
  } })
  let privateFiber
  try {
    await registered
    assert.equal(host.get('agentTeams'), undefined, 'strict lookup hides the not-yet-active native service')
    assert.ok(host.get('agentTeams', false), 'Cordis has already reserved the native name')

    let legacyContinued = false
    const legacyFiber = host.plugin({ apply(ctx) {
      ctx = ctx.extend()
      if (ctx.get('agentTeams') === undefined) ctx.provide('agentTeams', { legacy: true })
      legacyContinued = true
    } })
    await assert.rejects(
      async () => await legacyFiber.await(),
      /service "agentTeams" has been registered/u,
      'the former guard misses the reserved native service and tears down its plugin fiber',
    )
    assert.equal(legacyContinued, false)
    await legacyFiber.dispose()

    let privateContinued = false
    privateFiber = host.plugin({ apply(ctx) {
      ctx = ctx.extend()
      provideAgentTeamsService(ctx, { stateDir: STATE_DIR })
      privateContinued = true
    } })
    await privateFiber

    assert.equal(AGENT_TEAMS_SERVICE_KEY, 'agentTeamsEnhanced')
    assert.equal(host.get('agentTeamsEnhanced')?.tryMembership(agent('stranger', 'C:/missing')), undefined)
    assert.equal(privateContinued, true, 'the renamed service allows later plugin setup to continue')

    let siblingService
    const consumerFiber = host.plugin({ apply(ctx) {
      ctx = ctx.extend()
      siblingService = ctx.get('agentTeamsEnhanced')
    } })
    await consumerFiber
    assert.ok(siblingService, 'a sibling plugin can resolve the published private service')
    await consumerFiber.dispose()

    releaseNative()
    await nativeFiber
    assert.deepEqual(host.get('agentTeams'), { native: true })
    assert.ok(host.get('agentTeamsEnhanced'))
  } finally {
    releaseNative?.()
    if (privateFiber) await privateFiber.dispose()
    await nativeFiber.dispose()
    await host.fiber.dispose()
  }
})
