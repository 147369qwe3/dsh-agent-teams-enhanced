// 归档只能清理 Git 确认安全的副本和空目录；缺少元数据的非空副本必须保留。
// 删除失败不阻断已经完成的归档，也不能假报删除成功。
import test from 'node:test'
import assert from 'node:assert/strict'
import fsPromises, { mkdtemp, rm, writeFile, access, mkdir, readFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir } from '../lib/state.js'
import { worktreePath, worktreeBranch, ensureWorktree, cleanupTeamWorktrees, removeWorktreeTeamDir, classifyWorktreeRootFailure, win32LongPath, removeDirectoryTree } from '../lib/worktree.js'

const execFileAsync = promisify(execFile)
const git = async (cwd, args) => (await execFileAsync('git', args, { cwd })).stdout.trim()
const noop = () => {}

/** Windows 上超过 MAX_PATH 的路径，Node 的 fs 也必须走这个前缀才能建/删。 */
const longPath = (path) => process.platform === 'win32' ? `\\\\?\\${resolve(path)}` : path

async function tempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(longPath(dir), { recursive: true, force: true }))
  return dir
}

async function initRepo(dir) {
  await git(dir, ['init', '-b', 'main'])
  await git(dir, ['config', 'user.email', 'test@example.com'])
  await git(dir, ['config', 'user.name', 'Test'])
  await git(dir, ['config', 'core.autocrlf', 'false'])
  await writeFile(join(dir, '.gitignore'), '.agent-teams/\n')
  await writeFile(join(dir, 'file.txt'), 'base\n')
  await git(dir, ['add', '.'])
  await git(dir, ['commit', '-m', 'base'])
}

/** 真实工具上下文 + 一个 captain 自己的团队；isolation 决定是否走 worktree 分支。 */
async function fixture(t, { isolation = true } = {}) {
  const workspace = await tempDir(t, 'wt-clean-')
  await initRepo(workspace)
  const definitions = new Map()
  const captain = {
    id: 'captain-clean',
    status: 'idle',
    session: { header: { cwd: workspace }, events: [], append: noop },
  }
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
  const team = {
    id: 'clean-demo',
    name: 'Clean Demo',
    captainSessionId: captain.id,
    createdAt: Date.now(),
    phase: 'running',
    taskSeq: 1,
    ...isolation ? { isolation: 'worktree' } : {},
    members: [{ id: '', name: 'worker-a', role: 'builder', status: 'idle', joinedAt: Date.now() }],
    tasks: [],
  }
  await createTeamDir(stateRoot, team)
  const call = (name, args) => definitions.get(name).execute(args, { agent: captain, signal: new AbortController().signal })
  return { workspace, stateRoot, call, team }
}

test('archive preserves nonempty plain copies, including paths past MAX_PATH', async (t) => {
  const { stateRoot, call, team } = await fixture(t)
  const copy = worktreePath(stateRoot, team.id, 'worker-a')
  // 真实形态：no .git, 深 node_modules。深度故意超过 260 字符。
  let deep = copy
  for (let depth = 0; depth < 6; depth += 1) deep = join(deep, `node_modules-${'x'.repeat(40)}`)
  await mkdir(longPath(deep), { recursive: true })
  await writeFile(longPath(join(deep, 'types.d.ts')), 'export {}\n')
  assert.ok(resolve(deep).length > 260, 'fixture must exceed the Windows path limit')

  const result = await call('agent_teams_delete', {})
  assert.equal(result.deleted, true)
  assert.equal(result.worktree_cleanup, 'failed')
  assert.match(result.worktree_cleanup_reason, /unproven/u)
  // 清的是团队级目录（成员副本都在它下面），不是单个成员副本。
  assert.equal(result.worktree_cleanup_path, join(stateRoot, 'worktrees', team.id))
  // 缺少 Git 元数据时不能证明深路径文件可以丢弃，归档后仍须原样保留。
  assert.equal(await readFile(longPath(join(deep, 'types.d.ts')), 'utf8'), 'export {}\n')
})

