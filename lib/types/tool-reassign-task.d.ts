/**
 * agent_teams_reassign_task 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import type { ToolEnv } from './tools-types.ts';
export declare function registerReassignTaskTool(env: ToolEnv): void;
export declare function reassignTaskApplication(env: ToolEnv, captain: import('@deepseek-ai/dsh-agent').Agent, args: {
    task_id: string;
    assignee: string;
    reason?: string;
    handoff?: {
        done?: string;
        remaining?: string;
        pitfalls?: string;
    };
}, signal: AbortSignal): Promise<{
    progress_note?: {
        attempt_id?: string | undefined;
        note: string;
        author: string;
        at: number;
        attempt: number;
    } | undefined;
    attempt_id?: string | undefined;
    task_id: string;
    previous_assignee: string;
    assignee: string;
    status: import("./types.ts").TaskStatus;
    attempt: number;
}>;
