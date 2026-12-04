/**
 * tools-quality: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */
import { type AcceptanceResult, type ArtifactSnapshot, type CommandResult, type ReviewFinding, type TaskKind, type TeamMember, type TeamState, type TeamTask } from './types.ts';
export declare function qualityStepHint(kind: TaskKind, subject: string, description: string | undefined, reviewedTaskId: string | undefined): string | undefined;
/**
 * Say up front when the assignee's declared policy cannot plausibly do the
 * work. Two real tasks in the last two days were handed to members restricted
 * to read/glob/grep: one needed to write a file, the other to re-run a test
 * suite. Neither plugin nor captain could see the mismatch until the member had
 * already reported around it. The check stays advisory: the policy names are
 * the owner's, so the plugin cannot prove which host tool writes a file.
 * @param member - the assigned member, when the task names one.
 * @param kind - the normalized task kind.
 * @param verify - the task's verification commands.
 * @returns one sentence for the captain, or undefined when nothing looks off.
 */
export declare function policyFitHint(member: TeamMember | undefined, kind: TaskKind, verify: string[] | undefined): string | undefined;
export declare function parseFindings(value: unknown): ReviewFinding[] | undefined;
export declare function parseAcceptanceResults(value: unknown): AcceptanceResult[] | undefined;
export declare function parseCommandResults(value: unknown): CommandResult[] | undefined;
export declare function applyQualityFollowUp(team: TeamState, closed: TeamTask, snapshotPaths?: (paths: readonly string[]) => ArtifactSnapshot, pathExists?: (path: string) => boolean): {
    created: TeamTask[];
    escalated: boolean;
    reason?: string;
    excludedFindings?: string[];
};
/** Build the `memberRuntime` config handed to member helpers. */
