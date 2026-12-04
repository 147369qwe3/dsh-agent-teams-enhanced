/**
 * qg-verdict: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type ArtifactDigest, type ArtifactScopeGap, type TeamState, type TeamTask } from './types.ts';
import { type DeliveryAudit } from './qg-delivery.ts';
import { type ArtifactDriftDetail } from './qg-drift.ts';
export interface ReviewBinding {
    artifacts: readonly ArtifactDigest[];
    gaps?: readonly ArtifactScopeGap[];
    scope?: readonly string[];
    duringDrift?: readonly string[];
}
export declare function bindReviewToRevision(team: TeamState, task: TeamTask, binding: ReviewBinding): TeamTask;
/**
 * Scope a verdict must bind, accumulated **per judged write** so that the
 * binding side and the checking side agree.
 *
 * An earlier version returned either every `changedPaths` in the lineage or,
 * when none existed, every `inScope`; per-write accumulation was missing. Once a
 * repair recorded `changedPaths`, an ancestor that failed without recording any
 * still owed its declared scope, and the coverage check demanded it — so a
 * directory or single-file `inScope` on a failed ancestor could never be
 * satisfied and the remedy the blocker suggested (re-review) could never
 * succeed (F1).
 *
 * Only `reviewedLineage` is walked. Ordering dependencies are not judged by
 * this review, so their bytes must not enter the binding: otherwise a review
 * that merely serialises behind another branch is invalidated the moment that
 * branch legitimately changes, and its own attempt is re-read against bytes it
 * never claimed to judge (F3).
 */
export declare function verdictScopePatterns(team: TeamState, task: TeamTask): string[];
/**
 * Writes whose completion cannot be read off a dependency edge: a `failed` or
 * `cancelled` write never reaches `completed`, so a repair that fixes it records
 * the causal edge in `sourceTaskId` instead (see `planQualityFollowUp`). When a
 * completed repair in this task's own chain already covers that write, the
 * dependency is history — the same rule `supersedingRepair` applies inside a
 * review chain. Without this, a review created while the ancestor was still open
 * becomes permanently unclaimable the moment the ancestor fails (F4/TOCTOU).
 */
export declare function verdictDrift(team: TeamState, item: TeamTask, audit: DeliveryAudit): ArtifactDriftDetail[];
/**
 * Every completed verdict that claims to cover the current revision but no
 * longer does.
 *
 * A drifted review/requirements pass is the delivery evidence itself, so it
 * blocks — unless a later sound verdict covers the same lineage, which is the
 * normal shape of `pass → repair → new pass` and must converge instead of
 * blocking forever behind an old snapshot. A drifted `verification` is only a
 * warning: a later repair legitimately supersedes it, but never silently.
 * A verdict that predates content binding is reported as an unauditable gap
 * rather than being read as a pass over the current bytes.
 */
/** One audited verdict observation, attributed to the task that carries it. */
export interface VerdictAuditNote {
    taskId: string;
    /**
     * `blocker` when this pass is the delivery evidence itself, `warning` when a
     * later sound verdict supersedes it or when it is an intermediate gate.
     */
    level: 'blocker' | 'warning';
    message: string;
}
/**
 * Audit every completed verdict against the current revision (issue #161).
 *
 * A drifted review/requirements pass is the delivery evidence itself, so it
 * blocks — unless a later sound verdict covers the same lineage, which is the
 * normal shape of `pass → repair → new pass` and must converge instead of
 * blocking forever behind an old snapshot. A drifted `verification` or a
 * superseded pass is reported as a warning: a later repair legitimately
 * supersedes it, but never silently. A verdict that predates content binding
 * is reported as an unauditable gap rather than being read as a pass over the
 * current bytes.
 */
export declare function verdictAuditNotes(team: TeamState, audit?: DeliveryAudit): VerdictAuditNote[];
/**
 * Does this verdict hold a real, complete, still-matching record of the bytes
 * it judged? Attempt drift, an incomplete scope, or a workspace that moved
 * while the gate was open all disqualify it.
 */
export declare function bindsRecordedRevision(team: TeamState, item: TeamTask, audit: DeliveryAudit): boolean;
export declare function verdictBindingIssues(team: TeamState, audit: DeliveryAudit): {
    blockers: string[];
    warnings: string[];
};
/** Staleness of one auto-generated work order against the current workspace. */
