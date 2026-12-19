// 阶段四①：worktree 隔离与落地工序。
// 用真实 git 仓库覆盖：副本创建不污染主树、落地合并、冲突保留分支、
// 验收失败回滚、归档清理保留未合并分支、create 前置检查、durable 守卫。
import test from 'node:test'
import assert from 'node:assert/strict'
import fsPromises, { mkdtemp, rm, writeFile, readFile, access, chmod, mkdir } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir, readTeam, writeTeam } from '../lib/state.js'
import { hasValidQualityTaskFields } from '../lib/qg-guards.js'
import { renderStatus } from '../lib/tools-profile.js'
import { ensureWorktree, memberUsesWorktree, worktreeBranch, worktreePath, landMemberBranch, inspectLandState, cleanupTeamWorktrees, normalizeWorktreeInclude, parseWorktreeInclude } from '../lib/worktree.js'

const execFileAsync = promisify(execFile)
const git = async (cwd, args) => (await execFileAsync('git', args, { cwd })).stdout.trim()
const noop = () => {}
const OK_CMD = `"${process.execPath}" -e "process.exit(0)"`
const FAIL_CMD = `"${process.execPath}" -e "process.exit(3)"`

async function tempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  // Git may still be releasing Windows directory handles when a test ends.
  // Retry only this fixture cleanup; a real cleanup failure remains visible.
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  return dir
}

async function initRepo(dir) {
  await git(dir, ['init', '-b', 'main'])
  await git(dir, ['config', 'user.email', 'test@example.com'])
  await git(dir, ['config', 'user.name', 'Test'])
  // 固定换行符行为，避免全局 autocrlf 把内容比对变成 CRLF 之争
  await git(dir, ['config', 'core.autocrlf', 'false'])
  // 状态目录与真实用法一致地排除在 git 之外
  await writeFile(join(dir, '.gitignore'), '.agent-teams/\n')
  await writeFile(join(dir, 'file.txt'), 'base\n')
  await git(dir, ['add', '.'])
  await git(dir, ['commit', '-m', 'base'])
}

async function commitIn(dir, name, content) {
  await writeFile(join(dir, name), content)
  await git(dir, ['add', '.'])
  await git(dir, ['commit', '-m', `change ${name}`])
}

test('ensureWorktree creates a copy and branch without dirtying the main tree', async (t) => {
  const workspace = await tempDir(t, 'wt-create-')
  await initRepo(workspace)
  const stateRoot = join(workspace, '.agent-teams')
  const path = await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a')
  assert.equal(path, worktreePath(stateRoot, 'demo', 'worker-a'))
  await access(path)
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('demo', 'worker-a')]) !== '', true)
  // 注册过的 worktree 目录不出现在主树 status 里
  assert.equal(await git(workspace, ['status', '--porcelain']), '')
  // 幂等：再调一次复用同一副本
  assert.equal(await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a'), path)
})

test('land merges the member branch into the main workspace', async (t) => {
  const workspace = await tempDir(t, 'wt-land-')
  await initRepo(workspace)
  const stateRoot = join(workspace, '.agent-teams')
  const path = await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a')
  await commitIn(path, 'file.txt', 'from worker\n')
  const result = await landMemberBranch(workspace, stateRoot, 'demo', 'worker-a')
  assert.equal(result.ok, true)
  assert.match(result.commit, /^[0-9a-f]{40}$/)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'from worker\n')
})

test('land refuses uncommitted work instead of dropping it', async (t) => {
  const workspace = await tempDir(t, 'wt-land-dirty-')
  await initRepo(workspace)
  const stateRoot = join(workspace, '.agent-teams')
  const path = await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a')
  await writeFile(join(path, 'file.txt'), 'only in the copy\n')
  const refused = await landMemberBranch(workspace, stateRoot, 'demo', 'worker-a')
  assert.equal(refused.ok, false)
  assert.match(refused.reason, /uncommitted changes/u)
  assert.match(refused.reason, /file\.txt/u)
  // The copy is untouched, the main tree is untouched, the branch is still there.
  assert.equal(await readFile(join(path, 'file.txt'), 'utf8'), 'only in the copy\n')
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'base\n')
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('demo', 'worker-a')]) !== '', true)
  // Once the member commits, the same branch lands.
  await git(path, ['add', '.'])
  await git(path, ['commit', '-m', 'worker change'])
  const landed = await landMemberBranch(workspace, stateRoot, 'demo', 'worker-a')
  assert.equal(landed.ok, true)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'only in the copy\n')
})

test('a conflicting land aborts the merge and preserves the branch', async (t) => {
  const workspace = await tempDir(t, 'wt-conflict-')
  await initRepo(workspace)
  const stateRoot = join(workspace, '.agent-teams')
  const path = await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a')
  await commitIn(path, 'file.txt', 'branch version\n')
  await commitIn(workspace, 'file.txt', 'main version\n')
  const result = await landMemberBranch(workspace, stateRoot, 'demo', 'worker-a')
  assert.equal(result.ok, false)
  assert.deepEqual(result.conflicts, ['file.txt'])
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'main version\n')
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('demo', 'worker-a')]) !== '', true)
})

test('a merge failure without conflicts reports the git error instead of a conflict', async (t) => {
  const workspace = await tempDir(t, 'wt-hookfail-')
  await initRepo(workspace)
  const stateRoot = join(workspace, '.agent-teams')
  const path = await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a')
  await commitIn(path, 'file.txt', 'branch version\n')
  // A failing pre-merge-commit hook stops the merge before any conflict exists,
  // the same shape as a missing committer identity.
  const hook = join(workspace, '.git', 'hooks', 'pre-merge-commit')
  await writeFile(hook, '#!/bin/sh\necho "blocked by test hook" >&2\nexit 1\n')
  await chmod(hook, 0o755)
  const result = await landMemberBranch(workspace, stateRoot, 'demo', 'worker-a')
  assert.equal(result.ok, false)
  assert.deepEqual(result.conflicts, [])
  assert.match(result.reason, /blocked by test hook/)
  assert.doesNotMatch(result.reason, /merge conflict/)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'base\n')
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('demo', 'worker-a')]) !== '', true)
})

