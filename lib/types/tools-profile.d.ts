/**
 * tools-profile: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */
import { installMemberSelectionRuntime, type MemberRuntimeConfig } from './members.ts';
import { type ToolsConfig } from './tools-types.ts';
import { type TeamState } from './types.ts';
import { type Context } from '@deepseek-ai/cordis';
import { type Agent } from '@deepseek-ai/dsh-agent';
import { type ToolRunContext } from '@deepseek-ai/dsh-tools';
import { type JsonValue } from '@deepseek-ai/dsh-util-values';
export declare function initializeProfileTeam(input: {
    ctx: Context;
    config: ToolsConfig;
    memberSelections: ReturnType<typeof installMemberSelectionRuntime>;
    captain: Agent;
    exec: ToolRunContext;
    stateRoot: string;
    teamName: string;
    teamId: string;
    profileName: string;
    inlinePlan?: import('./profiles.ts').TeamProfileConfig;
    /** Team-level isolation requested by the same create call. */
    isolation?: 'worktree';
    description?: string;
    staged: boolean;
}): Promise<{
    committed: true;
    state: TeamState;
}>;
export declare function memberRuntime(config: ToolsConfig): MemberRuntimeConfig;
/** Render the status snapshot as compact text for the model. */
export declare function renderStatus(value: JsonValue): string;
