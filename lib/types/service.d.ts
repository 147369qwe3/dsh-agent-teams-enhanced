/**
 * The enhanced fork's read-only board service, published under a private
 * Cordis key so it can coexist with DSH's native `agentTeams` service.
 * Host plugins that consume this private surface use `ctx.get('agentTeamsEnhanced')`.
 *
 * goal-loop is the first consumer: it reads the board through
 * `tryMembership` / `listTasks` / `listMembers` and used to degrade to advice
 * whenever this deployment had no such service. Those three are synchronous
 * pure reads over the durable team records, which is exactly what goal-loop's
 * dispatcher and snapshot code expect (it calls them without awaiting).
 *
 * `createTask` and `updateTask` are deliberately absent. Our create and
 * reassign paths carry invariants a foreign caller must not shortcut: the
 * quality contract validation, the tool-policy narrowing, and attempt
 * revocation on reassignment. goal-loop already treats a missing
 * `createTask` as "not mounted" and falls back to suggestions, so a read-only
 * service buys the collection half without opening a write backdoor.
 * Opening writes is a separate decision with its own review; see HANDOFF.md.
 *
 * @module dsh-agent-teams-enhanced/service
 */
import type { Context } from '@deepseek-ai/cordis';
import type { TeamMember, TeamTask } from './types.ts';
/** Private Cordis service key; deliberately distinct from DSH's native `agentTeams`. */
export declare const AGENT_TEAMS_SERVICE_KEY = "agentTeamsEnhanced";
/** What the service needs from the plugin configuration. */
export interface AgentTeamsServiceConfig {
    /** State directory name relative to the workspace (`.agent-teams-enhanced`). */
    stateDir: string;
}
/** Publish this fork's read-only board on its private service key. */
export declare function provideAgentTeamsService(ctx: Context, config: AgentTeamsServiceConfig): () => void;
/** `team_task_*`-shaped view of one task, for foreign readers. */
export interface ServiceTaskView {
    readonly id: string;
    readonly subject: string;
    readonly status: TeamTask['status'];
    readonly assignee?: string;
    readonly blockedBy?: readonly string[];
}
/** `team_task_list`-shaped view of one member. */
export interface ServiceMemberView {
    readonly name: string;
    readonly status: TeamMember['status'];
    readonly role?: string;
}
/** Membership answer; goal-loop reads `role === 'lead'`. */
export interface ServiceMembership {
    readonly role: 'lead' | 'member';
    readonly teamId: string;
    readonly name: string;
}
/** The provided service surface. */
export interface AgentTeamsService {
    tryMembership(agent: unknown): ServiceMembership | undefined;
    listTasks(agent: unknown): readonly ServiceTaskView[];
    listMembers(agent: unknown): readonly ServiceMemberView[];
}
/**
 * Build the read-only service for one mount.
 *
 * Every method answers empty rather than throwing when the caller is not in a
 * running team: goal-loop probes membership on every gate call, and a throw
 * there would look like a broken gate instead of "no team".
 */
export declare function createAgentTeamsService(config: AgentTeamsServiceConfig): AgentTeamsService;