test('a team without worktree isolation keeps its directory untouched', async (t) => {
  const { stateRoot, call, team } = await fixture(t, { isolation: false })
  const stray = worktreePath(stateRoot, team.id, 'worker-a')
  await mkdir(stray, { recursive: true })
  await writeFile(join(stray, 'keep.txt'), 'not mine to delete\n')

  const result = await call('agent_teams_delete', {})
  assert.equal(result.deleted, true)
  assert.equal(result.worktree_cleanup, undefined)
  await access(stray)
})

test('a team that never made a copy reports skipped instead of failing', async (t) => {
  const { call } = await fixture(t)
  const result = await call('agent_teams_delete', {})
  assert.equal(result.deleted, true)
  assert.equal(result.worktree_cleanup, 'skipped')
  assert.match(result.worktree_cleanup_reason, /no worktree directory/u)
})

test('a copy that still carries .git is left to git and never force-deleted', async (t) => {
  const { stateRoot, call, team } = await fixture(t)
  const live = worktreePath(stateRoot, team.id, 'worker-a')
  await mkdir(live, { recursive: true })
  // 一个有 .git 但没登记在仓库里的副本：git 拒绝移除，我们也不能递归删。
  await writeFile(join(live, '.git'), 'gitdir: /nowhere\n')

  const result = await call('agent_teams_delete', {})
  assert.equal(result.deleted, true)
  assert.equal(result.worktree_cleanup, 'failed')
  assert.match(result.worktree_cleanup_reason, /worktree copies kept/u)
  await access(live)
})

// 归档期最容易丢数据的路径：cleanupTeamWorktrees 刚因为副本脏把它放进 kept，
// removeWorktreeTeamDir 紧接着用 `git worktree remove --force` 连未提交内容一起删。
test('a dirty live worktree survives the archive cleanup with its uncommitted work', async (t) => {
  const { workspace, stateRoot, call, team } = await fixture(t)
  const live = await ensureWorktree(workspace, stateRoot, team.id, 'worker-a')
  await writeFile(join(live, 'wip.txt'), 'never committed\n')
  await writeFile(join(live, 'file.txt'), 'edited but not committed\n')

  const result = await call('agent_teams_delete', {})
  assert.equal(result.deleted, true)
  assert.equal(result.worktree_cleanup, 'failed')
  assert.match(result.worktree_cleanup_reason, /worktree copies kept/u)
  assert.match(result.worktree_cleanup_reason, /uncommitted work/u)
  // 文件内容必须原样还在 —— 这就是这条用例要守住的东西。
  assert.equal(await readFile(join(live, 'wip.txt'), 'utf8'), 'never committed\n')
  assert.equal(await readFile(join(live, 'file.txt'), 'utf8'), 'edited but not committed\n')
})

test('a clean live worktree on an unmerged branch is kept, not force-removed', async (t) => {
  const { workspace, stateRoot, call, team } = await fixture(t)
  const live = await ensureWorktree(workspace, stateRoot, team.id, 'worker-a')
  await writeFile(join(live, 'committed.txt'), 'unlanded\n')
  await git(live, ['add', '.'])
  await git(live, ['commit', '-m', 'unlanded work'])

  const result = await call('agent_teams_delete', {})
  assert.equal(result.deleted, true)
  assert.equal(result.worktree_cleanup, 'failed')
  assert.match(result.worktree_cleanup_reason, /not merged/u)
  assert.equal(await readFile(join(live, 'committed.txt'), 'utf8'), 'unlanded\n')
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch(team.id, 'worker-a')]) !== '', true)
})

test('a merged clean live worktree is removed without force, then the root goes', async (t) => {
  const { workspace, stateRoot, call, team } = await fixture(t)
  const live = await ensureWorktree(workspace, stateRoot, team.id, 'worker-a')
  await writeFile(join(live, 'landed.txt'), 'landed\n')
  await git(live, ['add', '.'])
  await git(live, ['commit', '-m', 'landed work'])
  await git(workspace, ['merge', '--no-ff', worktreeBranch(team.id, 'worker-a'), '-m', 'land worker-a'])

  const result = await call('agent_teams_delete', {})
  assert.equal(result.deleted, true)
  assert.equal(result.worktree_cleanup, 'deleted')
  await assert.rejects(access(live), /ENOENT/)
  await assert.rejects(access(join(stateRoot, 'worktrees', team.id)), /ENOENT/)
})

