/**
 * tools-types: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */
import type { Context } from '@deepseek-ai/cordis';
import { workspaceAuditor } from './workspace-audit-service.ts';
import { installTeamScheduler } from './scheduler.ts';
import { installMemberSelectionRuntime } from './members.ts';
import { type MemberToolPolicy } from './tool-policies.ts';
import { type ConsultEnvelope, type TeamState } from './types.ts';
import { type Agent } from '@deepseek-ai/dsh-agent';
export interface ToolsConfig {
    /** State directory name under the captain's workspace. */
    stateDir: string;
    /** Member subagent provider name. */
    memberProvider: string;
    /** Optional member model override. */
    memberModel?: string;
    /** Optional member LLM provider, paired with `memberModel` (issue #189). */
    memberLlmProvider?: string;
    /** Prompt injected into member personas and assignments. */
    executionPrompt?: string;
    /** Plugin fallback route. */
    fallback?: import('./profiles.ts').TeamModelFallbackConfig;
    /** Member delegation depth cap. */
    memberMaxDepth?: number;
    /** Team size cap (members). */
    maxMembers: number;
    /** Named team profiles from the active DSH profile. */
    profiles: Record<string, import('./profiles.ts').TeamProfileConfig>;
    /** Owner-declared reusable member tool policies, keyed by policy id (#59). */
    toolPolicies: Record<string, MemberToolPolicy>;
    /** Wall-clock ceiling for one preflight planning call attempt; retries get their own budget (default 300000 ms). */
    preflightTimeoutMs?: number;
    /** Idle stall budget for one preflight call, restarted on every chunk (default 150000 ms). */
    preflightIdleMs?: number;
    /** Maximum characters retained from each preflight model response (default 8000). */
    preflightMaxChars?: number;
    /** Output-token ceiling for each preflight call (default 6000). */
    preflightMaxTokens?: number;
    /** Total attempts per preflight call, initial one included (default 2). */
    preflightAttempts?: number;
    /** Reasoning effort requested when the model advertises it (default "low"; empty leaves the model default). */
    preflightReasoningEffort?: string;
    /** Owner-configured default preflight routes, used when the caller passes none. */
    preflightDefaultRoutes?: Array<{
        provider: string;
        model: string;
    }>;
}
/** Browser/UI mutations allowed while a plan is waiting for approval. */
export type StagedPlanMutation = {
    action: 'update_member';
    memberName: string;
    role?: string | null;
    provider: string;
    model: string;
    reasoningEffort?: string | null;
    executionPrompt?: string | null;
    /** Selected tool-policy id; an empty string clears it back to no policy. */
    toolPolicy?: string;
} | {
    action: 'update_task';
    taskId: string;
    expectedRevision?: number;
    contract?: import('./qg-contract.ts').ContractAmendmentInput;
    subject: string;
    description?: string | null;
    assignee?: string | null;
    dependencies: string[];
    /**
     * Consult envelope to attach, or `null` to detach the current one.
     * Omitted means "leave whatever the task has".
     */
    consultEnvelope?: ConsultEnvelope | null;
} | {
    action: 'add_task';
    subject: string;
    description?: string | null;
    assignee?: string | null;
    dependencies: string[];
} | {
    action: 'remove_task';
    taskId: string;
} | {
    action: 'remove_member';
    memberName: string;
};
/** Runtime bridge shared by model-facing tools and the Web staging surface. */
export interface AgentTeamsRuntime {
    controller: ReturnType<typeof import('./goal-controller.ts').installGoalController>;
    metrics: ReturnType<typeof import('./run-metrics-runtime.ts').installRunMetrics>;
    isPendingMember(agent: Agent): boolean;
    updateStagedPlan(captain: Agent, teamId: string, mutation: StagedPlanMutation, signal?: AbortSignal): Promise<TeamState>;
    updateStagedPlanBatch(captain: Agent, teamId: string, mutations: readonly StagedPlanMutation[], signal?: AbortSignal): Promise<TeamState>;
    approveStagedTeam(captain: Agent, teamId: string, signal?: AbortSignal): Promise<{
        teamId: string;
        members: number;
        tasks: number;
    }>;
    continueStagedPlanning(captain: Agent, teamId: string): Promise<{
        teamId: string;
        alreadyWaiting: boolean;
    }>;
    discardStagedTeam(captain: Agent, teamId: string): Promise<{
        teamId: string;
        archive_warning?: string;
    }>;
}
/** The caller agent, or a loud failure for non-agent callers. */
/** 工具注册函数的共享环境：原 registerAgentTeamsTools 内的闭包变量。 */
export interface ToolEnv {
    ctx: Context;
    config: ToolsConfig;
    auditor: ReturnType<typeof workspaceAuditor>;
    scheduler: ReturnType<typeof installTeamScheduler>;
    dispatchMember: (captain: Agent, teamId: string, memberName: string, text: string, signal: AbortSignal, mode: 'queue' | 'steer', attemptId?: string, style?: 'dispatch' | 'guidance') => Promise<boolean>;
    updatePlanBatch: (captain: Agent, teamId: string, mutations: readonly StagedPlanMutation[], signal?: AbortSignal, allowPendingEdits?: boolean) => Promise<TeamState>;
    updateStagedPlanBatch: AgentTeamsRuntime['updateStagedPlanBatch'];
    updateStagedPlan: AgentTeamsRuntime['updateStagedPlan'];
    approveStagedTeam: AgentTeamsRuntime['approveStagedTeam'];
    continueStagedPlanning: AgentTeamsRuntime['continueStagedPlanning'];
    discardStagedTeam: AgentTeamsRuntime['discardStagedTeam'];
    /** 晚绑定：registerAgentTeamsTools 在全部工具注册完成后才赋值。 */
    memberSelections: ReturnType<typeof installMemberSelectionRuntime>;
    metrics?: ReturnType<typeof import('./run-metrics-runtime.ts').installRunMetrics>;
}
