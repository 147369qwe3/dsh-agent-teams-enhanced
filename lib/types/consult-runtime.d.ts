/**
 * Slice C: runtime enforcement of a consult envelope's tool boundary.
 *
 * The pure decision lives in `./consult.ts`; this module only holds the
 * process-local state that turns that decision into a tool-call guard. A guard
 * is synchronous by host contract (`ToolGuard`), so it cannot read team state on
 * each call; instead the scheduler publishes the limit for the live attempt and
 * withdraws it when the attempt ends.
 * @module dsh-agent-teams/consult-runtime
 */
import type { Agent } from '@deepseek-ai/dsh-agent';
/** One live consult boundary, published per member attempt. */
export interface ConsultToolLimit {
    /** Resolved absolute state root, so a denial can be traced without team reads. */
    readonly stateRoot: string;
    readonly teamId: string;
    readonly taskId: string;
    readonly attempt: number;
    /** Tool names the member may call while this attempt is live. */
    readonly allowed: ReadonlySet<string>;
}
/** The event count where this member's next usage sample starts, if known. */
export declare function consultUsageBaseline(agentId: string): number | undefined;
/** Move one member's usage watermark forward. */
export declare function setConsultUsageBaseline(agentId: string, eventCount: number): void;
/** Forget one member's usage watermark (member gone, or a deliberate reset). */
export declare function clearConsultUsageBaseline(agentId: string): void;
/**
 * Publish (or replace) the tool boundary for one member agent.
 * @param agentId - the member agent the boundary covers.
 * @param limit - the boundary; `allowed` must already include protocol tools.
 */
export declare function setConsultToolLimit(agentId: string, limit: ConsultToolLimit): void;
/**
 * Withdraw one member's boundary.
 * @param agentId - the member agent to clear.
 * @param taskId - when given, clear only if the live limit names this task, so a
 *   late cleanup cannot remove a newer attempt's boundary.
 */
export declare function clearConsultToolLimit(agentId: string, taskId?: string): void;
/** The live boundary for an agent, if any (read-only view for tests and status). */
export declare function consultToolLimitOf(agentId: string): ConsultToolLimit | undefined;
/** Every live boundary currently published (tests, diagnostics). */
export declare function consultToolLimits(): ReadonlyMap<string, ConsultToolLimit>;
/**
 * The denial reason for one call, or undefined when the call is allowed.
 *
 * Denying is the entire filtering mechanism for tool arguments and results:
 * a refused call has neither arguments nor a result to carry forward, and the
 * denial itself is recorded so the boundary stays auditable.
 * @param agentId - the calling agent.
 * @param toolName - the tool the model asked for.
 */
export declare function consultToolGuardReason(agentId: string, toolName: string): string | undefined;
/**
 * Install the consult tool guard on one member agent scope.
 *
 * The host evaluates guards monotonically after `tools/pre-execute`, so an
 * allowed call still passes every policy that was already in force; this guard
 * can only narrow. The returned disposer removes it.
 * @param agent - the member agent whose calls are bounded.
 * @returns disposal for the guard registration.
 */
export declare function installConsultToolGuard(agent: Agent): () => void;
