#!/usr/bin/env node
/**
 * Slice A: a new member stores immutable capability evidence; status reports
 * drift but never repairs it. Legacy teams without that evidence stay readable.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTeamDir, readTeam } from '../lib/state.js'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createMemberCapabilitySnapshot, compareMemberCapabilitySnapshot } from '../lib/capability-snapshot.js'

const root = () => mkdtemp(join(tmpdir(), 'agent-teams-capability-'))
const digest = value => createHash('sha256').update(value).digest('hex')

function member(overrides = {}) {
  const base = {
    id: 'child',
    name: 'worker',
    role: 'engineer',
    provider: 'provider-a',
    model: 'model-a',
    reasoningEffort: 'high',
    toolPolicy: 'research',
    expert: 'engineering-code-reviewer',
    executionPrompt: 'Follow the task contract.',
    joinedAt: 1_700_000_000_000,
    status: 'idle',
  }
  return { ...base, ...overrides }
}

function withSnapshot(value, overrides = {}) {
  return { ...value, capabilitySnapshot: createMemberCapabilitySnapshot(value, 1_700_000_000_001), ...overrides }
}

function teamOf(members) {
  return {
    name: 'Capability Team',
    id: 'cap-team',
    captainSessionId: 'captain',
    createdAt: 1_700_000_000_000,
    members,
    tasks: [],
    taskSeq: 0,
  }
}

/**
 * A small fake host around the real registered tools. It reuses the existing
 * runtime(workspace) pattern: registered definitions, an in-memory agent
 * registry, and a captain whose workspace points at a temp directory.
 */
function runtime(workspace) {
  const definitions = new Map()
  const agents = new Map()
  const captain = {
    id: 'captain', status: 'idle', options: { provider: 'provider-a', model: 'model-a', reasoningEffort: 'high' },
    session: {
      id: 'captain-session', header: { cwd: workspace, seedLength: 0 }, events: [], append() {},
      requestHeader() { return { config: { provider: 'provider-a', model: 'model-a', reasoningEffort: 'high' } } },
    },
    steer() {}, followup() {}, cancel() {}, whenIdle: async () => {},
  }
  agents.set(captain.id, captain)
  const ctx = {
    effect: setup => setup(),
    on: () => () => {},
    tools: { register: definition => definitions.set(definition.name, definition) },
    agents: { list: () => [...agents.values()], get: id => agents.get(id) },
    llm: {
      resolveCallConfig: async config => config,
      listModels: async () => [],
    },
    subagents: {
      registerContinuableSetup: () => () => {},
      list: () => ['spawn'],
      listChildren: async () => [],
      listDescendants: async () => [],
      followup: async () => 'accepted',
      interrupt() {},
      drainContinuableChildren: async () => {},
    },
    logger: { debug() {}, warn() {} },
  }
  registerAgentTeamsTools(ctx, {
    stateDir: '.agent-teams',
    memberProvider: 'spawn',
    memberMaxDepth: 0,
    maxMembers: 8,
    profiles: {},
    toolPolicies: {},
  })
  const tool = name => definitions.get(`agent_teams_${name}`)
  return {
    ctx,
    agents,
    captain,
    call: (name, args, who = captain) => tool(name).execute(args, { agent: who, signal: new AbortController().signal }),
    render: (name, value) => tool(name).output.render({}, value),
  }
}

async function createTeam(rt) {
  return rt.call('create', {
    name: 'Capability Team',
    description: 'Snapshot regression team',
  })
}

