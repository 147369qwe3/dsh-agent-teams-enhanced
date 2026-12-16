/**
 * Pure task-selection rules shared by dispatch and the spawn-time member
 * persona. Keeping the ready-task choice here prevents its kind-specific brief
 * from drifting away from the task the scheduler will actually dispatch.
 * @module dsh-agent-teams/scheduler-selection
 */
import type { TeamState, TeamTask } from './types.ts';
/** The open task already owned by a member, if any (recovery/spawn path). */
export declare function selectOwnedOpenTask(tasks: readonly TeamTask[], memberName: string): TeamTask | undefined;
/**
 * Select the task `memberName` would receive on a fresh dispatch, respecting
 * dependency readiness, review eligibility, explicit assignment preference,
 * unassigned-task fallback, and the controlled-run dispatch ticket.
 *
 * Existing owned/open attempts are handled separately by the scheduler; this
 * selector is for fresh pending work and for a persona prepared for that work.
 */
export declare function selectNextReadyTask(team: TeamState, memberName: string, now?: number): TeamTask | undefined;
/**
 * Select the task whose kind belongs in a persona being created now. Scheduler
 * dispatch claims the selected pending task before spawning a fresh member, so
 * the exact dispatched task is now an open owned task; cold recovery has the
 * same shape. A member spawned without an assignment falls back to the same
 * ready-task rule the scheduler uses for a fresh dispatch.
 */
export declare function selectTaskForMemberPersona(team: TeamState, memberName: string, now?: number): TeamTask | undefined;
