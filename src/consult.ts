/**
 * Slice C: consult-envelope context filtering and budget/cancel/trace evaluation.
 *
 * Pure functions only — no I/O, no team mutation. The mailbox and tools layers
 * call these to decide what a member sees and when a consult must terminate.
 * @module dsh-agent-teams/consult
 */

import type { ConsultBudget, ConsultCancel, ConsultEnvelope, ConsultResult, ConsultTrace, TeamMessage, TeamState, TeamTask } from './types.ts'

/** Parse a `taskId:attempt` reference; the attempt is optional (`taskId`). */
export function parseConsultReference(reference: string): { taskId: string; attempt?: number } | undefined {
  const separator = reference.lastIndexOf(':')
  if (separator === -1) {
    return reference.trim() === '' ? undefined : { taskId: reference }
  }
  if (separator === 0) return undefined
  const taskId = reference.slice(0, separator)
  const raw = reference.slice(separator + 1)
  if (taskId.trim() === '') return undefined
  if (raw.trim() === '') return undefined
  const attempt = Number(raw)
  if (!Number.isSafeInteger(attempt) || attempt < 0) return undefined
  return { taskId, attempt }
}

/** The tasks a consult envelope points at, in reference order. */
export function consultReferencedTasks(team: TeamState, envelope: ConsultEnvelope): TeamTask[] {
  const seen = new Set<string>()
  const tasks: TeamTask[] = []
  for (const reference of envelope.references) {
    const parsed = parseConsultReference(reference)
    if (parsed === undefined) continue
    const task = team.tasks.find(candidate => candidate.id === parsed.taskId)
    if (task === undefined || seen.has(task.id)) continue
    seen.add(task.id)
    tasks.push(task)
  }
  return tasks
}

/**
 * Filter a member's mail down to what a consult envelope declares in scope:
 * mail about a referenced task, or mail sent by the consult caller. A message
 * about nothing the envelope references is dropped, which is the whole point —
 * a consult sees its own evidence, not the recipient's whole inbox.
 */
export function filterConsultMessages(team: TeamState, envelope: ConsultEnvelope, recipient: string, messages: readonly TeamMessage[]): TeamMessage[] {
  const referenced = new Set(consultReferencedTasks(team, envelope).map(task => task.id))
  return messages.filter((message) => {
    if (message.discardedAt !== undefined) return false
    if (message.to !== recipient) return false
    if (message.taskId !== undefined && referenced.has(message.taskId)) return true
    if (message.sourceTaskId !== undefined && referenced.has(message.sourceTaskId)) return true
    return false
  })
}

/** Shape of one tool invocation carried inside a consult's filtered context. */
export interface ConsultToolCall {
  name: string
  allowed: boolean
}

/**
 * Filter tool calls down to those the consult's declared policy set permits.
 * Anything outside `allowedNames` is dropped rather than surfaced; the caller
 * records the dropped names so the trace can say why.
 */
export function filterConsultToolCalls(toolCalls: readonly ConsultToolCall[], allowedNames: readonly string[]): { kept: ConsultToolCall[]; dropped: string[] } {
  const allowed = new Set(allowedNames)
  const kept: ConsultToolCall[] = []
  const dropped: string[] = []
  for (const call of toolCalls) {
    if (allowed.has(call.name)) kept.push(call)
    else dropped.push(call.name)
  }
  return { kept, dropped }
}

/** Snapshot of a consult's consumption, used to evaluate budget predicates. */
export interface ConsultConsumption {
  turns: number
  tokens?: number
  cost?: number
}

/**
 * The consumption a persisted task has accumulated: attempts for turns and the
 * durable token tally for tokens. `tokens` stays undefined when the task never
 * measured any, so a gate can tell "not measured" from "measured zero".
 * @param task - the consult task.
 */
export function consultConsumptionOf(task: TeamTask): ConsultConsumption {
  return task.tokensConsumed === undefined
    ? { turns: task.attempt ?? 0 }
    : { turns: task.attempt ?? 0, tokens: task.tokensConsumed }
}

/**
 * Evaluate a budget against consumption. A budget without a limit on a
 * dimension never trips on that dimension.
 */
