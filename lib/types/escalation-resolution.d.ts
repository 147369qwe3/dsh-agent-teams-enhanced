import type { Context } from '@deepseek-ai/cordis';
import type { TeamState } from './types.ts';
/** A read-only projection: only the escalation marker is ignored. */
export declare function escalationPrecheck(workspace: string, team: TeamState): {
    decisionDigest: string;
    delivery: import("./qg-delivery.ts").DeliveryResult;
    audit: import("./qg-delivery.ts").DeliveryAudit;
    judgedTasks: {
        taskId: string;
        attempt: number;
    }[];
};
/** User commands only. No Tool, HTTP endpoint or gesture grants this authority. */
export declare function registerEscalationResolutionCommand(ctx: Context, stateDir: string): void;
