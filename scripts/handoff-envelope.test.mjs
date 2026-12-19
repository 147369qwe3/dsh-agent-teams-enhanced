// 结构化交接单（阶段三③）：reassign_task 的 handoff 信封。
// 覆盖：schema 校验、持久化、bare reassign 清除、派工提示词注入、durable 守卫。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir, readTeam, writeTeam } from '../lib/state.js'
import { assignmentPrompt } from '../lib/scheduler.js'
import { hasValidQualityTaskFields } from '../lib/qg-guards.js'

const noop = () => {}

async function fixture(t) {
  const workspace = await mkdtemp(join(tmpdir(), 'agent-teams-handoff-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const definitions = new Map()
  const captain = {
    id: 'captain-handoff',
    status: 'idle',
    session: { header: { cwd: workspace }, events: [], append: noop },
  }
  const ctx = {
    on: () => noop,
    effect: (setup) => setup(),
    logger: { warn: noop, debug: noop },
    tools: { register: (definition) => definitions.set(definition.name, definition) },
    agents: { get: (id) => (id === captain.id ? captain : undefined), list: () => [captain] },
    subagents: { followup: async () => {}, registerContinuableSetup: () => noop },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 1, maxMembers: 8, profiles: {} })
  const stateRoot = join(workspace, '.agent-teams')
  await createTeamDir(stateRoot, {
    id: 'handoff-demo',
    name: 'Handoff Demo',
    captainSessionId: captain.id,
    createdAt: Date.now(),
    phase: 'running',
    taskSeq: 1,
    members: [
      { id: 'member-a', name: 'worker-a', role: 'builder', status: 'idle', joinedAt: Date.now() },
      { id: '', name: 'worker-b', role: 'builder', status: 'idle', joinedAt: Date.now() },
    ],
    tasks: [{
      id: 't1',
      subject: 'Build the thing',
      status: 'pending',
      assignee: 'worker-a',
      dependencies: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }],
  })
  const call = (name, args) => definitions.get(name).execute(args, { agent: captain, signal: new AbortController().signal })
  return { workspace, stateRoot, call, definitions, restart: () => registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 1, maxMembers: 8, profiles: {} }) }
}

