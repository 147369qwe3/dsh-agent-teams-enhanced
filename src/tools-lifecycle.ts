/**
 * tools-lifecycle: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */

import { appendTeamEvent, captainSessionOf } from './events.ts'
import { drainMemberChildren } from './harness-compat.ts'
import { appendWriteLifecycle, cancelUnfinishedTask, withTeamLock, writeTeam } from './state.ts'
import { requireFreshCaptainTeam, teamLockKey } from './tools-guards.ts'
import { TERMINAL_TASK_STATUSES, type TeamMember, type TeamState, type TeamTask } from './types.ts'
import { type Context } from '@deepseek-ai/cordis'
import { type Agent } from '@deepseek-ai/dsh-agent'
import { type SessionId } from '@deepseek-ai/dsh-session'
import { join } from 'node:path'

export async function memberOperationParent(ctx: Context, team: TeamState, caller: Agent): Promise<Agent> {
  if (caller.id === team.captainSessionId) return caller
  const resident = ctx.agents.get(team.captainSessionId as SessionId)
  if (resident !== undefined) return resident
  const resumed = await resumeLeadAnchor(ctx, team, caller)
  if (resumed !== undefined) return resumed
  throw new Error(`member operations require the live captain session ${team.captainSessionId} that owns team "${team.name}"; this session is its fork and ${resumeUnavailableReason(ctx, team)}`)
}

/**
 * Best-effort live anchor for scheduler calls: the recorded captain when
 * resident, the resumed one when this composition can attach it, and
 * `undefined` otherwise (the scheduler then keeps its existing
 * registry-only behavior). Never throws, so mutating tools stay usable on
 * compositions without a session controller.
 * @param ctx - the plugin context (injects `agents`).
 * @param team - the team whose recorded captain is the delivery parent.
 * @param caller - the captain-side session performing the operation.
 * @returns the anchor agent when one is live, else undefined.
 */

export async function liveLeadAnchorAgent(ctx: Context, team: Pick<TeamState, 'captainSessionId' | 'name'>, caller: Agent): Promise<Agent | undefined> {
  if (caller.id === team.captainSessionId) return caller
  const resident = ctx.agents.get(team.captainSessionId as SessionId)
  if (resident !== undefined) return resident
  return resumeLeadAnchor(ctx, team as TeamState, caller)
}

/** Why the recorded captain could not be resumed, for one bounded error message. */

function resumeUnavailableReason(ctx: Context, team: TeamState): string {
  const services = optionalTeamServices(ctx)
  if (services.controller === undefined || services.registry === undefined) {
    return 'this composition exposes no session controller to resume it, so add_member, member delivery and member drain are unavailable from the fork'
  }
  return `resuming it through the session controller failed (its workspace is "${team.name}"'s workspace)`
}

/** Public optional services used only to attach the recorded captain session. */

function optionalTeamServices(ctx: Context): {
  controller?: { create?: (request: { sessionId: string; workspaceId: string; agentPreset?: string }) => Promise<unknown> }
  registry?: { create?: (path: string, title?: string) => Promise<{ id: string }> }
} {
  const get = (ctx as unknown as { get?: (name: string) => unknown }).get
  if (typeof get !== 'function') return {}
  const read = (name: string): unknown => {
    try { return get.call(ctx, name) } catch { return undefined }
  }
  return {
    controller: read('sessionController') as { create?: (request: { sessionId: string; workspaceId: string; agentPreset?: string }) => Promise<unknown> } | undefined,
    registry: read('workspaceRegistry') as { create?: (path: string, title?: string) => Promise<{ id: string }> } | undefined,
  }
}

/**
 * Attach the team's recorded captain session in this process without sending a
 * prompt: the Harness controller's create-with-existing-id path resumes the
 * session and leaves every durable field (including `captainSessionId`)
 * untouched.
 * @returns the resumed Agent, or undefined when this composition cannot resume it.
 */

async function resumeLeadAnchor(ctx: Context, team: TeamState, caller: Agent): Promise<Agent | undefined> {
  const { controller, registry } = optionalTeamServices(ctx)
  if (controller?.create === undefined || registry?.create === undefined) return undefined
  const cwd = caller.session.header.cwd ?? process.cwd()
  try {
    const workspace = await registry.create(cwd, cwd)
    await controller.create({ sessionId: team.captainSessionId, workspaceId: workspace.id, agentPreset: 'standard' })
    return ctx.agents.get(team.captainSessionId as SessionId)
  } catch (error: unknown) {
    ctx.logger.warn(`agent-teams: could not resume the recorded captain session ${team.captainSessionId}: ${String(error)}`)
    return undefined
  }
}