test('a preserved copy never rides along with a plain leftover being deleted', async (t) => {
  const { workspace, stateRoot, call, team } = await fixture(t)
  const dirty = await ensureWorktree(workspace, stateRoot, team.id, 'worker-a')
  await writeFile(join(dirty, 'wip.txt'), 'never committed\n')
  // 同目录下还有一个无 .git 的纯副本：整体删除时不能把它旁边的活副本一起带走。
  const plain = worktreePath(stateRoot, team.id, 'worker-b')
  await mkdir(plain, { recursive: true })
  await writeFile(join(plain, 'stray.txt'), 'plain leftover\n')

  const result = await call('agent_teams_delete', {})
  assert.equal(result.worktree_cleanup, 'failed')
  await access(dirty)
  assert.equal(await readFile(join(dirty, 'wip.txt'), 'utf8'), 'never committed\n')
})

test('removeWorktreeTeamDir reports a failed status without throwing when a copy is preserved', async (t) => {
  const { workspace, stateRoot, team } = await fixture(t)
  const dirty = await ensureWorktree(workspace, stateRoot, team.id, 'worker-a')
  await writeFile(join(dirty, 'wip.txt'), 'never committed\n')
  const removal = await removeWorktreeTeamDir(workspace, stateRoot, team.id)
  assert.equal(removal.status, 'failed')
  assert.match(removal.reason, /uncommitted work/u)
  await access(dirty)
})

// 只有「目录不存在」才是可以报 skipped 的失败形态。权限不足、被占用等等都意味着
// 副本还在盘上，报成 "no worktree directory" 会让队长以为空间已经回收。
test('an unreadable copy root is reported as failed, not as a missing directory', () => {
  const root = join(tmpdir(), 'wt-root')
  const missing = Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
  const notDir = Object.assign(new Error('ENOTDIR: not a directory'), { code: 'ENOTDIR' })
  const denied = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
  const busy = Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' })
  for (const absent of [missing, notDir]) {
    assert.equal(classifyWorktreeRootFailure(root, absent).status, 'skipped')
    assert.match(classifyWorktreeRootFailure(root, absent).reason, /no worktree directory/u)
  }
  for (const blocked of [denied, busy]) {
    const failed = classifyWorktreeRootFailure(root, blocked)
    assert.equal(failed.status, 'failed')
    assert.match(failed.reason, /cannot read/u)
    assert.equal(/no worktree directory/u.test(failed.reason), false)
  }
  // 只有 errno 说话；一个没有 code 的错误不能被当成「目录不存在」静默放过。
  assert.equal(classifyWorktreeRootFailure(root, new Error('boom')).status, 'failed')
})

// win32LongPath 的三种形态都要对：已带前缀的原样返回、UNC 换成 `\\?\UNC\`、普通
// 绝对路径补 `\\?\`。写成字符串拼接的话 UNC 前缀会双写 `\\?\` 而整个失效。
test('win32LongPath prefixes plain, UNC and already-prefixed paths correctly', () => {
  // Win32 literals on purpose: the function must not lean on the host's path
  // rules, so this assertion has to pass on a Linux runner too.
  assert.equal(win32LongPath('C:\\work\\a'), '\\\\?\\C:\\work\\a')
  assert.equal(win32LongPath('\\\\?\\C:\\work\\a'), '\\\\?\\C:\\work\\a')
  assert.equal(win32LongPath('\\\\server\\share\\x'), '\\\\?\\UNC\\server\\share\\x')
  assert.equal(win32LongPath('C:/work/a'), '\\\\?\\C:\\work\\a')
})

