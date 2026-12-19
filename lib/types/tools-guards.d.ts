/**
 * tools-guards: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */
import { CAPTAIN_KEY } from './state.ts';
import { type ToolsConfig } from './tools-types.ts';
import { type TeamMember, type TeamState, type TeamTask } from './types.ts';
import { type Context } from '@deepseek-ai/cordis';
import { type Agent } from '@deepseek-ai/dsh-agent';
import { type ToolRunContext } from '@deepseek-ai/dsh-tools';
export declare function requireCaptain(exec: ToolRunContext): Agent;
/** The captain's workspace directory (team state root parent). */
export declare function workspaceOf(agent: Agent): string;
/** Resolved absolute state root. */
export declare function stateRootOf(workspace: string, config: ToolsConfig): string;
/** State root for preflight tools; the calling agent may be absent in tests. */
export declare function preflightStateRootOf(exec: ToolRunContext, config: ToolsConfig): string;
/** Process-local lock key scoped by workspace state root and team id. */
export declare function teamLockKey(stateRoot: string, teamId: string): string;
/**
 * Record a refused dispatch/claim on the member row.
 *
 * The scheduler path and a member's own claim both fail in the same places — a
 * write scope that cannot be snapshotted, or a verdict whose scope cannot be
 * bound — and both must leave the same durable trace, or `agent_teams_status`
 * shows an idle member beside a pending task with no reason. One helper keeps
 * the shape and the truncation identical across both callers.
 *
 * @param team - fresh team state, mutated in place (caller persists it).
 * @param memberName - the member whose dispatch/claim was refused.
 * @param error - the thrown refusal.
 * @returns the stored reason, or `undefined` when no active member matched.
 */
export declare function recordMemberDispatchFailure(team: TeamState, memberName: string, error: unknown): string | undefined;
/**
 * Bind a closing verdict to the revision it judged, using the snapshot taken
 * when its attempt started (if any) to notice that the workspace changed while
 * the gate was being formed. A verdict that ran over a moving workspace binds
 * the drift explicitly instead of claiming the current bytes.
 */
export declare function startVerdictBinding(workspace: string, team: TeamState, task: TeamTask): void;
export declare function bindClosingVerdict(workspace: string, team: TeamState, task: TeamTask): void;
/** Process-local lock key enforcing one active team per captain session. */
export declare function captainLockKey(stateRoot: string, captainId: string): string;
/** The team this captain currently leads, or a loud failure. */
export declare function requireCaptainTeam(ctx: Context, workspace: string, config: ToolsConfig, captain: Agent): Promise<TeamState>;
/** The team this captain or active member currently participates in. */
export declare function requireParticipantTeam(ctx: Context, workspace: string, config: ToolsConfig, caller: Agent): Promise<TeamState>;
type ParticipantIdentity = {
    kind: 'captain';
    name: typeof CAPTAIN_KEY;
} | {
    kind: 'member';
    name: string;
};
/** Re-derive a caller's role from fresh state while holding the team lock. */
export declare function participantIdentityOf(ctx: Context, team: TeamState, agentId: string): Promise<ParticipantIdentity | undefined>;
/** Fresh state with captain authorization rechecked inside the lock. */
export declare function requireFreshCaptainTeam(ctx: Context, stateRoot: string, teamId: string, captainId: string): Promise<TeamState>;
/** Fresh state and caller identity rechecked inside the lock. */
export declare function requireFreshParticipant(ctx: Context, stateRoot: string, teamId: string, callerId: string): Promise<{
    team: TeamState;
    identity: ParticipantIdentity;
}>;
/** Look up one live (non-removed) member by display name. */
export declare function requireMember(team: TeamState, name: string): TeamMember;
/**
 * Whether the captain can cancel a task it does not own.
 *
 * Two cases, both about work that can never finish. A task that was never
 * started can simply be dropped. A review whose own causal chain is broken (an
 * ancestor failed, or the record was hand-written with a failed dependency) is
 * unclaimable by anyone, so refusing the captain would leave it pending forever
 * with no exit: `edit_plan` refuses once the team runs, `remove_task` is staged
 * only, and `reassign_task` hits the same unfinished dependency (F2). Roster
 * problems such as "no independent reviewer left" are deliberately not included:
 * those are fixed by adding or reassigning a member, not by cancelling.
 */
export declare function canCaptainAbandon(team: TeamState, task: TeamTask, neverStarted: boolean): boolean;
/** Look up one task by id. */
export declare function requireTask(team: TeamState, taskId: string): TeamTask;
export declare function requireStagedTeam(team: TeamState): void;
export declare function trimmedOptional(value: string | null | undefined): string | undefined;
export {};
/** Whether one materialized plan member carries no roster content at all. */
