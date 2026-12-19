import { assertStateWriter } from './state-writer.ts'
/**
 * 阶段四①：worktree 隔离（施工图 docs/worktree-design.md）。
 * 团队 opt-in（isolation:"worktree"）后，成员在独立 git 工作副本里干活；
 * 成果通过 agent_teams_land 合回主工作区并在主树重跑验收才算落地。
 * 默认关闭时本模块不被调用，行为与旧版完全一致。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, dirname, isAbsolute, relative, resolve, sep, win32 } from 'node:path'
import { readdir, access, readFile, readlink, lstat, mkdir, copyFile, symlink, rm, realpath } from 'node:fs/promises'
import type { LandCohort } from './types.ts'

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

const MEMBER_NAME_MAX_LENGTH = 64

/**
 * A member name is a single path component: it must not contain path
 * separators, must not be `.` / `..`, must not be an absolute path, and must
 * not contain control characters. Every entry point that turns a member name
 * into a filesystem path goes through this guard.
 */
export function sanitizeMemberName(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') throw new Error('member name must not be empty')
  if (trimmed === '.' || trimmed === '..') throw new Error(`member name "${name}" must not be "." or ".."`)
  // `.git` is the one directory name a member may never own: it would collide
  // with the copy's own metadata and with the entries cleanup walks past.
  if (trimmed.toLowerCase() === '.git') throw new Error(`member name "${name}" must not be ".git"`)
  if (/[\/\\]/u.test(trimmed)) throw new Error(`member name "${name}" must be a single path component, not contain "/" or "\\"`)
  if (isAbsolute(trimmed) || /^[A-Za-z]:/u.test(trimmed)) throw new Error(`member name "${name}" must not be an absolute path`)
  if (/[\u0000-\u001f\u007f]/u.test(trimmed)) throw new Error(`member name "${name}" must not contain control characters`)
  if (trimmed.length > MEMBER_NAME_MAX_LENGTH) throw new Error(`member name "${name}" must be at most ${MEMBER_NAME_MAX_LENGTH} characters`)
  return trimmed
}

export function worktreeBranch(teamId: string, memberName: string): string {
  return `teams/${teamId}/${sanitizeMemberName(memberName)}`
}

export function worktreePath(stateRoot: string, teamId: string, memberName: string): string {
  return join(stateRoot, 'worktrees', teamId, sanitizeMemberName(memberName))
}

/**
 * Whether this member works in its own git copy. A member only gets a copy
 * when the team opted into worktree isolation and the member did not opt out;
 * a member with `worktree: false` runs in the team's shared main workspace.
 */
export function memberUsesWorktree(
  team: { readonly isolation?: 'worktree' },
  member: { readonly worktree?: boolean },
): boolean {
  return team.isolation === 'worktree' && member.worktree !== false
}

/** Optional file listing gitignored paths that every new member copy is seeded with. */
export const WORKTREE_INCLUDE_FILE = '.worktreeinclude'

export function parseWorktreeInclude(text: string): string[] {
  return text.split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#'))
}

export async function readWorktreeInclude(workspace: string): Promise<string[]> {
  try {
    return parseWorktreeInclude(await readFile(join(workspace, WORKTREE_INCLUDE_FILE), 'utf8'))
  } catch (error: unknown) {
    if ((error as { code?: string }).code === 'ENOENT') return []
    throw error
  }
}

/**
 * Workspace-relative paths only: absolute paths, `..` escapes and `.git` are
 * refused, and the team state directory never rides along into a copy.
 */
export function normalizeWorktreeInclude(workspace: string, stateRoot: string, entries: readonly string[]): string[] {
  const root = resolve(workspace)
  const state = relative(root, resolve(stateRoot)).split(sep).join('/')
  const stateInsideWorkspace = state !== '' && state !== '..' && !state.startsWith('../')
  const normalized: string[] = []
  for (const raw of entries) {
    let entry = raw.trim().replace(/\\/gu, '/').replace(/\/+$/u, '')
    if (entry.startsWith('./')) entry = entry.slice(2)
    if (entry === '') continue
    if (isAbsolute(entry) || /^[A-Za-z]:/u.test(entry)) {
      throw new Error(`worktree include entry "${raw}" must be a workspace-relative path, not an absolute path`)
    }
    const segments = entry.split('/')
    if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
      throw new Error(`worktree include entry "${raw}" must stay inside the workspace`)
    }
    if (segments.includes('.git')) throw new Error(`worktree include entry "${raw}" must not point into .git`)
    if (stateInsideWorkspace && (entry === state || entry.startsWith(`${state}/`))) {
      throw new Error(`worktree include entry "${raw}" points into the team state directory`)
    }
    if (!normalized.includes(entry)) normalized.push(entry)
  }
  return normalized
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

