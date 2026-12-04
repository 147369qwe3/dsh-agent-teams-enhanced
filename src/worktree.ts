/**
 * 阶段四①：worktree 隔离（施工图 docs/worktree-design.md）。
 * 团队 opt-in（isolation:"worktree"）后，成员在独立 git 工作副本里干活；
 * 成果通过 agent_teams_land 合回主工作区并在主树重跑验收才算落地。
 * 默认关闭时本模块不被调用，行为与旧版完全一致。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { readdir, access } from 'node:fs/promises'

const execFileAsync = promisify(execFile)

async function git(workspace: string, args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', [...args], { cwd: workspace, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    return stdout.trim()
  } catch (error: unknown) {
    const stderr = (error as { stderr?: string }).stderr
    throw new Error(`git ${args[0]} failed: ${typeof stderr === 'string' && stderr.trim() !== '' ? stderr.trim() : String(error)}`)
  }
}

export function worktreeBranch(teamId: string, memberName: string): string {
  return `teams/${teamId}/${memberName}`
}

export function worktreePath(stateRoot: string, teamId: string, memberName: string): string {
  return join(stateRoot, 'worktrees', teamId, memberName)
}

/** The workspace must be a git repository with a clean tree before isolation or landing. */
export async function assertGitReady(workspace: string): Promise<void> {
  let inside: string
  try {
    inside = await git(workspace, ['rev-parse', '--is-inside-work-tree'])
  } catch {
    throw new Error('worktree isolation requires the workspace to be a git repository; run git init and commit first')
  }
  if (inside !== 'true') throw new Error('worktree isolation requires the workspace to be a git repository; run git init and commit first')
  const dirty = await git(workspace, ['status', '--porcelain'])
  if (dirty !== '') throw new Error('worktree isolation requires a clean git tree; commit or stash your changes first')
}

/** Idempotent: reuse an existing copy, recreate a missing one from the branch or HEAD. */
export async function ensureWorktree(workspace: string, stateRoot: string, teamId: string, memberName: string): Promise<string> {
  const path = worktreePath(stateRoot, teamId, memberName)
  const branch = worktreeBranch(teamId, memberName)
  try {
    await access(path)
    return path
  } catch { /* create below */ }
  const branchExists = await git(workspace, ['branch', '--list', branch]) !== ''
  if (branchExists) await git(workspace, ['worktree', 'add', path, branch])
  else await git(workspace, ['worktree', 'add', '-b', branch, path, 'HEAD'])
  return path
}

/** Porcelain status of one copy: empty means nothing would be lost if the copy is removed. */
export async function uncommittedWork(worktree: string): Promise<string[]> {
  const out = await git(worktree, ['status', '--porcelain'])
  return out.split('\n').map(line => line.trim()).filter(line => line !== '')
}

export interface LandResult {
  ok: boolean
  commit?: string
  conflicts?: string[]
  reason?: string
}

/**
 * Merge the member branch into the main workspace. Conflicts abort the merge and keep the branch.
 * A copy with uncommitted changes is refused: merging the branch would land only its commits and
 * silently drop everything the member has not committed yet.
 */
export async function landMemberBranch(workspace: string, stateRoot: string, teamId: string, memberName: string): Promise<LandResult> {
  const branch = worktreeBranch(teamId, memberName)
  if (await git(workspace, ['branch', '--list', branch]) === '') {
    return { ok: false, reason: `no branch ${branch}: this member has no worktree work to land` }
  }
  const pending = await uncommittedWork(worktreePath(stateRoot, teamId, memberName)).catch(() => [])
  if (pending.length > 0) {
    return {
      ok: false,
      reason: `the member copy still has uncommitted changes (${pending.join(', ')}); commit them on branch ${branch} before landing`,
    }
  }
  await assertGitReady(workspace)
  try {
    await git(workspace, ['merge', '--no-ff', branch, '-m', `agent-teams: land ${memberName} of ${teamId}`])
  } catch (error: unknown) {
    const conflicts = (await git(workspace, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(line => line !== '')
    await git(workspace, ['merge', '--abort']).catch(() => undefined)
    const detail = error instanceof Error ? error.message : String(error)
    // A merge can fail before any conflict exists (missing identity, failing
    // hook). Reporting that as a conflict hides the actual fix from the user.
    if (conflicts.length === 0) {
      return { ok: false, conflicts: [], reason: `land merge failed without conflicts and was rolled back (${detail}); the branch is preserved` }
    }
    return { ok: false, conflicts, reason: `merge conflict in ${conflicts.join(', ')}; the merge was aborted, the branch is preserved, and the main workspace is untouched` }
  }
  return { ok: true, commit: await git(workspace, ['rev-parse', 'HEAD']) }
}

/** Undo a just-made land merge (main tree was verified clean before it). */
export async function rollbackLand(workspace: string): Promise<void> {
  await git(workspace, ['reset', '--hard', 'ORIG_HEAD'])
}

export interface WorktreeCleanup {
  removed: string[]
  /** Unmerged or still-dirty branches are never deleted; the human decides their fate. */
  kept: string[]
}

/** Archive-time cleanup: remove merged and clean copies, keep branches with unlanded or uncommitted work. */
export async function cleanupTeamWorktrees(workspace: string, stateRoot: string, teamId: string): Promise<WorktreeCleanup> {
  const root = join(stateRoot, 'worktrees', teamId)
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return { removed: [], kept: [] }
  }
  const merged = (await git(workspace, ['branch', '--merged', 'HEAD']).catch(() => ''))
    // `*` marks the current branch, `+` a branch checked out in another worktree.
    .split('\n').map(line => line.replace(/^[*+]?\s+/, '').trim())
  const removed: string[] = []
  const kept: string[] = []
  for (const name of names) {
    const branch = worktreeBranch(teamId, name)
    if (!merged.includes(branch)) {
      kept.push(branch)
      continue
    }
    // A clean merged copy is safe to delete. Anything else may hold work that
    // never reached a commit, so removal would lose it for good.
    const copy = worktreePath(stateRoot, teamId, name)
    let exists = true
    try {
      await access(copy)
    } catch {
      exists = false
    }
    let dirty = exists
    if (exists) {
      try {
        dirty = (await uncommittedWork(copy)).length > 0
      } catch {
        dirty = true
      }
    }
    if (dirty) {
      kept.push(branch)
      continue
    }
    await git(workspace, ['worktree', 'remove', '--force', copy]).catch(() => undefined)
    await git(workspace, ['branch', '-d', branch]).catch(() => undefined)
    removed.push(name)
  }
  return { removed, kept }
}