test('cleanup removes merged copies and keeps unmerged branches', async (t) => {
  const workspace = await tempDir(t, 'wt-cleanup-')
  await initRepo(workspace)
  const stateRoot = join(workspace, '.agent-teams')
  const mergedPath = await ensureWorktree(workspace, stateRoot, 'demo', 'merged-worker')
  await commitIn(mergedPath, 'merged.txt', 'merged\n')
  await landMemberBranch(workspace, stateRoot, 'demo', 'merged-worker')
  const unmergedPath = await ensureWorktree(workspace, stateRoot, 'demo', 'unmerged-worker')
  await commitIn(unmergedPath, 'unmerged.txt', 'pending\n')
  const cleanup = await cleanupTeamWorktrees(workspace, stateRoot, 'demo')
  assert.deepEqual(cleanup.removed, ['merged-worker'])
  assert.deepEqual(cleanup.kept, [worktreeBranch('demo', 'unmerged-worker')])
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('demo', 'merged-worker')]), '')
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('demo', 'unmerged-worker')]) !== '', true)
})

test('cleanup keeps a merged copy that still holds uncommitted work', async (t) => {
  const workspace = await tempDir(t, 'wt-cleanup-dirty-')
  await initRepo(workspace)
  const stateRoot = join(workspace, '.agent-teams')
  const path = await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a')
  await commitIn(path, 'file.txt', 'landed\n')
  assert.equal((await landMemberBranch(workspace, stateRoot, 'demo', 'worker-a')).ok, true)
  // Everything committed was landed, but the copy now also holds a stray edit.
  await writeFile(join(path, 'leftover.txt'), 'never committed\n')
  const cleanup = await cleanupTeamWorktrees(workspace, stateRoot, 'demo')
  assert.deepEqual(cleanup.removed, [])
  assert.deepEqual(cleanup.kept, [worktreeBranch('demo', 'worker-a')])
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('demo', 'worker-a')]) !== '', true)
  await access(path)
  assert.equal(await readFile(join(path, 'leftover.txt'), 'utf8'), 'never committed\n')
})

test('parseWorktreeInclude ignores blank lines and comments', () => {
  assert.deepEqual(parseWorktreeInclude('# local prerequisites\n\n.env\n  deps/  \n# trailing\n'), ['.env', 'deps/'])
})

test('normalizeWorktreeInclude keeps unique relative entries and refuses escapes', () => {
  const workspace = join(tmpdir(), 'wt-norm-workspace')
  const stateRoot = join(workspace, '.agent-teams')
  assert.deepEqual(
    normalizeWorktreeInclude(workspace, stateRoot, [' .env ', 'deps/', './.env.local', 'deps', 'assets\\generated']),
    ['.env', 'deps', '.env.local', 'assets/generated'],
  )
  assert.throws(() => normalizeWorktreeInclude(workspace, stateRoot, ['../outside']), /inside the workspace/u)
  assert.throws(() => normalizeWorktreeInclude(workspace, stateRoot, [join(workspace, '.env')]), /absolute path/u)
  assert.throws(() => normalizeWorktreeInclude(workspace, stateRoot, ['.git/config']), /\.git/u)
  assert.throws(() => normalizeWorktreeInclude(workspace, stateRoot, ['.agent-teams/state.json']), /state directory/u)
})

