/**
 * qg-drift: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  type ArtifactDigest,
  type ArtifactScopeGap,
  type ArtifactSnapshot,
  type TeamTask,
} from './types.ts'

function shortDigest(value: string | undefined): string {
  return value === undefined || value === '' ? 'absent' : value.slice(0, 8)
}

/**
 * Compare recorded bytes against the bytes on disk now. Every returned entry
 * is a reason a verdict or a work order no longer describes the workspace.
 * "Cannot be read" is reported as its own reason: a permission error is not a
 * match, and a partial read is not proof of an unchanged file.
 */
/** One reason an artifact set no longer describes the workspace. */

export interface ArtifactDriftDetail {
  /** The implicated path, when the reason is about one concrete file. */
  path?: string
  message: string
}

/**
 * Compare recorded bytes against the bytes on disk now, keeping the path each
 * reason belongs to. "Cannot be read" is reported as its own reason: a
 * permission error is not a match, and a partial read is not proof of an
 * unchanged file.
 */

export function artifactDriftDetails(
  recorded: readonly ArtifactDigest[] | undefined,
  current: readonly ArtifactDigest[] | undefined,
): ArtifactDriftDetail[] {
  if (recorded === undefined || recorded.length === 0 || current === undefined) return []
  const now = new Map(current.map((item) => [item.path, item]))
  const drift: ArtifactDriftDetail[] = []
  for (const before of recorded) {
    const after = now.get(before.path)
    if (after === undefined) {
      drift.push({ path: before.path, message: `${before.path} was not in the current workspace snapshot` })
      continue
    }
    if (after.unreadable === true) {
      drift.push({ path: after.path, message: `${after.path} cannot be read now (${after.reason ?? 'unknown error'}), so its recorded bytes cannot be confirmed` })
      continue
    }
    if (before.unreadable === true) {
      drift.push({ path: before.path, message: `${before.path} was not readable when this evidence was recorded (${before.reason ?? 'unknown error'}), so it never covered those bytes` })
      continue
    }
    if (before.present !== after.present) {
      drift.push({
        path: before.path,
        message: after.present
          ? `${before.path} was absent when recorded and now exists`
          : `${before.path} was deleted after it was recorded`,
      })
      continue
    }
    if (before.present && after.present && before.sha256 !== after.sha256) {
      drift.push({ path: before.path, message: `${before.path} changed (sha256 ${shortDigest(before.sha256)} -> ${shortDigest(after.sha256)})` })
    }
  }
  return drift
}

/** Message-only view of {@link artifactDriftDetails}. */

export function artifactDrift(
  recorded: readonly ArtifactDigest[] | undefined,
  current: readonly ArtifactDigest[] | undefined,
): string[] {
  return artifactDriftDetails(recorded, current).map((detail) => detail.message)
}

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
  blockers: ArtifactDriftDetail[]
  /** Recorded non-semantic bytes that changed; delivery is still allowed. */
  advisories: ArtifactDriftDetail[]
}

export function splitArtifactDrift(
  recorded: readonly ArtifactDigest[] | undefined,
  semanticPaths: ReadonlySet<string> | undefined,
  current: readonly ArtifactDigest[] | undefined,
): ArtifactDriftSplit {
  const split: ArtifactDriftSplit = { blockers: [], advisories: [] }
  if (recorded === undefined || recorded.length === 0 || current === undefined) return split
  const now = new Map(current.map((item) => [item.path, item]))
  for (const before of recorded) {
    const after = now.get(before.path)
    if (after === undefined) {
      split.blockers.push({ path: before.path, message: `${before.path} was not in the current workspace snapshot` })
      continue
    }
    if (after.unreadable === true) {
      split.blockers.push({ path: after.path, message: `${after.path} cannot be read now (${after.reason ?? 'unknown error'}), so its recorded bytes cannot be confirmed` })
      continue
    }
    if (before.unreadable === true) {
      split.blockers.push({ path: before.path, message: `${before.path} was not readable when this evidence was recorded (${before.reason ?? 'unknown error'}), so it never covered those bytes` })
      continue
    }
    if (before.present !== after.present) {
      split.blockers.push({
        path: before.path,
        message: after.present
          ? `${before.path} was absent when recorded and now exists`
          : `${before.path} was deleted after it was recorded`,
      })
      continue
    }
    if (before.present && after.present && before.sha256 !== after.sha256) {
      const message = `${before.path} changed (sha256 ${shortDigest(before.sha256)} -> ${shortDigest(after.sha256)})`
      if (semanticPaths === undefined || semanticPaths.has(before.path)) split.blockers.push({ path: before.path, message })
      else split.advisories.push({ path: before.path, message })
    }
  }
  return split
}

/** A partially enumerated scope is incomplete evidence, never a silent pass. */

export function gapDrift(gaps: readonly ArtifactScopeGap[] | undefined): string[] {
  return (gaps ?? []).map((gap) => `${gap.pattern}: ${gap.reason}`)
}

/**
 * The task a verdict is about: an explicit `reviewedTaskId`/`sourceTaskId`
 * first, otherwise the implementation/repair this gate depends on.
 */

export const MTIME_TOLERANCE_MS = 1

export function contractStaleness(task: TeamTask, current: readonly ArtifactDigest[] | undefined): string[] {
  const snapshot: ArtifactSnapshot | undefined = task.contractSnapshot
  if (snapshot === undefined) return []
  const stale: string[] = []
  for (const gap of gapDrift(snapshot.gaps)) {
    stale.push(`${task.id} work order recorded only partial coverage (${gap}), so a change outside it would not be visible`)
  }
  if (snapshot.artifacts.length === 0 || current === undefined) return stale
  stale.push(...artifactDrift(snapshot.artifacts, current).map((item) => `${task.id} work order was generated before: ${item}`))
  return stale
}

