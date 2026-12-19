/** Narrow host-attested recovery; unchanged bytes alone never prove no execution. */
import type { TeamTask, ArtifactSnapshot } from './types.ts';
export declare function isEnvironmentFailure(failure: {
    code: string;
    message: string;
}): boolean;
export declare function firstTurnWithoutOutput(events: readonly {
    type: string;
    data: unknown;
}[], turn: number): boolean;
export declare function sameCompleteSnapshot(before: ArtifactSnapshot, after: ArtifactSnapshot): boolean;
export declare function hasEnvironmentRecovery(task: TeamTask): boolean;
/** The source-only exception cannot weaken the failed contract, including via amendment. */
export declare function environmentRecoveryContractError(source: TeamTask, next: Pick<TeamTask, 'inScope' | 'outOfScope' | 'acceptance' | 'verify' | 'nonGoals' | 'verifyWrites' | 'deliverables' | 'rerunCwd'>): string | undefined;
/**
 * A repair may name an earlier repair as its source. The original failed
 * environment contract therefore remains binding through the whole source
 * chain, not only on the immediate parent. A legacy environment failure
 * without v5 directory evidence cannot regain a continuation path through a
 * finding or gate parameter either.
 */
export declare function environmentRecoveryLineageError(tasks: readonly TeamTask[], sourceTaskId: string | undefined, next: Pick<TeamTask, 'inScope' | 'outOfScope' | 'acceptance' | 'verify' | 'nonGoals' | 'verifyWrites' | 'deliverables' | 'rerunCwd'>): string | undefined;
/** Read the effective directory from the host, never from session identity metadata. */
export declare function recoveryExecutionDirectory(contexts: readonly unknown[], session: unknown): string | undefined;
export declare function recoveryBaselineDirectory(workspace: string): string | undefined;
