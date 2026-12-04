#!/usr/bin/env node
/**
 * Captain-side INDEPENDENT verification for Slice A/B.
 * These scenarios are deliberately different from the author's tests.
 * Read-only: this file never edits src/ or implementation code.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemberCapabilitySnapshot, compareMemberCapabilitySnapshot, MEMBER_CAPABILITY_FIELDS } from '../lib/capability-snapshot.js'
import { readTeam } from '../lib/state.js'
import { registerAgentTeamsTools } from '../lib/tools.js'

const root = () => mkdtemp(join(tmpdir(), 'verify-independent-'))
const digest = value => createHash('sha256').update(value).digest('hex')

function member(overrides = {}) {
  return {
    id: 'm1', name: 'worker', role: 'engineer',
    provider: 'provider-a', model: 'model-a', reasoningEffort: 'high',
    toolPolicy: 'researcher', expert: 'engineering-code-reviewer',
    executionPrompt: 'Do the task.', joinedAt: 1_700_000_000_000, status: 'idle',
    ...overrides,
  }
}

function withSnapshot(value, overrides = {}) {
  return { ...value, capabilitySnapshot: createMemberCapabilitySnapshot(value, 1_700_000_000_001), ...overrides }
}

function runtime(workspace, toolPolicies = {}) {
  const definitions = new Map()
  const agents = new Map()
  const captain = {
    id: 'captain', status: 'idle', options: { provider: 'fake', model: 'fake' },
    session: { header: { cwd: workspace, seedLength: 0 }, events: [], append() {}, requestHeader() { return { config: { provider: 'fake', model: 'fake' } } } },
    steer() {}, followup() {}, cancel() {}, whenIdle: async () => {},
  }
  agents.set(captain.id, captain)
  const ctx = {
    effect: setup => setup(),
    on: () => () => {},
    tools: { register: def => definitions.set(def.name, def), view: () => ({ restrictableNames: new Set(['read', 'glob', 'grep', 'write', 'web_search']) }) },
    agents: { list: () => [...agents.values()], get: id => agents.get(id) },
    llm: { resolveCallConfig: async config => config, listModels: async () => [] },
    subagents: {
      registerContinuableSetup: () => () => {}, list: () => ['spawn'],
      listChildren: async () => [], listDescendants: async () => [],
      followup: async () => 'accepted', interrupt() {}, drainContinuableChildren: async () => {},
    },
    logger: { debug() {}, warn() {} },
  }
  registerAgentTeamsTools(ctx, {
    stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0,
    maxMembers: 8, profiles: {}, toolPolicies,
  })
  const tool = name => definitions.get(`agent_teams_${name}`)
  return {
    ctx, agents, captain,
    call: (name, args, who = captain) => tool(name).execute(args, { agent: who, signal: new AbortController().signal }),
    render: (name, value) => tool(name).output.render({}, value).map(p => p.text).join('\n'),
  }
}

/* ---------------- Slice A: negative evidence ---------------- */

test('A-neg1: illegal capturedAt values degrade to unverified, never silently applied', () => {
  const base = withSnapshot(member())
  for (const bad of [0, -1, 1.5, 'x', null, Number.NaN]) {
    const tampered = { ...base, capabilitySnapshot: { ...base.capabilitySnapshot, capturedAt: bad } }
    const report = compareMemberCapabilitySnapshot(tampered)
    const field = report.fields.find(f => f.field === 'capturedAt')
    assert.equal(report.status, 'unverified', `capturedAt=${String(bad)} should make member unverified`)
    assert.equal(field.status, 'unverified')
    assert.equal(field.reason, 'invalid-declared-value')
  }
})

test('A-neg2: non-object capabilitySnapshot degrades to all not-persisted without throwing', () => {
  const base = member()
  for (const bad of ['bad', [], 42, true, null]) {
    const tampered = { ...base, capabilitySnapshot: bad }
    const before = JSON.stringify(tampered)
    const report = compareMemberCapabilitySnapshot(tampered)
    assert.equal(report.status, 'unverified')
    assert.equal(report.fields.length, MEMBER_CAPABILITY_FIELDS.length)
    assert.ok(report.fields.every(f => f.status === 'not-persisted'))
    assert.equal(JSON.stringify(tampered), before, 'comparator mutated input')
  }
})

