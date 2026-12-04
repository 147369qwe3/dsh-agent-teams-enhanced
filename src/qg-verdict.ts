/**
 * qg-verdict: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  type ArtifactDigest,
  type ArtifactScopeGap,
  type TeamState,
  type TeamTask,
} from './types.ts'

import { type DeliveryAudit } from './qg-delivery.ts'
import { MTIME_TOLERANCE_MS, artifactDriftDetails, gapDrift, type ArtifactDriftDetail } from './qg-drift.ts'
import { planQualityFollowUp } from './qg-follow-up.ts'
import { VERDICT_KINDS, taskKindOf } from './qg-kinds.ts'
import { isDirectoryPattern, normalizeWorkspacePath, pathMatchesScope } from './qg-paths.ts'
import { lineageRoot, reviewedLineage, reviewedTargetOf, supersedes, supersedingRepair } from './qg-review-chain.ts'

export interface ReviewBinding {
  artifacts: readonly ArtifactDigest[]
  gaps?: readonly ArtifactScopeGap[]
  scope?: readonly string[]
  duringDrift?: readonly string[]
}

export function bindReviewToRevision(team: TeamState, task: TeamTask, binding: ReviewBinding): TeamTask {
  const target = reviewedTargetOf(team, task)
  if (target === undefined || binding.artifacts.length === 0) return task
  const kind = taskKindOf(task)
  return {
    ...task,
    ...kind === 'review' || kind === 'requirements' ? { reviewedTaskId: task.reviewedTaskId ?? target.id } : {},
    reviewedAttempt: target.attempt ?? 0,
    reviewedArtifacts: binding.artifacts.map((item) => ({ ...item })),
    ...binding.gaps === undefined || binding.gaps.length === 0 ? {} : { reviewedGaps: binding.gaps.map((gap) => ({ ...gap })) },
    ...binding.scope === undefined || binding.scope.length === 0 ? {} : { reviewedScope: [...binding.scope] },
    ...binding.duringDrift === undefined || binding.duringDrift.length === 0 ? {} : { reviewedDuringDrift: [...binding.duringDrift] },
  }
}

/**
 * Scope a verdict must bind, accumulated **per judged write** so that the
 * binding side and the checking side agree.
 *
 * An earlier version returned either every `changedPaths` in the lineage or,
 * when none existed, every `inScope`; per-write accumulation was missing. Once a
 * repair recorded `changedPaths`, an ancestor that failed without recording any
 * still owed its declared scope, and the coverage check demanded it — so a
 * directory or single-file `inScope` on a failed ancestor could never be
 * satisfied and the remedy the blocker suggested (re-review) could never
 * succeed (F1).
 *
 * Only `reviewedLineage` is walked. Ordering dependencies are not judged by
 * this review, so their bytes must not enter the binding: otherwise a review
 * that merely serialises behind another branch is invalidated the moment that
 * branch legitimately changes, and its own attempt is re-read against bytes it
 * never claimed to judge (F3).
 */

export function verdictScopePatterns(team: TeamState, task: TeamTask): string[] {
  const writes = reviewedLineage(team, task).writes
  const patterns = new Set<string>()
  // `changedPaths` are concrete files and are normalized. A declared scope keeps
  // its raw shape: the trailing slash of `src/aa/` is what tells every reader
  // (and the coverage check) that it must be enumerated, not hashed as a file.
  const declare = (pattern: string): void => {
    if (normalizeWorkspacePath(pattern) === undefined) return
    patterns.add(pattern.trim().replaceAll('\\', '/'))
  }
  for (const write of writes) {
    for (const path of write.changedPaths ?? []) {
      const normalized = normalizeWorkspacePath(path)
      if (normalized !== undefined) patterns.add(normalized)
    }
  }
  // A write that never recorded changedPaths still owes the scope its own
  // contract declared; skipping it here made that requirement unsatisfiable.
  for (const write of writes) {
    if ((write.changedPaths ?? []).some((path) => normalizeWorkspacePath(path) !== undefined)) continue
    for (const pattern of write.inScope ?? write.deliverables ?? []) declare(pattern)
  }
  if (patterns.size > 0) return [...patterns]
  for (const pattern of task.inScope ?? []) declare(pattern)
  if (patterns.size > 0) return [...patterns]
  return (reviewedTargetOf(team, task)?.deliverables ?? [])
    .map((path) => normalizeWorkspacePath(path))
    .filter((path): path is string => path !== undefined)
}

/**
 * Writes whose completion cannot be read off a dependency edge: a `failed` or
 * `cancelled` write never reaches `completed`, so a repair that fixes it records
 * the causal edge in `sourceTaskId` instead (see `planQualityFollowUp`). When a
 * completed repair in this task's own chain already covers that write, the
 * dependency is history — the same rule `supersedingRepair` applies inside a
 * review chain. Without this, a review created while the ancestor was still open
 * becomes permanently unclaimable the moment the ancestor fails (F4/TOCTOU).
 */