/** Copy one included file or directory into the copy, merging directories and never overwriting existing entries. */
async function copyWorktreeIncludeEntry(source: string, destination: string): Promise<void> {
  const info = await lstat(source)
  if (info.isSymbolicLink()) {
    if (await pathExists(destination)) return
    await mkdir(dirname(destination), { recursive: true })
    await symlink(await readlink(source), destination)
    return
  }
  if (info.isDirectory()) {
    await mkdir(destination, { recursive: true })
    for (const name of await readdir(source)) await copyWorktreeIncludeEntry(join(source, name), join(destination, name))
    return
  }
  if (!info.isFile()) return
  if (await pathExists(destination)) return
  await mkdir(dirname(destination), { recursive: true })
  await copyFile(source, destination)
}

async function seedWorktreeIncludes(workspace: string, copy: string, entries: readonly string[]): Promise<void> {
  for (const entry of entries) {
    try {
      await copyWorktreeIncludeEntry(join(workspace, entry), join(copy, entry))
    } catch (error: unknown) {
      if ((error as { code?: string }).code === 'ENOENT') continue
      throw new Error(`could not copy worktree include "${entry}" into the member copy: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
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

/**
 * Idempotent: reuse an existing copy, recreate a missing one from the branch or
 * HEAD. A fresh copy is seeded with the ignored prerequisites listed in
 * `include`; a reused copy keeps whatever it already has.
 */
export async function ensureWorktree(workspace: string, stateRoot: string, teamId: string, memberName: string, include: readonly string[] = []): Promise<string> {
  assertStateWriter(stateRoot)
  const path = worktreePath(stateRoot, teamId, memberName)
  const branch = worktreeBranch(teamId, memberName)
  let exists = false
  try {
    await access(path)
    exists = true
  } catch { /* create below */ }
  if (exists) {
    // Reusing an existing path requires it to be this member's own worktree,
    // not a plain directory or another member's copy.
    const current = await git(path, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')
    if (current.trim() !== branch) {
      throw new Error(`worktree path "${path}" already exists but is not a worktree for member "${memberName}" on branch "${branch}"`)
    }
    return path
  }
  const branchExists = await git(workspace, ['branch', '--list', branch]) !== ''
  if (branchExists) await git(workspace, ['worktree', 'add', path, branch])
  else await git(workspace, ['worktree', 'add', '-b', branch, path, 'HEAD'])
  await seedWorktreeIncludes(workspace, path, include)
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

export async function gitHead(workspace: string): Promise<string> {
  return await git(workspace, ['rev-parse', 'HEAD'])
}

/** The reconciliation states a land operation can be in when Git and the ledger are compared. */
export type LandState =
  | 'NO_MERGE'
  | 'LANDED_CONFIRMED'
  | 'MERGED_UNSTAMPED'
  | 'MERGED_PARTIAL'
  | 'HEAD_DIVERGED'
  | 'LEDGER_UNREADABLE'

/** The subset of a ledger task this read-only classifier needs. */
export interface LandLedgerTask {
  readonly id: string
  readonly assignee?: string
  readonly status: string
  readonly landedCommit?: string
  readonly landedAt?: number
  /** Present on the durable task record; carried here only so this port stays a
   * strict subset of it. Cohort classification never reads wall-clock fields. */
  readonly updatedAt?: number
}

export interface LandInspection {
  state: LandState
  head: string
  landMerge?: string
  /** Completed task ids whose landedCommit is recorded and is an ancestor of HEAD. */
  stamped: string[]
  /** Completed task ids that carry no landedCommit. */
  unstamped: string[]
  detail: string
}

/**
 * True when `commit` is reachable from HEAD. Exit code 1 means "no" (not an
 * ancestor); any other failure (unknown object, not a repo) is also treated as
 * "not proven to be an ancestor" so the caller never over-claims a landing.
 */
async function isAncestor(workspace: string, commit: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: workspace, windowsHide: true })
    return true
  } catch {
    return false
  }
}

/** Land merge commits reachable from HEAD for this team+member, newest first. */
async function landMergeCommits(workspace: string, teamId: string, memberName: string): Promise<string[]> {
  const subject = `agent-teams: land ${memberName} of ${teamId}`
  const out = await git(workspace, ['log', '--format=%H %s', 'HEAD'])
  const commits: string[] = []
  for (const line of out.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    const hash = trimmed.slice(0, 40)
    const rest = trimmed.slice(41)
    if (/^[0-9a-f]{40}$/u.test(hash) && rest === subject) commits.push(hash)
  }
  return commits
}

/**
 * Read-only reconciliation: classify the (ledger stamped landings, Git HEAD)
 * pair for one member without writing anything. HEAD alone proves neither
 * "landed" nor "not landed": a merge may be on HEAD with its ledger write
 * interrupted (MERGED_UNSTAMPED / MERGED_PARTIAL), and a ledger stamp may point
 * at a commit HEAD no longer contains (HEAD_DIVERGED). Callers must never
 * reset, re-merge, or auto-stamp based on this report.
 */
export async function inspectLandState(
  workspace: string,
  teamId: string,
  memberName: string,
  tasks: readonly LandLedgerTask[],
  cohorts: readonly LandCohort[],
): Promise<LandInspection> {
  const head = await gitHead(workspace)
  const completed = tasks.filter(task => task.assignee === memberName && task.status === 'completed')
  const stamped = completed.filter(task => typeof task.landedCommit === 'string' && task.landedCommit !== '')
  const unstamped = completed.filter(task => !(typeof task.landedCommit === 'string' && task.landedCommit !== ''))
  const landMerge = (await landMergeCommits(workspace, teamId, memberName))[0]
  const ancestorFlags = await Promise.all(stamped.map(task => isAncestor(workspace, task.landedCommit as string)))
  const ancestorStamped = stamped.filter((_task, index) => ancestorFlags[index])
  const divergedStamped = stamped.filter((_task, index) => !ancestorFlags[index])
  const stampedIds = ancestorStamped.map(task => task.id)
  const unstampedIds = unstamped.map(task => task.id)

  if (divergedStamped.length > 0) {
    const records = divergedStamped.map(task => `${task.id}=${task.landedCommit}`).join(', ')
    return {
      state: 'HEAD_DIVERGED',
      head,
      landMerge,
      stamped: stampedIds,
      unstamped: unstampedIds,
      detail: `ledger records landed commit(s) ${records} that are not ancestors of HEAD ${head}`,
    }
  }
  if (completed.length > 0 && unstamped.length === 0) {
    return {
      state: 'LANDED_CONFIRMED',
      head,
      landMerge,
      stamped: stampedIds,
      unstamped: unstampedIds,
      detail: `all ${completed.length} completed task(s) are stamped as landed on HEAD ${head}`,
    }
  }
  if (landMerge !== undefined) {
    // A successfully stamped merge stays in HEAD history forever. Only tasks
    // recorded in that landing's explicit cohort belonged to it; later completed
    // tasks must be allowed to land in a new merge. Cohort membership is read
    // from the durable record written atomically with the ledger stamps — never
    // inferred from wall-clock timestamps (which tie, regress, or are rewritten)
    // or from task-id order (which misreads a real partial write as complete).
    if (stamped.length === 0) {
      return {
        state: 'MERGED_UNSTAMPED',
        head,
        landMerge,
        stamped: stampedIds,
        unstamped: unstampedIds,
        detail: `land merge ${landMerge} is on HEAD but no completed task(s) carry a landedCommit`,
      }
    }
    const cohort = cohorts.find(entry => entry.commit === landMerge)
    if (cohort === undefined) {
      // Stamps exist for this member, but the merge that produced them was never
      // recorded (older team file, crash before the durable write, or a
      // hand-edited ledger). Which completed tasks that merge covered cannot be
      // proven, so fail closed and require manual reconciliation.
      return {
        state: 'MERGED_PARTIAL',
        head,
        landMerge,
        stamped: stampedIds,
        unstamped: unstampedIds,
        detail: `land merge ${landMerge} is on HEAD and ${stamped.length} completed task(s) are stamped, but no cohort record exists for that merge; reconcile the ledger manually`,
      }
    }
    const cohortTaskIds = new Set(cohort.taskIds)
    const cohortUnstamped = unstamped.filter(task => cohortTaskIds.has(task.id))
    if (cohortUnstamped.length === 0) {
      return {
        state: 'NO_MERGE',
        head,
        landMerge: undefined,
        stamped: stampedIds,
        unstamped: unstampedIds,
        detail: 'the reachable land merge is already stamped; remaining completed task(s) belong to later work',
      }
    }
    const cohortUnstampedIds = cohortUnstamped.map(task => task.id)
    return {
      state: 'MERGED_PARTIAL',
      head,
      landMerge,
      stamped: stampedIds,
      unstamped: cohortUnstampedIds,
      detail: `land merge ${landMerge} is on HEAD but ${cohortUnstampedIds.length} completed task(s) in its recorded cohort have no landedCommit (missing: ${cohortUnstampedIds.join(', ')})`,
    }
  }
  return {
    state: 'NO_MERGE',
    head,
    landMerge: undefined,
    stamped: stampedIds,
    unstamped: unstampedIds,
    detail: unstamped.length > 0
      ? 'completed task(s) exist but no land merge is on HEAD and no landedCommit is stamped'
      : 'no land merge is on HEAD and no landedCommit is stamped',
  }
}

/**
 * Merge the member branch into the main workspace. Conflicts abort the merge and keep the branch.
 * A copy with uncommitted changes is refused: merging the branch would land only its commits and
 * silently drop everything the member has not committed yet.
 */
export async function landMemberBranch(workspace: string, stateRoot: string, teamId: string, memberName: string): Promise<LandResult> {
  assertStateWriter(stateRoot)
  const branch = worktreeBranch(teamId, memberName)
  if (await git(workspace, ['branch', '--list', branch]) === '') {
    return { ok: false, reason: `no branch ${branch}: this member has no worktree work to land` }
  }
  const copy = worktreePath(stateRoot, teamId, memberName)
  let pending: string[]
  try {
    // Git searches parents when .git is missing. Prove this is the exact copy
    // and shared repository before interpreting a clean status as evidence.
    const [top, current, common, mainCommon] = await Promise.all([
      git(copy, ['rev-parse', '--show-toplevel']),
      git(copy, ['rev-parse', '--abbrev-ref', 'HEAD']),
      git(copy, ['rev-parse', '--git-common-dir']),
      git(workspace, ['rev-parse', '--git-common-dir']),
    ])
    if (current !== branch || await realpath(top) !== await realpath(copy)
      || await realpath(resolve(copy, common)) !== await realpath(resolve(workspace, mainCommon))) {
      throw new Error('copy root, branch or shared Git metadata does not match this member')
    }
    pending = await uncommittedWork(copy)
  } catch (error) {
    return { ok: false, reason: `cannot inspect member copy "${copy}"; no merge attempted: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (pending.length > 0) {
    return {
      ok: false,
      reason: `the member copy still has uncommitted changes (${pending.join(', ')}); commit them on branch ${branch} before landing`,
    }
  }
  await assertGitReady(workspace)
  const newCommits = await git(workspace, ['rev-list', '--count', `HEAD..${branch}`])
  if (newCommits === '0') {
    return { ok: false, reason: `branch ${branch} has no new commits to land; main already contains its commits, so no merge or new ledger cohort was created` }
  }
  const beforeMerge = await gitHead(workspace)
  try {
    await git(workspace, ['merge', '--no-ff', branch, '-m', `agent-teams: land ${memberName} of ${teamId}`])
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error)
    const issues: string[] = []
    let conflicts: string[] = []
    try {
      conflicts = (await git(workspace, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(line => line !== '')
    } catch (inspectionError) {
      issues.push(`conflict inspection failed: ${String(inspectionError)}`)
    }
    let abortFailure: string | undefined
    try { await git(workspace, ['merge', '--abort']) }
    catch (abortError) { abortFailure = String(abortError) }
    // An abort command can fail (or a hook can leave changes behind). Only
    // observable clean state supports "rolled back"; never erase user edits.
    try {
      if (await gitHead(workspace) !== beforeMerge) issues.push('HEAD differs from its pre-merge commit')
      if ((await uncommittedWork(workspace)).length > 0) issues.push('the main workspace still has changes')
      const marker = resolve(workspace, await git(workspace, ['rev-parse', '--git-path', 'MERGE_HEAD']))
      try { await lstat(marker); issues.push('MERGE_HEAD still exists') }
      catch (markerError) { if ((markerError as NodeJS.ErrnoException).code !== 'ENOENT') throw markerError }
    } catch (inspectionError) {
      issues.push(`recovery inspection failed: ${String(inspectionError)}`)
    }
    if (issues.length > 0) {
      return { ok: false, conflicts, reason: `land merge failed and rollback is unconfirmed (${issues.join('; ')}). Original failure: ${detail}.${abortFailure === undefined ? '' : ` Abort failure: ${abortFailure}.`} Stop landing and inspect Git status and MERGE_HEAD; preserve user changes and the member branch, and do not reset or stash automatically.` }
    }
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
export async function rollbackLand(workspace: string, expectedHead: string, mergedHead: string): Promise<void> {
  const current = await gitHead(workspace)
  if (current !== mergedHead) throw new Error(`rollback refused: HEAD moved from merge ${mergedHead} to ${current}`)
  // Verification or another actor may have written files after the merge.
  // A hard reset would destroy them; leave the tree for explicit inspection.
  await assertGitReady(workspace)
  await git(workspace, ['reset', '--hard', expectedHead])
  const actual = await gitHead(workspace)
  if (actual !== expectedHead) throw new Error(`rollback HEAD mismatch: expected ${expectedHead}, got ${actual}`)
  await assertGitReady(workspace)
}

export interface WorktreeCleanup {
  removed: string[]
  /** Unmerged or still-dirty branches are never deleted; the human decides their fate. */
  kept: string[]
}

/** Archive-time cleanup: remove merged and clean copies, keep branches with unlanded or uncommitted work. */
export async function cleanupTeamWorktrees(workspace: string, stateRoot: string, teamId: string): Promise<WorktreeCleanup> {
  assertStateWriter(stateRoot)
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
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        kept.push(branch)
        continue
      }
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
    try {
      // Git's final safety check must remain authoritative: a lock, new edits
      // or an unrecognised copy is never overridden by archive cleanup.
      if (exists) await git(workspace, ['worktree', 'remove', copy])
      await git(workspace, ['branch', '-d', branch])
      removed.push(name)
    } catch {
      kept.push(branch)
    }
  }
  return { removed, kept }
}

/**
 * Windows rejects a path over 260 characters unless the Win32 long-path prefix
 * is used, and Node's fs calls go straight to the ANSI API. A deep
 * `node_modules` tree is exactly where a shallow removal stops halfway.
 */
/** Exported for tests: three shapes (already-prefixed, UNC, plain absolute). */
export function win32LongPath(path: string): string {
  // Reads the argument with Win32 rules, never the host's: `resolve` would map
  // '\\?\C:\a' through POSIX rules on a Linux test run and answer
  // '<cwd>\?\C:\a', which is what a CI runner saw. The path is only ever used
  // on win32, where win32.resolve and resolve agree.
  const slashed = path.replace(/\//gu, '\\')
  const absolute = /^[A-Za-z]:\\/u.test(slashed) || slashed.startsWith('\\\\') ? slashed : win32.resolve(slashed)
  if (absolute.startsWith('\\\\?\\')) return absolute
  return absolute.startsWith('\\\\') ? `\\\\?\\UNC\\${absolute.slice(2)}` : `\\\\?\\${absolute}`
}

/** Exported for tests: the first `rm` can die on a deep path, the long-path form finishes it. */
export async function removeDirectoryTree(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (error: unknown) {
    if (process.platform !== 'win32') throw error
    // The first attempt may already have emptied the shallow part of the tree;
    // the long-path form finishes the deep tail.
    await rm(win32LongPath(dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

export type WorktreeDirStatus = 'deleted' | 'skipped' | 'failed'

export interface WorktreeDirRemoval {
  status: WorktreeDirStatus
  path: string
  reason?: string
}

/**
 * The removal root is derived from `stateRoot` and `teamId`, and `teamId` is
 * already sanitized by the state layer. This second assertion exists because a
 * hand-edited `team.json` or an odd redirect is the one remaining way that
 * pair could name something other than a team's copy directory, and a
 * recursive delete is not a place to trust a single sanitizer.
 */
function assertRemovalRoot(workspace: string, stateRoot: string, teamId: string): string {
  const root = resolve(join(stateRoot, 'worktrees', teamId))
  const expected = resolve(join(stateRoot, 'worktrees'))
  if (!isAbsolute(root)) throw new Error(`refusing to delete "${root}": not an absolute path`)
  if (dirname(root) !== expected) throw new Error(`refusing to delete "${root}": it is not a direct child of ${expected}`)
  // A state directory outside the workspace is legal (the plugin allows it), so
  // only the case that would recursively delete the workspace itself is refused.
  if (root === resolve(workspace)) throw new Error(`refusing to delete "${root}": it is the workspace root`)
  return root
}

/**
 * How a failed `readdir` of the team's copy root is reported. Only "there is no
 * directory here" is a success-with-nothing-to-do; every other errno means the
 * copies are still on disk, and calling that "no worktree directory" would tell
 * a captain the space was reclaimed when it was not.
 */
export function classifyWorktreeRootFailure(root: string, error: unknown): WorktreeDirRemoval {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return { status: 'skipped', path: root, reason: 'no worktree directory for this team' }
  }
  return { status: 'failed', path: root, reason: `cannot read ${root}: ${error instanceof Error ? error.message : String(error)}` }
}

/**
 * Archive-time cleanup. Git removes only clean, merged live worktrees without
 * force; empty leftover directories can then be reclaimed. Missing/unreadable
 * metadata never proves a nonempty copy disposable. Unknown entries, links and
 * nonempty plain copies are preserved for explicit human inspection.
 *
 * Total on purpose: cleanup failure cannot invalidate an already saved archive.
 */
export async function removeWorktreeTeamDir(
  workspace: string,
  stateRoot: string,
  teamId: string,
  remove: (dir: string) => Promise<void> = removeDirectoryTree,
): Promise<WorktreeDirRemoval> {
  assertStateWriter(stateRoot)
  const root = assertRemovalRoot(workspace, stateRoot, teamId)
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch (error: unknown) {
    return classifyWorktreeRootFailure(root, error)
  }
  // A copy may contain uncommitted data even when its Git marker is gone.
  // Only Git-confirmed live copies and empty leftover directories are eligible.
  const merged = (await git(workspace, ['branch', '--merged', 'HEAD']).catch(() => ''))
    // `*` marks the current branch, `+` a branch checked out in another worktree.
    .split('\n').map(line => line.replace(/^[*+]?\s+/, '').trim())
  const preserved: string[] = []
  const removed: string[] = []
  for (const name of entries) {
    const copy = join(root, name)
    try {
      const entry = await lstat(copy)
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        preserved.push(`${name}: unexpected entry or symbolic link; contents are unproven`)
        continue
      }
      await access(join(copy, '.git'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        preserved.push(`${name}: cannot inspect Git metadata (${String(error)})`)
        continue
      }
      try {
        if ((await readdir(copy)).length > 0) preserved.push(`${name}: nonempty copy without readable Git metadata; contents are unproven`)
      } catch (inspectionError) {
        preserved.push(`${name}: cannot inspect leftover contents (${String(inspectionError)})`)
      }
      continue
    }
    const branch = worktreeBranch(teamId, name)
    const pending = await uncommittedWork(copy).catch(() => ['<unreadable status>'])
    if (pending.length > 0) {
      preserved.push(`${name}: uncommitted work (${pending.slice(0, 3).join(', ')}${pending.length > 3 ? ', …' : ''})`)
      continue
    }
    if (await git(workspace, ['branch', '--list', branch]) !== '' && !merged.includes(branch)) {
      preserved.push(`${name}: branch ${branch} is not merged into HEAD`)
      continue
    }
    // No `--force`: a copy git still refuses to drop is one this function could
    // not prove safe, and an override would delete what the refusal protected.
    try {
      await git(workspace, ['worktree', 'remove', copy])
      removed.push(name)
    } catch (error: unknown) {
      preserved.push(`${name}: git worktree remove refused (${error instanceof Error ? error.message : String(error)})`)
    }
  }
  if (preserved.length > 0) {
    const done = removed.length === 0 ? '' : `removed ${removed.join(', ')}; `
    return {
      status: 'failed',
      path: root,
      reason: `${done}worktree copies kept with their work intact — ${preserved.join('; ')}`,
    }
  }
  try {
    await remove(root)
  } catch (error: unknown) {
    return { status: 'failed', path: root, reason: error instanceof Error ? error.message : String(error) }
  }
  return { status: 'deleted', path: root }
}
