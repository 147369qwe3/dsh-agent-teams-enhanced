// 阶段四②：worktree 成员名安全化。
// 用真实 git 仓库覆盖：成员名必须是单一安全路径组件，worktreePath 结果留在
// worktrees/<teamId>/ 之下，复用已存在目录前必须确认它是该成员的 worktree。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { sanitizeMemberName, worktreeBranch, worktreePath, ensureWorktree } from '../lib/worktree.js'

const execFileAsync = promisify(execFile)
const git = async (cwd, args) => (await execFileAsync('git', args, { cwd })).stdout.trim()

async function tempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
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

test('sanitizeMemberName keeps a safe single path component', () => {
  assert.equal(sanitizeMemberName(' worker-a '), 'worker-a')
})

test('sanitizeMemberName rejects path separators, dot escapes, absolute paths and control chars', () => {
  for (const bad of ['', '..', '.', 'a/b', 'a\\b', '/abs', 'C:\\abs', 'a\u0000b', 'a\nb']) {
    assert.throws(() => sanitizeMemberName(bad), /member name/)
  }
})

// `.git` 是唯一一个既不能当成员目录、又不能被 cleanup 跳过的名字：
// 归档删除时 `join(root, '.git')` 会被当成副本元数据跳过，整个成员副本反而
// 落进「无 .git 的纯副本」分支被递归删掉。
test('sanitizeMemberName refuses the reserved .git component in any casing', () => {
  for (const bad of ['.git', '.GIT', '.Git']) {
    assert.throws(() => sanitizeMemberName(bad), /\.git/u)
  }
  // 只是名字里带 git 的仍然合法。
  assert.equal(sanitizeMemberName('.gitkeep'), '.gitkeep')
  assert.equal(sanitizeMemberName('git'), 'git')
})

test('worktreePath and worktreeBranch reject unsafe member names', () => {
  assert.throws(() => worktreePath('/root', 'demo', '../escape'), /member name/)
  assert.throws(() => worktreeBranch('demo', 'a/b'), /member name/)
  assert.throws(() => worktreeBranch('demo', 'a\\b'), /member name/)
})

test('ensureWorktree creates an idempotent member copy and branch', async (t) => {
  const workspace = await tempDir(t, 'wt-name-create-')
  await initRepo(workspace)
  const stateRoot = join(workspace, '.agent-teams')
  const path = await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a')
  assert.equal(path, worktreePath(stateRoot, 'demo', 'worker-a'))
  await access(path)
  assert.equal(await git(workspace, ['branch', '--list', worktreeBranch('demo', 'worker-a')]) !== '', true)
  // Idempotent: second call reuses the same copy.
  assert.equal(await ensureWorktree(workspace, stateRoot, 'demo', 'worker-a'), path)
})

test('ensureWorktree rejects an existing directory that is not the member worktree', async (t) => {
  const workspace = await tempDir(t, 'wt-name-reject-')
  await initRepo(workspace)
  const stateRoot = join(workspace, '.agent-teams')
  const path = worktreePath(stateRoot, 'demo', 'worker-a')
  await mkdir(path, { recursive: true })
  await assert.rejects(
    ensureWorktree(workspace, stateRoot, 'demo', 'worker-a'),
    /not a worktree for member/,
  )
})