// docs/delivery-gates-followup-2026-12-07.md 的三类门禁死结（下游项目实测复现）。
// 覆盖：
//  1. finding ledger 首次提交死锁（有历史但文件还不存在 → 曾经永久 fail）；
//  2. 成员被移除后，历史终态 review/任务不再挡住 edit_plan；
//  3. verify 为空 + rerun_checks 的双向死结（带命令 unknown / 不带命令 missing）；
//  4. rerun 每命令超时预算（rerun_timeout_ms）的持久化、范围校验与状态回显。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'
import {
  createTeamDir,
  findingLedgerPath,
  readTeam,
  reconcileFindingLedger,
  writeTeam,
} from '../lib/state.js'

const noop = () => {}
const OK_CMD = `"${process.execPath}" -e "process.exit(0)"`

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'agent-teams-gates-followup-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function tools(t, { team } = {}) {
  const root = await workspace(t)
  const definitions = new Map()
  const captain = {
    id: 'captain-gates',
    status: 'idle',
    session: { header: { cwd: root }, events: [], append: noop },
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
  const stateRoot = join(root, '.agent-teams')
  if (team !== undefined) await createTeamDir(stateRoot, team)
  const call = (name, args) => definitions.get(name).execute(args, { agent: captain, signal: new AbortController().signal })
  return { root, stateRoot, call }
}

const observation = (eventId) => ({
  eventId,
  seq: 1,
  attempt: 1,
  at: Date.now(),
  actor: 'reviewer',
  action: 'observed',
  revision: 'rev-1',
  finding: { id: 'f1', severity: 'low', problem: 'p', requiredFix: 'fix' },
})

// 1. 首次提交 findings 时 ledger 文件尚不存在——写入路径必须建文件并记 head，
//    否则「有历史但缺 ledger」的错误会永远挡住提交。
test('first findings write creates the ledger instead of failing closed', async (t) => {
  const stateRoot = await workspace(t)
  const team = {
    id: 'gates-ledger',
    tasks: [{ id: 't1', findingHistory: [observation('e1')] }],
  }
  await mkdir(join(stateRoot, team.id), { recursive: true })
  assert.equal(await reconcileFindingLedger(stateRoot, team, true), undefined)
  const lines = (await readFile(findingLedgerPath(stateRoot, team.id), 'utf8')).split(/\r?\n/u).filter(Boolean)
  assert.equal(lines.length, 1)
  assert.equal(team.findingLedgerHead, 1)
  // 写完之后的读路径必须接受这份账本
  assert.equal(await reconcileFindingLedger(stateRoot, team, false), undefined)
})

// 2. 真正的损坏仍要 fail closed：状态声称已有 head，但文件不见了。
test('a declared ledger head with no file still fails closed', async (t) => {
  const stateRoot = await workspace(t)
  const team = { id: 'gates-corrupt', findingLedgerHead: 3, tasks: [] }
  assert.match(String(await reconcileFindingLedger(stateRoot, team, true)), /finding ledger is missing/u)
})

// 3. 读路径上「内存有历史、磁盘没文件」仍然是损坏。
test('the read path still rejects in-memory history without a ledger', async (t) => {
  const stateRoot = await workspace(t)
  const team = { id: 'gates-readonly', tasks: [{ id: 't1', findingHistory: [observation('e1')] }] }
  assert.match(String(await reconcileFindingLedger(stateRoot, team, false)), /finding ledger is missing/u)
})

// 4. 没有 findings 的团队不得凭空写下 head：否则之后每次读都会误报缺账本。
test('a team without findings never gets a phantom ledger head', async (t) => {
  const stateRoot = await workspace(t)
  const created = {
    id: 'gates-clean',
    name: 'Clean',
    captainSessionId: 'captain-gates',
    createdAt: Date.now(),
    phase: 'running',
    taskSeq: 0,
    members: [],
    tasks: [],
  }
  await createTeamDir(stateRoot, created)
  assert.equal(await reconcileFindingLedger(stateRoot, created, true), undefined)
  assert.equal(created.findingLedgerHead, undefined)
  await writeTeam(stateRoot, created)
  const reloaded = await readTeam(stateRoot, created.id)
  assert.equal(reloaded.findingLedgerHead, undefined)
  await assert.rejects(stat(findingLedgerPath(stateRoot, created.id)))
  assert.equal(await reconcileFindingLedger(stateRoot, reloaded, false), undefined)
})

