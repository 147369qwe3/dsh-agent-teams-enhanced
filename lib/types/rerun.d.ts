export interface RerunClaim {
    command: string;
    status: 'passed' | 'failed';
    exitCode?: number;
}
export interface RerunOutcome {
    command: string;
    /** Actual exit code; null when the command timed out or failed to spawn. */
    exitCode: number | null;
    /** True when the actual outcome matches the member's claim. */
    ok: boolean;
}
/** Per-command ceiling; a hung verify must not hold the team lock forever. */
export declare const RERUN_TIMEOUT_MS = 120000;
export type RerunBase = 'workspace' | 'worktree';
export interface ResolvedRerunCwd {
    /** Absolute directory the commands run in. */
    dir: string;
    /** Which root `relative` is relative to. */
    base: RerunBase;
    /** Normalized directory relative to `base`; empty means the base itself. */
    relative: string;
}
export type RerunCwdResolution = {
    ok: true;
    value: ResolvedRerunCwd;
} | {
    ok: false;
    reason: string;
};
/**
 * Resolve a `rerun_cwd` against a base directory. An absent value keeps the
 * pre-existing behaviour (run at the base root). Everything else fails closed:
 * a missing directory, a file instead of a directory, or a symlink/`..` that
 * escapes the base is reported as a reason the caller rejects the completion.
 */
export declare function resolveRerunCwd(baseDir: string, base: RerunBase, raw: string | undefined): RerunCwdResolution;
/** Re-run every claimed command sequentially in `cwd` (resolved by {@link resolveRerunCwd}). */
export declare function rerunCommands(cwd: string, claims: readonly RerunClaim[]): Promise<RerunOutcome[]>;
