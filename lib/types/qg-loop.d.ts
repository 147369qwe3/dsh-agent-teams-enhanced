/**
 * qg-loop: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type TaskKind, type TeamState } from './types.ts';
import { type DeliveryAudit } from './qg-delivery.ts';
import { QUALITY_KINDS, WRITE_KINDS } from './qg-kinds.ts';
export interface ResumeTeamResult {
    ok?: boolean;
    status: 'resumed' | 'already_running' | 'rejected';
    team?: TeamState;
    error?: string;
}
export type QualityLoopState = 'running' | 'halted' | 'escalated' | 'deliverable' | 'blocked';
export interface QualityLoopSnapshot {
    state: QualityLoopState;
    halted: boolean;
    escalated: boolean;
    deliverable: boolean;
    summary: string;
    /** Non-blocking gate observations (stale verdicts and work orders). */
    warnings: string[];
}
export interface QualityGraphDraft {
    subject: string;
    kind: TaskKind;
    assignee?: string;
    dependencies: string[];
    objective: string;
    acceptance: string[];
    inScope?: string[];
    verify?: string[];
    coverageOf?: string[];
}
export declare function resumeTeamState(team: TeamState, reason: string): ResumeTeamResult;
/**
 * The durable `findings[].line` contract, shared by the write-side parser
 * (`parseFindings`) and the durable validator (`isReviewFinding`) so the two
 * cannot drift apart again (issue #188, #105 class).
 */
export declare function defaultQualityDeliveryGraph(input: {
    goal: string;
    implementer?: string;
    reviewer?: string;
    analyst?: string;
    tester?: string;
    integrator?: string;
}): QualityGraphDraft[];
export declare function qualityPlanningPrompt(): string;
export declare function describeQualityLoop(team: TeamState, audit?: DeliveryAudit): QualityLoopSnapshot;
export { QUALITY_KINDS, WRITE_KINDS };
/** Persisted evidence must remain loadable after process restart. */