const board = (options = {}) => ({
  id: options.id ?? 'gates-members',
  name: 'Members',
  captainSessionId: 'captain-gates',
  createdAt: Date.now(),
  phase: 'running',
  taskSeq: 4,
  ...options.rerunChecks === true ? { rerunChecks: true } : {},
  ...options.rerunTimeoutMs === undefined ? {} : { rerunTimeoutMs: options.rerunTimeoutMs },
  members: [
    { id: 'member-a', name: 'worker-a', role: 'implementer', status: 'idle', joinedAt: Date.now() },
    {
      id: 'member-b',
      name: 'reviewer',
      role: 'reviewer',
      status: options.reviewerRemoved === true ? 'removed' : 'idle',
      joinedAt: Date.now(),
    },
  ],
  tasks: options.tasks ?? [
    {
      id: 't1',
      subject: 'implement',
      kind: 'implementation',
      status: 'completed',
      assignee: 'worker-a',
      acceptance: ['works'],
      verify: [OK_CMD],
      inScope: ['src/a.ts'],
      changedPaths: ['src/a.ts'],
      writeAuthors: ['worker-a'],
      writeAuthorsComplete: true,
      attempt: 1,
      dependencies: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    {
      id: 't2',
      subject: 'review it',
      kind: 'review',
      status: options.reviewOpen === true ? 'in_progress' : 'completed',
      assignee: 'reviewer',
      reviewedTaskId: 't1',
      acceptance: ['judged'],
      ...options.reviewOpen === true ? {} : { verdict: 'pass' },
      attempt: 1,
      dependencies: ['t1'],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    {
      id: 't3',
      subject: 'follow-up',
      kind: 'implementation',
      status: 'pending',
      assignee: 'worker-a',
      objective: 'ship the follow-up',
      acceptance: ['works'],
      verify: [OK_CMD],
      inScope: ['src/b.ts'],
      dependencies: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ],
})

// 5. 历史终态 review 的 reviewer 已被移除，不得再挡住 edit_plan。
test('a removed reviewer of a finished review no longer blocks edit_plan', async (t) => {
  const { call, stateRoot } = await tools(t, { team: board({ reviewerRemoved: true }) })
  await call('agent_teams_edit_plan', {
    operations: [{ action: 'update_task', task_id: 't3', description: 'clarified scope' }],
  })
  const reloaded = await readTeam(stateRoot, 'gates-members')
  assert.equal(reloaded.tasks.find((task) => task.id === 't3').description, 'clarified scope')
})

// 6. 仍然活跃的 review 依旧要求活跃 owner——放宽只针对终态历史。
test('an open review whose reviewer was removed is still refused', async (t) => {
  const { call } = await tools(t, { team: board({ reviewerRemoved: true, reviewOpen: true }) })
  await assert.rejects(
    call('agent_teams_edit_plan', {
      operations: [{ action: 'update_task', task_id: 't3', description: 'clarified scope' }],
    }),
    /not an active member/u,
  )
})

// 7. verify 为空 + rerun_checks：创建期就拒绝，而不是让成员提交时两面夹死。
test('rerun_checks teams cannot create a verification task with an empty verify chain', async (t) => {
  const { call } = await tools(t, { team: board({ id: 'gates-rerun-create', tasks: [], rerunChecks: true }) })
  await assert.rejects(
    call('agent_teams_create_task', {
      subject: 'verify',
      kind: 'verification',
      objective: 'confirm the build',
      acceptance: ['green'],
    }),
    /rerun_checks is enabled/u,
  )
})

// 8. 没有 rerun_checks 时，空 verify 的任务只凭 acceptance 就能收尾
//    （此前带命令报 unknown evidence、不带命令报 commandsRun missing evidence）。
test('a task with no verify chain completes from acceptance alone', async (t) => {
  const { call, stateRoot } = await tools(t, {
    team: board({
      id: 'gates-empty-verify',
      tasks: [{
        id: 't4',
        subject: 'confirm',
        kind: 'verification',
        status: 'in_progress',
        objective: 'confirm the build',
        acceptance: ['green'],
        verify: [],
        attempt: 1,
        dependencies: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }],
    }),
  })
  await call('agent_teams_update_task', {
    task_id: 't4',
    status: 'completed',
    output: 'runner output',
    acceptanceResults: [{ criterion: 'green', status: 'passed', evidence: 'runner output' }],
  })
  const reloaded = await readTeam(stateRoot, 'gates-empty-verify')
  assert.equal(reloaded.tasks.find((task) => task.id === 't4').status, 'completed')
})

// 10. 被 halt 掉的历史 cancelled 记录仍然拦住交付，但 blocker 文案要能区分
//     「这次交付不安全」和「这条记录早于我们能取到的证据」。
test('cancelled-task blockers are labelled as historical evidence gaps', async (t) => {
  const { call } = await tools(t, {
    team: board({
      id: 'gates-cancelled',
      tasks: [{
        id: 't1',
        subject: 'cancelled write',
        kind: 'implementation',
        status: 'cancelled',
        assignee: 'worker-a',
        objective: 'ship it',
        acceptance: ['works'],
        verify: [OK_CMD],
        inScope: ['src/a.ts'],
        attempt: 1,
        dependencies: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }],
    }),
  })
  const status = await call('agent_teams_status', {})
  const text = JSON.stringify(status)
  assert.equal(text.includes('historical evidence gap'), true)
  assert.equal(text.includes('cancelled write evidence is not sufficient'), true)
})

test('rerun_timeout_ms is persisted, validated and reported', async (t) => {
  const ok = await tools(t)
  const created = await ok.call('agent_teams_create', {
    name: 'timeout-budget',
    description: 'budget demo',
    rerun_timeout_ms: 300_000,
  })
  assert.equal(created.rerun_timeout_ms, 300_000)
  assert.equal((await readTeam(ok.stateRoot, created.team_id)).rerunTimeoutMs, 300_000)
  const status = await ok.call('agent_teams_status', {})
  assert.equal(JSON.stringify(status).includes('300000'), true)

  const bad = await tools(t)
  await assert.rejects(
    bad.call('agent_teams_create', { name: 'timeout-bad', rerun_timeout_ms: 1_000 }),
    /rerun_timeout_ms is out of range/u,
  )
})
