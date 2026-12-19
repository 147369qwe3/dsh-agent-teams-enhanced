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
/** Read the effective directory from the host, never from session identity metadata. */
export declare function recoveryExecutionDirectory(contexts: readonly unknown[], session: unknown): string | undefined;
export declare function recoveryBaselineDirectory(workspace: string): string | undefined;
