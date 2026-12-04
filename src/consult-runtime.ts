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

import type { Agent } from '@deepseek-ai/dsh-agent'
import { appendConsultTrace } from './state.ts'

/** One live consult boundary, published per member attempt. */
export interface ConsultToolLimit {
  /** Resolved absolute state root, so a denial can be traced without team reads. */
  readonly stateRoot: string
  readonly teamId: string
  readonly taskId: string
  readonly attempt: number
  /** Tool names the member may call while this attempt is live. */
  readonly allowed: ReadonlySet<string>
}

const limits = new Map<string, ConsultToolLimit>()
const warnSinks = new Map<string, (message: string) => void>()
/**
 * Session-event watermark each member's next usage sample starts from.
 *
 * Process-local on purpose: it describes the live agent, not the durable team.
 * After a restart the map is empty, and the first idle edge adopts the current
 * length instead of sampling — losing one attempt's measurement is better than
 * silently billing the whole session history to a fresh attempt.
 */
const usageBaselines = new Map<string, number>()

/** The event count where this member's next usage sample starts, if known. */
export function consultUsageBaseline(agentId: string): number | undefined {
  return usageBaselines.get(agentId)
}

/** Move one member's usage watermark forward. */
export function setConsultUsageBaseline(agentId: string, eventCount: number): void {
  usageBaselines.set(agentId, eventCount)
}

/** Forget one member's usage watermark (member gone, or a deliberate reset). */
export function clearConsultUsageBaseline(agentId: string): void {
  usageBaselines.delete(agentId)
}

/**
 * Publish (or replace) the tool boundary for one member agent.
 * @param agentId - the member agent the boundary covers.
 * @param limit - the boundary; `allowed` must already include protocol tools.
 */
export function setConsultToolLimit(agentId: string, limit: ConsultToolLimit): void {
  limits.set(agentId, limit)
}

/**
 * Withdraw one member's boundary.
 * @param agentId - the member agent to clear.
 * @param taskId - when given, clear only if the live limit names this task, so a
 *   late cleanup cannot remove a newer attempt's boundary.
 */
export function clearConsultToolLimit(agentId: string, taskId?: string): void {
  if (taskId !== undefined && limits.get(agentId)?.taskId !== taskId) return
  limits.delete(agentId)
}

/** The live boundary for an agent, if any (read-only view for tests and status). */
export function consultToolLimitOf(agentId: string): ConsultToolLimit | undefined {
  return limits.get(agentId)
}

/** Every live boundary currently published (tests, diagnostics). */
export function consultToolLimits(): ReadonlyMap<string, ConsultToolLimit> {
  return limits
}

/**
 * The denial reason for one call, or undefined when the call is allowed.
 *
 * Denying is the entire filtering mechanism for tool arguments and results:
 * a refused call has neither arguments nor a result to carry forward, and the
 * denial itself is recorded so the boundary stays auditable.
 * @param agentId - the calling agent.
 * @param toolName - the tool the model asked for.
 */
export function consultToolGuardReason(agentId: string, toolName: string): string | undefined {
  const limit = limits.get(agentId)
  if (limit === undefined || limit.allowed.has(toolName)) return undefined
  return `consult envelope for task ${limit.taskId} in team ${limit.teamId} does not allow tool "${toolName}"; allowed here: ${[...limit.allowed].join(', ')}`
}

/**
 * Record a denied call on the team's durable consult trace.
 *
 * The guard is synchronous, so this is fire-and-forget: a failed trace write is
 * warned about but never converts an allowed call into a failed one, and never
 * lets a denied call through.
 */
function recordDenial(limit: ConsultToolLimit, toolName: string, agentId: string): void {
  void appendConsultTrace(limit.stateRoot, limit.teamId, [{
    taskId: limit.taskId,
    attempt: limit.attempt,
    reasonCode: 'toolDenied',
    at: Date.now(),
    detail: `tool "${toolName}" is outside the consult envelope's allowedTools`,
  }]).catch((error: unknown) => {
    warnSinks.get(agentId)?.(`agent-teams: consult denial trace write failed for ${limit.teamId}/${limit.taskId}: ${String(error)}`)
  })
}

/**
 * Install the consult tool guard on one member agent scope.
 *
 * The host evaluates guards monotonically after `tools/pre-execute`, so an
 * allowed call still passes every policy that was already in force; this guard
 * can only narrow. The returned disposer removes it.
 * @param agent - the member agent whose calls are bounded.
 * @returns disposal for the guard registration.
 */
export function installConsultToolGuard(agent: Agent): () => void {
  const scoped = agent.ctx as unknown as {
    tools?: { guard?: (guard: (execution: { agent?: Agent; name: string }) => string | undefined) => () => void }
    logger?: { warn: (message: string) => void }
  }
  const guard = scoped.tools?.guard
  if (typeof guard !== 'function') return () => undefined
  if (scoped.logger !== undefined) warnSinks.set(agent.id, message => scoped.logger!.warn(message))
  let dispose: () => void
  try {
    dispose = guard.call(scoped.tools, (execution) => {
      const caller = execution.agent?.id ?? agent.id
      const reason = consultToolGuardReason(caller, execution.name)
      if (reason === undefined) return undefined
      const limit = limits.get(caller)
      if (limit !== undefined) recordDenial(limit, execution.name, caller)
      return reason
    })
  } catch {
    // A host without guard support keeps the pre-existing behaviour: the
    // envelope still bounds turns, evidence and mail, just not tool calls.
    return () => undefined
  }
  return () => {
    dispose()
    warnSinks.delete(agent.id)
  }
}