test('ensureWorktree seeds included ignored files and directories into a fresh copy', async (t) => {
  const workspace = await tempDir(t, 'wt-include-')
  await initRepo(workspace)
  // Local exclude keeps the prerequisites out of git without dirtying the tree.
  await writeFile(join(workspace, '.git', 'info', 'exclude'), '.env\ndeps/\n')
  await writeFile(join(workspace, '.env'), 'SECRET=42\n')
  await mkdir(join(workspace, 'deps'), { recursive: true })
  await writeFile(join(workspace, 'deps', 'lib.txt'), 'dependency\n')
  const stateRoot = join(workspace, '.agent-teams')
  const path = await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a', ['.env', 'deps', 'missing.txt'])
  assert.equal(await readFile(join(path, '.env'), 'utf8'), 'SECRET=42\n')
  assert.equal(await readFile(join(path, 'deps', 'lib.txt'), 'utf8'), 'dependency\n')
  assert.equal(await readFile(join(path, 'file.txt'), 'utf8'), 'base\n')
  await assert.rejects(access(join(path, 'missing.txt')))
  // A reused copy keeps its own state; seeding is a creation-time step only.
  await writeFile(join(path, '.env'), 'CHANGED\n')
  assert.equal(await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a', ['.env']), path)
  assert.equal(await readFile(join(path, '.env'), 'utf8'), 'CHANGED\n')
})

async function toolFixture(t, { isolation = true, gitRepo = true, dirty = false, verificationCmd = OK_CMD, independent = false, tasks } = {}) {  const workspace = await tempDir(t, 'wt-tool-')
  if (gitRepo) {
    await initRepo(workspace)
    if (dirty) await writeFile(join(workspace, 'dirty.txt'), 'uncommitted\n')
  }
  const definitions = new Map()
  const captain = {
    id: 'captain-wt',
    status: 'idle',
    session: { header: { cwd: workspace }, events: [], append: noop },
  }
  // add_member/create resolve a member route from the live captain session; the
  // fixture pins one mock route so roster tests stay offline.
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
  const stateRoot = join(workspace, '.agent-teams')
  if (isolation) {
    await createTeamDir(stateRoot, {
      id: 'wt-demo',
      name: 'WT Demo',
      captainSessionId: captain.id,
      createdAt: Date.now(),
      phase: 'running',
      taskSeq: 1,
      isolation: 'worktree',
      members: [{ id: '', name: 'worker-a', role: 'builder', status: 'idle', joinedAt: Date.now() },
        ...independent ? [{ id: '', name: 'worker-b', role: 'verifier', status: 'idle', joinedAt: Date.now() }] : []],
      tasks: tasks !== undefined ? tasks : [...independent ? [{
        id: 't0', subject: 'Implement', kind: 'implementation', status: 'completed', assignee: 'worker-a',
        dependencies: [], createdAt: Date.now(), updatedAt: Date.now(),
      }] : [], {
        id: 't1',
        subject: 'Verify the thing',
        kind: 'verification',
        acceptance: ['all checks pass'],
        verify: [verificationCmd],
        acceptanceResults: [{ criterion: 'all checks pass', status: 'passed' }],
        commandsRun: [{ command: verificationCmd, status: 'passed', exitCode: 0 }],
        status: 'completed',
        assignee: independent ? 'worker-b' : 'worker-a',
        dependencies: independent ? ['t0'] : [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }],
    })
  }
  const call = (name, args) => definitions.get(name).execute(args, { agent: captain, signal: new AbortController().signal })
  return { workspace, stateRoot, call }
}

test('create rejects isolation without a git repo or with a dirty tree, accepts a clean one', async (t) => {
  const plain = await toolFixture(t, { isolation: false, gitRepo: false })
  await assert.rejects(
    plain.call('agent_teams_create', { name: 'No Git', isolation: 'worktree' }),
    /git repository/u,
  )
  const dirty = await toolFixture(t, { isolation: false, dirty: true })
  await assert.rejects(
    dirty.call('agent_teams_create', { name: 'Dirty Git', isolation: 'worktree' }),
    /clean git tree/u,
  )
  const noIsolation = await toolFixture(t, { isolation: false })
  await assert.rejects(
    noIsolation.call('agent_teams_create', { name: 'Include Without Isolation', worktree_include: ['.env'] }),
    /only available with isolation/u,
  )
  const clean = await toolFixture(t, { isolation: false })
  const result = await clean.call('agent_teams_create', { name: 'Clean Git', isolation: 'worktree' })
  assert.equal(result.isolation, 'worktree')
  assert.equal((await readTeam(clean.stateRoot, result.team_id)).isolation, 'worktree')

  const include = await toolFixture(t, { isolation: false })
  await writeFile(join(include.workspace, '.git', 'info', 'exclude'), '.env\n')
  await writeFile(join(include.workspace, '.env'), 'SECRET=1\n')
  await writeFile(join(include.workspace, '.worktreeinclude'), '# seed\n.env\n\nassets/\n')
  await git(include.workspace, ['add', '.worktreeinclude'])
  await git(include.workspace, ['commit', '-m', 'add worktree include'])
  const included = await include.call('agent_teams_create', { name: 'Include Team', isolation: 'worktree', worktree_include: ['local/'] })
  assert.deepEqual(included.worktree_include, ['.env', 'assets', 'local'])
  assert.deepEqual((await readTeam(include.stateRoot, included.team_id)).isolationInclude, ['.env', 'assets', 'local'])
})

test('land tool marks tasks landed only after main-tree verification passes', async (t) => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'landed work\n')
  const result = await call('agent_teams_land', { member: 'worker-a' })
  assert.equal(result.member, 'worker-a')
  assert.equal(result.verified_tasks, 1)
  assert.equal(result.landed_tasks, 1)
  const saved = (await readTeam(stateRoot, 'wt-demo')).tasks.find((task) => task.id === 't1')
  assert.ok(Number.isSafeInteger(saved.landedAt))
  assert.equal(saved.landedCommit, result.commit)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'landed work\n')
})

test('a member can land newly completed work after an earlier successful land despite tied or backdated updatedAt', async (t) => {
  for (const updatedAtOffset of [0, -1]) {
    await t.test(`updatedAt offset ${updatedAtOffset}`, async (t) => {
      const { workspace, stateRoot, call } = await toolFixture(t)
      const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
      await commitIn(path, 'file.txt', 'first landing\n')
      const first = await call('agent_teams_land', { member: 'worker-a' })
      assert.equal(first.landed_tasks, 1)

      const team = await readTeam(stateRoot, 'wt-demo')
      const landedAt = team.tasks[0].landedAt
      // A task id is the stable cohort boundary. Its timestamps may tie or be
      // backdated relative to the previous landing and must not block a new land.
      const later = landedAt - 1
      team.tasks.push({
        id: 't2', subject: 'Complete later work', kind: 'implementation', status: 'completed', assignee: 'worker-a',
        dependencies: [], createdAt: later, updatedAt: landedAt + updatedAtOffset,
      })
      await writeTeam(stateRoot, team)
      await commitIn(path, 'later.txt', 'second landing\n')

      const beforeSecondLand = await inspectLandState(workspace, 'wt-demo', 'worker-a', (await readTeam(stateRoot, 'wt-demo')).tasks, (await readTeam(stateRoot, 'wt-demo')).landCohorts ?? [])
      assert.equal(beforeSecondLand.state, 'NO_MERGE')
      assert.deepEqual(beforeSecondLand.unstamped, ['t2'])
      const second = await call('agent_teams_land', { member: 'worker-a' })
      assert.equal(second.landed_tasks, 1)
      const previousTask = (await readTeam(stateRoot, 'wt-demo')).tasks.find(task => task.id === 't1')
      assert.equal(previousTask.landedCommit, first.commit)
      assert.equal(previousTask.landedAt, landedAt)
      assert.notEqual(second.commit, first.commit)
      const afterSecondLand = await inspectLandState(workspace, 'wt-demo', 'worker-a', (await readTeam(stateRoot, 'wt-demo')).tasks, (await readTeam(stateRoot, 'wt-demo')).landCohorts ?? [])
      assert.equal(afterSecondLand.state, 'LANDED_CONFIRMED')
      assert.equal((await readTeam(stateRoot, 'wt-demo')).tasks.find((task) => task.id === 't2').landedCommit, second.commit)
    })
  }
})