export function verdictDrift(team: TeamState, item: TeamTask, audit: DeliveryAudit): ArtifactDriftDetail[] {
  const issues: ArtifactDriftDetail[] = []
  const target = reviewedTargetOf(team, item)
  if (target !== undefined && item.reviewedAttempt !== undefined && (target.attempt ?? 0) !== item.reviewedAttempt) {
    issues.push({ message: `${target.id} was re-attempted after this verdict (attempt ${item.reviewedAttempt} -> ${target.attempt ?? 0})` })
  }
  for (const gap of gapDrift(item.reviewedGaps)) issues.push({ message: gap })
  for (const drift of item.reviewedDuringDrift ?? []) {
    issues.push({ message: `the workspace changed while this verdict was being formed (${drift}), so it does not bind a stable revision` })
  }
  const recorded = item.reviewedArtifacts
  // A file that appeared under a bound directory scope after the verdict was
  // never reviewed: a broad scope must not quietly absorb new work.
  const recordedPaths = new Set((recorded ?? []).map((artifact) => artifact.path))
  for (const pattern of item.reviewedScope ?? []) {
    if (!isDirectoryPattern(pattern)) continue
    for (const entry of audit.expandedScope ?? []) {
      if (entry.present !== true || recordedPaths.has(entry.path)) continue
      if (!pathMatchesScope(entry.path, pattern)) continue
      issues.push({ path: entry.path, message: `${entry.path} appeared under the reviewed scope ${pattern} after the verdict and was never reviewed` })
    }
  }
  if (recorded !== undefined && recorded.length > 0) {
    issues.push(...artifactDriftDetails(recorded, audit.artifacts))
    return issues
  }
  // A record written before content-bound verdicts existed carries no digests,
  // but the revision it judged is still identifiable: the bytes the target
  // claimed to change cannot have been written after the verdict closed.
  for (const changed of target?.changedPaths ?? []) {
    const normalized = normalizeWorkspacePath(changed)
    if (normalized === undefined) continue
    const current = audit.artifacts?.find((artifact) => artifact.path === normalized)
    if (current === undefined) continue
    if (current.unreadable === true) {
      issues.push({ path: normalized, message: `${normalized} cannot be read now (${current.reason ?? 'unknown error'}), so the verdict cannot be confirmed` })
      continue
    }
    if (current.present === true && current.mtimeMs !== undefined && current.mtimeMs > item.updatedAt + MTIME_TOLERANCE_MS) {
      issues.push({ path: normalized, message: `${normalized} was modified after this verdict closed (file mtime is later than the verdict)` })
      continue
    }
    if (current.present !== true) {
      // No digest was recorded, so the plugin cannot date the disappearance:
      // the file the implementation changed is gone and the verdict cannot be
      // confirmed against it. A later sound verdict supersedes this one.
      issues.push({ path: normalized, message: `${normalized} is recorded as changed by ${target?.id ?? 'the judged task'} but no longer exists, and no digest was recorded to confirm the verdict` })
    }
  }
  return issues
}

/** A verdict whose evidence is absent altogether cannot be audited at all. */

function unboundVerdict(item: TeamTask): boolean {
  return (item.reviewedArtifacts?.length ?? 0) === 0
    && (item.reviewedGaps?.length ?? 0) === 0
    && item.reviewedAttempt === undefined
}

/**
 * Every completed verdict that claims to cover the current revision but no
 * longer does.
 *
 * A drifted review/requirements pass is the delivery evidence itself, so it
 * blocks — unless a later sound verdict covers the same lineage, which is the
 * normal shape of `pass → repair → new pass` and must converge instead of
 * blocking forever behind an old snapshot. A drifted `verification` is only a
 * warning: a later repair legitimately supersedes it, but never silently.
 * A verdict that predates content binding is reported as an unauditable gap
 * rather than being read as a pass over the current bytes.
 */
/** One audited verdict observation, attributed to the task that carries it. */

export interface VerdictAuditNote {
  taskId: string
  /**
   * `blocker` when this pass is the delivery evidence itself, `warning` when a
   * later sound verdict supersedes it or when it is an intermediate gate.
   */
  level: 'blocker' | 'warning'
  message: string
}

/**
 * Audit every completed verdict against the current revision (issue #161).
 *
 * A drifted review/requirements pass is the delivery evidence itself, so it
 * blocks — unless a later sound verdict covers the same lineage, which is the
 * normal shape of `pass → repair → new pass` and must converge instead of
 * blocking forever behind an old snapshot. A drifted `verification` or a
 * superseded pass is reported as a warning: a later repair legitimately
 * supersedes it, but never silently. A verdict that predates content binding
 * is reported as an unauditable gap rather than being read as a pass over the
 * current bytes.
 */

