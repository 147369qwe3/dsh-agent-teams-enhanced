/**
 * qg-shared: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type ReviewFinding, type TeamTask } from './types.ts';
export declare function nonemptyString(value: unknown): value is string;
export declare function nonemptyStringList(value: unknown): value is string[];
export declare function dependencyClosureContains(tasks: readonly TeamTask[], dependencies: readonly string[], targetId: string): boolean;
export declare function openHighFindings(findings: readonly ReviewFinding[] | undefined): ReviewFinding[];
export declare function contractKeyError(values: readonly string[] | undefined, label: string): string | undefined;
export declare function findingKey(ids: readonly string[]): string;
/**
 * Path-like tokens worth considering as repair-scope candidates. Two shapes:
 * slash paths (`src/parser.ts`, `docs/guide.md`) and bare filenames with a
 * known code/doc extension (`README.md`, `wc.js`). An optional `:line`
 * suffix is tolerated and stripped. The extension allowlist keeps version
 * tokens (`v0.1.17`), hex hashes, and prose out of the derived scope.
 */
export declare function dependencyClosureIds(tasks: readonly TeamTask[], seeds: readonly string[]): string[];
/** Scope patterns recorded verdicts bound, for new-file detection. */
export declare function isRecord(value: unknown): value is Record<string, unknown>;
