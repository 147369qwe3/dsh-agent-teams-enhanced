/**
 * The `agent_teams_*` model-facing tools.
 *
 * The captain (the agent that created the team) orchestrates: members are
 * continuable subagents it spawns and wakes. Members share the same tools and
 * drive their own task state, mirroring the Claude Code AgentTeams flow:
 * create team →add members →create tasks with dependencies →claim/assign → * work →report →status →delete.
 * @module dsh-agent-teams/tools
 */
import { type AgentTeamsRuntime, type ToolsConfig } from './tools-types.ts';
import { type Context } from '@deepseek-ai/cordis';
export { steerCaptainReport } from './members.ts';
export type { ToolsConfig, StagedPlanMutation, AgentTeamsRuntime } from './tools-types.ts';
export { haltTeamWork, stagedPlanApprovedContext, stagedPlanDiscardContext, stagedPlanFeedbackContext } from './tools-lifecycle.ts';
export { applyQualityFollowUp } from './tools-quality.ts';
export declare function registerAgentTeamsTools(ctx: Context, config: ToolsConfig): AgentTeamsRuntime;
