// 阶段四②：零信任验收重跑（rerun_checks，opt-in）。
// 覆盖：默认关闭行为不变、开启后假证据打回、诚实证据通过并留痕、
// 无 exitCode 时按 status 语义判定、create 参数持久化、durable 守卫。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir, readTeam } from '../lib/state.js'
import { hasValidQualityTaskFields } from '../lib/qg-guards.js'

const noop = () => {}
const OK_CMD = `"${process.execPath}" -e "process.exit(0)"`
const FAIL_CMD = `"${process.execPath}" -e "process.exit(3)"`

async function fixture(t, { rerunChecks = false, withTeam = true, verifyCmd = OK_CMD } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'agent-teams-rerun-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const definitions = new Map()
  const captain = {
    id: 'captain-rerun',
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
  if (withTeam) {
    await createTeamDir(stateRoot, {
      id: 'rerun-demo',
      name: 'Rerun Demo',
      captainSessionId: captain.id,
      createdAt: Date.now(),
      phase: 'running',
      taskSeq: 1,
      ...rerunChecks ? { rerunChecks: true } : {},
      members: [
        { id: 'member-a', name: 'worker-a', role: 'verifier', status: 'idle', joinedAt: Date.now() },
      ],
      tasks: [{
        id: 't1',
        subject: 'Verify the thing',
        kind: 'verification',
        acceptance: ['all checks pass'],
        verify: [verifyCmd],
        status: 'in_progress',
        dependencies: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }],
    })
  }
  const call = (name, args) => definitions.get(name).execute(args, { agent: captain, signal: new AbortController().signal })
  return { workspace, stateRoot, call }
}

const acceptance = [{ criterion: 'all checks pass', status: 'passed' }]

test('default off: a false claim still completes exactly as before (no rerun)', async (t) => {
  // 关闭时假证据照样放行——这正是旧行为，证明开关默认零影响
  const { stateRoot, call } = await fixture(t, { verifyCmd: FAIL_CMD })
  const result = await call('agent_teams_update_task', {
    task_id: 't1',
    status: 'completed',
    output: 'done',
    acceptanceResults: acceptance,
    commandsRun: [{ command: FAIL_CMD, status: 'passed', exitCode: 0 }],
  })
  assert.equal(result.status, 'completed')
  const saved = (await readTeam(stateRoot, 'rerun-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(saved.rerun, undefined)
})

test('on: a claim that does not match the actual rerun is rejected', async (t) => {
  // 契约命令实际退出码 3，成员却报 passed/exitCode 0——门禁文案层放行，重跑抓现行
  const { stateRoot, call } = await fixture(t, { rerunChecks: true, verifyCmd: FAIL_CMD })
  await assert.rejects(
    call('agent_teams_update_task', {
      task_id: 't1',
      status: 'completed',
      output: 'done',
      acceptanceResults: acceptance,
      commandsRun: [{ command: FAIL_CMD, status: 'passed', exitCode: 0 }],
    }),
    /verification rerun rejected task t1/u,
  )
  const saved = (await readTeam(stateRoot, 'rerun-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(saved.status, 'in_progress')
  assert.equal(saved.rerun, undefined)
})

test('on: honest evidence completes and the rerun record is persisted', async (t) => {
  const { stateRoot, call } = await fixture(t, { rerunChecks: true })
  const result = await call('agent_teams_update_task', {
    task_id: 't1',
    status: 'completed',
    output: 'done',
    acceptanceResults: acceptance,
    commandsRun: [{ command: OK_CMD, status: 'passed', exitCode: 0 }],
  })
  assert.equal(result.status, 'completed')
  const saved = (await readTeam(stateRoot, 'rerun-demo')).tasks.find((task) => task.id === 't1')
  assert.ok(Number.isSafeInteger(saved.rerun.at))
  assert.equal(saved.rerun.results.length, 1)
  assert.equal(saved.rerun.results[0].ok, true)
  assert.equal(saved.rerun.results[0].exitCode, 0)
})

test('on: a claim without exitCode is judged by status semantics', async (t) => {
  const { call } = await fixture(t, { rerunChecks: true, verifyCmd: FAIL_CMD })
  await assert.rejects(
    call('agent_teams_update_task', {
      task_id: 't1',
      status: 'completed',
      output: 'done',
      acceptanceResults: acceptance,
      commandsRun: [{ command: FAIL_CMD, status: 'passed' }],
    }),
    /verification rerun rejected task t1/u,
  )
})

test('create carries rerun_checks into the durable team and the result', async (t) => {
  const { stateRoot, call } = await fixture(t, { withTeam: false })
  const result = await call('agent_teams_create', { name: 'Rerun Created', rerun_checks: true })
  assert.equal(result.rerun_checks, true)
  const saved = await readTeam(stateRoot, result.team_id)
  assert.equal(saved.rerunChecks, true)
})

test('durable guard accepts a well-formed rerun record and rejects malformed ones', () => {
  const good = { at: 1, results: [{ command: 'x', exitCode: 0, ok: true }] }
  assert.equal(hasValidQualityTaskFields({ rerun: good }), true)
  assert.equal(hasValidQualityTaskFields({ rerun: { at: 1, results: [{ command: 'x', exitCode: null, ok: false }] } }), true)
  assert.equal(hasValidQualityTaskFields({ rerun: { at: 1, results: [] } }), false)
  assert.equal(hasValidQualityTaskFields({ rerun: { at: -1, results: [{ command: 'x', exitCode: 0, ok: true }] } }), false)
  assert.equal(hasValidQualityTaskFields({ rerun: { at: 1, results: [{ command: '', exitCode: 0, ok: true }] } }), false)
  assert.equal(hasValidQualityTaskFields({ rerun: { at: 1, results: [{ command: 'x', exitCode: 0.5, ok: true }] } }), false)
  assert.equal(hasValidQualityTaskFields({ rerun: 'text' }), false)
  assert.equal(hasValidQualityTaskFields({}), true)
})