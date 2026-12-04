export declare function worktreeBranch(teamId: string, memberName: string): string;
export declare function worktreePath(stateRoot: string, teamId: string, memberName: string): string;
/** The workspace must be a git repository with a clean tree before isolation or landing. */
export declare function assertGitReady(workspace: string): Promise<void>;
/** Idempotent: reuse an existing copy, recreate a missing one from the branch or HEAD. */
export declare function ensureWorktree(workspace: string, stateRoot: string, teamId: string, memberName: string): Promise<string>;
export interface LandResult {
    ok: boolean;
    commit?: string;
    conflicts?: string[];
    reason?: string;
}
/** Merge the member branch into the main workspace. Conflicts abort the merge and keep the branch. */
export declare function landMemberBranch(workspace: string, teamId: string, memberName: string): Promise<LandResult>;
/** Undo a just-made land merge (main tree was verified clean before it). */
export declare function rollbackLand(workspace: string): Promise<void>;
export interface WorktreeCleanup {
    removed: string[];
    /** Unmerged branches are never deleted; the human decides their fate. */
    kept: string[];
}
/** Archive-time cleanup: remove merged copies, keep unmerged branches. */
export declare function cleanupTeamWorktrees(workspace: string, stateRoot: string, teamId: string): Promise<WorktreeCleanup>;