test('land tool rolls the merge back when main-tree verification fails', async (t) => {
  // 成员自报通过但命令实际失败（rerun_checks 关着时交活放行）——落地重跑抓现行
  const { workspace, stateRoot, call } = await toolFixture(t, { verificationCmd: FAIL_CMD })
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'bad work\n')
  await assert.rejects(
    call('agent_teams_land', { member: 'worker-a' }),
    /land rolled back for worker-a/u,
  )
  // 主树恢复原样，分支保留，任务没有落地标记
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'base\n')
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('wt-demo', 'worker-a')]) !== '', true)
  const saved = (await readTeam(stateRoot, 'wt-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(saved.landedAt, undefined)
})

test('land reruns the independent verifier linked to the member work', async (t) => {
  const { workspace, stateRoot, call } = await toolFixture(t, { independent: true, verificationCmd: FAIL_CMD })
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'unverified\n')
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /verification t1 failed/u)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'base\n')
})

test('land refuses a member with no verification evidence and leaves HEAD unchanged', async (t) => {
  // 成员只有实现任务、没有任何 completed verification——零证据不得落地。
  const tasks = [{
    id: 't1', subject: 'Implement without verification', kind: 'implementation', status: 'completed', assignee: 'worker-a',
    dependencies: [], createdAt: Date.now(), updatedAt: Date.now(),
  }]
  const { workspace, stateRoot, call } = await toolFixture(t, { tasks })
  const before = await git(workspace, ['rev-parse', 'HEAD'])
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'no evidence work\n')
  await assert.rejects(
    call('agent_teams_land', { member: 'worker-a' }),
    /land refused for worker-a[\s\S]*verification[\s\S]*commandsRun/u,
  )
  // 合并未发生：主树 HEAD 与文件均保持原样，分支保留，任务未写 landed。
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), before)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'base\n')
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('wt-demo', 'worker-a')]) !== '', true)
  const saved = (await readTeam(stateRoot, 'wt-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(saved.landedAt, undefined)
  assert.equal(saved.landedCommit, undefined)
})

test('land refuses a member with no completed task and never writes an empty cohort (REV-1)', async (t) => {
  // 复核 REV-1：验证证据来自他人持有的 verification（sourceTaskId 指向成员实现任务），
  // 但成员自己的任务仍未 completed，故无可盖章任务。修复前会写入 taskIds: [] 的 cohort，
  // 该记录被耐久读取器拒绝，团队状态从此永久不可读（LEDGER_UNREADABLE）。
  const tasks = [
    {
      id: 't0', subject: 'Implement in progress', kind: 'implementation', status: 'in_progress', assignee: 'worker-a',
      dependencies: [], createdAt: Date.now(), updatedAt: Date.now(),
    },
    {
      id: 't1', subject: 'Verify the thing', kind: 'verification', status: 'completed', assignee: 'worker-b',
      acceptance: ['all checks pass'], verify: [OK_CMD],
      acceptanceResults: [{ criterion: 'all checks pass', status: 'passed' }],
      commandsRun: [{ command: OK_CMD, status: 'passed', exitCode: 0 }],
      sourceTaskId: 't0', dependencies: [], createdAt: Date.now(), updatedAt: Date.now(),
    },
  ]
  const { workspace, stateRoot, call } = await toolFixture(t, { tasks, independent: true })
  const before = await git(workspace, ['rev-parse', 'HEAD'])
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'work in progress\n')
  // 合并前拒绝：不得把没有任何账目行的代码合进主线。
  await assert.rejects(
    call('agent_teams_land', { member: 'worker-a' }),
    /land refused for worker-a[\s\S]*no completed task/u,
  )
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), before)
  // 关键断言：状态仍可读，且没有写入空 cohort。
  const team = await readTeam(stateRoot, 'wt-demo')
  assert.equal(team.landCohorts, undefined)
  assert.equal(team.tasks.find((task) => task.id === 't0').landedCommit, undefined)
})

test('land refuses a verification task whose commandsRun is empty', async (t) => {
  // 有 verification 任务、但没有记录任何 commandsRun——同样属零证据，必须拒绝。
  const tasks = [{
    id: 't1', subject: 'Verify without commands', kind: 'verification', status: 'completed', assignee: 'worker-a',
    acceptance: ['all checks pass'], verify: [OK_CMD],
    acceptanceResults: [{ criterion: 'all checks pass', status: 'passed' }],
    commandsRun: [], dependencies: [], createdAt: Date.now(), updatedAt: Date.now(),
  }]
  const { workspace, stateRoot, call } = await toolFixture(t, { tasks })
  const before = await git(workspace, ['rev-parse', 'HEAD'])
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'empty commands\n')
  await assert.rejects(
    call('agent_teams_land', { member: 'worker-a' }),
    /land refused for worker-a/u,
  )
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), before)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'base\n')
  const saved = (await readTeam(stateRoot, 'wt-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(saved.landedAt, undefined)
  assert.equal(saved.landedCommit, undefined)
})

test('land does not stamp landed on failed or cancelled tasks', async (t) => {
  // 成功落地只应标记 completed 的任务；failed / cancelled 的旧尝试不得被打 landed
  // 标记，也不得计入 landed_tasks。
  const tasks = [
    {
      id: 't1', subject: 'Verify the landable work', kind: 'verification', status: 'completed', assignee: 'worker-a',
      acceptance: ['all checks pass'], verify: [OK_CMD],
      acceptanceResults: [{ criterion: 'all checks pass', status: 'passed' }],
      commandsRun: [{ command: OK_CMD, status: 'passed', exitCode: 0 }],
      dependencies: [], createdAt: Date.now(), updatedAt: Date.now(),
    },
    {
      id: 't2', subject: 'A failed attempt', kind: 'repair', status: 'failed', assignee: 'worker-a',
      dependencies: [], createdAt: Date.now(), updatedAt: Date.now(),
    },
    {
      id: 't3', subject: 'A cancelled attempt', kind: 'implementation', status: 'cancelled', assignee: 'worker-a',
      dependencies: [], createdAt: Date.now(), updatedAt: Date.now(),
    },
  ]
  const { workspace, stateRoot, call } = await toolFixture(t, { tasks })
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'landed work\n')
  const result = await call('agent_teams_land', { member: 'worker-a' })
  assert.equal(result.landed_tasks, 1)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'landed work\n')
  const saved = await readTeam(stateRoot, 'wt-demo')
  const done = saved.tasks.find((task) => task.id === 't1')
  assert.ok(Number.isSafeInteger(done.landedAt))
  assert.equal(done.landedCommit, result.commit)
  for (const id of ['t2', 't3']) {
    const task = saved.tasks.find((item) => item.id === id)
    assert.equal(task.landedAt, undefined)
    assert.equal(task.landedCommit, undefined)
  }
})

