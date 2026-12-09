/**
 * `agentTeams` service: the read-only board surface a host plugin (goal-loop)
 * looks up with `ctx.get('agentTeams')`.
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
import { createAgentTeamsService } from '../lib/service.js'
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