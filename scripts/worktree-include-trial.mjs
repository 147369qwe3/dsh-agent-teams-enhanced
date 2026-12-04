// 真实 git 仓库端到端验证 worktree include 补种（agent-teams-plugin 迭代试验 T1）。
// 场景：副本最初只含 git 跟踪文件；ensureWorktree 的第 5 个参数把被 ignore 的
// .env、assets/ 补种进新副本，且复用副本时不重复补种、不覆盖副本里的修改。
// 只读调用 lib/worktree.js，不改插件源码；不接入 pnpm test。
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureWorktree } from '../lib/worktree.js'

const execFileAsync = promisify(execFile)
const git = async (cwd, args) => (await execFileAsync('git', args, { cwd, windowsHide: true })).stdout.trim()
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}

const ENV_CONTENT = 'TRIAL_SECRET=seeded-ok'
const ASSET_CONTENT = 'ASSET\n'
const TRACKED_CONTENT = 'TRACKED\n'
const CHANGED_ENV = 'TRIAL_SECRET=changed-in-copy'

// 忽略一切，只放行三个已跟踪文件；.env 与 assets/ 显式忽略（保持"补种来源"身份）。
const GITIGNORE = [
  '*',
  '!.gitignore',
  '!.worktreeinclude',
  '!tracked.txt',
  '.env',
  'assets/',
  ''
].join('\n')

async function runTrial() {
  const root = await mkdtemp(join(tmpdir(), 'worktree-include-trial-'))
  const repo = join(root, 'repo')
  const stateRoot = join(repo, '.state')
  try {
    // 1) 真实 git 仓库：init -b main，配置身份；固定 autocrlf 避免 Windows 换行改写内容比对。
    await mkdir(repo)
    await git(repo, ['init', '-b', 'main'])
    await git(repo, ['config', 'user.name', 'Worktree Include Trial'])
    await git(repo, ['config', 'user.email', 'worktree-include-trial@example.invalid'])
    await git(repo, ['config', 'core.autocrlf', 'false'])

    // 2) 提交 .gitignore / .worktreeinclude / tracked.txt。
    await writeFile(join(repo, '.gitignore'), GITIGNORE)
    await writeFile(join(repo, '.worktreeinclude'), '.env\nassets\n')
    await writeFile(join(repo, 'tracked.txt'), TRACKED_CONTENT)
    await git(repo, ['add', '.gitignore', '.worktreeinclude', 'tracked.txt'])
    await git(repo, ['commit', '-m', 'base'])

    // 3) 工作树里放被 ignore 的本地前置：.env 与 assets/local.txt。
    await writeFile(join(repo, '.env'), ENV_CONTENT)
    await mkdir(join(repo, 'assets'), { recursive: true })
    await writeFile(join(repo, 'assets', 'local.txt'), ASSET_CONTENT)
    assert((await git(repo, ['status', '--porcelain'])) === '', 'main tree should stay clean with ignored prerequisites')

    // 4) 新建副本，include 显式传入 .env 与 assets。
    const copy = await ensureWorktree(repo, stateRoot, 'trial', 'worker', ['.env', 'assets'])

    // 5) 副本内容断言：.env 一致、assets/local.txt 存在、tracked.txt 未被修改、status 干净。
    const env = (await readFile(join(copy, '.env'), 'utf8')) === ENV_CONTENT
    const asset = (await readFile(join(copy, 'assets', 'local.txt'), 'utf8')) === ASSET_CONTENT
    const trackedUnchanged = (await readFile(join(copy, 'tracked.txt'), 'utf8')) === TRACKED_CONTENT
      && (await readFile(join(repo, 'tracked.txt'), 'utf8')) === TRACKED_CONTENT
    const cleanCopy = (await git(copy, ['status', '--porcelain'])) === ''
    assert(env, 'copy .env content differs from the seeded source')
    assert(asset, 'copy assets/local.txt is missing or has unexpected content')
    assert(trackedUnchanged, 'tracked.txt changed in the copy or the main tree')
    assert(cleanCopy, 'copy git status should be empty because seeded files are ignored')

    // 6) 改副本 .env 后再次 ensureWorktree：复用副本、保持修改、不重新补种。
    await writeFile(join(copy, '.env'), CHANGED_ENV)
    const reused = await ensureWorktree(repo, stateRoot, 'trial', 'worker', ['.env', 'assets'])
    const reseedSkipped = reused === copy && (await readFile(join(copy, '.env'), 'utf8')) === CHANGED_ENV
    assert(reused === copy, 'ensureWorktree should reuse the existing copy path')
    assert((await readFile(join(copy, '.env'), 'utf8')) === CHANGED_ENV, 'reused copy must keep its edited .env')
    assert((await git(repo, ['status', '--porcelain'])) === '', 'main tree should stay clean after reusing the copy')

    return { env, asset, trackedUnchanged, cleanCopy, reseedSkipped, ok: true }
  } finally {
    // 7) 清理临时仓库与状态目录（state 在 repo 内，一并删除），并确认目录已消失。
    await rm(root, { recursive: true, force: true })
    try {
      await access(root)
      throw new Error(`temporary directory was not removed: ${root}`)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}

try {
  const result = await runTrial()
  process.stdout.write(`${JSON.stringify(result)}\n`)
} catch (error) {
  process.stderr.write(`[worktree-include-trial] FAILED: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
