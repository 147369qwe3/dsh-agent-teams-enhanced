// docs/delivery-gates-followup-2026-12-07.md 的三类门禁死结（下游项目实测复现）。
// 覆盖：
//  1. finding ledger 首次提交死锁（有历史但文件还不存在 → 曾经永久 fail）；
//  2. 成员被移除后，历史终态 review/任务不再挡住 edit_plan；
//  3. verify 为空 + rerun_checks 的双向死结（带命令 unknown / 不带命令 missing）；
//  4. rerun 每命令超时预算（rerun_timeout_ms）的持久化、范围校验与状态回显。
// 第二轮（同一份文档的后续）另加两类死结：
//  5. cancelled 记录的「被后续任务完整覆盖」出口：只认 supersedes + completed +
//     合法 kind + attempt>0 + inScope 超集，其余一切维持原 blocker；
//  6. 已移除成员的名字可以复活，不再逼出 domain-v2 这类读不懂的名字。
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
  // add_member resolves the member route from the live captain session; pin one
  // mock route so the roster tests stay offline.
  captain.options = { provider: 'mock-provider', model: 'mock-model' }
  captain.session.requestHeader = () => ({ config: { provider: 'mock-provider', model: 'mock-model' } })
  const ctx = {
    on: () => noop,
    effect: (setup) => setup(),
    logger: { warn: noop, debug: noop },
    tools: { register: (definition) => definitions.set(definition.name, definition) },
    agents: { get: (id) => (id === captain.id ? captain : undefined), list: () => [captain] },
    llm: {
      resolveCallConfig: async (request) => request,
      listModels: async () => [{ id: 'mock-model' }],
      listProviders: () => [{ id: 'mock-provider' }],
    },
    subagents: { followup: async () => {}, registerContinuableSetup: () => noop },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 1, maxMembers: 8, profiles: {} })
  const stateRoot = join(root, '.agent-teams')
  if (team !== undefined) await createTeamDir(stateRoot, team)
  const call = (name, args) => definitions.get(name).execute(args, { agent: captain, signal: new AbortController().signal })
  return { root, stateRoot, call, definitions }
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

// ---------------------------------------------------------------------------
// 11–19. 「被后续任务覆盖」出口：cancelled 的写证据永远证明不了 no-delta，但
// 「同一批路径后来被人重做并且完整验证通过」是账本里能查到的事实。只有这个事实
// 能解除阻断，任何一条条件不满足都维持原来的 fail-closed 文案。
// ---------------------------------------------------------------------------
const cancelledTask = (inScope = ['src/a.ts']) => ({
  id: 't2',
  subject: 'cancelled write',
  kind: 'implementation',
  status: 'cancelled',
  assignee: 'worker-a',
  objective: 'ship it',
  acceptance: ['works'],
  verify: [OK_CMD],
  inScope,
  attempt: 1,
  dependencies: [],
  createdAt: Date.now(),
  updatedAt: Date.now(),
})

const coverTask = (overrides = {}) => ({
  id: 't19',
  subject: 'redo the same paths',
  kind: 'implementation',
  status: 'completed',
  assignee: 'worker-a',
  objective: 'redo it',
  acceptance: ['works'],
  verify: [OK_CMD],
  inScope: ['src/a.ts'],
  changedPaths: ['src/a.ts'],
  writeAuthors: ['worker-a'],
  writeAuthorsComplete: true,
  attempt: 1,
  supersedes: ['t2'],
  dependencies: [],
  createdAt: Date.now(),
  updatedAt: Date.now(),
  ...overrides,
})

const coverBoard = (options = {}) => ({
  id: options.id ?? 'gates-covered',
  name: 'Covered',
  captainSessionId: 'captain-gates',
  createdAt: Date.now(),
  phase: 'running',
  taskSeq: 20,
  members: [{ id: 'member-a', name: 'worker-a', role: 'implementer', status: 'idle', joinedAt: Date.now() }],
  tasks: [
    cancelledTask(options.cancelledScope ?? ['src/a.ts']),
    ...options.cover === null ? [] : [coverTask(options.cover ?? {})],
  ],
})

async function deliveryText(t, options) {
  const { call } = await tools(t, { team: coverBoard(options) })
  return JSON.stringify(await call('agent_teams_status', {}))
}