test('failed rollback reports unconfirmed state and preserves the merge for inspection', async (t) => {
  const lockCmd = `"${process.execPath}" -e "require('node:fs').writeFileSync('.git/index.lock','lock');process.exit(3)"`
  const { workspace, stateRoot, call } = await toolFixture(t, { verificationCmd: lockCmd })
  const before = await git(workspace, ['rev-parse', 'HEAD'])
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'merge remains\n')
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /Rollback failed or is unconfirmed/u)
  assert.notEqual(await git(workspace, ['rev-parse', 'HEAD']), before)
})

test('durable guard validates landed fields', () => {
  assert.equal(hasValidQualityTaskFields({ landedAt: 1, landedCommit: 'abc' }), true)
  assert.equal(hasValidQualityTaskFields({ landedAt: -1 }), false)
  assert.equal(hasValidQualityTaskFields({ landedAt: 1.5 }), false)
  assert.equal(hasValidQualityTaskFields({ landedCommit: '' }), false)
  assert.equal(hasValidQualityTaskFields({}), true)
})

test('memberUsesWorktree defaults to a copy and honours the member opt-out', () => {
  assert.equal(memberUsesWorktree({ isolation: 'worktree' }, {}), true)
  assert.equal(memberUsesWorktree({ isolation: 'worktree' }, { worktree: true }), true)
  assert.equal(memberUsesWorktree({ isolation: 'worktree' }, { worktree: false }), false)
  // 没有 isolation 的团队一律留主工作区，成员标志不改变结果
  assert.equal(memberUsesWorktree({}, { worktree: false }), false)
  assert.equal(memberUsesWorktree({}, {}), false)
  assert.equal(memberUsesWorktree({}, { worktree: true }), false)
})

test('create rejects plan members with worktree:false when isolation is off', async (t) => {
  const plain = await toolFixture(t, { isolation: false })
  await assert.rejects(
    plain.call('agent_teams_create', {
      name: 'Shared Reader Without Isolation',
      plan: { members: [{ name: 'reader', role: 'reader', worktree: false }], tasks: [] },
    }),
    /sets worktree, but this team is not being created with isolation/u,
  )
})

test('create rejects plan members with worktree:true when isolation is off', async (t) => {
  const plain = await toolFixture(t, { isolation: false })
  await assert.rejects(
    plain.call('agent_teams_create', {
      name: 'Explicit Copy Without Isolation',
      plan: { members: [{ name: 'writer', role: 'writer', worktree: true }], tasks: [] },
    }),
    /sets worktree, but this team is not being created with isolation/u,
  )
})

test('create persists worktree:false on an isolation team and status labels main vs copy', async (t) => {
  const { stateRoot, call } = await toolFixture(t, { isolation: false })
  const result = await call('agent_teams_create', {
    name: 'Shared Reader',
    isolation: 'worktree',
    plan: {
      members: [
        { name: 'reader', role: 'reader', worktree: false },
        { name: 'writer', role: 'writer' },
      ],
      tasks: [],
    },
  })
  const saved = await readTeam(stateRoot, result.team_id)
  assert.equal(saved.isolation, 'worktree')
  assert.equal(saved.members.find((member) => member.name === 'reader').worktree, false)
  assert.equal(saved.members.find((member) => member.name === 'writer').worktree, undefined)
  const status = await call('agent_teams_status', {})
  assert.equal(status.members.find((member) => member.name === 'reader').worktree, 'main')
  assert.equal(status.members.find((member) => member.name === 'writer').worktree, 'copy')
  // 渲染文本也要能直接看出谁在主树：captain 读的是文本，不是 JSON
  const rendered = renderStatus(status)
  assert.match(rendered, /reader \[reader\] idle\/unspawned.*worktree:main/u)
  assert.match(rendered, /writer \[writer\] idle\/unspawned.*worktree:copy/u)
})

test('add_member refuses worktree:false without isolation', async (t) => {
  const { call } = await toolFixture(t, { isolation: false })
  await call('agent_teams_create', { name: 'Plain Team' })
  await assert.rejects(
    call('agent_teams_add_member', { name: 'reader', worktree: false }),
    /worktree:false is only available on a worktree-isolation team/u,
  )
})

test('add_member keeps a reader in the shared main workspace and land refuses it', async (t) => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const added = await call('agent_teams_add_member', { name: 'reader', role: 'reader', worktree: false })
  assert.equal(added.worktree, false)
  const saved = await readTeam(stateRoot, 'wt-demo')
  assert.equal(saved.members.find((member) => member.name === 'reader').worktree, false)
  const status = await call('agent_teams_status', {})
  assert.equal(status.members.find((member) => member.name === 'reader').worktree, 'main')

  // 共享成员没有分支可落，land 必须明确拒绝且不动主树
  await assert.rejects(
    call('agent_teams_land', { member: 'reader' }),
    /runs in the shared main workspace; land is not applicable/u,
  )
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'base\n')
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('wt-demo', 'reader')]), '')
  await assert.rejects(access(worktreePath(stateRoot, 'wt-demo', 'reader')))
})

