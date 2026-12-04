/**
 * qg-paths: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
export type PathClassification = 'in_scope' | 'out_of_scope' | 'undeclared' | 'illegal';
export declare function normalizeWorkspacePath(path: string): string | undefined;
export declare function pathMatchesScope(path: string, pattern: string): boolean;
/**
 * Paths no quality contract may claim: version control, harness/plugin state,
 * secrets and private keys. Exported because the completion gate and contract
 * generation (including the artifact reader that must not walk into
 * `.agent-teams/`, `secrets/` or `.env*`) have to share exactly one predicate.
 */
export declare function isDefaultExcludedPath(path: string): boolean;
export declare function classifyChangedPath(path: string, inScope?: readonly string[], outOfScope?: readonly string[]): PathClassification;
export declare function collectChangedPaths(gitStatusText: string): string[];
export declare function inScopeOverlap(left: readonly string[] | undefined, right: readonly string[] | undefined): string[];
export declare function isDirectoryPattern(pattern: string): boolean;
/** Root of the artifact lineage a gate judges (the implementation/repair chain). */
