/**
 * qg-review-chain: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type AutoCancelReason, type ReviewPolicy, type TaskStatus, type TeamState, type TeamTask } from './types.ts';
export declare const DEFAULT_REVIEW_POLICY: Required<Pick<ReviewPolicy, 'requirementsMinRounds' | 'requirementsMaxRounds' | 'codeMaxRounds' | 'autoExtendRounds' | 'maxRepairAttempts'>>;
export declare function resolveReviewPolicy(policy: ReviewPolicy | undefined): Required<typeof DEFAULT_REVIEW_POLICY> & ReviewPolicy;
export declare function isReviewPolicy(value: unknown): value is ReviewPolicy;
/** Normalize a workspace-relative POSIX path. `undefined` means illegal. */
type ReviewTask = Pick<TeamTask, 'kind' | 'reviewedTaskId' | 'sourceTaskId' | 'assignee'> & {
    /** Absent at plan/creation time; present once the task exists on the board. */
    status?: TeamTask['status'];
    dependencies?: readonly string[];
};
interface WriteChain {
    writes: TeamTask[];
    error?: string;
    /** Task ids that prove the chain invalid; only present alongside `error`. */
    blockedBy?: string[];
}
/**
 * Writes whose authorship disqualifies a reviewer: everything reachable from
 * the review's dependencies plus its explicit link (C2-2). A review that only
 * serialises behind another branch still counts that branch's author as
 * non-independent, even though it does not judge that branch.
 *
 * Validate the entire causal DAG, rather than treating a stopped walk as proof.
 */
export declare function authorLineage(team: TeamState, task: ReviewTask): WriteChain;
/**
 * Writes this gate actually judges and must therefore bind: the explicit
 * `reviewedTaskId`/`sourceTaskId`, its repair chain upward through
 * `sourceTaskId`, and the fix rounds this review actually waited for.
 *
 * Dependency siblings are deliberately excluded. A review of A that merely
 * waits for C used to inherit C's authorship set, so finishing it silently
 * "covered" C and C's attempt was never bound (probe: `dependencies:['A','C']`
 * with `reviewedTaskId:'A'` passed delivery although C was never inspected).
 * A *repair of the judged chain* is different: when the review depends on that
 * repair (the S-BC shape `t1 <- t5(repair) <- t6(verify) <- t4(review of t1)`),
 * it judged the fixed revision, so the repair belongs to the scope it must bind.
 * C3-6 keeps the multi-branch case: only branches the verdict chain names count,
 * and this version adds no multi-target field — other branches need their own
 * review.
 */
export declare function reviewedLineage(team: TeamState, task: ReviewTask): WriteChain;
/**
 * A completed repair in this chain that replaced a failed/cancelled write. The
 * failed record itself is never rewritten (#48, E18); only the delivery
 * decision may rely on the repair that superseded it. A still-active ancestor
 * (pending/claimed/in_progress) is never superseded: its work is not history,
 * and letting a review pass over it would hide an unfinished write.
 */
export declare function supersedingRepair(item: TeamTask, writes: readonly TeamTask[]): TeamTask | undefined;
/** Shared by planning, execution, automatic scheduling and final delivery. */
export declare function reviewEligibilityError(team: TeamState, task: ReviewTask, reviewer?: string | undefined, execution?: boolean): string | undefined;
/**
 * Whether the review's *chain* is permanently dead: a bad target/source linkage,
 * a failed or cancelled dependency with no completed repair behind it, an
 * unknown historical author, or a judged write that already failed or was
 * cancelled and nothing in the chain supersedes it.
 *
 * An ancestor that is merely still running is **not** included. It may finish,
 * so the review is waiting, not doomed, and cancelling it would throw away work
 * that becomes runnable a moment later. Roster troubles (nobody independent, the
 * current owner authored a write) are excluded for the same reason: reassigning
 * fixes those.
 */
export declare function reviewChainDead(team: TeamState, task: ReviewTask): boolean;
/** Structural failure that already doomed a never-started verdict chain. */
export interface VerdictChainFailure {
    code: AutoCancelReason['code'];
    reason: string;
    blockedBy: string[];
}
/** One never-started verdict task the plugin cancelled, with its reason. */
export interface OrphanVerdictCancellation {
    taskId: string;
    kind: 'review' | 'verification';
    reason: AutoCancelReason;
}
/**
 * The terminal fact that makes a never-started review/verification chain
 * impossible to complete, or `undefined` when it can still run. Mirrors
 * `reviewChainDead` and applies the same structural test to verification: a
 * chain that already lost a judged write, a dependency or its authorship can
 * never become ready.
 *
 * Still-running ancestors, roster troubles and a failed write already covered by
 * a pending/completed repair are NOT terminal facts: those tasks are waiting or
 * fixable and must not be auto-cancelled.
 */
export declare function verdictChainFailure(team: TeamState, task: TeamTask): VerdictChainFailure | undefined;
/**
 * Deterministically cancel never-started verdict tasks whose chain is already
 * dead: `pending`, attempt 0, not handoff-quiescing, kind review/verification,
 * and `verdictChainFailure` names a terminal fact with no live repair ahead of
 * it. Running, already-attempted, waiting-on-live-upstream and repaired tasks
 * are left exactly as they are. Dependencies are never rewritten: downstream
 * pending work is the captain's to replan through `edit_plan`.
 *
 * Mutates the in-memory team only; the caller persists it under its lock.
 */
export declare function cancelOrphanVerdictTasks(team: TeamState, now?: number): OrphanVerdictCancellation[];
/** Read-only, actionable scheduling diagnostic; never rotates an attempt. */
export declare function reviewBlocker(team: TeamState, task: TeamTask): string | undefined;
export declare function reviewedTargetOf(team: TeamState, task: TeamTask): TeamTask | undefined;
/**
 * Bind a closing verdict to the revision it judged: the target's execution
 * generation plus the bytes of the paths it changed. Without this a `pass` is
 * only a task record, and delivery cannot tell that the reviewed bytes were
 * edited or deleted afterwards. `gaps` carries the parts of the reviewed scope
 * that could not be enumerated, `scope` the patterns it bound, and
 * `duringDrift` any change observed between claim and close — partial or
 * moving coverage is never read as complete.
 */
export declare function repairCoversDependency(tasks: readonly TeamTask[], task: TeamTask, dependencyId: string, 
/** Repair statuses that count as covering; default: only a completed repair is proof. */
accepted?: readonly TaskStatus[]): boolean;
/**
 * Dependencies still owed, ignoring a failed write a completed repair already
 * replaced. Equivalent to `unsatisfiedDependencies` for every other case.
 */
export declare function pendingWriteDependencies(tasks: readonly TeamTask[], task: TeamTask): string[];
export declare function lineageRoot(team: TeamState, task: TeamTask): string | undefined;
/**
 * Does `candidate` cover `prior`'s evidence? A later sound verdict that either
 * depends on the prior gate or judges the same artifact lineage supersedes it,
 * so a legitimately changed revision does not block delivery forever behind an
 * old snapshot.
 */
export declare function supersedes(team: TeamState, candidate: TeamTask, prior: TeamTask): boolean;
export {};
/** Paths whose current bytes decide whether recorded verdicts and orders hold. */