export async function stopTeamMemberActivations(
  ctx: Context,
  captain: Agent,
  members: readonly TeamMember[],
  signal?: AbortSignal,
): Promise<void> {
  const memberIds = members.filter(member => member.id !== '').map(member => member.id as SessionId)
  // Drain known activations only. An empty or partially identified roster is
  // normal for deletion and legacy teams; it is not proof of writer quiescence,
  // and fail-closed audit state is recorded by haltTeamWork instead of thrown.
  if (memberIds.length === 0) return
  // Every supported exact host has targeted recursive drain. Unlike interrupt,
  // it closes admission and clears queued work before awaiting descendants.
  signal?.throwIfAborted()
  await drainMemberChildren(ctx.subagents, captain, memberIds)
}

/**
 * A halted team should only rewrite tasks that could have written. A task
 * cancelled before it ever started was already classified by
 * cancelUnfinishedTask as `audited-no-execution`; the halt pass reuses that
 * judgment instead of re-deciding it, and must not turn a proved never-started
 * cancellation into a false residual-unknown.
 */
export function haltShouldRewriteCancelledTask(task: TeamTask): boolean {
  if (task.status !== 'cancelled') return false
  if (task.kind !== 'implementation' && task.kind !== 'repair') return false
  return task.cancelledWriteAudit?.state !== 'audited-no-execution'
}

export async function haltTeamWork(input: {
  ctx: Context
  stateRoot: string
  teamId: string
  captain: Agent
  signal?: AbortSignal
}): Promise<{ teamName: string; captainSessionId: string; cancelledTasks: number; alreadyHalted: boolean }> {
  const halted = await withTeamLock(teamLockKey(input.stateRoot, input.teamId), async () => {
    const fresh = await requireFreshCaptainTeam(input.ctx, input.stateRoot, input.teamId, input.captain.id)
    if (fresh.halted === true) {
      return {
        teamName: fresh.name,
        captainSessionId: fresh.captainSessionId,
        cancelledTasks: fresh.tasks.filter((task) => task.status === 'cancelled').length,
        alreadyHalted: true,
        members: fresh.members.filter((member) => member.id !== '' && member.status !== 'removed').map((member) => ({ ...member })),
      }
    }
    const now = Date.now()
    let cancelledTasks = 0
    for (const task of fresh.tasks) {
      if (TERMINAL_TASK_STATUSES.includes(task.status)) continue
      cancelUnfinishedTask(task, 'Stopped from the captain chat.')
      cancelledTasks += 1
    }
    for (const member of fresh.members) {
      if (member.status === 'removed') continue
      member.status = 'idle'
    }
    fresh.halted = true
    fresh.haltedAt = now
    await writeTeam(input.stateRoot, fresh)
    appendTeamEvent(input.ctx, captainSessionOf(input.ctx, fresh.captainSessionId, input.captain.session), 'agent-teams/team-halted', {
      teamId: fresh.id,
      cancelledTasks,
    })
    return {
      teamName: fresh.name,
      captainSessionId: fresh.captainSessionId,
      cancelledTasks,
      alreadyHalted: false,
      members: fresh.members.filter((member) => member.id !== '' && member.status !== 'removed').map((member) => ({ ...member })),
    }
  })
  // Persist the stop boundary first, then abort the Captain before draining
  // children. Otherwise its current model turn can observe `halted`, call
  // resume, and race the still-running HTTP stop request.
  input.captain.cancel({ kind: 'user' }, { keepInbox: true })
  // Members are children of the recorded captain session, so the parent-bound
  // drain must run as that session when a fork requested the stop.
  const haltAnchor = input.captain.id === halted.captainSessionId
    ? input.captain
    : input.ctx.agents.get(halted.captainSessionId as SessionId)
  // The drain API only covers known child activations. It cannot certify that
  // every shared-workspace or private-worktree writer in the cohort has stopped,
  // so a successful drain is not enough evidence for audited-no-delta.
  let drainSucceeded = false
  if (haltAnchor === undefined) {
    input.ctx.logger.warn(`agent-teams: captain session ${halted.captainSessionId} is not live; member activations of "${halted.teamName}" were not drained from this session`)
  } else {
    try {
      await stopTeamMemberActivations(input.ctx, haltAnchor, halted.members, input.signal)
      drainSucceeded = true
    } catch (error) {
      input.ctx.logger.warn(`agent-teams: halt drain incomplete for "${halted.teamName}": ${String(error)}`)
    }
  }
  await withTeamLock(teamLockKey(input.stateRoot, input.teamId), async () => {
    const fresh = await requireFreshCaptainTeam(input.ctx, input.stateRoot, input.teamId, input.captain.id)
    for (const task of fresh.tasks) {
      if (!haltShouldRewriteCancelledTask(task)) continue
      const scope = task.cancelledWriteAudit?.scope ?? task.writeBaseline?.scope
      task.cancelledWriteAudit = {
        state: 'residual-unknown',
        scope,
        baseline: task.writeBaseline?.snapshot,
        reason: drainSucceeded
          ? 'Known child activations drained, but the runtime cannot prove every shared-workspace and private-worktree writer was quiescent; no final snapshot was used to infer no-delta.'
          : 'Writer cohort drain was incomplete or could not be proven; no final snapshot was taken.',
      }
      if (task.attemptId !== undefined && !task.writeLifecycle?.some(event => event.event === 'capability-revoked' && event.attemptId === task.attemptId)) {
        appendWriteLifecycle(task, 'capability-revoked', { attempt: task.attempt, attemptId: task.attemptId, owner: task.assignee })
      }
    }
    await writeTeam(input.stateRoot, fresh)
  })
  // Interrupting a child emits a trailing subagent-settled notification. That
  // notification can start a fresh Captain turn after the first cancellation,
  // so close the stop boundary again once every child activation has drained.
  // Queued user input is preserved both times; only runtime-generated work is
  // prevented from silently resuming the halted team.
  input.captain.cancel({ kind: 'user' }, { keepInbox: true })
  return {
    teamName: halted.teamName,
    captainSessionId: halted.captainSessionId,
    cancelledTasks: halted.cancelledTasks,
    alreadyHalted: halted.alreadyHalted,
  }
}