export function verdictAuditNotes(team: TeamState, audit: DeliveryAudit = {}): VerdictAuditNote[] {
  const notes: VerdictAuditNote[] = []
  const verdicts = team.tasks.filter((item) => {
    const kind = taskKindOf(item)
    if (!(VERDICT_KINDS as readonly string[]).includes(kind)) return false
    if (item.status !== 'completed') return false
    return !((kind === 'review' || kind === 'requirements') && item.verdict !== 'pass')
  })
  const issues = new Map<string, ArtifactDriftDetail[]>()
  for (const item of verdicts) {
    const found = verdictDrift(team, item, audit)
    if (found.length > 0) issues.set(item.id, found)
  }
  // Only a verdict that actually recorded the bytes it judged, over a complete
  // scope, and that still matches the workspace may supersede an older one. An
  // unbound (pre-fix) pass records no identity at all: it cannot "bind the
  // current bytes" and must never clear another verdict's drift.
  const sound = verdicts.filter((item) => !issues.has(item.id) && bindsRecordedRevision(team, item, audit))
  for (const item of verdicts) {
    const kind = taskKindOf(item)
    const found = issues.get(item.id)
    if (found === undefined) {
      if (unboundVerdict(item) && audit.artifacts !== undefined) {
        notes.push({
          taskId: item.id,
          level: 'warning',
          message: `${item.id} (${kind}) predates content-bound verdicts and recorded no artifact identity; delivery cannot confirm the current bytes are the revision it judged — re-review to bind them`,
        })
      }
      continue
    }
    const detail = `${item.id} (${kind}) verdict covers a revision that no longer exists: ${found.map((entry) => entry.message).join('; ')}`
    // Superseding needs the same lineage AND coverage of every drifted path or
    // gap: a narrower new review over path A must not clear an unreviewed
    // change to path B.
    const covering = sound.find((candidate) => (
      supersedes(team, candidate, item) && coversDrift(team, candidate, item, found)
    ))
    if (covering !== undefined) {
      notes.push({ taskId: item.id, level: 'warning', message: `${detail} — superseded by ${covering.id}, which binds the current bytes` })
      continue
    }
    // A drifted gate without a sound covering verdict leaves the current bytes
    // with no valid evidence, whether it is a review or a verification: the
    // only difference is what the captain has to do next.
    if (kind === 'verification') {
      notes.push({ taskId: item.id, level: 'blocker', message: `${detail} — re-verify the current bytes; no later sound verdict bound them` })
      continue
    }
    notes.push({ taskId: item.id, level: 'blocker', message: `${detail} — re-review the current bytes; do not report this revision as verified` })
  }
  return notes
}

/**
 * Does this verdict hold a real, complete, still-matching record of the bytes
 * it judged? Attempt drift, an incomplete scope, or a workspace that moved
 * while the gate was open all disqualify it.
 */

export function bindsRecordedRevision(team: TeamState, item: TeamTask, audit: DeliveryAudit): boolean {
  if ((item.reviewedArtifacts?.length ?? 0) === 0) return false
  if ((item.reviewedGaps?.length ?? 0) > 0) return false
  if ((item.reviewedDuringDrift?.length ?? 0) > 0) return false
  const target = reviewedTargetOf(team, item)
  if (target !== undefined && item.reviewedAttempt !== undefined && (target.attempt ?? 0) !== item.reviewedAttempt) return false
  if (audit.artifacts === undefined) return false
  return artifactDriftDetails(item.reviewedArtifacts, audit.artifacts).length === 0
}

/**
 * A later verdict clears an older one only when it covers what actually
 * drifted: every implicated path must be among the bytes it bound. Reasons
 * that name no path (an incomplete scope, a re-attempted target, a workspace
 * that moved mid-review) are cleared only by a sound verdict about the same
 * target's current attempt.
 */

function coversDrift(
  team: TeamState,
  candidate: TeamTask,
  prior: TeamTask,
  drifted: readonly ArtifactDriftDetail[],
): boolean {
  if (drifted.length === 0) return false
  const bound = new Set((candidate.reviewedArtifacts ?? []).map((artifact) => artifact.path))
  for (const issue of drifted) {
    if (issue.path !== undefined) {
      if (!bound.has(issue.path)) return false
      continue
    }
    const candidateTarget = reviewedTargetOf(team, candidate)
    const priorTarget = reviewedTargetOf(team, prior)
    if (candidateTarget === undefined || priorTarget === undefined || candidateTarget.id !== priorTarget.id) return false
    if (candidate.reviewedAttempt !== (candidateTarget.attempt ?? 0)) return false
    if (lineageRoot(team, candidate) === undefined || lineageRoot(team, candidate) !== lineageRoot(team, prior)) return false
  }
  return true
}

export function verdictBindingIssues(team: TeamState, audit: DeliveryAudit): { blockers: string[]; warnings: string[] } {
  const blockers: string[] = []
  const warnings: string[] = []
  for (const note of verdictAuditNotes(team, audit)) {
    if (note.level === 'blocker') blockers.push(note.message)
    else warnings.push(note.message)
  }
  return { blockers, warnings }
}

/** Staleness of one auto-generated work order against the current workspace. */