test('state validation accepts a boolean worktree flag and rejects other types', async (t) => {
  const workspace = await tempDir(t, 'wt-state-')
  const stateRoot = join(workspace, '.agent-teams')
  const base = {
    id: 'wt-state',
    name: 'WT State',
    captainSessionId: 'captain-wt',
    createdAt: 1,
    taskSeq: 0,
    tasks: [],
  }
  await createTeamDir(stateRoot, {
    ...base,
    members: [{ id: '', name: 'reader', worktree: false, joinedAt: 1, status: 'idle' }],
  })
  const roundTrip = await readTeam(stateRoot, 'wt-state')
  assert.equal(roundTrip.members[0].worktree, false)

  // 手写一个坏值：durable 校验必须拒绝，而不是把它静默当成 true
  await writeFile(
    join(stateRoot, 'wt-state', 'team.json'),
    JSON.stringify({
      ...roundTrip,
      members: [{ ...roundTrip.members[0], worktree: 'no' }],
    }),
  )
  await assert.rejects(readTeam(stateRoot, 'wt-state'), /invalid AgentTeams state/u)
})

test('inspectLandState classifies NO_MERGE before landing and LANDED_CONFIRMED after', async (t) => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'landed work\n')
  const before = await inspectLandState(workspace, 'wt-demo', 'worker-a', (await readTeam(stateRoot, 'wt-demo')).tasks, (await readTeam(stateRoot, 'wt-demo')).landCohorts ?? [])
  assert.equal(before.state, 'NO_MERGE')
  const result = await call('agent_teams_land', { member: 'worker-a' })
  const after = await inspectLandState(workspace, 'wt-demo', 'worker-a', (await readTeam(stateRoot, 'wt-demo')).tasks, (await readTeam(stateRoot, 'wt-demo')).landCohorts ?? [])
  assert.equal(after.state, 'LANDED_CONFIRMED')
  assert.equal(after.landMerge, result.commit)
  assert.deepEqual(after.unstamped, [])
})

test('land refuses to re-land an already landed member and keeps HEAD, stamps and branch', async (t) => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'landed work\n')
  const first = await call('agent_teams_land', { member: 'worker-a' })
  assert.equal(first.landed_tasks, 1)
  const headAfter = await git(workspace, ['rev-parse', 'HEAD'])
  const stampBefore = (await readTeam(stateRoot, 'wt-demo')).tasks.find((task) => task.id === 't1')
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /already landed/u)
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), headAfter)
  const stampAfter = (await readTeam(stateRoot, 'wt-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(stampAfter.landedCommit, stampBefore.landedCommit)
  assert.equal(stampAfter.landedAt, stampBefore.landedAt)
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('wt-demo', 'worker-a')]) !== '', true)
})

test('land refuses a merge that reached HEAD without a ledger stamp (MERGED_UNSTAMPED)', async (t) => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'merged but unstamped\n')
  // Simulate a crash between the Git merge and the ledger write: merge the branch
  // directly, leaving no landedCommit stamped anywhere.
  const merged = await landMemberBranch(workspace, stateRoot, 'wt-demo', 'worker-a')
  assert.equal(merged.ok, true)
  const headAfterMerge = await git(workspace, ['rev-parse', 'HEAD'])
  const inspection = await inspectLandState(workspace, 'wt-demo', 'worker-a', (await readTeam(stateRoot, 'wt-demo')).tasks, (await readTeam(stateRoot, 'wt-demo')).landCohorts ?? [])
  assert.equal(inspection.state, 'MERGED_UNSTAMPED')
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /reconciliation required/u)
  // No reset, no second merge, no automatic stamp.
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), headAfterMerge)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'merged but unstamped\n')
  const saved = (await readTeam(stateRoot, 'wt-demo')).tasks.find((task) => task.id === 't1')
  assert.equal(saved.landedAt, undefined)
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('wt-demo', 'worker-a')]) !== '', true)
})

test('land refuses a partially stamped ledger (MERGED_PARTIAL) and writes no second stamp', async (t) => {
  const tasks = [
    {
      id: 't1', subject: 'Verify', kind: 'verification', status: 'completed', assignee: 'worker-a',
      acceptance: ['ok'], verify: [OK_CMD], acceptanceResults: [{ criterion: 'ok', status: 'passed' }],
      commandsRun: [{ command: OK_CMD, status: 'passed', exitCode: 0 }],
      dependencies: [], createdAt: Date.now(), updatedAt: Date.now(),
    },
    {
      id: 't2', subject: 'Implement', kind: 'implementation', status: 'completed', assignee: 'worker-a',
      dependencies: [], createdAt: Date.now(), updatedAt: Date.now(),
    },
  ]
  const { workspace, stateRoot, call } = await toolFixture(t, { tasks })
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'partial\n')
  const merged = await landMemberBranch(workspace, stateRoot, 'wt-demo', 'worker-a')
  assert.equal(merged.ok, true)
  // Only one of the two completed tasks got stamped before the write was cut off.
  const team = await readTeam(stateRoot, 'wt-demo')
  const t1 = team.tasks.find((task) => task.id === 't1')
  t1.landedAt = Date.now()
  t1.landedCommit = merged.commit
  await writeTeam(stateRoot, team)
  const inspection = await inspectLandState(workspace, 'wt-demo', 'worker-a', (await readTeam(stateRoot, 'wt-demo')).tasks, (await readTeam(stateRoot, 'wt-demo')).landCohorts ?? [])
  assert.equal(inspection.state, 'MERGED_PARTIAL')
  const headAfterMerge = await git(workspace, ['rev-parse', 'HEAD'])
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /reconciliation required/u)
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), headAfterMerge)
  const t2 = (await readTeam(stateRoot, 'wt-demo')).tasks.find((task) => task.id === 't2')
  assert.equal(t2.landedAt, undefined)
  assert.equal(t2.landedCommit, undefined)
})

