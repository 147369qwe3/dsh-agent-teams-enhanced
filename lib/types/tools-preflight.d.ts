/**
 * tools-preflight: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */
import { type PreflightApprovalRecord, type PreflightDraftRecord } from './state.ts';
export declare function loadPreflightDraft(stateRoot: string, ownerId: string): Promise<PreflightDraftRecord | undefined>;
export declare function loadPreflightApproval(stateRoot: string, ownerId: string): Promise<PreflightApprovalRecord | undefined>;
export declare function wrapCleanPlan(plan: string): string;
export declare function extractCleanPlan(text: string | undefined): string;
/** Resolved plugin config consumed by the tools. */
