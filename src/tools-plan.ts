/**
 * tools-plan: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */

import { restrictableToolNames } from './harness-compat.ts'
import { reviewEligibilityError } from './quality-gates.ts'
import { collectCompletedDependencyOutputs, formatDependencyOutputs } from './scheduler.ts'
import { CAPTAIN_KEY, appendTaskToolPolicyRejections, isConsultEnvelope, writeTeam } from './state.ts'
import { memberSpawnRelaxableDeny, optionalToolPolicy, requireToolPolicy, resolveMemberToolFilter, resolveTaskToolPolicy } from './tool-policies.ts'
import { type ToolsConfig } from './tools-types.ts'
import { TERMINAL_TASK_STATUSES, type ConsultEnvelope, type TaskToolPolicyRejection, type TeamMember, type TeamState, type TeamTask } from './types.ts'
import { type Context } from '@deepseek-ai/cordis'
import { type Agent } from '@deepseek-ai/dsh-agent'
import { join } from 'node:path'

function isEmptyPlanMember(member: unknown): boolean {
  if (member === undefined || member === null) return true
  if (typeof member !== 'object') return typeof member === 'string' && member.trim() === ''
  return Object.values(member as Record<string, unknown>).every(value =>
    value === undefined || value === null || (typeof value === 'string' && value.trim() === ''))
}

/**
 * Some model gateways materialize optional object parameters instead of
 * omitting them: a call that only passed `profile` arrives carrying
 * `plan: { members: [], tasks: [] }`, or one placeholder member whose every
 * field is blank (issue #234). Such a plan carries no roster, so it must count
 * as an omitted plan —the same invariant issue #99 established for a blank
 * `profile` string (a materialized blank equals "not provided").
 * @param plan - the materialized inline plan argument.
 * @returns whether the plan carries no member content and no task at all.
 */

export function isEmptyInlinePlan(plan: { readonly members?: unknown, readonly tasks?: unknown }): boolean {
  const members = plan.members
  const tasks = plan.tasks
  const emptyMembers = !Array.isArray(members) || members.length === 0 || members.every(member => isEmptyPlanMember(member))
  const emptyTasks = !Array.isArray(tasks) || tasks.length === 0
  return emptyMembers && emptyTasks
}

/**
 * Resolve one member's selected tool policy into the persisted policy id and
 * the immutable effective filter (#59).
 *
 * An unknown id fails here —before the member is written and before any child
 * is created —so a typo can never persist a half-configured member or leave a
 * resumable orphan behind. A member without a policy resolves to `{}`: the
 * previous behavior and record shape stay untouched.
 * @param config - resolved plugin config (declared policies + depth cap).
 * @param captain - the live captain, whose registry view names the host tools.
 * @param policyId - the selected policy id, or undefined for no policy.
 * @returns the member fields to persist (`toolPolicy` + `toolFilter`), or `{}`.
 */

export function memberToolSelection(
  config: ToolsConfig,
  captain: Agent,
  policyId: string | undefined,
): Pick<TeamMember, 'toolPolicy' | 'toolFilter'> {
  if (policyId === undefined) return {}
  const policy = requireToolPolicy(config.toolPolicies, policyId)
  return {
    toolPolicy: policyId,
    toolFilter: resolveMemberToolFilter(policy, {
      maxDepth: config.memberMaxDepth,
      knownTools: restrictableToolNames(captain),
    }),
  }
}

/**
 * Deny names the lenient spawn retry may drop for one member.
 *
 * A member without a policy keeps the built-in #163/#164 recovery path. A
 * policy member may only relax built-in entries the owner did not declare
 * itself (`memberSpawnRelaxableDeny`), and a selected policy id this
 * deployment no longer declares relaxes nothing: the member then fails loud
 * instead of spawning under a different filter.
 * @param config - resolved plugin config.
 * @param member - the member being spawned.
 * @returns the relaxable deny names, or undefined for the legacy default.
 */

