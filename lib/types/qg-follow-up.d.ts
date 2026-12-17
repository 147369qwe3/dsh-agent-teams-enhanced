/**
 * qg-follow-up: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type RepairScopeBasis, type TaskKind, type TeamState, type TeamTask } from './types.ts';
/** An explicit zero keeps legacy callers/tests able to request the old hard stop. */
export declare const DEFAULT_AUTO_EXTEND_ROUNDS: number;
export interface PlannedFollowUpTask {
    id?: string;
    kind: TaskKind;
    subject?: string;
    description?: string;
    assignee?: string;
    dependencies?: string[];
    round?: number;
    objective?: string;
    inScope?: string[];
    outOfScope?: string[];
    acceptance?: string[];
    verify?: string[];
    sourceTaskId?: string;
    sourceFindingIds?: string[];
    findingSourceTaskIds?: string[];
    reviewedTaskId?: string;
    /** Findings refused as contract material: default-excluded or cited outside the repaired scope. */
    excludedFindingIds?: string[];
    nonGoals?: string[];
    /** Where a generated repair's inScope came from; recorded on the task. */
    scopeBasis?: RepairScopeBasis;
    /**
     * Paths whose current bytes the generated contract was derived from. The
     * caller snapshots them so the work order can later be marked stale.
     */
    contractPaths?: string[];
}
export interface PlanQualityFollowUpResult {
    created: PlannedFollowUpTask[];
    tasks: PlannedFollowUpTask[];
    escalated?: boolean;
    status?: 'escalated';
    /** Why the automatic loop stopped; surfaced to the captain. */
    reason?: string;
    /** Findings that were refused as contract material (default-excluded paths). */
    excludedFindings?: string[];
}
export interface CoverageRow {
    goal_item: string;
    task_ids: string[];
    status: 'missing' | 'in_progress' | 'passed' | 'blocked';
    evidence?: string;
}
export interface PlanQualityFollowUpOptions {
    /**
     * Deprecated and unused: a finding's prose is no longer parsed for paths, so
     * there is nothing to test for existence. Kept so older callers still type-check.
     */
    pathExists?: (path: string) => boolean;
}
export declare function planQualityFollowUp(team: TeamState, closed: TeamTask): PlanQualityFollowUpResult;
export declare function buildCoverageMatrix(goalItems: readonly string[], tasks: readonly TeamTask[]): CoverageRow[];