// 首次 rm 失败后要能用长路径形态把深尾巴清掉（这正是 0.5-1.6 GB 残留的现场）。
test('removeDirectoryTree finishes a tree whose depth defeats the first removal', async (t) => {
  const base = await tempDir(t, 'wt-deep-')
  let deep = base
  for (let depth = 0; depth < 6; depth += 1) deep = join(deep, `node_modules-${'x'.repeat(40)}`)
  await mkdir(longPath(deep), { recursive: true })
  await writeFile(longPath(join(deep, 'types.d.ts')), 'export {}\n')
  assert.ok(resolve(deep).length > 260, 'fixture must exceed the Windows path limit')
  await removeDirectoryTree(base)
  await assert.rejects(access(base), /ENOENT/)
})

test('archive preserves uncommitted files after the member copy loses its Git marker', async t => {
  const { workspace, stateRoot, call, team } = await fixture(t)
  const copy = await ensureWorktree(workspace, stateRoot, team.id, 'worker-a')
  await git(workspace, ['merge', worktreeBranch(team.id, 'worker-a')])
  await writeFile(join(copy, 'notes.txt'), 'never committed\n')
  await fsPromises.rename(join(copy, '.git'), join(copy, '.git.saved'))
  const result = await call('agent_teams_delete', {})
  assert.equal(await readFile(join(copy, 'notes.txt'), 'utf8'), 'never committed\n')
  assert.equal(result.deleted, true)
  assert.equal(result.worktree_cleanup, 'failed')
})

test('Git marker access errors cannot authorize recursive cleanup', async t => {
  const { workspace, stateRoot, team } = await fixture(t)
  const copy = await ensureWorktree(workspace, stateRoot, team.id, 'worker-a')
  await writeFile(join(copy, 'notes.txt'), 'preserve on permission failure\n')
  const access = fsPromises.access
  fsPromises.access = async (path, ...args) => {
    if (path === join(copy, '.git')) throw Object.assign(new Error('injected permission error'), { code: 'EACCES' })
    return access(path, ...args)
  }
  syncBuiltinESMExports()
  let result
  try { result = await removeWorktreeTeamDir(workspace, stateRoot, team.id) }
  finally { fsPromises.access = access; syncBuiltinESMExports() }
  assert.equal(await readFile(join(copy, 'notes.txt'), 'utf8'), 'preserve on permission failure\n')
  assert.equal(result.status, 'failed')
  assert.match(result.reason, /permission|metadata|inspect/)
})

test('a locked worktree removal failure is kept, not falsely reported removed', async t => {
  const { workspace, stateRoot, team } = await fixture(t)
  const copy = await ensureWorktree(workspace, stateRoot, team.id, 'worker-a')
  await git(workspace, ['worktree', 'lock', copy])
  const result = await cleanupTeamWorktrees(workspace, stateRoot, team.id)
  assert.deepEqual(result.removed, [])
  assert.deepEqual(result.kept, [worktreeBranch(team.id, 'worker-a')])
  await access(copy)
})


test('empty plain leftover directories can still be removed after archive', async t => {
  const { stateRoot, call, team } = await fixture(t)
  const copy = worktreePath(stateRoot, team.id, 'worker-a')
  await mkdir(copy, { recursive: true })
  const result = await call('agent_teams_delete', {})
  assert.equal(result.deleted, true)
  assert.equal(result.worktree_cleanup, 'deleted')
  await assert.rejects(access(copy), /ENOENT/)
})

test('a symbolic link leftover cannot authorize removing its target contents', async t => {
  const { workspace, stateRoot, team } = await fixture(t)
  const outside = join(workspace, 'outside-copy')
  await mkdir(outside)
  await writeFile(join(outside, 'notes.txt'), 'not a disposable copy\n')
  const copy = worktreePath(stateRoot, team.id, 'worker-a')
  await mkdir(join(stateRoot, 'worktrees', team.id), { recursive: true })
  await fsPromises.symlink(outside, copy, process.platform === 'win32' ? 'junction' : 'dir')
  const result = await removeWorktreeTeamDir(workspace, stateRoot, team.id)
  assert.equal(result.status, 'failed')
  assert.match(result.reason, /symbolic link/)
  assert.equal(await readFile(join(outside, 'notes.txt'), 'utf8'), 'not a disposable copy\n')
})
