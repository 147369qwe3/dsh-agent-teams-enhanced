/**
 * qg-kinds: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type FindingSeverity, type ReviewVerdict, type TaskKind, type TaskStatus, type TeamTask } from './types.ts';
export declare const QUALITY_KINDS: readonly TaskKind[];
export declare const WRITE_KINDS: readonly TaskKind[];
export declare const OPEN_STATUSES: readonly TaskStatus[];
export declare function taskKindOf(task: Pick<TeamTask, 'kind'> | undefined): TaskKind;
export declare function isQualityKind(kind: TaskKind | undefined): boolean;
export declare const OPEN_FOLLOW_UP_STATUSES: readonly TaskStatus[];
export declare const VERDICT_KINDS: readonly TaskKind[];
/** Kinds whose completion is a verdict about a revision. */
export declare function isVerdictKind(kind: TaskKind | undefined): boolean;
export declare const FOLLOW_UP_VISIBLE_STATUSES: readonly TaskStatus[];
/**
 * Does a repair exist that addresses this failed gate's findings? The causal
 * link can be recorded three ways, and all of them count: the repair's
 * declared source, an explicit dependency edge on the failed gate, or the
 * finding ids the repair was opened for (issue #175A — the transcript edge
 * used to be invisible to the graph, so delivery reported
 * `failed without a follow-up repair` for loops that were already closed).
 */
export declare function isTaskKind(value: unknown): value is TaskKind;
export declare function isReviewVerdict(value: unknown): value is ReviewVerdict;
export declare function isFindingSeverity(value: unknown): value is FindingSeverity;
