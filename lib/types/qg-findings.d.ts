/**
 * qg-findings: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type RepairScopeBasis, type ReviewFinding, type TeamState, type TeamTask } from './types.ts';
export declare function findingRevision(finding: ReviewFinding): string;
export declare function recordFindingHistory(task: TeamTask, findings: readonly ReviewFinding[], actor: string): void;
export declare function unresolvedFindings(task: TeamTask): ReviewFinding[];
export interface FindingRecord {
    taskId: string;
    attempt: number | undefined;
    finding: ReviewFinding;
    revision: string;
}
/** Stable unresolved source records; a newer attempt never erases an older finding. */
export declare function findingRecords(team: TeamState, validResolution?: (source: FindingRecord, review: TeamTask) => boolean): FindingRecord[];
/** Repair source: the implementation / previous successful artifact. */
export interface RepairScope {
    scope?: string[];
    basis: RepairScopeBasis;
}
/**
 * Derive an auto-generated repair task's `inScope` from the implementation it
 * repairs, not from the reviewing text (iteration-trial finding, hardened by
 * REVIEW-BINDING F4).
 *
 * `finding.file` records where a problem was OBSERVED; `requiredFix` is prose
 * written for a human. Parsing that prose for paths kept producing audits that
 * demanded — or forbade — files the fix never touched ("console/stream write"
 * became a "path"), so a contract built from it could contradict itself. The
 * write this repair is fixing already recorded the truth in `changedPaths`,
 * including build output, so that list is the scope. Directory patterns the
 * source already declared are kept only when they actually cover a recorded
 * change, which keeps the audit shape familiar without inventing coverage.
 *
 * A finding's `file` never widens the scope: a cited path the repaired
 * revision did not change is either untouched by this repair or belongs to a
 * different change, and demanding it here would hand the member a write it was
 * never authorised to make. Such findings are excluded with the reason
 * (see {@link citedOutsideScope}).
 *
 * Fallbacks, in order:
 * 1. `changedPaths` of the repaired implementation (normal case);
 * 2. the source task's `inScope`, unchanged from the legacy generator.
 */
export declare function repairScopeFromRevision(source: TeamTask | undefined, findings: readonly ReviewFinding[]): RepairScope;
/**
 * Findings whose own `file` is outside the derived repair scope. The fix did
 * not touch that path, so requiring it would widen the write surface beyond the
 * revision under repair; they are surfaced as `excludedFindingIds`/`nonGoals`
 * for the captain instead of silently dropped.
 */
export declare function citedOutsideScope(findings: readonly ReviewFinding[], scope: readonly string[] | undefined): ReviewFinding[];
/**
 * Every workspace-relative path one finding actually cites: its own `file`.
 * `requiredFix` is prose and is never parsed for paths any more.
 */
export declare function findingDerivedPaths(finding: ReviewFinding): string[];
/**
 * Findings whose observed file is default-excluded. They cannot become an
 * honest repair contract (see {@link repairScopeFromRevision}), so they are
 * surfaced to the captain instead of silently disappearing or dead-locking a
 * member. A finding with no `file` is NOT excluded: it falls back to the judged
 * task's own scope, exactly as before.
 */
export declare function excludedFindingsOf(findings: readonly ReviewFinding[]): ReviewFinding[];
/** Captain-only amendment payload: replacement values for contract fields. */
/** Remove drifting line anchors from generated contract text. */
export declare function stripLineAnchors(text: string): string;
/**
 * Acceptance items derived from a failed verification: the concrete failures
 * the member must resolve. A verification carries no review findings, so the
 * generator uses the evidence the task itself recorded.
 */
