/**
 * qg-guards: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type AcceptanceResult, type ArtifactDigest, type ArtifactScopeGap, type ArtifactSnapshot, type CommandResult, type ReviewFinding, type TaskEvidence, type TaskRevision, type TeamTask } from './types.ts';
import { type QualityCompletionUpdate } from './qg-create-completion.ts';
export declare function isValidFindingLine(value: unknown): value is number;
/** Exact earlier-finding identity used by `resolves`, `withdraws` and `supersedes`. */
export declare function isFindingReference(value: unknown): boolean;
export declare function isReviewFinding(value: unknown): value is ReviewFinding;
export declare function isAcceptanceResult(value: unknown): value is AcceptanceResult;
export declare function isCommandResult(value: unknown): value is CommandResult;
export declare function isTaskRevision(value: unknown): value is TaskRevision;
export declare function isArtifactDigest(value: unknown): value is ArtifactDigest;
export declare function isArtifactScopeGap(value: unknown): value is ArtifactScopeGap;
export declare function isArtifactSnapshot(value: unknown): value is ArtifactSnapshot;
/**
 * Normalize blank optional task fields to omitted ("blank means absent").
 * Blank string scalars are deleted; string lists have blank entries filtered
 * out, and a list that only contained blanks is omitted entirely. Non-blank
 * values and every other field are passed through untouched, so durable-state
 * validation stays strict.
 */
export declare function normalizeBlankOptionalTaskFields<T extends object>(task: T): T;
/**
 * Treat an out-of-contract **numeric** sentinel as absent, including
 * `findings[].line` (contract: `isValidFindingLine`).
 *
 * Only numbers are healed. A value of any other type (`round: "oops"`,
 * `attempt: {}`, `line: "12"`) is left exactly as written and stays a hard,
 * named validation failure, so genuine corruption is never silently swallowed
 * while `-1`-style sentinels — the #188 brick — self-heal. Field order, unknown
 * fields and every in-range value are preserved.
 */
export declare function normalizeSentinelNumericTaskFields<T extends object>(task: T): T;
/** Structured handoff brief: optional non-empty strings plus tool-recorded from/at. */
export declare function isTaskHandoff(value: unknown): boolean;
export declare function hasValidQualityTaskFields(value: Record<string, unknown>): boolean;
/** Plugin-side rerun record: finite at plus a non-empty list of well-formed outcomes. */
export declare function isTaskRerun(value: unknown): boolean;
export declare function isTaskEvidence(value: unknown): value is TaskEvidence;
/** Append observations without mutating the original result or its completion time. */
export declare function appendTaskEvidence(task: TeamTask, input: QualityCompletionUpdate & {
    evidence_note?: string;
}, by: string): boolean;
