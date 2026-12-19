/**
 * 阶段四②：零信任验收重跑（学 goal-loop 的门控自检，只搬这一个机制）。
 * 团队开启 rerun_checks 后，verification 任务交活时插件自己在工作区
 * 重跑 commandsRun，实际结果与成员自报对不上即打回。默认关闭，行为不变。
 *
 * The commands do not have to run at the workspace root: `rerun_cwd` (team
 * default, per-task override) names a workspace-relative directory such as a
 * monorepo package. The directory is resolved against whichever base the stage
 * is bound to (the shared workspace, or the member worktree before landing) and
 * must stay inside it — a symlink that escapes the base is refused rather than
 * silently reading files outside the team's tree.
 */
import { spawn } from 'node:child_process';
export interface RerunClaim {
    command: string;
    status: 'passed' | 'failed' | 'not_run' | 'blocked';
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
/**
 * Accepted range for a team's `rerun_timeout_ms` override. The floor keeps a
 * budget from silently disabling the rerun, and the ceiling keeps one slow check
 * from holding the team lock for an unbounded time.
 */
export declare const RERUN_TIMEOUT_MIN_MS = 5000;
export declare const RERUN_TIMEOUT_MAX_MS = 900000;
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
/** A failed tree cleanup must stop the caller before another command can run. */
export declare class RerunCleanupError extends Error {
}
/** @internal Test-only process hooks keep timeout cleanup failures deterministic. */
export interface RerunRuntime {
    platform: NodeJS.Platform;
    spawn: typeof spawn;
    kill: typeof process.kill;
    commandTimeoutMs?: number;
    cleanupTimeoutMs?: number;
}
/**
 * Clamp a caller-supplied per-command budget. Slow but honest checks (a full
 * `node --test` spawns a verifier per negative case and can legitimately take
 * minutes) used to fail as `exit=timeout/spawn-failure` with no way to raise the
 * limit, which made a correct result reportable only by shrinking the contract.
 */
export declare function resolveRerunTimeout(timeoutMs: number | undefined): number;
/** Re-run every claimed command sequentially in `cwd` (resolved by {@link resolveRerunCwd}). */
export declare function rerunCommands(cwd: string, claims: readonly RerunClaim[], timeoutMs?: number, runtime?: RerunRuntime): Promise<RerunOutcome[]>;
