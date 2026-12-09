// 归档后 worktree 目录清理：worktree 团队收尾时 agent_teams_delete 必须把
// .agent-teams/worktrees/<teamId> 下遗留的纯副本删掉（每个团队 0.5-1.6 GB 的
// node_modules），同时对「还是活 worktree」的副本保持不动、删除失败不阻断归档。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, access, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir } from '../lib/state.js'
import { worktreePath } from '../lib/worktree.js'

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

test('deleting a worktree team removes the leftover copy, including paths past MAX_PATH', async (t) => {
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
  assert.equal(result.worktree_cleanup, 'deleted')
  // 清的是团队级目录（成员副本都在它下面），不是单个成员副本。
  assert.equal(result.worktree_cleanup_path, join(stateRoot, 'worktrees', team.id))
  // 深路径上还留着文件，说明浅层删完之后深尾巴没清掉 —— 根目录存在即为失败。
  await assert.rejects(access(copy), /ENOENT/)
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
  assert.match(result.worktree_cleanup_reason, /live worktree copies kept/u)
  await access(live)
})