/** Web approval has no tool result in the captain's conversation. */

export function stagedPlanApprovedContext(teamName: string): string {
  return [
    `The user approved the staged AgentTeams plan "${teamName}" from the pre-run review UI.`,
    'Approval has committed; the scheduler owns dispatch of the approved team. Do not approve again, recreate the roster, or send messages merely to start assigned tasks.',
    'Acknowledge the approval and handle any reports or user work already pending. Yield only when waiting for members is the remaining action. Their reports will wake you automatically; do not busy-poll status or keep a turn running just to wait.',
    'On a report, inspect the result and coordinate the next necessary action. If work has since been halted, respect that state and resume only on an explicit user request.',
  ].join('\n')
}

/** Context queued after the human rejects a staged plan. */

export function stagedPlanDiscardContext(teamName: string, archiveWarning?: string): string {
  return [
    `The user discarded the staged AgentTeams plan "${teamName}" from the pre-run review UI.`,
    'That decision is final for this draft: it has been archived, no members were created, and no tasks may run.',
    ...(archiveWarning === undefined ? [] : [`The plan is archived, but its final commit marker could not be finalized: ${archiveWarning}. Tell the user the archive itself succeeded; if its directory is later lost or damaged, it may no longer be recoverable or distinguishable from an uncommitted draft. The warning must not be retried as a discard.`]),
    'Do not call agent_teams_create, agent_teams_approve, or recreate a replacement team merely because the old team is no longer active.',
    'Wait for a later explicit user request. If the next user message is unrelated to AgentTeams, answer it normally and do not start a team.',
  ].join('\n')
}

/** Model-facing continuation that turns the review UI back into a conversation. */

export function stagedPlanFeedbackContext(teamName: string): string {
  return [
    `The user selected "Return to chat and revise" for the staged AgentTeams plan "${teamName}".`,
    'The existing staged plan is still the only draft. Do not create a replacement team, approve it, spawn members, edit the plan, or start work in this turn.',
    'Ask the user one concise, concrete question about what they want changed, then stop and wait for their answer.',
    'After the user answers, revise this same staged roster and DAG with one atomic agent_teams_edit_plan call, summarize the changes, and ask the user to review the updated plan again.',
  ].join('\n')
}

/**
 * Register every `agent_teams_*` tool into the shared tools registry.
 * @param ctx - the plugin context (injects `tools`).
 * @param config - resolved tool config.
 */
/**
 * Subjects that name a quality step the gate can bind. The plugin never
 * promotes one of these on its own — inventing a contract from a title would be
 * worse than the reminder — but a kind=work task with such a subject is told
 * once, at creation, that no gate will bind it and no verdict may be recorded.
 */
