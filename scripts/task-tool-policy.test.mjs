#!/usr/bin/env node
/**
 * Slice B: task-level tool policy narrowing. A task may only select a subset
 * of its member's owner-declared policy; every widening request fails closed.
 * Pure resolver checks first, real tool path second.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readTeam, TOOL_POLICY_REJECTIONS_FILE } from '../lib/state.js'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { parseToolPolicies, resolveTaskToolPolicy } from '../lib/tool-policies.js'
import { CAPTAIN_TOOL_NAMES, MEMBER_TOOL_NAMES } from '../lib/tool-names.js'

const root = () => mkdtemp(join(tmpdir(), 'agent-teams-task-policy-'))

function runtime(workspace, toolPolicies = {}) {
  const definitions = new Map()
  const agents = new Map()
  const captain = {
    id: 'captain', status: 'idle', options: { provider: 'fake', model: 'fake' },
    session: { header: { cwd: workspace, seedLength: 0 }, events: [], append() {}, requestHeader() { return { config: { provider: 'fake', model: 'fake' } } } },
    steer() {}, followup() {}, cancel() {}, whenIdle: async () => {},
  }
  agents.set(captain.id, captain)
  const followupCalls = []
  const ctx = {
    effect: setup => setup(),
    on: () => () => {},
    tools: { register: definition => definitions.set(definition.name, definition) },
    agents: { list: () => [...agents.values()], get: id => agents.get(id) },
    llm: { resolveCallConfig: async config => config, listModels: async () => [] },
    subagents: {
      registerContinuableSetup: () => () => {},
      list: () => ['spawn'],
      listChildren: async () => [],
      listDescendants: async () => [],
      followup: async (...args) => { followupCalls.push(args); return 'accepted' },
      interrupt() {},
      drainContinuableChildren: async () => {},
    },
    logger: { debug() {}, warn() {} },
  }
  // Snapshot the host-owned subagent surface before registration so the
  // "we do not own this" test can compare identity, not just behaviour.
  const subagentStubs = {
    list: ctx.subagents.list,
    followup: ctx.subagents.followup,
    interrupt: ctx.subagents.interrupt,
  }
  registerAgentTeamsTools(ctx, {
    stateDir: '.agent-teams',
    memberProvider: 'spawn',
    memberMaxDepth: 0,
    maxMembers: 8,
    profiles: {},
    toolPolicies,
  })
  const tool = name => definitions.get(`agent_teams_${name}`)
  return {
    ctx,
    captain,
    definitions,
    subagentStubs,
    followupCalls,
    call: (name, args, who = captain) => tool(name).execute(args, { agent: who, signal: new AbortController().signal }),
    render: (name, value) => tool(name).output.render({}, value).map(part => part.text).join('\n'),
  }
}

function policyRegistry(entries) {
  return parseToolPolicies(Object.fromEntries(entries.map(([id, policy]) => [id, policy])))
}

/** Pure resolver: intersection, empty-set rejection, and widening rejection. */
test('pure resolver: legal narrowing intersects member and task allow lists', () => {
  const policies = policyRegistry([
    ['researcher', { allow: ['read', 'glob', 'grep', 'web_search'] }],
    ['reader', { allow: ['read', 'grep'] }],
    ['denier', { deny: ['write'] }],
    ['denyReader', { deny: ['write', 'glob', 'grep'] }],
  ])
  const universe = ['read', 'glob', 'grep', 'write', 'web_search', ...MEMBER_TOOL_NAMES, ...CAPTAIN_TOOL_NAMES]

  const legal = resolveTaskToolPolicy(policies.researcher, policies.reader, universe)
  assert.equal(legal.ok, true)
  // Effective allow is the intersection; coordination tools remain available.
  assert.ok(legal.effective.allow?.includes('read'))
  assert.ok(legal.effective.allow?.includes('grep'))
  assert.equal(legal.effective.allow?.includes('glob'), false)
  assert.equal(legal.effective.allow?.includes('web_search'), false)

  const denyDeny = resolveTaskToolPolicy(policies.denier, policies.denyReader, universe)
  assert.equal(denyDeny.ok, true)
  assert.ok(denyDeny.effective.allow?.includes('read'))
  assert.ok(denyDeny.effective.allow?.includes('web_search'))
  assert.equal(denyDeny.effective.allow?.includes('write'), false)

  const empty = resolveTaskToolPolicy(
    policyRegistry([['tiny', { allow: ['read'] }]]).tiny,
    policyRegistry([['denyAll', { deny: ['read', 'glob', 'grep', 'web_search', 'write'] }]]).denyAll,
    universe,
  )
  assert.equal(empty.ok, false)
  assert.equal(empty.reasonCode, 'TASK_TOOL_POLICY_WIDENING')
})

