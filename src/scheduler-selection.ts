/**
 * Pure task-selection rules shared by dispatch and the spawn-time member
 * persona. Keeping the ready-task choice here prevents its kind-specific brief
 * from drifting away from the task the scheduler will actually dispatch.
 * @module dsh-agent-teams/scheduler-selection
 */

import { pendingWriteDependencies, reviewEligibilityError } from './quality-gates.ts'
import type { TeamState, TeamTask } from './types.ts'

/** The open task already owned by a member, if any (recovery/spawn path). */
export function selectOwnedOpenTask(tasks: readonly TeamTask[], memberName: string): TeamTask | undefined {
  return tasks.find(task => task.assignee === memberName
    && (task.status === 'claimed' || task.status === 'in_progress'))
}

/**
 * Select the task `memberName` would receive on a fresh dispatch, respecting
 * dependency readiness, review eligibility, explicit assignment preference,
 * unassigned-task fallback, and the controlled-run dispatch ticket.
 *
 * Existing owned/open attempts are handled separately by the scheduler; this
 * selector is for fresh pending work and for a persona prepared for that work.
 */
export function selectNextReadyTask(team: TeamState, memberName: string, now = Date.now()): TeamTask | undefined {
  const ready = team.tasks.filter(task => task.status === 'pending'
    && task.reassigning !== true
    && pendingWriteDependencies(team.tasks, task).length === 0
    && reviewEligibilityError(team, task, memberName, true) === undefined)
  const controlled = team.controlledRun
  if (controlled?.armed && controlled.authorization.executorTarget === memberName) {
    if (controlled.status !== 'dispatching'
      || controlled.authorization.limits.deadlineMs <= now
      || controlled.round >= controlled.authorization.limits.maxRounds
      || team.halted
      || team.escalated
      || team.findingLedgerError) return undefined
    const member = team.members.find(candidate => candidate.name === memberName)
    const route = controlled.authorization.executorRoute
    if (member?.provider !== route.provider
      || member?.model !== route.model
      || member?.reasoningEffort !== route.reasoningEffort) return undefined
    return ready.find(task => task.id === controlled.checkpoint.taskId
      && task.assignee === memberName
      && controlled.checkpoint.operationId === `${controlled.runId}/${controlled.round}/dispatch/${task.id}`)
  }
  return ready.find(task => task.assignee === memberName)
    ?? ready.find(task => task.assignee === undefined)
}

/**
 * Select the task whose kind belongs in a persona being created now. Scheduler
 * dispatch claims the selected pending task before spawning a fresh member, so
 * the exact dispatched task is now an open owned task; cold recovery has the
 * same shape. A member spawned without an assignment falls back to the same
 * ready-task rule the scheduler uses for a fresh dispatch.
 */
export function selectTaskForMemberPersona(team: TeamState, memberName: string, now = Date.now()): TeamTask | undefined {
  return selectOwnedOpenTask(team.tasks, memberName)
    ?? selectNextReadyTask(team, memberName, now)
}