// 11. 等价 inScope：同一条路径，覆盖任务完成并通过 → 不再报 blocker，留痕可读。
test('a cancelled record covered by a completed task on the same paths stops blocking delivery', async (t) => {
  const text = await deliveryText(t, {})
  assert.equal(text.includes('historical evidence gap'), false, text)
  assert.equal(text.includes('t2 cancelled -> covered by t19'), true, text)
  // 留痕必须说清「覆盖的是路径，不是那次被取消的写」。
  assert.match(text, /the cancelled attempt's own write audit stays unproven/u)
})

// 12. 逐条路径比较，且规范化后等价也算等价（src/./a.ts ≡ src/a.ts）。
test('scope comparison is per normalized path, not string prefixes', async (t) => {
  assert.equal((await deliveryText(t, { cover: { inScope: ['./src/a.ts'] } })).includes('historical evidence gap'), false)
  // 前缀相似但不是同一路径：src/a.tsx 不能覆盖 src/a.ts。
  assert.equal((await deliveryText(t, { cover: { inScope: ['src/a.tsx', 'src/a.ts'] } })).includes('historical evidence gap'), false)
  const prefixOnly = await deliveryText(t, { cover: { inScope: ['src/a.tsx'] } })
  assert.equal(prefixOnly.includes('historical evidence gap'), true, prefixOnly)
})

// 13. 超集：覆盖任务多声明了路径，仍然覆盖得住（超集即可，不要求相等）。
test('a superset scope still covers the cancelled record', async (t) => {
  const text = await deliveryText(t, { cover: { inScope: ['src/a.ts', 'src/b.ts'] } })
  assert.equal(text.includes('historical evidence gap'), false, text)
  assert.equal(text.includes('t2 cancelled -> covered by t19'), true, text)
})

// 14. 子集不算覆盖：覆盖任务只重做了其中一部分路径。
test('a subset scope leaves the cancelled record blocking delivery', async (t) => {
  const text = await deliveryText(t, {
    cancelledScope: ['src/a.ts', 'src/b.ts'],
    cover: { inScope: ['src/a.ts'], changedPaths: ['src/a.ts'] },
    id: 'gates-covered-subset',
  })
  assert.equal(text.includes('historical evidence gap'), true, text)
  assert.equal(text.includes('cancelled write evidence is not sufficient'), true, text)
  assert.equal(text.includes('covered by'), false, text)
})

// 15. 没有 supersedes 边就不认：时间更晚、路径相同、状态 completed 都不算。
test('a later task without a supersedes edge never covers a cancelled record', async (t) => {
  const now = Date.now()
  const text = await deliveryText(t, {
    id: 'gates-covered-unlinked',
    cover: { supersedes: [], createdAt: now + 60_000, updatedAt: now + 60_000 },
  })
  assert.equal(text.includes('historical evidence gap'), true, text)
  assert.equal(text.includes('covered by'), false, text)
})

// 16. 覆盖任务自己没完成（进行中/失败）不算覆盖。
test('a covering task that is not completed never covers a cancelled record', async (t) => {
  for (const status of ['pending', 'in_progress', 'failed']) {
    const text = await deliveryText(t, { id: `gates-covered-${status}`, cover: { status } })
    assert.equal(text.includes('historical evidence gap'), true, `${status}: ${text}`)
    assert.equal(text.includes('covered by'), false, status)
  }
})

// 17. 覆盖任务的 kind 必须是能重做写入的那几类：verdict 类任务证明不了写。
test('a covering task with a verdict kind never covers a cancelled write', async (t) => {
  const text = await deliveryText(t, {
    id: 'gates-covered-verdict',
    cover: { kind: 'verification', verdict: 'pass' },
  })
  assert.equal(text.includes('historical evidence gap'), true, text)
  assert.equal(text.includes('covered by'), false, text)
})

// 17b. 两边都没声明路径不算覆盖：空 scope 证明不了任何一条路径被重做过。
test('an empty declared scope never covers a cancelled record', async (t) => {
  const text = await deliveryText(t, {
    id: 'gates-covered-empty',
    cancelledScope: [],
    cover: { inScope: [], changedPaths: [] },
  })
  assert.equal(text.includes('historical evidence gap'), true, text)
  assert.equal(text.includes('covered by'), false, text)
})

// 18. attempt 必须存在且 > 0：没有执行记录的任务不能替别人作证。
test('a covering task without a recorded attempt never covers a cancelled record', async (t) => {
  for (const attempt of [0, undefined]) {
    const text = await deliveryText(t, { id: `gates-covered-attempt-${String(attempt)}`, cover: { attempt } })
    assert.equal(text.includes('historical evidence gap'), true, `${String(attempt)}: ${text}`)
    assert.equal(text.includes('covered by'), false, String(attempt))
  }
})

// 19. 完全没有覆盖任务：维持原 blocker（分类前缀 + 原因都在）。
test('a cancelled record with no covering task keeps the original blocker', async (t) => {
  const text = await deliveryText(t, { id: 'gates-covered-none', cover: null })
  assert.equal(text.includes('historical evidence gap'), true, text)
  assert.equal(text.includes('cancelled write evidence is not sufficient'), true, text)
  assert.equal(text.includes('covered by'), false, text)
})

// ---------------------------------------------------------------------------
// 19b–19f. 覆盖必须已证「写过」，不能只证「声明过」：delivery 的审计面读的是
// changedPaths，声明相同但一个字节没写的覆盖任务会把 cancelled 侧声明的路径
// 从审计里悄悄漏掉。
// ---------------------------------------------------------------------------
test('a covering task with no recorded writes never releases a cancelled record', async (t) => {
  for (const changedPaths of [[], undefined]) {
    const text = await deliveryText(t, {
      id: `gates-covered-nowrites-${String(changedPaths?.length)}`,
      cover: { changedPaths },
    })
    assert.equal(text.includes('historical evidence gap'), true, `${String(changedPaths)}: ${text}`)
    assert.equal(text.includes('cancelled write evidence is not sufficient'), true, text)
    assert.equal(text.includes('covered by'), false, text)
  }
})

test('a covering task whose writes miss the cancelled paths never releases the record', async (t) => {
  const disjoint = await deliveryText(t, {
    id: 'gates-covered-disjoint',
    cancelledScope: ['src/a.ts', 'src/b.ts'],
    cover: { inScope: ['src/a.ts', 'src/b.ts'], changedPaths: ['src/z.ts'] },
  })
  assert.equal(disjoint.includes('historical evidence gap'), true, disjoint)
  assert.equal(disjoint.includes('covered by'), false, disjoint)

  // 只写了其中一条：另一条路径从头到尾没进过审计，因此仍阻断。
  const partial = await deliveryText(t, {
    id: 'gates-covered-partial-writes',
    cancelledScope: ['src/a.ts', 'src/b.ts'],
    cover: { inScope: ['src/a.ts', 'src/b.ts'], changedPaths: ['src/b.ts'] },
  })
  assert.equal(partial.includes('historical evidence gap'), true, partial)
  assert.equal(partial.includes('covered by'), false, partial)
})

test('a covering task that wrote every declared path releases the record and names changedPaths', async (t) => {
  const text = await deliveryText(t, {
    id: 'gates-covered-written',
    cancelledScope: ['src/a.ts', 'src/b.ts'],
    cover: { inScope: ['src/a.ts', 'src/b.ts'], changedPaths: ['src/b.ts', 'src/a.ts', 'src/extra.ts'] },
  })
  assert.equal(text.includes('historical evidence gap'), false, text)
  assert.equal(text.includes('t2 cancelled -> covered by t19'), true, text)
  // 留痕要说清依据是实际写入，不是 inScope 声明。
  assert.match(text, /changedPaths prove it wrote every path t2 declared/u)
  assert.equal(text.includes('src/a.ts, src/b.ts'), true, text)
})

test('a cancelled scope holding a directory pattern is never released by inference', async (t) => {
  const text = await deliveryText(t, {
    id: 'gates-covered-directory',
    cancelledScope: ['src/'],
    cover: { inScope: ['src/'], changedPaths: ['src/a.ts', 'src/b.ts'] },
  })
  assert.equal(text.includes('historical evidence gap'), true, text)
  assert.equal(text.includes('cancelled write evidence is not sufficient'), true, text)
  assert.equal(text.includes('covered by'), false, text)
})

test('a cancelled scope holding a glob is never released by inference', async (t) => {
  const text = await deliveryText(t, {
    id: 'gates-covered-glob',
    cancelledScope: ['src/*.ts'],
    cover: { inScope: ['src/*.ts'], changedPaths: ['src/a.ts', 'src/b.ts'] },
  })
  assert.equal(text.includes('historical evidence gap'), true, text)
  assert.equal(text.includes('covered by'), false, text)
})

// ---------------------------------------------------------------------------
// 19g–19h. 保留 scope 形状：目录 scope `src/` 与文件 scope `src` 是两种声明，
// 不能互认（与 qg-verdict.ts 的末尾斜杠不变量一致）。
// ---------------------------------------------------------------------------
test('a directory scope and a file scope never cover each other', async (t) => {
  // 覆盖侧声明目录、被覆盖侧声明文件：形状不同，不认。
  const coverDirectory = await deliveryText(t, {
    id: 'gates-covered-shape-cover-dir',
    cancelledScope: ['src'],
    cover: { inScope: ['src/'], changedPaths: ['src'] },
  })
  assert.equal(coverDirectory.includes('historical evidence gap'), true, coverDirectory)
  assert.equal(coverDirectory.includes('covered by'), false, coverDirectory)

  // 被覆盖侧声明目录、覆盖侧声明文件：同样不认。
  const coverFile = await deliveryText(t, {
    id: 'gates-covered-shape-cover-file',
    cancelledScope: ['src/'],
    cover: { inScope: ['src'], changedPaths: ['src'] },
  })
  assert.equal(coverFile.includes('historical evidence gap'), true, coverFile)
  assert.equal(coverFile.includes('covered by'), false, coverFile)

  // 同一形状（都是文件）仍然认，形状比较没有误伤等价路径。
  const sameShape = await deliveryText(t, {
    id: 'gates-covered-shape-same',
    cancelledScope: ['src/a.ts'],
    cover: { inScope: ['src/a.ts'], changedPaths: ['src/a.ts'] },
  })
  assert.equal(sameShape.includes('historical evidence gap'), false, sameShape)
})

// ---------------------------------------------------------------------------
// 20–21. 成员名复活：移除过的名字可以被重新加回来，团队历史仍然读得懂。
// ---------------------------------------------------------------------------
const REMOVED_JOINED_AT = 1_712_000_000_000

const reviveBoard = () => ({
  id: 'gates-revive',
  name: 'Revive',
  captainSessionId: 'captain-gates',
  createdAt: Date.now(),
  phase: 'running',
  taskSeq: 0,
  members: [
    { id: 'member-a', name: 'worker-a', role: 'implementer', status: 'idle', joinedAt: Date.now() },
    {
      id: 'member-old',
      name: 'domain',
      role: 'engineer',
      executionPrompt: 'old prompt',
      status: 'removed',
      joinedAt: REMOVED_JOINED_AT,
    },
  ],
  tasks: [],
})

test('re-adding a removed member name revives that record instead of minting domain-v2', async (t) => {
  const { call, stateRoot } = await tools(t, { team: reviveBoard() })
  // 复活之前，移除过的名字不可指派——这正是之前只能起 domain-v2 的死结。
  await assert.rejects(
    call('agent_teams_create_task', { subject: 'later work', assignee: 'domain' }),
    /no active member named/u,
  )

  const added = await call('agent_teams_add_member', {
    name: 'domain',
    role: 'reviewer',
    executionPrompt: 'new prompt',
  })
  assert.equal(added.member_name, 'domain')

  const team = await readTeam(stateRoot, 'gates-revive')
  const rows = team.members.filter((member) => member.name === 'domain')
  assert.equal(rows.length, 1, 'the revived member must not appear twice')
  assert.equal(team.members.length, 2, 'reviving must not add a roster row')
  const revived = rows[0]
  assert.equal(revived.status, 'idle')
  assert.equal(revived.role, 'reviewer')
  assert.equal(revived.executionPrompt, 'new prompt')
  assert.equal(revived.joinedAt, REMOVED_JOINED_AT, 'join history is preserved')
  assert.equal(revived.id, '', 'the retired session id must never be resumed')
  assert.equal(typeof revived.revivedAt, 'number')

  // 复活后可以正常被指派任务。
  const assigned = await call('agent_teams_create_task', { subject: 'assigned work', assignee: 'domain' })
  assert.equal(assigned.assignee, 'domain')
})

test('an active member name is still refused instead of being revived', async (t) => {
  const { call, stateRoot } = await tools(t, { team: reviveBoard() })
  await assert.rejects(
    call('agent_teams_add_member', { name: 'worker-a', role: 'other' }),
    /has already been used/u,
  )
  const team = await readTeam(stateRoot, 'gates-revive')
  assert.equal(team.members.filter((member) => member.name === 'worker-a').length, 1)
  assert.equal(team.members.length, 2)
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

// 宿主会按声明的 output schema 校验工具返回值（additionalProperties: false）。
// 曾经漏声明 rerun_timeout_ms：写进返回值后，整个 create 调用报
// "value.rerun_timeout_ms is not a declared property"，团队其实已经建好，调用方却拿到错误。
// 这条测试守的是「返回值不得出现未声明字段」，而不是某个具体字段名。
test('create returns only keys its declared output schema allows', async (t) => {
  const { call, definitions } = await tools(t)
  const schema = definitions.get('agent_teams_create').output.schema
  assert.equal(schema.additionalProperties, false)
  const declared = new Set(Object.keys(schema.properties ?? {}))

  const created = await call('agent_teams_create', {
    name: 'output-schema',
    description: 'schema conformance',
    rerun_checks: true,
    rerun_cwd: '.',
    rerun_timeout_ms: 300_000,
  })
  const extra = Object.keys(created).filter((key) => !declared.has(key))
  assert.deepEqual(extra, [], `undeclared output keys: ${extra.join(', ')}`)
  assert.equal(created.rerun_timeout_ms, 300_000)
})