export function memberRelaxableDeny(config: ToolsConfig, member: TeamMember): readonly string[] | undefined {
  if (member.toolPolicy === undefined) return undefined
  return memberSpawnRelaxableDeny(optionalToolPolicy(config.toolPolicies, member.toolPolicy), true)
}

/** Validate references and cycles before a staged graph can be saved or run. */

export function validateStagedGraph(team: TeamState, requireRunnable: boolean): void {
  const members = team.members.filter((member) => member.status !== 'removed')
  if (requireRunnable && members.length === 0) throw new Error('add at least one member before approving the plan')
  if (requireRunnable && team.tasks.length === 0) throw new Error('add at least one task before approving the plan')
  const memberNames = new Set(members.map((member) => member.name))
  const taskIds = new Set(team.tasks.map((task) => task.id))
  for (const task of team.tasks) {
    if (task.subject.trim() === '') throw new Error(`task "${task.id}" must have a subject`)
    const terminal = TERMINAL_TASK_STATUSES.includes(task.status)
    // A finished task's assignee is a historical record, not a live binding:
    // removing that member afterwards used to reject every later edit_plan with
    // `assignee "<name>" is not an active member`, so the DAG could no longer be
    // corrected at all. Only work that can still be dispatched needs an active owner.
    if (!terminal && task.assignee !== undefined && task.assignee !== CAPTAIN_KEY && !memberNames.has(task.assignee)) {
      throw new Error(`task "${task.id}" assignee "${task.assignee}" is not an active member`)
    }
    for (const dependency of task.dependencies) {
      if (dependency === task.id) throw new Error(`task "${task.id}" cannot depend on itself`)
      if (!taskIds.has(dependency)) throw new Error(`task "${task.id}" depends on unknown task "${dependency}"`)
    }
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const byId = new Map(team.tasks.map((task) => [task.id, task]))
  const visit = (taskId: string): void => {
    if (visiting.has(taskId)) throw new Error(`task dependency graph contains a cycle at "${taskId}"`)
    if (visited.has(taskId)) return
    visiting.add(taskId)
    for (const dependency of byId.get(taskId)?.dependencies ?? []) visit(dependency)
    visiting.delete(taskId)
    visited.add(taskId)
  }
  for (const task of team.tasks) visit(task.id)
  for (const task of team.tasks.filter(item => !TERMINAL_TASK_STATUSES.includes(item.status))) {
    const error = reviewEligibilityError(team, task)
    if (error !== undefined) throw new Error(`${task.id}: ${error}`)
  }
}

export function memberOpenTask(team: TeamState, memberName: string, exceptTaskId?: string): TeamTask | undefined {
  return team.tasks.find(task => task.id !== exceptTaskId
    && task.assignee === memberName
    && (task.status === 'claimed' || task.status === 'in_progress'))
}

/**
 * Static, fail-closed validation of one task-level tool policy against its
 * member (Slice B). Called at create/assign/reassign/claim boundaries before
 * any durable write: a task may only narrow the member's owner-declared
 * policy, a widening request is refused, and every refusal is appended to the
 * task's append-only trace. Never touches spawn filters or the host runtime.
 * @param config - resolved plugin config (declared tool policies).
 * @param captain - the live captain, whose registry view names the host tools.
 * @param team - the fresh team record (members by name).
 * @param task - the task being validated.
 * @param operation - which boundary is asking.
 * @param memberName - the assignee the task is narrowed against, when known.
 * @param audit - collector for refusals; the caller persists them, because a
 *   refusal must not write team state but must not vanish either.
 */

function validateTaskToolPolicy(
  config: ToolsConfig,
  captain: Agent,
  team: TeamState,
  task: TeamTask,
  operation: TaskToolPolicyRejection['operation'],
  memberName: string | undefined,
  audit: TaskToolPolicyRejection[] = [],
): void {
  const policyId = task.toolPolicy
  if (policyId === undefined) return
  const reject = (reasonCode: TaskToolPolicyRejection['reasonCode'], message: string, requestedExtraTools: string[] = [], member?: string, memberPolicy?: string): Error => {
    const rejection: TaskToolPolicyRejection = {
      at: Date.now(),
      operation,
      reasonCode,
      message,
      ...(member === undefined ? {} : { member }),
      ...(memberPolicy === undefined ? {} : { memberPolicy }),
      taskPolicy: policyId,
      requestedExtraTools,
    }
    task.toolPolicyRejections = [...(task.toolPolicyRejections ?? []), rejection]
    audit.push(rejection)
    return new Error(`task ${task.id} tool policy rejected (${reasonCode}): ${message}`)
  }
  const taskPolicy = optionalToolPolicy(config.toolPolicies, policyId)
  if (taskPolicy === undefined) {
    const available = Object.keys(config.toolPolicies).sort()
    throw reject('TASK_TOOL_POLICY_UNKNOWN',
      `unknown tool policy "${policyId}"${available.length === 0
        ? ' (no toolPolicies are configured in this deployment)'
        : ` (configured: ${available.join(', ')})`}`)
  }
  if (memberName === undefined) {
    // Unassigned narrowing tasks stay pending; claim/assign re-checks against the member.
    if (task.assignee === undefined) return
    memberName = task.assignee
  }
  if (memberName === CAPTAIN_KEY) {
    throw reject('TASK_TOOL_POLICY_CAPTAIN_UNSUPPORTED',
      'a task-level tool policy cannot be applied to the captain; assign the task to a member or remove tool_policy')
  }
  const member = team.members.find((candidate) => candidate.name === memberName && candidate.status !== 'removed')
  if (member === undefined) {
    throw reject('TASK_TOOL_POLICY_ASSIGNEE_REQUIRED',
      `assignee "${memberName}" is not an active member`)
  }
  const memberPolicy = member.toolPolicy === undefined
    ? undefined
    : optionalToolPolicy(config.toolPolicies, member.toolPolicy)
  if (member.toolPolicy !== undefined && memberPolicy === undefined) {
    throw reject('TASK_TOOL_POLICY_MEMBER_UNVERIFIED',
      `member "${member.name}" policy "${member.toolPolicy}" is no longer declared by this deployment`,
      [], member.name, member.toolPolicy)
  }
  const universe = [...(restrictableToolNames(captain) ?? [])]
  const resolved = resolveTaskToolPolicy(memberPolicy, taskPolicy, universe)
  if (!resolved.ok) {
    throw reject(resolved.reasonCode, resolved.message, resolved.extraTools, member.name, member.toolPolicy)
  }
  // Audit-only: the resolved intersection is recorded nowhere durable because
  // the spawn filter stays the single authority at runtime.
}

/**
 * Validate a task-level tool policy and make a refusal survive the throw.
 *
 * `validateTaskToolPolicy` cannot write anything itself — it runs before
 * `writeTeam`, and a refusal must leave `team.json` byte-for-byte unchanged.
 * It therefore collects refusals, and only this wrapper turns them into the
 * team's durable `tool-policy-rejections.jsonl` audit before rethrowing the
 * original error. A failed audit write is logged, not substituted for the
 * refusal: fail-closed stays fail-closed either way.
 * @param ctx - plugin context, for the audit-failure warning.
 * @param stateRoot - resolved absolute state root directory.
 * @param config - resolved plugin config (declared tool policies).
 * @param caller - the agent issuing the boundary operation.
 * @param team - the fresh team record.
 * @param task - the task being validated.
 * @param operation - which boundary is asking.
 * @param memberName - the assignee the task is narrowed against, when known.
 */

export async function validateTaskToolPolicyDurably(
  ctx: Context,
  stateRoot: string,
  config: ToolsConfig,
  caller: Agent,
  team: TeamState,
  task: TeamTask,
  operation: TaskToolPolicyRejection['operation'],
  memberName: string | undefined,
): Promise<void> {
  const audit: TaskToolPolicyRejection[] = []
  try {
    validateTaskToolPolicy(config, caller, team, task, operation, memberName, audit)
  } catch (error: unknown) {
    try {
      await appendTaskToolPolicyRejections(stateRoot, team.id, task.id, audit)
    } catch (auditError: unknown) {
      ctx.logger.warn(`agent-teams: tool-policy refusal audit write failed for ${team.id}/${task.id}: ${String(auditError)}`)
    }
    throw error
  }
}

/**
 * Validate a task-level consult envelope before anything is persisted.
 *
 * The tool parameter stays a loose object: an envelope has nested structures the
 * host schema language cannot express without duplicating the validator. This
 * runs first, so an invalid envelope is refused before `writeTeam` and a bad
 * record can never reach `team.json`, where `isTeamTask` would later reject the
 * whole team on reload.
 * @param value - the raw `consult_envelope` argument.
 */

export function requireConsultEnvelope(value: unknown): ConsultEnvelope {
  if (!isConsultEnvelope(value)) {
    throw new Error('consult_envelope is not a valid consult envelope: references (non-empty task ids), outputSchema and budget.maxTurns are required — see docs/consult-envelope-contract.md')
  }
  // A budget the runtime cannot measure is worse than no budget: the envelope
  // would look bounded while nothing enforces the number. `tokenBudget` is
  // measured from the host's per-step usage records; `costBudget` needs
  // per-provider pricing the harness does not expose, so it is refused here
  // instead of being silently ignored at dispatch time.
  if (value.budget.costBudget !== undefined) {
    throw new Error('consult_envelope is not supported with budget.costBudget: the harness exposes token usage but no per-provider pricing, so a cost ceiling cannot be enforced — set budget.tokenBudget instead')
  }
  return value
}

export function taskDetails(team: TeamState, task: TeamTask): string {
  return [task.subject, task.description ?? '',
    `Kind: ${task.kind ?? 'work'}`,
    `Objective: ${task.objective ?? ''}`,
    `In scope: ${(task.inScope ?? []).join(', ')}; Out of scope: ${(task.outOfScope ?? []).join(', ')}`,
    `Acceptance: ${(task.acceptance ?? []).join('; ')}`,
    `Verify: ${(task.verify ?? []).join('; ')}`,
    `Dependency results:\n${formatDependencyOutputs(collectCompletedDependencyOutputs(team.tasks, task.id))}`,
  ].join('\n')
}

/** Captain work is immediate, not a durable scheduler lane: allow one unfinished takeover at a time. */

export function captainOpenTask(team: TeamState, exceptTaskId?: string): TeamTask | undefined {
  return team.tasks.find(task => task.id !== exceptTaskId
    && task.assignee === CAPTAIN_KEY
    && !(task.status === 'pending' && team.controlledRun?.armed
      && team.controlledRun.authorization.executorTarget === 'current_session')
    && !TERMINAL_TASK_STATUSES.includes(task.status))
}

/** Stop every currently-resident member activation for one halted team.
 *
 * Interrupt requests only cancel the member's current model turn and retain its
 * activation. Draining the selected direct children is the stronger lifecycle
 * boundary: it waits for the activation handles to release, so a child cannot
 * keep executing after the captain-chat Stop control has reported success.
 */
/**
 * The live Agent the host admits member operations from.
 *
 * Harness continuable delivery is authorized against the member's durable
 * direct parent (`subagents.authorizeLineage`), which is the session that
 * spawned it —the team's recorded captain. A captain acting from its own fork
 * therefore commands members *through* that session:
 *
 * - while the recorded captain is resident, its Agent is used directly;
 * - while it is cold, this resolves it through the public session controller
 *   (`workspaceRegistry.create` + `sessionController.create` with the existing
 *   session id —attach/resume only: no prompt, no model request, and the
 *   durable `captainSessionId` is never rewritten);
 * - when the composition exposes neither service, or the resume fails, the
 *   operation fails with an explicit bounded error instead of migrating team
 *   ownership to a session the host would reject at delivery time.
 *
 * @param ctx - the plugin context (injects `agents`).
 * @param team - current team state.
 * @param caller - the captain-side session performing the operation.
 * @returns the caller itself, or the live recorded captain session.
 */