test('pure resolver: widening is rejected with a stable reason code and extra names', () => {
  const policies = policyRegistry([
    ['readOnly', { allow: ['read', 'grep'] }],
    ['readerWithWrite', { allow: ['read', 'grep', 'write'] }],
  ])
  const universe = ['read', 'glob', 'grep', 'write', ...MEMBER_TOOL_NAMES, ...CAPTAIN_TOOL_NAMES]
  const widening = resolveTaskToolPolicy(policies.readOnly, policies.readerWithWrite, universe)
  assert.equal(widening.ok, false)
  assert.equal(widening.reasonCode, 'TASK_TOOL_POLICY_WIDENING')
  assert.deepEqual(widening.extraTools, ['write'])
  assert.match(widening.message, /write/)
})

test('real create_task: valid narrowing persists toolPolicy and leaves state readable', async () => {
  const workspace = await root()
  const stateRoot = join(workspace, '.agent-teams')
  const toolPolicies = {
    researcher: { allow: ['read', 'glob', 'grep', 'web_search'] },
    reader: { allow: ['read', 'grep'] },
  }
  try {
    const rt = runtime(workspace, toolPolicies)
    const created = await rt.call('create', { name: 'Task Policy Team' })
    await rt.call('add_member', { name: 'writer', role: 'engineer', tool_policy: 'researcher' })
    const createdTask = await rt.call('create_task', {
      subject: 'read only', assignee: 'writer', tool_policy: 'reader',
    })
    assert.equal(createdTask.status, 'pending')
    const state = await readTeam(stateRoot, created.team_id)
    const task = state.tasks.find(item => item.id === createdTask.task_id)
    assert.equal(task.toolPolicy, 'reader')
    assert.ok(!task.toolPolicyRejections)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('real create_task: unknown policy id is rejected before any state write', async () => {
  const workspace = await root()
  const stateRoot = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace, { researcher: { allow: ['read'] } })
    const created = await rt.call('create', { name: 'Task Policy Team' })
    await rt.call('add_member', { name: 'writer', role: 'engineer', tool_policy: 'researcher' })
    const before = await readFile(join(stateRoot, created.team_id, 'team.json'), 'utf8')
    await assert.rejects(rt.call('create_task', {
      subject: 'bad policy', assignee: 'writer', tool_policy: 'missing',
    }), /unknown tool policy "missing"/u)
    const after = await readFile(join(stateRoot, created.team_id, 'team.json'), 'utf8')
    assert.equal(after, before, 'create_task wrote team.json before rejecting')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('real create_task: widening request is rejected and task is not created', async () => {
  const workspace = await root()
  const stateRoot = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace, { researcher: { allow: ['read'] }, writer: { allow: ['read', 'write'] } })
    const created = await rt.call('create', { name: 'Task Policy Team' })
    await rt.call('add_member', { name: 'writer', role: 'engineer', tool_policy: 'researcher' })
    const before = await readFile(join(stateRoot, created.team_id, 'team.json'), 'utf8')
    await assert.rejects(rt.call('create_task', {
      subject: 'widen', assignee: 'writer', tool_policy: 'writer',
    }), /TASK_TOOL_POLICY_WIDENING.*write/u)
    const after = await readFile(join(stateRoot, created.team_id, 'team.json'), 'utf8')
    assert.equal(after, before, 'rejected widening changed team.json')
    const state = await readTeam(stateRoot, created.team_id)
    const task = state.tasks.find(item => item.subject === 'widen')
    assert.equal(task, undefined, 'task was created despite widening rejection')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('real create_task: member with no policy cannot use a narrower task policy', async () => {
  const workspace = await root()
  const stateRoot = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace, { read: { allow: ['read', 'glob'] } })
    const created = await rt.call('create', { name: 'Task Policy Team' })
    await rt.call('add_member', { name: 'writer', role: 'engineer' })
    const before = await readFile(join(stateRoot, created.team_id, 'team.json'), 'utf8')
    await assert.rejects(rt.call('create_task', {
      subject: 'no member policy', assignee: 'writer', tool_policy: 'read',
    }), /tool policy|policy/iu)
    const after = await readFile(join(stateRoot, created.team_id, 'team.json'), 'utf8')
    assert.equal(after, before)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('real create_task: a refused widening survives the throw as a durable audit line', async () => {
  const workspace = await root()
  const stateRoot = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace, { researcher: { allow: ['read'] }, writer: { allow: ['read', 'write'] } })
    const created = await rt.call('create', { name: 'Task Policy Team' })
    await rt.call('add_member', { name: 'writer', role: 'engineer', tool_policy: 'researcher' })
    const teamJson = join(stateRoot, created.team_id, 'team.json')
    const before = await readFile(teamJson, 'utf8')
    await assert.rejects(rt.call('create_task', {
      subject: 'widen', assignee: 'writer', tool_policy: 'writer',
    }), /TASK_TOOL_POLICY_WIDENING.*write/u)
    const after = await readFile(teamJson, 'utf8')
    assert.equal(after, before, 'rejected widening changed team.json')

    // The refusal is not state: it is an append-only trace beside it.
    const lines = (await readFile(join(stateRoot, created.team_id, TOOL_POLICY_REJECTIONS_FILE), 'utf8'))
      .trim().split('\n')
    assert.equal(lines.length, 1, 'expected exactly one audit line')
    const record = JSON.parse(lines[0])
    assert.equal(record.event, 'task-tool-policy-rejected')
    assert.equal(record.teamId, created.team_id)
    assert.ok(typeof record.taskId === 'string' && record.taskId !== '', 'create refusal must name the task it was about')
    assert.equal(record.member, 'writer')
    assert.equal(record.memberPolicy, 'researcher')
    assert.equal(record.taskPolicy, 'writer')
    assert.equal(record.reasonCode, 'TASK_TOOL_POLICY_WIDENING')
    assert.equal(record.operation, 'create')
    assert.ok(Number.isSafeInteger(record.at) && record.at > 0, `at was ${String(record.at)}`)
    assert.deepEqual(record.requestedExtraTools, ['write'])
    // Contract §3.3 trace: no prompt plaintext, no key material.
    assert.equal(record.executionPrompt, undefined)
    assert.equal(record.prompt, undefined)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('status surfaces the last durable refusal on an existing task', async () => {
  const workspace = await root()
  const stateRoot = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace, { researcher: { allow: ['read', 'grep'] } })
    const created = await rt.call('create', { name: 'Task Policy Team' })
    await rt.call('add_member', { name: 'reader', role: 'engineer', tool_policy: 'researcher' })
    const task = await rt.call('create_task', {
      subject: 'narrowed', assignee: 'reader', tool_policy: 'researcher',
    })
    // A narrowed task cannot be handed to the captain, and that refusal must
    // still be visible afterwards: the throw alone leaves nothing to read.
    await assert.rejects(rt.call('reassign_task', {
      task_id: task.task_id, assignee: 'captain', reason: 'captain takeover',
    }), /TASK_TOOL_POLICY_CAPTAIN_UNSUPPORTED/u)
    const records = (await readFile(join(stateRoot, created.team_id, TOOL_POLICY_REJECTIONS_FILE), 'utf8'))
      .trim().split('\n').map(line => JSON.parse(line))
    assert.equal(records.length, 1)
    assert.equal(records[0].taskId, task.task_id)
    assert.equal(records[0].operation, 'reassign')
    assert.equal(records[0].member, null, 'captain refusal must record an explicit null member')
    assert.equal(records[0].memberPolicy, null)

    const status = await rt.call('status', {})
    const text = rt.render('status', status)
    assert.match(text, /policy rejected TASK_TOOL_POLICY_CAPTAIN_UNSUPPORTED at reassign/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('non-team surface is untouched: the plugin registers only agent_teams_* tools', async () => {
  const workspace = await root()
  try {
    const rt = runtime(workspace, {})
    const names = [...rt.definitions.keys()]
    assert.ok(names.length > 0, 'plugin registered no tools at all')
    for (const name of names) assert.match(name, /^agent_teams_/u, `plugin registered non-team tool "${name}"`)
    // The global tool surface belongs to the host; re-registering any of it
    // would swap the harness path a plain subagent call goes through.
    for (const name of ['spawn', 'spawn_agent', 'send_message', 'list_agents', 'interrupt_agent',
      'followup', 'legacy_spawn_agent']) {
      assert.equal(rt.definitions.has(name), false, `plugin registered global tool "${name}"`)
    }
    // The subagent adapter list is read at spawn time; registration must not
    // replace it with its own providers.
    assert.deepEqual(rt.ctx.subagents.list(), ['spawn'])
    assert.equal(rt.ctx.subagents.list, rt.subagentStubs.list)
    assert.equal(rt.ctx.subagents.interrupt, rt.subagentStubs.interrupt)
    // The retired-member guard deliberately wraps followup (`harness-compat.ts:558-577`)
    // so a retired member cannot be resumed through the global surface. What it
    // must not do is change the non-team path: the wrapper forwards unchanged.
    assert.notEqual(rt.ctx.subagents.followup, rt.subagentStubs.followup, 'retired-member guard is not installed')
    assert.equal(await rt.ctx.subagents.followup(rt.captain, 'plain-child', 'hi'), 'accepted')
    assert.equal(rt.followupCalls.length, 1, 'guard did not forward to the host followup')
    const [parent, childId, content] = rt.followupCalls[0]
    assert.equal(parent, rt.captain)
    assert.equal(childId, 'plain-child')
    assert.equal(content, 'hi')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})