/**
 * qg-delivery: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type ArtifactDigest, type ArtifactScopeGap, type TeamState, type TeamTask } from './types.ts';
export interface DeliveryResult {
    ok: boolean;
    blockers: string[];
    /**
     * Non-blocking observations: gates that legitimately drifted because a later
     * revision superseded them, and generated work orders whose cited files
     * moved on. Delivery is still allowed, but never silently.
     */
    warnings: string[];
}
/**
 * Current workspace bytes handed to the delivery check. The rules stay pure:
 * the caller (which owns the workspace path) reads the digests and passes them
 * in. Omit it when no workspace is available — the attempt-level staleness
 * checks still run, and content checks simply cannot be made.
 */
export interface ScopeEntry {
    path: string;
    present: boolean;
}
export interface DeliveryAudit {
    /** Current bytes of the paths recorded by verdicts and work orders. */
    artifacts?: readonly ArtifactDigest[];
    /**
     * Current contents of the scope patterns recorded verdicts bound. A path that
     * appears here but not in the verdict's recorded artifacts was never
     * reviewed, so a broad scope cannot silently absorb it.
     */
    expandedScope?: readonly ScopeEntry[];
    /**
     * Parts of the *current* read that could not be completed (expansion cap,
     * unreadable directory or file, illegal pattern). A non-empty list means the
     * audit itself is incomplete, so no verdict may be confirmed from it.
     */
    gaps?: readonly ArtifactScopeGap[];
}
export declare function deliveryScopePatterns(team: TeamState): string[];
export declare function deliveryArtifactPaths(team: TeamState): string[];
/**
 * File mtimes carry sub-millisecond precision while task stamps are whole
 * milliseconds, so a file written in the same millisecond as the verdict would
 * otherwise read as "modified after". Only a clearly later write counts;
 * content digests are exact and need no tolerance.
 */
export interface WorkOrderWarning {
    taskId: string;
    message: string;
}
/**
 * Open auto-generated work orders whose cited bytes moved on (issue #174).
 * A repair round's acceptance/inScope is a snapshot of the workspace at
 * finding-generation time; every later round invalidates it, and nothing used
 * to say so — a member following it literally edits the wrong line or redoes
 * work that is already done.
 */
export declare function workOrderWarnings(team: TeamState, current: readonly ArtifactDigest[] | undefined): WorkOrderWarning[];
/** Failed gates with no follow-up at all: work that genuinely remains. */
export declare function unresolvedGates(team: TeamState): TeamTask[];
/**
 * Why this review fails to cover the current revision, or `undefined` when it
 * does. A review must bind every write it judges, not just the last repair's
 * subset; the reason names the offending task/path so the captain knows what to
 * re-review instead of reading one opaque "binding is missing" for every cause
 * (C3-05: delivery blockers must name the uncovered task id).
 */
export declare function reviewCoverageIssue(team: TeamState, review: TeamTask, audit: DeliveryAudit): string | undefined;
/**
 * Whether the quality gate is in play, as a fact about the team rather than a
 * reading of its subjects. Eleven real teams in two days ran 75 tasks, every
 * one kind=work, and each of them looked finished: the count has to be visible
 * where the captain reads status, and a delivery over ungated work must say
 * that nothing was evidence-checked.
 */
export interface QualityGateSummary {
    gates: 'on' | 'off';
    gated_tasks: number;
    work_tasks: number;
    verdicts_on_ungated_tasks?: number;
}
export declare function qualityGateSummary(team: Pick<TeamState, 'tasks'>): QualityGateSummary;
export declare function canDeclareDelivery(team: TeamState, audit?: DeliveryAudit): DeliveryResult;