test('new member persists capabilitySnapshot matching effective creation values', async () => {
  const workspace = await root()
  try {
    const rt = runtime(workspace)
    const created = await createTeam(rt)
    const result = await rt.call('add_member', {
      name: 'worker',
      role: 'engineer',
      provider: 'provider-a',
      model: 'model-a',
      reasoning_effort: 'high',
      executionPrompt: 'Follow the task contract.',
    })
    const state = await readTeam(join(workspace, '.agent-teams'), created.team_id)
    const stored = state.members.find(item => item.name === 'worker')
    assert.ok(stored.capabilitySnapshot)
    assert.deepEqual(stored.capabilitySnapshot, {
      provider: result.provider,
      model: result.model,
      reasoningEffort: result.reasoning_effort,
      toolPolicy: null,
      expert: null,
      executionPromptDigest: digest('Follow the task contract.'),
      capturedAt: stored.capabilitySnapshot.capturedAt,
    })
    assert.equal(typeof stored.capabilitySnapshot.capturedAt, 'number')
    assert.equal(compareMemberCapabilitySnapshot(stored).status, 'applied')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('pure comparator reports each drifted field and leaves TeamMember unchanged', () => {
  const original = withSnapshot(member())
  const changed = {
    ...original,
    provider: 'provider-b',
    model: 'model-b',
    reasoningEffort: 'medium',
    toolPolicy: 'write',
    expert: 'other-expert',
    executionPrompt: 'A different execution prompt.',
  }
  const before = JSON.stringify(changed)
  const report = compareMemberCapabilitySnapshot(changed)
  assert.equal(report.status, 'overridden')
  assert.deepEqual(report.fields.map(field => field.status), [
    'overridden', 'overridden', 'overridden', 'overridden', 'overridden', 'overridden', 'applied',
  ])
  assert.equal(report.fields[0].declared, 'provider-a')
  assert.equal(report.fields[0].actual, 'provider-b')
  assert.equal(report.fields[5].declared, digest('Follow the task contract.'))
  assert.equal(report.fields[5].actual, digest('A different execution prompt.'))
  assert.equal(JSON.stringify(changed), before, 'comparison must not mutate the member')
})

test('missing snapshot keys are not-persisted and make the member unverified', () => {
  const base = withSnapshot(member())
  const { provider: _provider, ...withoutProvider } = base.capabilitySnapshot
  const partial = { ...base, capabilitySnapshot: withoutProvider }
  const report = compareMemberCapabilitySnapshot(partial)
  assert.equal(report.status, 'unverified')
  assert.equal(report.fields[0].field, 'provider')
  assert.equal(report.fields[0].status, 'not-persisted')
  assert.equal(report.fields[0].reason, 'not-persisted')
  assert.equal(report.fields[1].status, 'applied')

  const corrupted = { ...base, capabilitySnapshot: { ...base.capabilitySnapshot, model: 42 } }
  const corruptedReport = compareMemberCapabilitySnapshot(corrupted)
  assert.equal(corruptedReport.status, 'unverified')
  assert.equal(corruptedReport.fields[1].status, 'unverified')
  assert.equal(corruptedReport.fields[1].reason, 'invalid-declared-value')
})

test('legacy members degrade to unverifiable without throwing or corrupting team.json', async () => {
  const workspace = await root()
  const stateRoot = join(workspace, '.agent-teams')
  try {
    const legacy = member({ name: 'legacy', capabilitySnapshot: undefined })
    await createTeamDir(stateRoot, teamOf([legacy]))
    const state = await readTeam(stateRoot, teamOf([legacy]).id)
    assert.equal(state.members[0].capabilitySnapshot, undefined)
    const report = compareMemberCapabilitySnapshot(state.members[0])
    assert.equal(report.status, 'unverified')
    assert.equal(report.fields.length, 7)
    assert.ok(report.fields.every(field => field.status === 'not-persisted'))

    const rt = runtime(workspace)
    const rawPath = join(stateRoot, teamOf([legacy]).id, 'team.json')
    const before = await readFile(rawPath, 'utf8')
    const status = await rt.call('status', {})
    const rendered = rt.render('status', status)[0].text
    assert.match(rendered, /capability drift unverified: legacy/)
    assert.match(rendered, /provider=not-persisted/)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('status is silent on applied snapshots and names member plus field on drift', async () => {
  const workspace = await root()
  try {
    const rt = runtime(workspace)
    const applied = withSnapshot(member({ name: 'steady' }))
    await createTeamDir(join(workspace, '.agent-teams'), teamOf([applied]))
    const appliedReport = compareMemberCapabilitySnapshot(applied)
    assert.equal(appliedReport.status, 'applied')
    const baseStatus = {
      team_name: 'Capability Team', viewer: 'captain',
      members: [{
        name: 'steady', role: 'engineer', provider: 'provider-a', model: 'model-a',
        reasoning_effort: 'high', tool_policy: 'research', status: 'idle', activity: 'unknown',
        capability: appliedReport,
      }],
      tasks: [], captain_inbox: [], member_inboxes: {}, mailbox_warnings: [], mailbox_warning_count: 0,
    }
    const quiet = rt.render('status', baseStatus)[0].text
    assert.doesNotMatch(quiet, /capability drift/)

    const drifted = { ...applied, name: 'changed', provider: 'provider-b' }
    const driftReport = compareMemberCapabilitySnapshot(drifted)
    const loud = rt.render('status', {
      ...baseStatus,
      members: [{ ...baseStatus.members[0], name: 'changed', capability: driftReport }],
    })[0].text
    assert.match(loud, /capability drift overridden: changed/)
    assert.match(loud, /provider=overridden/)
    assert.match(loud, /"provider-b"/)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('status report is read-only: no team.json rewrite and no respawn', async () => {
  const workspace = await root()
  const stateRoot = join(workspace, '.agent-teams')
  try {
    const snapshot = withSnapshot(member())
    const drifted = { ...snapshot, model: 'tampered-model' }
    const team = teamOf([drifted])
    await createTeamDir(stateRoot, team)
    const rawPath = join(stateRoot, team.id, 'team.json')
    const before = await readFile(rawPath, 'utf8')
    const rt = runtime(workspace)
    let spawnCalls = 0
    rt.ctx.subagents.prepareContinuable = async () => { spawnCalls += 1; throw new Error('status must not spawn') }
    const status = await rt.call('status', {})
    const rendered = rt.render('status', status)[0].text
    assert.match(rendered, /model=overridden/)
    assert.match(rendered, /"tampered-model"/)
    assert.equal(await readFile(rawPath, 'utf8'), before, 'status rewrote team.json')
    assert.equal(spawnCalls, 0, 'status attempted to rebuild the member')
    const after = await readTeam(stateRoot, team.id)
    assert.equal(after.members[0].id, snapshot.id)
    assert.equal(after.members[0].model, 'tampered-model')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
