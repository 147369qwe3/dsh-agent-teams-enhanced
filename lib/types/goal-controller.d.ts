/** Versioned durable controller. All effects are fenced by a persisted lease/outbox. */
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ExactRoute } from './model-directory.ts';
import type { ToolEnv } from './tools-types.ts';
import type { TeamState, TeamTask } from './types.ts';
export type ControllerStatus = 'awaiting_approval' | 'planning' | 'dispatching' | 'executing' | 'verifying' | 'reviewing' | 'repairing' | 'replanning' | 'recovering' | 'paused' | 'stopping' | 'succeeded' | 'exhausted' | 'blocked' | 'cancelled' | 'failed';
export interface ControllerConfig {
    goal: string;
    scope: string[];
    acceptance: string[];
    verify: string[];
    nonGoals: string[];
    routeAllowlist: ExactRoute[];
    controllerRoute: ExactRoute;
    executorRoute: ExactRoute;
    executorTarget: 'current_session' | string;
    reviewer: string;
    limits: {
        maxRounds: number;
        maxRepairs: number;
        maxReplans: number;
        transientRetries: number;
        deadlineMs: number;
        tokenBudget?: number;
        stallMs?: number;
    };
}
export interface ControlledRun {
    version: 1;
    runId: string;
    endedAt?: number;
    authorization: ControllerConfig & {
        approvedBy?: 'user';
        approvedAt?: number;
        planDigest: string;
    };
    status: ControllerStatus;
    armed: boolean;
    revision: number;
    round: number;
    replanCount: number;
    repairCount: number;
    retryCounts: Record<string, number>;
    settledOperations?: string[];
    resumePhase?: ControllerStatus;
    checkpoint: {
        phase: string;
        decisionId: string;
        operationId: string;
        dispatchMessageId?: string;
        taskId?: string;
        attemptId?: string;
        executorSessionId?: string;
        afterSeq?: number;
        lastObservedSeq?: number;
        leaseEpoch: number;
        progressFingerprint?: string;
        receipt?: 'prepared' | 'accepted';
        dispatchStartedAt?: number;
    };
    stopReason?: string;
    coveredEvidence: string[];
    coverage: {
        knownRequests: number;
        observedRequests: number;
    };
    previousRoute?: ExactRoute;
    fingerprints: string[];
    decisions: string[];
}
export declare function hasControllerCaptainLease(team: TeamState, task?: TeamTask): boolean;
export declare function validateControllerConfig(value: unknown, team: TeamState): ControllerConfig;
export declare function configureController(team: TeamState, config: unknown): ControlledRun;
export declare function approveController(team: TeamState): void;
export declare function controllerBudgetReason(r: ControlledRun, now?: number): string | undefined;
export { validateControlledRun } from './workflow-types.ts';
export interface ControllerDecision {
    action: 'plan' | 'continue' | 'repair' | 'replan' | 'finish' | 'block';
    taskProposal?: {
        subject: string;
        objective: string;
        inScope: string[];
        acceptance: string[];
        verify: string[];
        dependencies: string[];
    };
    evidenceRefs: string[];
    reason: string;
}
export declare function parseControllerDecision(text: string, allowedRefs: readonly string[]): ControllerDecision;
export interface ControllerAction {
    action: 'configure' | 'start' | 'pause' | 'resume' | 'stop' | 'status';
    expectedRevision?: number;
    requestId: string;
    config?: unknown;
}
export declare function installGoalController(env: ToolEnv): {
    action(captain: Agent, teamId: string, input: ControllerAction, human?: boolean): Promise<ControlledRun | undefined>;
    track(captain: Agent, teamId: string): void;
    tick: (captain: Agent, teamId: string) => Promise<void>;
};
