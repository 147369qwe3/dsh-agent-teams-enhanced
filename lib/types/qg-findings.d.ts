/**
 * qg-findings: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type ReviewFinding, type TeamTask } from './types.ts';
export declare function unresolvedFindings(task: TeamTask): ReviewFinding[];
/**
 * Derive the repair round's inScope from the findings that caused it.
 *
 * `finding.file` records where the problem was OBSERVED, but the fix often
 * targets a different file named in `requiredFix` (docs vs sample data,
 * config vs code). Deriving the scope from both keeps the auto-generated
 * repair contract satisfiable; deriving from `file` alone can produce a
 * contract where the acceptance ("edit README.md") names a path the scope
 * forbids, so no honest completion exists and the repair dead-locks.
 *
 * Absolute and otherwise illegal paths are dropped (they can never match
 * workspace-relative scope patterns anyway), and so are paths the completion
 * gate refuses by default (`secrets/` segments, `.env*`, `.git`, `.dsh`,
 * `id_rsa*` — issue #183). `classifyChangedPath` checks that default-exclusion
 * set BEFORE inScope, so collecting such a path here would generate a contract
 * that demands an edit the gate calls `out_of_scope`: no honest completion
 * exists and the repair burns its rounds. Contract generation and the
 * completion gate must agree; the exemption channel stays the user-configured
 * outOfScope list, never a reviewer's finding.
 *
 * When nothing legal remains, the source task's own inScope is kept as the
 * fallback. Over-inclusion is accepted otherwise: inScope is an audit upper
 * bound, and the requiredFix text still tells the implementer what to touch.
 * Keep every remaining derived path until the generator resolves inherited
 * exclusions; filtering those first would silently discard a required fix
 * target.
 */
export declare function repairScopeFromFindings(findings: readonly ReviewFinding[], fallback: string[] | undefined): string[] | undefined;
/**
 * Every workspace-relative path one finding names, before any exclusion rule:
 * the observed file plus the fix targets referenced by `requiredFix`.
 */
export declare function findingDerivedPaths(finding: ReviewFinding): string[];
/**
 * Findings whose every cited path is default-excluded. They cannot become an
 * honest repair contract (see {@link repairScopeFromFindings}), so they are
 * surfaced to the captain instead of silently disappearing or dead-locking a
 * member. A finding that names no path at all is NOT excluded: it simply falls
 * back to the judged task's own scope, exactly as before.
 */
export declare function excludedFindingsOf(findings: readonly ReviewFinding[], pathExists?: (path: string) => boolean): ReviewFinding[];
/** Remove drifting line anchors from generated contract text. */
export declare function stripLineAnchors(text: string): string;
/**
 * Acceptance items derived from a failed verification: the concrete failures
 * the member must resolve. A verification carries no review findings, so the
 * generator uses the evidence the task itself recorded.
 */