test('handoff brief is validated, persisted, and cleared by a bare reassign', async (t) => {
  const { stateRoot, call } = await fixture(t)
  // 空信封拒绝
  await assert.rejects(
    call('agent_teams_reassign_task', { task_id: 't1', assignee: 'worker-b', handoff: {} }),
    /at least one of done\/remaining\/pitfalls/u,
  )
  // 空白字段拒绝
  await assert.rejects(
    call('agent_teams_reassign_task', { task_id: 't1', assignee: 'worker-b', handoff: { done: '   ' } }),
    /handoff\.done must be a non-empty string/u,
  )
  // 非法类型拒绝（schema 层或执行层均可）
  await assert.rejects(
    call('agent_teams_reassign_task', { task_id: 't1', assignee: 'worker-b', handoff: 'just text' }),
    /must be an object/u,
  )
  // 总长上限：三字段合计超过 2048 拒绝
  await assert.rejects(
    call('agent_teams_reassign_task', { task_id: 't1', assignee: 'worker-b', handoff: { done: 'x'.repeat(1024), remaining: 'y'.repeat(1025) } }),
    /combined within 2048/u,
  )
  // 合法信封：持久化 + from/at 由工具记录
  const result = await call('agent_teams_reassign_task', {
    task_id: 't1',
    assignee: 'worker-b',
    reason: 'worker-a is blocked',
    handoff: { done: ' schema drafted ', remaining: 'wire the endpoint', pitfalls: 'do not touch legacy auth' },
  })
  assert.equal(result.assignee, 'worker-b')
  const saved = (await readTeam(stateRoot, 'handoff-demo')).tasks.find((task) => task.id === 't1')
  assert.deepEqual(saved.handoff.done, 'schema drafted')
  assert.equal(saved.handoff.remaining, 'wire the endpoint')
  assert.equal(saved.handoff.pitfalls, 'do not touch legacy auth')
  assert.equal(saved.handoff.from, 'worker-a')
  assert.ok(Number.isSafeInteger(saved.handoff.at))
  // bare reassign 清除旧简报（避免过期信息误导下一任）
  await call('agent_teams_reassign_task', { task_id: 't1', assignee: 'worker-a' })
  const cleared = (await readTeam(stateRoot, 'handoff-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(cleared.handoff, undefined)
})

test('handoff brief accepts exactly 2048 characters', async (t) => {
  const { call } = await fixture(t)
  const result = await call('agent_teams_reassign_task', {
    task_id: 't1',
    assignee: 'worker-b',
    handoff: { done: 'x'.repeat(1024), remaining: 'y'.repeat(1024) },
  })
  assert.equal(result.assignee, 'worker-b')
})

test('assignment prompts inline only the matching task-kind checklist', () => {
  const base = {
    taskId: 't1', memberName: 'worker-b', memberId: 'member-b', attempt: 1, attemptId: 'attempt-1',
    recoveredOwned: false, subject: 'Check the result', dependencyOutputs: [],
  }
  const review = assignmentPrompt({ ...base, kind: 'review' }, '.agent-teams', 'checklists')
  assert.match(review, /Checklist for review: Review checklist: inspect correctness, readability, architecture, security, and performance/u)
  assert.match(review, /cite concrete paths\/lines, observable consequences, and required fixes; remain read-only/u)
  assert.doesNotMatch(review, /Verification checklist:|Integration checklist:/u)

  const verification = assignmentPrompt({ ...base, kind: 'verification' }, '.agent-teams', 'checklists')
  assert.match(verification, /Checklist for verification: Verification checklist: run each declared check/u)
  assert.match(verification, /record exact command, exit code, observed result, coverage, and limits/u)
  assert.match(verification, /distinguish passed, failed, and skipped/u)
  assert.doesNotMatch(verification, /Review checklist:|Integration checklist:/u)

  const integration = assignmentPrompt({ ...base, kind: 'integration' }, '.agent-teams', 'checklists')
  assert.match(integration, /Checklist for integration: Integration checklist: synthesize dependency, verification, and review evidence/u)
  assert.match(integration, /distinguish static paths from bytes loaded by a running process; list actions not performed/u)
  assert.doesNotMatch(integration, /Review checklist:|Verification checklist:/u)

  const unrelated = assignmentPrompt({ ...base, kind: 'implementation' }, '.agent-teams', 'checklists')
  assert.doesNotMatch(unrelated, /Checklist for |Review checklist:|Verification checklist:|Integration checklist:|briefs\//u)
  for (const prompt of [review, verification, integration, unrelated]) assert.doesNotMatch(prompt, /briefs\/(?:review-checklist|verification|acceptance-templates)\.md/u)
})

test('assignment prompt carries the handoff brief to the successor', () => {
  const base = {
    taskId: 't1', memberName: 'worker-b', memberId: 'member-b', attempt: 2, attemptId: 'attempt-2',
    recoveredOwned: false, subject: 'Build the thing', dependencyOutputs: [],
  }
  const withoutBrief = assignmentPrompt(base, '.agent-teams', 'handoff-demo')
  assert.doesNotMatch(withoutBrief, /Handoff brief/u)
  const withBrief = assignmentPrompt({
    ...base,
    handoff: { done: 'schema drafted', remaining: 'wire the endpoint', pitfalls: 'do not touch legacy auth', from: 'worker-a', at: 1 },
  }, '.agent-teams', 'handoff-demo')
  assert.match(withBrief, /Handoff brief from worker-a/u)
  assert.match(withBrief, /Done: schema drafted/u)
  assert.match(withBrief, /Remaining: wire the endpoint/u)
  assert.match(withBrief, /Pitfalls: do not touch legacy auth/u)
  // 部分字段也可用
  const partial = assignmentPrompt({ ...base, handoff: { remaining: 'finish tests' } }, '.agent-teams', 'handoff-demo')
  assert.match(partial, /Handoff brief: Remaining: finish tests/u)
})

test('durable guard accepts a well-formed handoff and rejects malformed ones', () => {
  assert.equal(hasValidQualityTaskFields({ handoff: { done: 'x', from: 'worker-a', at: 1 } }), true)
  assert.equal(hasValidQualityTaskFields({ handoff: { remaining: 'y' } }), true)
  assert.equal(hasValidQualityTaskFields({ handoff: {} }), false)
  assert.equal(hasValidQualityTaskFields({ handoff: { done: '' } }), false)
  assert.equal(hasValidQualityTaskFields({ handoff: { at: -1, done: 'x' } }), false)
  assert.equal(hasValidQualityTaskFields({ handoff: 'text' }), false)
  assert.equal(hasValidQualityTaskFields({}), true)
})


test('captain takeover can be retried after a temporary pre-write snapshot failure', async t => {
  const { workspace, stateRoot, call } = await fixture(t)
  const team = await readTeam(stateRoot, 'handoff-demo')
  Object.assign(team.tasks[0], { kind: 'implementation', inScope: ['app.txt'], acceptance: ['works'], verify: ['node --version'] })
  await writeFile(join(workspace, 'app.txt'), 'original')
  await writeTeam(stateRoot, team)
  const open = fs.openSync
  fs.openSync = function(path, ...args) {
    if (path === join(workspace, 'app.txt')) throw Object.assign(new Error('injected temporary read denial'), { code: 'EACCES' })
    return open.call(this, path, ...args)
  }
  syncBuiltinESMExports()
  try {
    await assert.rejects(call('agent_teams_reassign_task', { task_id: 't1', assignee: 'captain' }), /pre-write scope is incomplete/)
  } finally { fs.openSync = open; syncBuiltinESMExports() }
  const blocked = (await readTeam(stateRoot, 'handoff-demo')).tasks[0]
  assert.equal(blocked.status, 'pending')
  assert.equal(blocked.attemptId, undefined)
  assert.equal(blocked.reassigning, false)
  assert.match(blocked.output, /takeover preparation failed/)
  const retried = await call('agent_teams_reassign_task', { task_id: 't1', assignee: 'captain' })
  assert.equal(retried.assignee, 'captain')
  const ready = (await readTeam(stateRoot, 'handoff-demo')).tasks[0]
  assert.equal(ready.status, 'in_progress')
  assert.ok(ready.attemptId)
  assert.equal(ready.reassigning, false)
})


test('cold retry of a never-started takeover resumes a saved handoff preparation journal', async t => {
  const h = await fixture(t)
  const write = fsPromises.writeFile
  const target = join(h.stateRoot, 'handoff-demo', 'team.json')
  fsPromises.writeFile = async (path, content, ...args) => {
    if (typeof path === 'string' && path.startsWith(target + '.') && typeof content === 'string'
      && JSON.parse(content).tasks[0].status === 'in_progress') throw Object.assign(new Error('injected interruption before final install'), { code: 'EIO' })
    return write(path, content, ...args)
  }
  syncBuiltinESMExports()
  try { await assert.rejects(h.call('agent_teams_reassign_task', { task_id: 't1', assignee: 'captain' }), /injected interruption/) }
  finally { fsPromises.writeFile = write; syncBuiltinESMExports() }
  const saved = (await readTeam(h.stateRoot, 'handoff-demo')).tasks[0]
  assert.equal(saved.reassigning, true)
  assert.ok(saved.handoffPreparation)
  assert.equal(saved.attemptId, undefined)
  const oldLease = saved.handoffId
  h.restart()
  await h.call('agent_teams_reassign_task', { task_id: 't1', assignee: 'captain' })
  const current = (await readTeam(h.stateRoot, 'handoff-demo')).tasks[0]
  assert.equal(current.status, 'in_progress')
  assert.ok(current.attemptId)
  assert.notEqual(current.attemptId, oldLease)
  assert.equal(current.handoffPreparation, undefined)
  assert.equal(current.attempt, 1)
})

test('a missing or mismatched handoff preparation never licenses an unknown writer restart', async t => {
  const h = await fixture(t)
  for (const journal of [undefined, { version: 1, handoffId: 'different', assignee: 'captain' }]) {
    const team = await readTeam(h.stateRoot, 'handoff-demo')
    Object.assign(team.tasks[0], { status: 'pending', assignee: 'captain', reassigning: true, handoffId: 'lease', handoffPreparation: journal })
    await writeTeam(h.stateRoot, team)
    await assert.rejects(h.call('agent_teams_reassign_task', { task_id: 't1', assignee: 'captain' }), /already being reassigned/)
    assert.equal((await readTeam(h.stateRoot, 'handoff-demo')).tasks[0].attemptId, undefined)
  }
})