test('A-neg3: declared null but persisted real value is overridden, not treated as equal', () => {
  // A member created without a provider stores null in the snapshot; if the
  // durable record later carries a provider, that is a real drift.
  const base = withSnapshot(member({ provider: undefined }))
  assert.equal(base.capabilitySnapshot.provider, null)
  const drifted = { ...base, provider: 'provider-b' }
  const report = compareMemberCapabilitySnapshot(drifted)
  assert.equal(report.status, 'overridden')
  const f = report.fields.find(x => x.field === 'provider')
  assert.equal(f.declared, null)
  assert.equal(f.actual, 'provider-b')
  assert.equal(f.status, 'overridden')
  assert.equal(digest('Do the task.'), base.capabilitySnapshot.executionPromptDigest)
})

/* ---------------- Slice B: negative evidence at real boundaries ---------------- */

test('B-neg1: reassign widens task policy against a narrow member is rejected with no state write', async () => {
  const workspace = await root()
  const stateRoot = join(workspace, '.agent-teams')
  const policies = {
    researcher: { allow: ['read', 'grep'] },
    writer: { allow: ['read', 'grep', 'write'] },
  }
  try {
    const rt = runtime(workspace, policies)
    const created = await rt.call('create', { name: 'Policy Boundary' })
    await rt.call('add_member', { name: 'alice', role: 'engineer', tool_policy: 'researcher' })
    // Unassigned narrowing task: created without member-level validation.
    const task = await rt.call('create_task', { subject: 'needs write', tool_policy: 'writer' })
    const state = await readTeam(stateRoot, created.team_id)
    assert.equal(state.tasks.find(t => t.id === task.task_id).toolPolicy, 'writer')
    const before = await readFile(join(stateRoot, created.team_id, 'team.json'), 'utf8')
    // Reassign to the narrow member must fail closed.
    await assert.rejects(
      rt.call('reassign_task', { task_id: task.task_id, assignee: 'alice', reason: 'independent negative' }),
      /TASK_TOOL_POLICY_WIDENING/u,
    )
    const after = await readFile(join(stateRoot, created.team_id, 'team.json'), 'utf8')
    assert.equal(after, before, 'reassign rejection wrote team.json')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('B-neg2: task tool policy on a captain takeover is rejected with no state write', async () => {
  const workspace = await root()
  const stateRoot = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace, { researcher: { allow: ['read'] } })
    const created = await rt.call('create', { name: 'Captain Boundary' })
    // create_task with assignee=captain is rejected earlier by requireMember,
    // so the real CAPTAIN_UNSUPPORTED path is a takeover via reassign_task.
    // Create unassigned (no member-level check at create time), then take over.
    const task = await rt.call('create_task', { subject: 'captain task', tool_policy: 'researcher' })
    const before = await readFile(join(stateRoot, created.team_id, 'team.json'), 'utf8')
    await assert.rejects(
      rt.call('reassign_task', { task_id: task.task_id, assignee: 'captain', reason: 'independent negative' }),
      /TASK_TOOL_POLICY_CAPTAIN_UNSUPPORTED/u,
    )
    const after = await readFile(join(stateRoot, created.team_id, 'team.json'), 'utf8')
    assert.equal(after, before, 'captain takeover rejection wrote team.json')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('B-neg3: claim boundary uses the same widening guard (source wiring + pure decision)', async () => {
  // Read-only source assertion: claim re-validates narrowing before writing.
  const { readFile: rf, readdir: rd } = await import('node:fs/promises')
  // tools.ts 已按职责拆分；源码断言覆盖整组工具层。
  const layerFiles = ['tools.ts', ...(await rd(new URL('../src/', import.meta.url))).filter((f) => /^(tools-|tool-)[a-z0-9-]+\.ts$/u.test(f)).sort()]
  const toolsSrc = (await Promise.all(layerFiles.map((f) => rf(new URL(`../src/${f}`, import.meta.url), 'utf8')))).join('\n')
  // The durable wrapper is the only claim-path entry: it appends the audit
  // line before rethrowing, so the rejection survives the failed tool call.
  assert.match(toolsSrc, /validateTaskToolPolicyDurably\(ctx, stateRoot, config, caller, fresh, task, 'claim', assignee\)/u)
  const { parseToolPolicies, resolveTaskToolPolicy } = await import('../lib/tool-policies.js')
  const policies = parseToolPolicies({ narrow: { allow: ['read'] }, wide: { allow: ['read', 'write'] } })
  const universe = ['read', 'write', 'glob']
  const claimDecision = resolveTaskToolPolicy(policies.narrow, policies.wide, universe)
  assert.equal(claimDecision.ok, false)
  assert.equal(claimDecision.reasonCode, 'TASK_TOOL_POLICY_WIDENING')
  assert.deepEqual(claimDecision.extraTools, ['write'])
})
