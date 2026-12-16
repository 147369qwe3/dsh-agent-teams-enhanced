/** Sequence identities are numbers, never coercible strings/null or guessed zeroes. */
export declare function validSessionSequence(value: unknown, minimum?: number): value is number;
/** Durable validation must not import controller effects into state-only consumers. */
export declare function validateControlledRun(value: unknown): boolean;
export type ScopeSyntax = 'exact-v1';
export interface WorkflowErrorBody {
    error: string;
    code: string;
    phase: string;
    retryable: boolean;
    remediation: string;
    details?: unknown;
}
export declare class WorkflowError extends Error {
    readonly code: string;
    readonly status: number;
    readonly phase: string;
    readonly remediation: string;
    readonly details?: unknown;
    constructor(code: string, message: string, status?: number, phase?: string, remediation?: string, details?: unknown);
    toJSON(): WorkflowErrorBody;
}
export interface ScopeContract {
    scopeSyntax?: ScopeSyntax;
    inScope?: readonly string[];
    outOfScope?: readonly string[];
}
export interface ParsedScopeEntry {
    raw: string;
    normalized?: string;
    kind: 'file' | 'directory' | 'invalid';
    valid: boolean;
    code?: string;
    suggestions: string[];
}
export interface ScopePathResult {
    path: string;
    classification: 'in_scope' | 'out_of_scope' | 'undeclared' | 'illegal';
    matchedIn?: string;
    matchedOut?: string;
    defaultExclusion?: string;
    conflict?: boolean;
    remediation: string;
}
export interface ScopePreviewInput extends ScopeContract {
    verifyWrites?: readonly string[];
    deliverables?: readonly string[];
    changedPaths?: readonly string[];
}
export interface ScopePreviewResult {
    schemaVersion: 1;
    syntax: ScopeSyntax | 'legacy';
    entries: ParsedScopeEntry[];
    paths: ScopePathResult[];
    coverage: {
        complete: boolean;
        fileCount: number;
        cap: number;
    };
    gaps: Array<{
        pattern: string;
        reason: string;
    }>;
    warnings: string[];
    contractConflicts: string[];
    checkedAt: number;
}