test('a real partial write inside a recorded cohort stays MERGED_PARTIAL (cohort is the boundary, not id order)', async (t) => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const path = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(path, 'file.txt', 'first\n')
  const first = await call('agent_teams_land', { member: 'worker-a' })
  assert.equal(first.landed_tasks, 1)

  // Simulate a crash mid-landing of a *second* cohort: t2 is added to the same
  // recorded cohort but never stamped. The classifier must read the cohort
  // membership (t2 belongs) and refuse, not compare task-id order.
  const team = await readTeam(stateRoot, 'wt-demo')
  team.tasks.push({
    id: 't2', subject: 'Second batch', kind: 'implementation', status: 'completed', assignee: 'worker-a',
    dependencies: [], createdAt: team.tasks[0].landedAt, updatedAt: team.tasks[0].landedAt,
  })
  team.landCohorts = team.landCohorts.map((cohort) => cohort.commit === first.commit
    ? { ...cohort, taskIds: [...cohort.taskIds, 't2'] }
    : cohort)
  await writeTeam(stateRoot, team)

  const inspection = await inspectLandState(
    workspace, 'wt-demo', 'worker-a',
    (await readTeam(stateRoot, 'wt-demo')).tasks,
    (await readTeam(stateRoot, 'wt-demo')).landCohorts ?? [],
  )
  assert.equal(inspection.state, 'MERGED_PARTIAL')
  assert.deepEqual(inspection.unstamped, ['t2'])
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /reconciliation required/u)
})

test('land refuses a ledger stamp HEAD does not contain (HEAD_DIVERGED) without resetting', async (t) => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const headBefore = await git(workspace, ['rev-parse', 'HEAD'])
  // Create a real commit on a side line, then move main back so that commit is a
  // valid object HEAD no longer contains.
  await commitIn(workspace, 'side.txt', 'side\n')
  const sideCommit = await git(workspace, ['rev-parse', 'HEAD'])
  await git(workspace, ['reset', '--hard', headBefore])
  const team = await readTeam(stateRoot, 'wt-demo')
  const t1 = team.tasks.find((task) => task.id === 't1')
  t1.landedAt = Date.now()
  t1.landedCommit = sideCommit
  await writeTeam(stateRoot, team)
  const inspection = await inspectLandState(workspace, 'wt-demo', 'worker-a', (await readTeam(stateRoot, 'wt-demo')).tasks, (await readTeam(stateRoot, 'wt-demo')).landCohorts ?? [])
  assert.equal(inspection.state, 'HEAD_DIVERGED')
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /reconciliation required/u)
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), headBefore)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'base\n')
})

test('land_status reports LEDGER_UNREADABLE and land fails closed on corrupt state', async (t) => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const headBefore = await git(workspace, ['rev-parse', 'HEAD'])
  const saved = await readTeam(stateRoot, 'wt-demo')
  // Corrupt the ledger with a value the state validator rejects.
  await writeFile(join(stateRoot, 'wt-demo', 'team.json'), JSON.stringify({
    ...saved,
    members: saved.members.map((member) => ({ ...member, worktree: 'no' })),
  }))
  const status = await call('agent_teams_land_status', { member: 'worker-a' })
  assert.equal(status.state, 'LEDGER_UNREADABLE')
  assert.match(status.report, /LEDGER_UNREADABLE/u)
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /invalid AgentTeams state/u)
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), headBefore)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'base\n')
})


test('actual post-merge ledger I/O failure preserves merge and refuses a second land', async t => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const copy = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(copy, 'file.txt', 'merged before ledger failure\n')
  const before = await git(workspace, ['rev-parse', 'HEAD'])
  const target = join(stateRoot, 'wt-demo', 'team.json')
  const ledgerBefore = await readFile(target, 'utf8')
  const originalWrite = fsPromises.writeFile
  let faults = 0
  fsPromises.writeFile = async (file, ...args) => {
    if (typeof file === 'string' && file.startsWith(target + '.') && file.endsWith('.tmp')) {
      faults++
      throw Object.assign(new Error('injected ledger disk I/O failure'), { code: 'EIO' })
    }
    return originalWrite(file, ...args)
  }
  syncBuiltinESMExports()
  try {
    await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /merged Git.*team state could not be confirmed.*injected ledger disk I\/O failure/s)
  } finally {
    fsPromises.writeFile = originalWrite
    syncBuiltinESMExports()
  }
  assert.equal(faults, 1)
  const merged = await git(workspace, ['rev-parse', 'HEAD'])
  assert.notEqual(merged, before)
  assert.equal(await git(workspace, ['rev-list', '--count', '--merges', `${before}..HEAD`]), '1')
  assert.equal(await readFile(target, 'utf8'), ledgerBefore)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'merged before ledger failure\n')
  const status = await call('agent_teams_land_status', { member: 'worker-a' })
  assert.equal(status.state, 'MERGED_UNSTAMPED')
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /reconciliation required/)
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), merged)
  assert.equal(await readFile(target, 'utf8'), ledgerBefore)
  assert.ok(await git(workspace, ['branch', '--list', worktreeBranch('wt-demo', 'worker-a')]))
})

test('land refuses a missing member copy instead of treating inspection failure as clean', async t => {
  const { workspace, stateRoot } = await toolFixture(t)
  const copy = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(copy, 'file.txt', 'committed\n')
  await writeFile(join(copy, 'uncommitted.txt'), 'must remain visible as unknown work\n')
  const before = await git(workspace, ['rev-parse', 'HEAD'])
  await fsPromises.rename(copy, copy + '.offline')
  try {
    const result = await landMemberBranch(workspace, stateRoot, 'wt-demo', 'worker-a')
    assert.equal(result.ok, false)
    assert.match(result.reason, /inspect.*member copy|member copy.*inspect/)
    assert.equal(await git(workspace, ['rev-parse', 'HEAD']), before)
    assert.equal(await readFile(join(copy + '.offline', 'uncommitted.txt'), 'utf8'), 'must remain visible as unknown work\n')
  } finally { await fsPromises.rename(copy + '.offline', copy) }
})

