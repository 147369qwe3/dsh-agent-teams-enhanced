/**
 * qg-contract: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type TaskRevision, type TeamState, type TeamTask } from './types.ts';
export declare const DEFAULT_REVIEW_ACCEPTANCE: readonly ["The latest implementation meets the user goal", "No unresolved blocker or high findings"];
export declare const DEFAULT_REVIEW_OBJECTIVE = "Review whether the latest implementation satisfies the user goal";
export interface ContractAmendmentInput {
    scopeSyntax?: import('./workflow-types.ts').ScopeSyntax;
    objective?: string;
    acceptance?: string[];
    verify?: string[];
    inScope?: string[];
    outOfScope?: string[];
    verifyWrites?: string[];
    rerunCwd?: string;
}
export interface AmendTaskContractResult {
    ok: boolean;
    error?: string;
    task?: TeamTask;
    revision?: TaskRevision;
}
/**
 * Controlled contract amendment (the pure rule; tooling keeps it
 * captain-only). When a quality contract is wrong — a verify command that
 * cannot pass, an inScope that forbids the file the objective names — the
 * worker has no honest completion and either dead-locks or games the gate.
 * Instead the captain may fix the contract mid-flight: every amendment is
 * recorded on the task as a {@link TaskRevision} (previous values + reason),
 * and once a review/requirements task has passed judgment on this task the
 * contract is frozen. Amendments replace whole fields (lists are full
 * replacements, not deltas); the implementer re-reads the amended contract
 * before its next quality gate. Completion gates need no special casing:
 * they read the task's current fields, so they naturally evaluate the
 * amended contract.
 */
export declare function amendTaskContract(team: TeamState, task: TeamTask, input: ContractAmendmentInput, by: string, reason: string): AmendTaskContractResult;
export declare function looksLikeGateTestContract(value: string | undefined): boolean;
export declare function sanitizeReviewObjective(value: string | undefined, fallback?: string): string;
export declare function sanitizeReviewAcceptance(values: readonly string[] | undefined): string[];
export interface ContractCoherenceInput {
    kind?: string;
    scopeSyntax?: import('./workflow-types.ts').ScopeSyntax;
    objective?: string;
    description?: string;
    inScope?: string[];
    outOfScope?: string[];
    acceptance?: string[];
    verify?: string[];
    deliverables?: string[];
    verifyWrites?: string[];
    /** Set for contracts the plugin derives itself (auto-generated repairs). */
    generated?: boolean;
}
export interface ContractCoherence {
    conflicts: string[];
    warnings: string[];
}
/**
 * Workspace paths mentioned in prose. The pattern is intentionally narrow:
 * words such as `plan/exit` in normal English stay out unless they match a
 * known file suffix, and URLs (`https://…`), globs and CLI flags are skipped.
 */
export declare function contractPathTokens(text: string): string[];
/**
 * Check a task contract for contradictions before it becomes durable. Returns
 * hard `conflicts` (the caller refuses the create/amend) and `warnings` (the
 * contract is suspicious but legal; recorded on the task for readers).
 */
export declare function validateContractCoherence(team: TeamState | undefined, input: ContractCoherenceInput, selfId?: string): ContractCoherence;
