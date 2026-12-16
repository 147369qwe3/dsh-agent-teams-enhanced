import type { TeamState } from './types.ts';
/**
 * Why a team that reports `phase: running` is not actually running.
 *
 * Three incidents in two days looked identical to the reader: the team panel
 * said running, every member read idle, and a task sat pending for hours. The
 * causes were different each time (a disposed member session whose wake-up was
 * swallowed, a captain-owned task nobody could claim, a dependency that never
 * finished), and no surface distinguished them. This module computes the reasons
 * from state that already exists, so `agent_teams_status` can say "this task is
 * ready and cannot start, because …" instead of printing another pending row.
 */
export interface StallDiagnostic {
    /** The ready task that cannot start. */
    task: string;
    /** The computed reason, in the words the captain needs to act on. */
    reason: string;
    /**
     * `stalled` — nothing will change without an action;
     * `waiting` — a dispatch has not happened yet, but nothing is broken.
     */
    kind: 'stalled' | 'waiting';
}
export interface StallReport {
    /** True when at least one ready task cannot start for a reason that needs action. */
    stalled: boolean;
    /** One entry per pending task whose dependencies are already satisfied. */
    diagnostics: StallDiagnostic[];
    /** The shortest actionable next step, when one exists. */
    hint?: string;
}
/**
 * Compute the stall report for a team.
 *
 * A task only qualifies once its dependencies are satisfied *by the rule the
 * dispatcher uses*: `pendingWriteDependencies` ignores a failed prerequisite
 * only when a completed repair replaced it. Treating every terminal status as
 * satisfied made a task whose dependency failed without a repair look ready,
 * and it was then reported as stalled for the wrong reason.
 * @param team - the persisted team state (read-only).
 * @param captainKey - the assignee value that means "the captain itself".
 * @returns the report; `stalled` is false for a team with no ready pending work.
 */
export declare function describeStalls(team: Pick<TeamState, 'tasks' | 'members'>, captainKey?: string): StallReport;
