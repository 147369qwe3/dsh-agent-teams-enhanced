/**
 * Slice C: consult-envelope context filtering and budget/cancel/trace evaluation.
 *
 * Pure functions only — no I/O, no team mutation. The mailbox and tools layers
 * call these to decide what a member sees and when a consult must terminate.
 * @module dsh-agent-teams/consult
 */
import type { ConsultBudget, ConsultCancel, ConsultEnvelope, ConsultResult, ConsultTrace, TeamMessage, TeamState, TeamTask } from './types.ts';
/** Parse a `taskId:attempt` reference; the attempt is optional (`taskId`). */
export declare function parseConsultReference(reference: string): {
    taskId: string;
    attempt?: number;
} | undefined;
/** The tasks a consult envelope points at, in reference order. */
export declare function consultReferencedTasks(team: TeamState, envelope: ConsultEnvelope): TeamTask[];
/**
 * Filter a member's mail down to what a consult envelope declares in scope:
 * mail about a referenced task, or mail sent by the consult caller. A message
 * about nothing the envelope references is dropped, which is the whole point —
 * a consult sees its own evidence, not the recipient's whole inbox.
 */
export declare function filterConsultMessages(team: TeamState, envelope: ConsultEnvelope, recipient: string, messages: readonly TeamMessage[]): TeamMessage[];
/** Shape of one tool invocation carried inside a consult's filtered context. */
export interface ConsultToolCall {
    name: string;
    allowed: boolean;
}
/**
 * Filter tool calls down to those the consult's declared policy set permits.
 * Anything outside `allowedNames` is dropped rather than surfaced; the caller
 * records the dropped names so the trace can say why.
 */
export declare function filterConsultToolCalls(toolCalls: readonly ConsultToolCall[], allowedNames: readonly string[]): {
    kept: ConsultToolCall[];
    dropped: string[];
};
/** Snapshot of a consult's consumption, used to evaluate budget predicates. */
export interface ConsultConsumption {
    turns: number;
    tokens?: number;
    cost?: number;
}
/**
 * The consumption a persisted task has accumulated: attempts for turns and the
 * durable token tally for tokens. `tokens` stays undefined when the task never
 * measured any, so a gate can tell "not measured" from "measured zero".
 * @param task - the consult task.
 */
export declare function consultConsumptionOf(task: TeamTask): ConsultConsumption;
/**
 * Evaluate a budget against consumption. A budget without a limit on a
 * dimension never trips on that dimension.
 */
export declare function evaluateConsultBudget(budget: ConsultBudget, consumed: ConsultConsumption): {
    exhausted: boolean;
    reason?: string;
};
/**
 * Decide whether an unrecoverable condition fires the consult's cancel
 * predicate. `drift` and `author` are advisory reasons recorded in the trace
 * rather than hard stops; `turns`/`tokens`/`cost` come from the consumption
 * tally and are evaluated against the declared predicate text.
 */
export declare function evaluateConsultCancel(cancel: ConsultCancel | undefined, consumed: ConsultConsumption, signal: {
    unrecoverableError?: boolean;
    requestedUnhandledTool?: boolean;
    driftDetected?: boolean;
    authorUnknown?: boolean;
}): boolean;
/**
 * Build the trace record written when a consult closes. The reason code is
 * whatever the caller determined: `normal` for a clean close, or the predicate
 * text / signal that ended it.
 */
export declare function buildConsultTrace(envelope: ConsultEnvelope, reasonCode: string, overrides?: Partial<Pick<ConsultTrace, 'parentSession' | 'childAttempt' | 'profileDigest' | 'toolDigest'>>): ConsultTrace;
/** Stable reason a dispatch-time consult gate refused to start a turn. */
export type ConsultGateReason = 'normal' | 'invalidEnvelope' | 'turnExceeded' | 'tokenExceeded' | 'deadlineExceeded';
/** Verdict of the dispatch-time consult gate. */
export interface ConsultGateResult {
    readonly ok: boolean;
    readonly reasonCode: ConsultGateReason;
    readonly detail?: string;
}
/**
 * Decide whether a task carrying a consult envelope may start (another) turn.
 *
 * This is the runtime half of the contract: the envelope's `maxTurns` bounds how
 * many attempts the task may consume, `tokenBudget` bounds what those attempts
 * spent, and `deadline` bounds when. A refusal must land as a terminal task with
 * a trace line, never as a silent skip — otherwise a consult loops invisibly.
 * @param envelope - the task's envelope; no envelope means nothing to enforce.
 * @param consumed - turns and tokens accumulated by earlier attempts.
 * @param now - epoch millis to judge the deadline against.
 */
export declare function consultDispatchGate(envelope: ConsultEnvelope | undefined, consumed: ConsultConsumption, now?: number): ConsultGateResult;
/** The task ids an envelope references, in declaration order, without duplicates. */
export declare function consultReferenceIds(envelope: ConsultEnvelope): string[];
/**
 * The tools a consult envelope lets its member call, or undefined when the
 * envelope declares no `allowedTools`.
 *
 * Team protocol tools are always part of the set: a consult that cannot claim,
 * report on, or message about its own task would deadlock the team rather than
 * stay bounded. Filtering is therefore "narrow what the task may reach", never
 * "stop the member from delivering".
 */
export declare function consultAllowedTools(envelope: ConsultEnvelope, protocolTools?: readonly string[]): string[] | undefined;
/** The consult's active task for one member, the only source of a live envelope. */
export declare function consultEnvelopeForMember(team: TeamState, memberName: string): {
    task: TeamTask;
    envelope: ConsultEnvelope;
} | undefined;
/**
 * Render the envelope for the assignment prompt.
 *
 * The member must be told what it may treat as evidence before it sees the
 * evidence, so the scheduler places this block ahead of the dependency results.
 * `unavailable` names referenced tasks that have no completed result yet; saying
 * so is cheaper than letting the member invent their content.
 */
export declare function consultPromptBlock(envelope: ConsultEnvelope, unavailable?: readonly string[]): string;
/** Assemble a consult result from a consumption tally and an optional outcome. */
export declare function buildConsultResult(envelope: ConsultEnvelope, consumed: ConsultConsumption, outcome?: {
    success: boolean;
    output?: Record<string, unknown>;
    error?: string;
    reasonCode?: string;
}): ConsultResult;
