// 阶段四②：零信任验收重跑（rerun_checks，opt-in）。
// 覆盖：默认关闭行为不变、开启后假证据打回、诚实证据通过并留痕、
// 无 exitCode 时按 status 语义判定、create 参数持久化、durable 守卫，
// 以及 §1.8 的 rerun_cwd：团队级默认 + 任务级覆盖、缺失目录失败关闭、
// 越界（绝对路径 / `..` / 默认排除 / 符号链接逃逸 / 非目录）一律拒绝。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir, readTeam, stateLockKey, withTeamLock, writeTeam } from '../lib/state.js'
import { hasValidQualityTaskFields } from '../lib/qg-guards.js'
import { resolveRerunCwd } from '../lib/rerun.js'

const noop = () => {}
const OK_CMD = `"${process.execPath}" -e "process.exit(0)"`
const FAIL_CMD = `"${process.execPath}" -e "process.exit(3)"`
const MARKER_CMD = `"${process.execPath}" -e "process.exit(require('node:fs').existsSync('marker.txt')?0:1)"`

async function fixture(t, { rerunChecks = false, withTeam = true, verifyCmd = OK_CMD, teamRerunCwd, taskRerunCwd, dirs = [] } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'agent-teams-rerun-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  for (const dir of dirs) await mkdir(join(workspace, dir), { recursive: true })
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
      ...teamRerunCwd === undefined ? {} : { rerunCwd: teamRerunCwd },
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
        ...taskRerunCwd === undefined ? {} : { rerunCwd: taskRerunCwd },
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

test('create flags are committed in the team queue before a queued editor runs', async (t) => {
  const { stateRoot, call } = await fixture(t, { withTeam: false })
  const key = stateLockKey('team', stateRoot, 'race-create')
  let releaseHold
  const holding = withTeamLock(key, () => new Promise((resolve) => { releaseHold = resolve }))
  const creating = call('agent_teams_create', {
    name: 'race-create',
    description: 'original',
    rerun_checks: true,
  })
  // Let create pass its captain lookup and join the team queue behind the hold.
  await new Promise((resolve) => setTimeout(resolve, 200))
  let editorEntered
  const entered = new Promise((resolve) => { editorEntered = resolve })
  const editing = withTeamLock(key, async () => {
    editorEntered()
    const team = await readTeam(stateRoot, 'race-create')
    assert.ok(team, 'create must commit the team before a queued editor reads it')
    // Hold the stale object long enough for a post-lock create writer to race.
    await new Promise((resolve) => setTimeout(resolve, 120))
    team.description = 'winner'
    await writeTeam(stateRoot, team)
  })
  releaseHold()
  await holding
  await entered
  await creating
  await editing
  const saved = await readTeam(stateRoot, 'race-create')
  assert.equal(saved.rerunChecks, true)
  assert.equal(saved.description, 'winner')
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

// --- §1.8 rerun_cwd: the rerun must be able to run inside a subdirectory ---

test('rerun_cwd: the team-level directory is where the rerun actually runs', async (t) => {
  const { stateRoot, call, workspace } = await fixture(t, {
    rerunChecks: true, verifyCmd: MARKER_CMD, teamRerunCwd: 'packages/app', dirs: ['packages/app'],
  })
  await writeFile(join(workspace, 'packages', 'app', 'marker.txt'), 'ok')
  const result = await call('agent_teams_update_task', {
    task_id: 't1',
    status: 'completed',
    output: 'done',
    acceptanceResults: acceptance,
    commandsRun: [{ command: MARKER_CMD, status: 'passed', exitCode: 0 }],
  })
  assert.equal(result.status, 'completed')
  const saved = (await readTeam(stateRoot, 'rerun-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(saved.rerun.cwd, 'packages/app')
  assert.equal(saved.rerun.base, 'workspace')
  assert.equal(saved.rerun.results[0].ok, true)
})

test('rerun_cwd: without the team-level directory the same claim fails (the cwd is not the workspace root)', async (t) => {
  const { call } = await fixture(t, { rerunChecks: true, verifyCmd: MARKER_CMD, dirs: ['packages/app'] })
  await assert.rejects(
    call('agent_teams_update_task', {
      task_id: 't1',
      status: 'completed',
      output: 'done',
      acceptanceResults: acceptance,
      commandsRun: [{ command: MARKER_CMD, status: 'passed', exitCode: 0 }],
    }),
    /verification rerun rejected task t1/u,
  )
})

test('rerun_cwd: a task-level directory overrides the team one', async (t) => {
  const { stateRoot, call, workspace } = await fixture(t, {
    rerunChecks: true, verifyCmd: MARKER_CMD, teamRerunCwd: 'packages/app',
    taskRerunCwd: 'packages/lib', dirs: ['packages/app', 'packages/lib'],
  })
  await writeFile(join(workspace, 'packages', 'lib', 'marker.txt'), 'ok')
  const result = await call('agent_teams_update_task', {
    task_id: 't1',
    status: 'completed',
    output: 'done',
    acceptanceResults: acceptance,
    commandsRun: [{ command: MARKER_CMD, status: 'passed', exitCode: 0 }],
  })
  assert.equal(result.status, 'completed')
  const saved = (await readTeam(stateRoot, 'rerun-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(saved.rerun.cwd, 'packages/lib')
})

test('rerun_cwd: a missing directory fails closed before any rerun runs', async (t) => {
  const { stateRoot, call } = await fixture(t, {
    rerunChecks: true, verifyCmd: MARKER_CMD, taskRerunCwd: 'packages/gone', dirs: ['packages/app'],
  })
  await assert.rejects(
    call('agent_teams_update_task', {
      task_id: 't1',
      status: 'completed',
      output: 'done',
      acceptanceResults: acceptance,
      commandsRun: [{ command: MARKER_CMD, status: 'passed', exitCode: 0 }],
    }),
    /rerun cwd "packages\/gone" does not exist/u,
  )
  const saved = (await readTeam(stateRoot, 'rerun-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(saved.status, 'in_progress')
  assert.equal(saved.rerun, undefined)
})

test('create carries rerun_cwd into the durable team', async (t) => {
  const { stateRoot, call } = await fixture(t, { withTeam: false, dirs: ['packages/app'] })
  const created = await call('agent_teams_create', { name: 'Cwd Created', rerun_cwd: 'packages/app' })
  assert.equal(created.rerun_cwd, 'packages/app')
  assert.equal((await readTeam(stateRoot, created.team_id)).rerunCwd, 'packages/app')
})

for (const [label, value] of [
  ['absolute', 'F:\\abs\\dir'],
  ['parent traversal', '../up'],
  ['default-excluded directory', '.agent-teams'],
]) {
  test(`create refuses a rerun_cwd that leaves the workspace: ${label}`, async (t) => {
    const { call } = await fixture(t, { withTeam: false })
    await assert.rejects(call('agent_teams_create', { name: `Cwd ${label}`, rerun_cwd: value }), /rerun_cwd/u)
  })
}

test('resolveRerunCwd keeps every rerun inside the base directory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-teams-cwd-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'sub'))
  await writeFile(join(root, 'afile'), 'x')
  const ok = resolveRerunCwd(root, 'worktree', 'sub')
  assert.equal(ok.ok, true)
  assert.equal(ok.value.relative, 'sub')
  assert.equal(ok.value.base, 'worktree')
  assert.equal(realpathSync(ok.value.dir), realpathSync(join(root, 'sub')))
  const rootCwd = resolveRerunCwd(root, 'workspace', './')
  assert.equal(rootCwd.ok, true)
  assert.equal(rootCwd.value.relative, '')
  assert.match(resolveRerunCwd(root, 'workspace', '../up').reason, /workspace-relative/u)
  assert.match(resolveRerunCwd(root, 'workspace', 'C:\\abs').reason, /workspace-relative/u)
  assert.match(resolveRerunCwd(root, 'workspace', '.agent-teams').reason, /default-excluded/u)
  assert.match(resolveRerunCwd(root, 'workspace', 'gone').reason, /does not exist/u)
  assert.match(resolveRerunCwd(root, 'workspace', 'afile').reason, /is not a directory/u)
  const outside = await mkdtemp(join(tmpdir(), 'agent-teams-outside-'))
  try {
    await symlink(outside, join(root, 'link'), 'junction')
    assert.match(resolveRerunCwd(root, 'workspace', 'link').reason, /resolves outside the team workspace/u)
  } catch (error) {
    t.diagnostic(`junction unavailable on this host: ${String(error)}`)
  } finally {
    await rm(outside, { recursive: true, force: true })
  }
})

test('durable guard records the rerun base/cwd and the new contract fields', () => {
  const rerun = { at: 1, cwd: 'packages/app', base: 'worktree', results: [{ command: 'x', exitCode: 0, ok: true }] }
  assert.equal(hasValidQualityTaskFields({ rerun }), true)
  assert.equal(hasValidQualityTaskFields({ rerun: { ...rerun, cwd: 7 } }), false)
  assert.equal(hasValidQualityTaskFields({ rerun: { ...rerun, base: 'elsewhere' } }), false)
  assert.equal(hasValidQualityTaskFields({ verifyWrites: ['src/a.ts'] }), true)
  assert.equal(hasValidQualityTaskFields({ verifyWrites: [] }), false)
  assert.equal(hasValidQualityTaskFields({ rerunCwd: 'packages/app' }), true)
  assert.equal(hasValidQualityTaskFields({ rerunCwd: '' }), false)
  assert.equal(hasValidQualityTaskFields({ scopeBasis: 'changedPaths' }), true)
  assert.equal(hasValidQualityTaskFields({ scopeBasis: 'prose' }), false)
  assert.equal(hasValidQualityTaskFields({ contractWarnings: ['hand the task back'] }), true)
  assert.equal(hasValidQualityTaskFields({ contractWarnings: [] }), false)
  assert.equal(hasValidQualityTaskFields({ strictBinding: true }), true)
  assert.equal(hasValidQualityTaskFields({ strictBinding: 'yes' }), false)
  assert.equal(hasValidQualityTaskFields({ reviewedSemanticArtifacts: [{ path: 'lib/a.ts', present: false }] }), true)
  assert.equal(hasValidQualityTaskFields({ reviewedSemanticArtifacts: 'nope' }), false)
})

// --- CONTRACT-HARDENING F1/F6/F7/F9: blank fields, amend surface, fail-closed creation ---

test('F1: blank new contract fields never reach team.json, so readTeam stays healthy', async (t) => {
  const { stateRoot, call } = await fixture(t)
  const created = await call('agent_teams_create_task', {
    subject: 'Blank fields',
    kind: 'work',
    assignee: 'worker-a',
    objective: 'keep the contract readable',
    acceptance: ['the work is visible'],
    rerunCwd: '   ',
    verifyWrites: ['  '],
  })
  const team = await readTeam(stateRoot, 'rerun-demo')
  const saved = team.tasks.find((task) => task.id === created.task_id)
  assert.ok(saved, 'the created task is missing after a blank-field write')
  assert.equal(saved.rerunCwd, undefined)
  assert.equal(saved.verifyWrites, undefined)
})

test('F6: amend_task exposes verifyWrites and rerunCwd with the same validation as create_task', async (t) => {
  const { stateRoot, call } = await fixture(t)
  const created = await call('agent_teams_create_task', {
    subject: 'Amendable work',
    kind: 'work',
    assignee: 'worker-a',
    objective: 'ship the docs',
    acceptance: ['the docs change is visible'],
  })
  const amended = await call('agent_teams_amend_task', {
    task_id: created.task_id,
    reason: 'declare where the verify chain writes and where commands run',
    inScope: ['docs/'],
    verifyWrites: ['docs/'],
    rerunCwd: 'packages/app',
  })
  assert.match(amended.revised_fields, /verifyWrites/u)
  assert.match(amended.revised_fields, /rerunCwd/u)
  const saved = (await readTeam(stateRoot, 'rerun-demo')).tasks.find((task) => task.id === created.task_id)
  assert.deepEqual(saved.verifyWrites, ['docs/'])
  assert.equal(saved.rerunCwd, 'packages/app')
  await assert.rejects(
    call('agent_teams_amend_task', { task_id: created.task_id, reason: 'bad cwd', rerunCwd: '' }),
    /rerunCwd is invalid/u,
  )
  await assert.rejects(
    call('agent_teams_amend_task', { task_id: created.task_id, reason: 'escape', rerunCwd: '../up' }),
    /rerunCwd is invalid/u,
  )
})

test('F7: an invalid team rerun_cwd is refused before the team directory is written', async (t) => {
  const { stateRoot, call } = await fixture(t, { withTeam: false })
  await assert.rejects(
    call('agent_teams_create', { name: 'Cwd Refused', rerun_cwd: '../up' }),
    /rerun_cwd is invalid/u,
  )
  const entries = await readdir(stateRoot).catch(() => [])
  assert.deepEqual(entries, [], 'a rejected create left a team directory behind')
})

test('F9: control characters, oversized or blank team rerun_cwd values are refused', async (t) => {
  const { call } = await fixture(t, { withTeam: false })
  await assert.rejects(
    call('agent_teams_create', { name: 'Cwd Blank', rerun_cwd: '   ' }),
    /an empty string is not a directory/u,
  )
  await assert.rejects(
    call('agent_teams_create', { name: 'Cwd Long', rerun_cwd: 'a'.repeat(300) }),
    /longer than/u,
  )
  await assert.rejects(
    call('agent_teams_create', { name: 'Cwd Control', rerun_cwd: `bad${String.fromCharCode(1)}dir` }),
    /control characters/u,
  )
})

test("amend '.' pins the explicit root over the inherited team rerunCwd", async (t) => {
  // 团队级 rerun_cwd=packages/app 时，任务级 '.' 必须落盘为 '.'（而不是被
  // 当成"清空后继承"写成 undefined），这样任务可以显式要求回工作区根重跑。
  const { stateRoot, workspace, call } = await fixture(t, { teamRerunCwd: 'packages/app', dirs: ['packages/app'] })
  const amended = await call('agent_teams_amend_task', {
    task_id: 't1',
    reason: 'the verify chain must run at the workspace root',
    rerunCwd: '.',
  })
  assert.equal(JSON.parse(amended.contract).rerun_cwd, '.')
  const saved = (await readTeam(stateRoot, 'rerun-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(saved.rerunCwd, '.')
  // durable round trip keeps the marker, and it resolves to the workspace root
  assert.equal((await readTeam(stateRoot, 'rerun-demo')).tasks[0].rerunCwd, '.')
  const resolved = resolveRerunCwd(workspace, 'workspace', saved.rerunCwd)
  assert.equal(resolved.ok, true)
  assert.equal(resolved.value.relative, '')
  assert.equal(resolved.value.dir, realpathSync(workspace))
})

test("create_task keeps the '.' root marker when asked for the workspace root", async (t) => {
  const { stateRoot, call } = await fixture(t, { teamRerunCwd: 'packages/app', dirs: ['packages/app'] })
  const created = await call('agent_teams_create_task', {
    subject: 'Run at the root',
    description: 'a verification task pinned to the workspace root',
    kind: 'verification',
    objective: 'prove it',
    acceptance: ['ok'],
    verify: [OK_CMD],
    rerunCwd: './',
  })
  const saved = (await readTeam(stateRoot, 'rerun-demo')).tasks.find((task) => task.id === created.task_id)
  assert.equal(saved.rerunCwd, '.')
})

test('empty and all-blank verifyWrites are treated as absent, not persisted', async (t) => {
  const { stateRoot, call } = await fixture(t)
  const base = { description: 'a verification task', kind: 'verification', objective: 'prove it', acceptance: ['ok'], verify: [OK_CMD] }
  await call('agent_teams_create_task', { ...base, subject: 'Empty list', verifyWrites: [] })
  await call('agent_teams_create_task', { ...base, subject: 'Blank list', verifyWrites: ['  '] })
  const saved = await readTeam(stateRoot, 'rerun-demo')
  assert.equal(saved.tasks.length, 3)
  assert.equal(saved.tasks[1].verifyWrites, undefined)
  assert.equal(saved.tasks[2].verifyWrites, undefined)
})
