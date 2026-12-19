import type { LandCohort } from './types.ts';
/**
 * A member name is a single path component: it must not contain path
 * separators, must not be `.` / `..`, must not be an absolute path, and must
 * not contain control characters. Every entry point that turns a member name
 * into a filesystem path goes through this guard.
 */
export declare function sanitizeMemberName(name: string): string;
export declare function worktreeBranch(teamId: string, memberName: string): string;
export declare function worktreePath(stateRoot: string, teamId: string, memberName: string): string;
/**
 * Whether this member works in its own git copy. A member only gets a copy
 * when the team opted into worktree isolation and the member did not opt out;
 * a member with `worktree: false` runs in the team's shared main workspace.
 */
export declare function memberUsesWorktree(team: {
    readonly isolation?: 'worktree';
}, member: {
    readonly worktree?: boolean;
}): boolean;
/** Optional file listing gitignored paths that every new member copy is seeded with. */
export declare const WORKTREE_INCLUDE_FILE = ".worktreeinclude";
export declare function parseWorktreeInclude(text: string): string[];
export declare function readWorktreeInclude(workspace: string): Promise<string[]>;
/**
 * Workspace-relative paths only: absolute paths, `..` escapes and `.git` are
 * refused, and the team state directory never rides along into a copy.
 */
export declare function normalizeWorktreeInclude(workspace: string, stateRoot: string, entries: readonly string[]): string[];
/** The workspace must be a git repository with a clean tree before isolation or landing. */
export declare function assertGitReady(workspace: string): Promise<void>;
/**
 * Idempotent: reuse an existing copy, recreate a missing one from the branch or
 * HEAD. A fresh copy is seeded with the ignored prerequisites listed in
 * `include`; a reused copy keeps whatever it already has.
 */
export declare function ensureWorktree(workspace: string, stateRoot: string, teamId: string, memberName: string, include?: readonly string[]): Promise<string>;
/** Porcelain status of one copy: empty means nothing would be lost if the copy is removed. */
export declare function uncommittedWork(worktree: string): Promise<string[]>;
export interface LandResult {
    ok: boolean;
    commit?: string;
    conflicts?: string[];
    reason?: string;
}
export declare function gitHead(workspace: string): Promise<string>;
/** The reconciliation states a land operation can be in when Git and the ledger are compared. */
export type LandState = 'NO_MERGE' | 'LANDED_CONFIRMED' | 'MERGED_UNSTAMPED' | 'MERGED_PARTIAL' | 'HEAD_DIVERGED' | 'LEDGER_UNREADABLE';
/** The subset of a ledger task this read-only classifier needs. */
export interface LandLedgerTask {
    readonly id: string;
    readonly assignee?: string;
    readonly status: string;
    readonly landedCommit?: string;
    readonly landedAt?: number;
    /** Present on the durable task record; carried here only so this port stays a
     * strict subset of it. Cohort classification never reads wall-clock fields. */
    readonly updatedAt?: number;
}
export interface LandInspection {
    state: LandState;
    head: string;
    landMerge?: string;
    /** Completed task ids whose landedCommit is recorded and is an ancestor of HEAD. */
    stamped: string[];
    /** Completed task ids that carry no landedCommit. */
    unstamped: string[];
    detail: string;
}
/**
 * Read-only reconciliation: classify the (ledger stamped landings, Git HEAD)
 * pair for one member without writing anything. HEAD alone proves neither
 * "landed" nor "not landed": a merge may be on HEAD with its ledger write
 * interrupted (MERGED_UNSTAMPED / MERGED_PARTIAL), and a ledger stamp may point
 * at a commit HEAD no longer contains (HEAD_DIVERGED). Callers must never
 * reset, re-merge, or auto-stamp based on this report.
 */
export declare function inspectLandState(workspace: string, teamId: string, memberName: string, tasks: readonly LandLedgerTask[], cohorts: readonly LandCohort[]): Promise<LandInspection>;
/**
 * Merge the member branch into the main workspace. Conflicts abort the merge and keep the branch.
 * A copy with uncommitted changes is refused: merging the branch would land only its commits and
 * silently drop everything the member has not committed yet.
 */
export declare function landMemberBranch(workspace: string, stateRoot: string, teamId: string, memberName: string): Promise<LandResult>;
/** Undo a just-made land merge (main tree was verified clean before it). */
export declare function rollbackLand(workspace: string, expectedHead: string, mergedHead: string): Promise<void>;
export interface WorktreeCleanup {
    removed: string[];
    /** Unmerged or still-dirty branches are never deleted; the human decides their fate. */
    kept: string[];
}
/** Archive-time cleanup: remove merged and clean copies, keep branches with unlanded or uncommitted work. */
export declare function cleanupTeamWorktrees(workspace: string, stateRoot: string, teamId: string): Promise<WorktreeCleanup>;
/**
 * Windows rejects a path over 260 characters unless the Win32 long-path prefix
 * is used, and Node's fs calls go straight to the ANSI API. A deep
 * `node_modules` tree is exactly where a shallow removal stops halfway.
 */
/** Exported for tests: three shapes (already-prefixed, UNC, plain absolute). */
export declare function win32LongPath(path: string): string;
/** Exported for tests: the first `rm` can die on a deep path, the long-path form finishes it. */
export declare function removeDirectoryTree(dir: string): Promise<void>;
export type WorktreeDirStatus = 'deleted' | 'skipped' | 'failed';
export interface WorktreeDirRemoval {
    status: WorktreeDirStatus;
    path: string;
    reason?: string;
}
/**
 * How a failed `readdir` of the team's copy root is reported. Only "there is no
 * directory here" is a success-with-nothing-to-do; every other errno means the
 * copies are still on disk, and calling that "no worktree directory" would tell
 * a captain the space was reclaimed when it was not.
 */
export declare function classifyWorktreeRootFailure(root: string, error: unknown): WorktreeDirRemoval;
/**
 * Archive-time hard cleanup of the team's worktree root. `cleanupTeamWorktrees`
 * only removes copies it can prove merged and clean; anything it leaves behind
 * (a removal that died partway on a long path, or a copy that lost `.git` when
 * git pruned the worktree record) used to stay on disk forever at 0.5-1.6 GB
 * per team. This reclaims those plain copies.
 *
 * A copy that still carries `.git` is a live worktree and is never force
 * removed here: `git worktree remove --force` deletes modified and untracked
 * files without a trace, which would undo the very decision cleanupTeamWorktrees
 * just made to keep that copy. Such a copy is skipped — uncommitted work or an
 * unmerged branch both count — and its name is reported back. When anything is
 * preserved the root is left standing, so a preserved copy never takes a plain
 * leftover with it; the human then decides.
 *
 * Total on purpose — it reports deleted / skipped / failed instead of throwing,
 * so a failed cleanup can never block the archive that already succeeded.
 */
export declare function removeWorktreeTeamDir(workspace: string, stateRoot: string, teamId: string, remove?: (dir: string) => Promise<void>): Promise<WorktreeDirRemoval>;