export function evaluateConsultBudget(budget: ConsultBudget, consumed: ConsultConsumption): { exhausted: boolean; reason?: string } {
  if (consumed.turns >= budget.maxTurns) return { exhausted: true, reason: 'turnCount >= maxTurns' }
  if (budget.tokenBudget !== undefined && consumed.tokens !== undefined && consumed.tokens > budget.tokenBudget) return { exhausted: true, reason: 'tokenCount > tokenBudget' }
  if (budget.costBudget !== undefined && consumed.cost !== undefined && consumed.cost > budget.costBudget) return { exhausted: true, reason: 'cost > costBudget' }
  return { exhausted: false }
}

/**
 * Decide whether an unrecoverable condition fires the consult's cancel
 * predicate. `drift` and `author` are advisory reasons recorded in the trace
 * rather than hard stops; `turns`/`tokens`/`cost` come from the consumption
 * tally and are evaluated against the declared predicate text.
 */
export function evaluateConsultCancel(cancel: ConsultCancel | undefined, consumed: ConsultConsumption, signal: { unrecoverableError?: boolean; requestedUnhandledTool?: boolean; driftDetected?: boolean; authorUnknown?: boolean }): boolean {
  const predicate = cancel?.predicate
  if (predicate === undefined || predicate.trim() === '') {
    return signal.unrecoverableError === true || signal.requestedUnhandledTool === true
  }
  if (predicate.includes('unrecoverableError')) return signal.unrecoverableError === true
  if (predicate.includes('requestedUnhandledTool')) return signal.requestedUnhandledTool === true
  if (predicate.includes('driftDetected')) return signal.driftDetected === true
  if (predicate.includes('authorUnknown')) return signal.authorUnknown === true
  return false
}

/**
 * Build the trace record written when a consult closes. The reason code is
 * whatever the caller determined: `normal` for a clean close, or the predicate
 * text / signal that ended it.
 */
export function buildConsultTrace(envelope: ConsultEnvelope, reasonCode: string, overrides: Partial<Pick<ConsultTrace, 'parentSession' | 'childAttempt' | 'profileDigest' | 'toolDigest'>> = {}): ConsultTrace {
  const trace: ConsultTrace = { ...envelope.trace, reasonCode }
  if (overrides.parentSession !== undefined) trace.parentSession = overrides.parentSession
  if (overrides.childAttempt !== undefined) trace.childAttempt = overrides.childAttempt
  if (overrides.profileDigest !== undefined) trace.profileDigest = overrides.profileDigest
  if (overrides.toolDigest !== undefined) trace.toolDigest = overrides.toolDigest
  return trace
}

/** Stable reason a dispatch-time consult gate refused to start a turn. */
export type ConsultGateReason = 'normal' | 'invalidEnvelope' | 'turnExceeded' | 'tokenExceeded' | 'deadlineExceeded'

