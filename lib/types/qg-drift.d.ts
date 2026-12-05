/**
 * qg-drift: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type ArtifactDigest, type ArtifactScopeGap, type TeamTask } from './types.ts';
/**
 * Compare recorded bytes against the bytes on disk now. Every returned entry
 * is a reason a verdict or a work order no longer describes the workspace.
 * "Cannot be read" is reported as its own reason: a permission error is not a
 * match, and a partial read is not proof of an unchanged file.
 */
/** One reason an artifact set no longer describes the workspace. */
export interface ArtifactDriftDetail {
    /** The implicated path, when the reason is about one concrete file. */
    path?: string;
    message: string;
}
/**
 * Compare recorded bytes against the bytes on disk now, keeping the path each
 * reason belongs to. "Cannot be read" is reported as its own reason: a
 * permission error is not a match, and a partial read is not proof of an
 * unchanged file.
 */
export declare function artifactDriftDetails(recorded: readonly ArtifactDigest[] | undefined, current: readonly ArtifactDigest[] | undefined): ArtifactDriftDetail[];
/** Message-only view of {@link artifactDriftDetails}. */
export declare function artifactDrift(recorded: readonly ArtifactDigest[] | undefined, current: readonly ArtifactDigest[] | undefined): string[];
/**
 * Split drift into what invalidates a verdict and what merely reports that a
 * non-behavioural file moved on (REVIEW-BINDING F2/F3).
 *
 * Existence, readability, creation and deletion are checked against the FULL
 * recorded set and always block: a semantic subset must never make a deleted
 * file invisible, because the verdict then silently covers a revision it never
 * judged. Only a changed content digest may be downgraded, and only when the
 * path is outside `semanticPaths` (documentation, version metadata, generated
 * output). `undefined` means "no semantic subset recorded": every content
 * change blocks, which is the documentation-only group and `strict_binding`.
 */
export interface ArtifactDriftSplit {
    /** Reasons the evidence no longer describes the workspace. */
    blockers: ArtifactDriftDetail[];
    /** Recorded non-semantic bytes that changed; delivery is still allowed. */
    advisories: ArtifactDriftDetail[];
}
export declare function splitArtifactDrift(recorded: readonly ArtifactDigest[] | undefined, semanticPaths: ReadonlySet<string> | undefined, current: readonly ArtifactDigest[] | undefined): ArtifactDriftSplit;
/** A partially enumerated scope is incomplete evidence, never a silent pass. */
export declare function gapDrift(gaps: readonly ArtifactScopeGap[] | undefined): string[];
/**
 * The task a verdict is about: an explicit `reviewedTaskId`/`sourceTaskId`
 * first, otherwise the implementation/repair this gate depends on.
 */
export declare const MTIME_TOLERANCE_MS = 1;
export declare function contractStaleness(task: TeamTask, current: readonly ArtifactDigest[] | undefined): string[];
