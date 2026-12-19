/**
 * tools-lifecycle: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */
import { type TeamMember, type TeamState, type TeamTask } from './types.ts';
import { type Context } from '@deepseek-ai/cordis';
import { type Agent } from '@deepseek-ai/dsh-agent';
export declare function memberOperationParent(ctx: Context, team: TeamState, caller: Agent): Promise<Agent>;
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
export declare function liveLeadAnchorAgent(ctx: Context, team: Pick<TeamState, 'captainSessionId' | 'name'>, caller: Agent): Promise<Agent | undefined>;
export declare function stopTeamMemberActivations(ctx: Context, captain: Agent, members: readonly TeamMember[], signal?: AbortSignal): Promise<void>;
/**
 * A halted team should only rewrite tasks that could have written. A task
 * cancelled before it ever started was already classified by
 * cancelUnfinishedTask as `audited-no-execution`; the halt pass reuses that
 * judgment instead of re-deciding it, and must not turn a proved never-started
 * cancellation into a false residual-unknown.
 */
export declare function haltShouldRewriteCancelledTask(task: TeamTask): boolean;
export declare function haltTeamWork(input: {
    ctx: Context;
    stateRoot: string;
    teamId: string;
    captain: Agent;
    signal?: AbortSignal;
}): Promise<{
    teamName: string;
    captainSessionId: string;
    cancelledTasks: number;
    alreadyHalted: boolean;
}>;
/** Web approval has no tool result in the captain's conversation. */
export declare function stagedPlanApprovedContext(teamName: string): string;
/** Context queued after the human rejects a staged plan. */
export declare function stagedPlanDiscardContext(teamName: string, archiveWarning?: string): string;
/** Model-facing continuation that turns the review UI back into a conversation. */
export declare function stagedPlanFeedbackContext(teamName: string): string;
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