test('land refuses an expected nonzero verification result before merging', async t => {
  const { workspace, stateRoot, call } = await toolFixture(t, { verificationCmd: FAIL_CMD })
  const copy = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(copy, 'file.txt', 'not verified\n')
  const team = await readTeam(stateRoot, 'wt-demo')
  team.tasks[0].commandsRun = [{ command: FAIL_CMD, status: 'failed', exitCode: 3 }]
  await writeTeam(stateRoot, team)
  const before = await git(workspace, ['rev-parse', 'HEAD'])
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /invalid verification evidence/)
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), before)
  assert.equal((await readTeam(stateRoot, 'wt-demo')).tasks[0].landedCommit, undefined)
})

test('a later completed task without new branch commits cannot invent another land cohort', async t => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const copy = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(copy, 'file.txt', 'first cohort\n')
  await call('agent_teams_land', { member: 'worker-a' })
  const team = await readTeam(stateRoot, 'wt-demo')
  const next = { ...team.tasks[0], id: 't2', subject: 'later verification', createdAt: Date.now(), updatedAt: Date.now() }
  delete next.landedAt; delete next.landedCommit
  team.tasks.push(next); team.taskSeq = 2
  await writeTeam(stateRoot, team)
  const ledger = await readFile(join(stateRoot, 'wt-demo', 'team.json'), 'utf8')
  const head = await git(workspace, ['rev-parse', 'HEAD'])
  await assert.rejects(call('agent_teams_land', { member: 'worker-a' }), /no new commits/)
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), head)
  assert.equal(await readFile(join(stateRoot, 'wt-demo', 'team.json'), 'utf8'), ledger)
})

for (const mode of ['missing git marker', 'wrong branch', 'different repository']) {
  test(`land refuses copy ownership mismatch: ${mode}`, async t => {
    const { workspace, stateRoot } = await toolFixture(t)
    const copy = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
    await commitIn(copy, 'file.txt', 'member work\n')
    const before = await git(workspace, ['rev-parse', 'HEAD'])
    if (mode === 'missing git marker') await fsPromises.rename(join(copy, '.git'), join(copy, '.git.saved'))
    else if (mode === 'wrong branch') await git(copy, ['checkout', '-b', 'unrelated'])
    else {
      await fsPromises.rename(copy, copy + '.saved')
      await mkdir(copy)
      await initRepo(copy)
      await git(copy, ['checkout', '-b', worktreeBranch('wt-demo', 'worker-a')])
    }
    const result = await landMemberBranch(workspace, stateRoot, 'wt-demo', 'worker-a')
    assert.equal(result.ok, false)
    assert.match(result.reason, /cannot inspect member copy/)
    assert.equal(await git(workspace, ['rev-parse', 'HEAD']), before)
  })
}

test('a genuine second land stamps only new tasks and preserves the earlier cohort history', async t => {
  const { workspace, stateRoot, call } = await toolFixture(t)
  const copy = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(copy, 'file.txt', 'first round\n')
  const first = await call('agent_teams_land', { member: 'worker-a' })
  const team = await readTeam(stateRoot, 'wt-demo')
  const original = structuredClone(team.tasks[0])
  const next = { ...original, id: 't2', subject: 'second round verification', createdAt: Date.now(), updatedAt: Date.now() }
  delete next.landedAt; delete next.landedCommit
  team.tasks.push(next); team.taskSeq = 2
  await writeTeam(stateRoot, team)
  await commitIn(copy, 'file.txt', 'second round\n')
  const second = await call('agent_teams_land', { member: 'worker-a' })
  assert.notEqual(second.commit, first.commit)
  assert.equal(second.landed_tasks, 1)
  const final = await readTeam(stateRoot, 'wt-demo')
  assert.deepEqual(final.tasks[0], original)
  assert.equal(final.tasks[1].landedCommit, second.commit)
  assert.deepEqual(final.landCohorts, [{ commit: first.commit, taskIds: ['t1'] }, { commit: second.commit, taskIds: ['t2'] }])
  assert.equal((await call('agent_teams_land_status', { member: 'worker-a' })).state, 'LANDED_CONFIRMED')
})

test('an unreadable Git history is not reported as NO_MERGE', async t => {
  const { workspace, stateRoot } = await toolFixture(t)
  const parent = await git(workspace, ['rev-parse', 'HEAD'])
  await commitIn(workspace, 'later-main.txt', 'main history\n')
  const object = join(workspace, '.git', 'objects', parent.slice(0, 2), parent.slice(2))
  await fsPromises.rename(object, object + '.saved')
  try {
    await assert.rejects(inspectLandState(workspace, 'wt-demo', 'worker-a', (await readTeam(stateRoot, 'wt-demo')).tasks, []), /git log failed/)
  } finally { await fsPromises.rename(object + '.saved', object) }
})

test('a hook edit that prevents merge abort is preserved and reported as unconfirmed rollback', async t => {
  const { workspace, stateRoot } = await toolFixture(t)
  const copy = await ensureWorktree(workspace, stateRoot, 'wt-demo', 'worker-a')
  await commitIn(copy, 'file.txt', 'member change\n')
  const before = await git(workspace, ['rev-parse', 'HEAD'])
  const hook = join(workspace, '.git', 'hooks', 'pre-merge-commit')
  await writeFile(hook, '#!/bin/sh\nprintf "hook edit\\n" > file.txt\nexit 1\n')
  await chmod(hook, 0o755)
  const result = await landMemberBranch(workspace, stateRoot, 'wt-demo', 'worker-a')
  assert.equal(result.ok, false)
  assert.match(result.reason, /rollback is unconfirmed/)
  assert.doesNotMatch(result.reason, /was rolled back|was aborted|workspace is untouched/)
  assert.equal(await git(workspace, ['rev-parse', 'HEAD']), before)
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'hook edit\n')
  assert.ok(await git(workspace, ['branch', '--list', worktreeBranch('wt-demo', 'worker-a')]))
})