/** Verdict of the dispatch-time consult gate. */
export interface ConsultGateResult {
  readonly ok: boolean
  readonly reasonCode: ConsultGateReason
  readonly detail?: string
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
export function consultDispatchGate(
  envelope: ConsultEnvelope | undefined,
  consumed: ConsultConsumption,
  now: number = Date.now(),
): ConsultGateResult {
  if (envelope === undefined) return { ok: true, reasonCode: 'normal' }
  if (envelope.version !== '0.1.0') {
    return { ok: false, reasonCode: 'invalidEnvelope', detail: `unsupported envelope version ${JSON.stringify(envelope.version)}` }
  }
  if (!Number.isSafeInteger(consumed.turns) || consumed.turns < 0) {
    return { ok: false, reasonCode: 'invalidEnvelope', detail: 'consumed turn count is not a non-negative integer' }
  }
  if (consumed.tokens !== undefined && (!Number.isSafeInteger(consumed.tokens) || consumed.tokens < 0)) {
    return { ok: false, reasonCode: 'invalidEnvelope', detail: 'consumed token count is not a non-negative integer' }
  }
  const turns = Math.max(0, consumed.turns)
  const budget = evaluateConsultBudget(envelope.budget, { ...consumed, turns })
  if (budget.exhausted) {
    if (budget.reason === 'turnCount >= maxTurns') {
      return { ok: false, reasonCode: 'turnExceeded', detail: `turnCount ${turns} >= maxTurns ${envelope.budget.maxTurns}` }
    }
    if (budget.reason === 'tokenCount > tokenBudget') {
      return { ok: false, reasonCode: 'tokenExceeded', detail: `tokenCount ${consumed.tokens} > tokenBudget ${envelope.budget.tokenBudget}` }
    }
  }
  const deadline = envelope.budget.deadline
  if (deadline !== undefined) {
    const at = Date.parse(deadline)
    if (Number.isNaN(at)) {
      return { ok: false, reasonCode: 'invalidEnvelope', detail: `deadline ${JSON.stringify(deadline)} is not a parseable timestamp` }
    }
    if (now > at) {
      return { ok: false, reasonCode: 'deadlineExceeded', detail: `deadline ${deadline} passed at ${new Date(at).toISOString()}` }
    }
  }
  return { ok: true, reasonCode: 'normal' }
}

/** The task ids an envelope references, in declaration order, without duplicates. */
export function consultReferenceIds(envelope: ConsultEnvelope): string[] {
  const ids: string[] = []
  for (const reference of envelope.references) {
    const parsed = parseConsultReference(reference)
    if (parsed === undefined || ids.includes(parsed.taskId)) continue
    ids.push(parsed.taskId)
  }
  return ids
}

/**
 * The tools a consult envelope lets its member call, or undefined when the
 * envelope declares no `allowedTools`.
 *
 * Team protocol tools are always part of the set: a consult that cannot claim,
 * report on, or message about its own task would deadlock the team rather than
 * stay bounded. Filtering is therefore "narrow what the task may reach", never
 * "stop the member from delivering".
 */
export function consultAllowedTools(envelope: ConsultEnvelope, protocolTools: readonly string[] = []): string[] | undefined {
  const declared = envelope.allowedTools
  if (declared === undefined) return undefined
  const allowed: string[] = []
  for (const name of [...protocolTools, ...declared]) {
    const trimmed = name.trim()
    if (trimmed === '' || allowed.includes(trimmed)) continue
    allowed.push(trimmed)
  }
  return allowed
}

/** The consult's active task for one member, the only source of a live envelope. */
export function consultEnvelopeForMember(team: TeamState, memberName: string): { task: TeamTask; envelope: ConsultEnvelope } | undefined {
  const task = team.tasks.find(candidate => candidate.assignee === memberName
    && candidate.consultEnvelope !== undefined
    && (candidate.status === 'claimed' || candidate.status === 'in_progress'))
  if (task?.consultEnvelope === undefined) return undefined
  return { task, envelope: task.consultEnvelope }
}

/**
 * Render the envelope for the assignment prompt.
 *
 * The member must be told what it may treat as evidence before it sees the
 * evidence, so the scheduler places this block ahead of the dependency results.
 * `unavailable` names referenced tasks that have no completed result yet; saying
 * so is cheaper than letting the member invent their content.
 */
export function consultPromptBlock(envelope: ConsultEnvelope, unavailable: readonly string[] = []): string {
  const references = consultReferenceIds(envelope)
  const budget = envelope.budget
  const limits = [
    `turns <= ${budget.maxTurns}`,
    budget.deadline === undefined ? '' : `deadline ${budget.deadline}`,
    budget.tokenBudget === undefined ? '' : `tokens <= ${budget.tokenBudget}`,
    budget.costBudget === undefined ? '' : `cost <= ${budget.costBudget}`,
  ].filter(limit => limit !== '')
  const cancel = envelope.cancel === undefined ? '' : `\nCancel when: ${envelope.cancel.predicate} (${envelope.cancel.reason})`
  const missing = unavailable.length === 0
    ? ''
    : `\nNot available yet (do not invent content for them): ${unavailable.join(', ')}`
  return [
    `Consult envelope (version ${envelope.version}).`,
    `References — the only input you may treat as evidence: ${references.length === 0 ? '(none)' : references.join(', ')}`,
    `Budget: ${limits.join('; ')}${cancel}`,
    missing === '' ? '' : missing.slice(1),
    'Output schema — your final output must be one JSON object matching this schema:',
    JSON.stringify(envelope.outputSchema),
  ].filter(line => line !== '').join('\n')
}

/** Assemble a consult result from a consumption tally and an optional outcome. */
export function buildConsultResult(envelope: ConsultEnvelope, consumed: ConsultConsumption, outcome: { success: boolean; output?: Record<string, unknown>; error?: string; reasonCode?: string } = { success: false }): ConsultResult {
  return {
    success: outcome.success,
    output: outcome.output,
    error: outcome.error,
    turnsConsumed: consumed.turns,
    tokensConsumed: consumed.tokens,
    costConsumed: consumed.cost,
    trace: buildConsultTrace(envelope, outcome.reasonCode ?? (outcome.success ? 'normal' : 'unrecoverable')),
  }
}