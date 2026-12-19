import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { diagnoseWorktreeAccess } from './diagnose-worktree-access.mjs'

const run = promisify(execFile)
const git = async (path, ...args) => (await run('git', ['--no-optional-locks', '-C', path, ...args])).stdout.trim()
test('diagnosis resolves linked Git metadata and leaves dirty copy, index and branches unchanged', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-access-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const main = join(root, 'main'), copy = join(root, 'copy')
  await mkdir(main)
  await git(main, 'init', '-b', 'main')
  await git(main, 'config', 'user.name', 'Test')
  await git(main, 'config', 'user.email', 'test@example.com')
  await writeFile(join(main, 'app.txt'), 'base')
  await git(main, 'add', '.')
  await git(main, 'commit', '-m', 'base')
  await git(main, 'worktree', 'add', '-b', 'member', copy)
  await writeFile(join(copy, 'app.txt'), 'uncommitted')
  const before = { head: await git(main, 'rev-parse', 'HEAD'), index: await readFile(join(main, '.git', 'index')),
    branches: await git(main, 'branch', '--list'), dirty: await git(copy, 'status', '--porcelain') }
  const report = await diagnoseWorktreeAccess(main, copy)
  assert.equal(report.readOnly, true)
  assert.equal(report.sameGitRepository, true)
  assert.equal(report.copyIsIndependentWorktree, true)
  assert.equal(report.writeProven, false)
  assert.equal(report.memberActivationProven, false)
  assert.equal(report.mainGit.commonDir, report.copyGit.commonDir)
  assert.notEqual(report.mainGit.gitDir, report.copyGit.gitDir)
  assert.ok(report.paths.some(item => item.path === report.copyGit.gitDir))
  assert.equal(await git(main, 'rev-parse', 'HEAD'), before.head)
  assert.deepEqual(await readFile(join(main, '.git', 'index')), before.index)
  assert.equal(await git(main, 'branch', '--list'), before.branches)
  assert.equal(await git(copy, 'status', '--porcelain'), before.dirty)
  assert.equal(await readFile(join(copy, 'app.txt'), 'utf8'), 'uncommitted')
  const subdir = join(main, 'plain-directory'); await mkdir(subdir)
  assert.equal((await diagnoseWorktreeAccess(main, subdir)).copyIsIndependentWorktree, false)
})

test('missing directories are reported without creating them or claiming successful access', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-access-missing-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const report = await diagnoseWorktreeAccess(join(root, 'missing-main'), join(root, 'missing-copy'))
  assert.equal(report.sameGitRepository, null)
  assert.equal(report.copyIsIndependentWorktree, false)
  assert.ok(report.paths.every(item => item.exists === false))
})
