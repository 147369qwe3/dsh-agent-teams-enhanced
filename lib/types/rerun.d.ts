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
/** Re-run every claimed command sequentially in the workspace. */
export declare function rerunCommands(workspace: string, claims: readonly RerunClaim[]): Promise<RerunOutcome[]>;
