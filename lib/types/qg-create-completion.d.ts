/**
 * qg-create-completion: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type AcceptanceResult, type CommandResult, type ReviewFinding, type ReviewVerdict, type TaskKind, type TaskStatus, type TeamState, type TeamTask } from './types.ts';
export interface CreateTaskInput {
    subject: string;
    scopeSyntax?: import('./workflow-types.ts').ScopeSyntax;
    description?: string;
    dependencies?: string[];
    assignee?: string;
    kind?: TaskKind;
    round?: number;
    objective?: string;
    inScope?: string[];
    outOfScope?: string[];
    acceptance?: string[];
    verify?: string[];
    /** Produced paths that verify commands are expected to write; optional. */
    verifyWrites?: string[];
    /** Where verification reruns execute, relative to the team workspace. */
    rerunCwd?: string;
    /** Review only: bind every recorded byte instead of the semantic subset. */
    strictBinding?: boolean;
    deliverables?: string[];
    nonGoals?: string[];
    reviewedTaskId?: string;
    sourceTaskId?: string;
    sourceFindingIds?: string[];
    /** Failed verification/integration gate a repair takes over (see TeamTask). */
    sourceGateTaskId?: string;
    supersedes?: string[];
    coverageOf?: string[];
    resume?: boolean;
    resumeReason?: string;
}
export interface ValidateCreateTaskResult {
    ok: boolean;
    error?: string;
    kind?: TaskKind;
    /** Contract inconsistencies that did not block creation but must be visible. */
    warnings?: string[];
    task?: Partial<TeamTask>;
    team?: TeamState;
}
export interface QualityCompletionUpdate {
    status?: TaskStatus;
    output?: string;
    verdict?: ReviewVerdict;
    findings?: ReviewFinding[];
    changedPaths?: string[];
    acceptanceResults?: AcceptanceResult[];
    commandsRun?: CommandResult[];
}
export interface QualityCompletionResult {
    ok: boolean;
    error?: string;
    requiredStatus?: TaskStatus;
}
export declare function validateCreateTask(team: TeamState, input: CreateTaskInput): ValidateCreateTaskResult;
/** Audits the effective, whole result, including persisted legacy results. */
export declare function taskEvidenceError(task: TeamTask, update?: QualityCompletionUpdate): string | undefined;
export declare function evaluateQualityCompletion(task: TeamTask, update: QualityCompletionUpdate, team?: TeamState): QualityCompletionResult;
