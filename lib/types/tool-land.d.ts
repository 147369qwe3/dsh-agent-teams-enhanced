/**
 * agent_teams_land：worktree 隔离的落地工序（阶段四①）。
 * 把成员分支合回主工作区，并在主树重跑该成员已完成的 verification 证据；
 * 任何一步失败都不算落地：冲突中止合并，验收失败回滚合并，分支始终保留。
 */
import type { ToolEnv } from './tools-types.ts';
export declare function registerLandTool(env: ToolEnv): void;
