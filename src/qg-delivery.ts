/**
 * qg-delivery: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  type ArtifactDigest,
  type ArtifactScopeGap,
  type ArtifactSnapshot,
  type TeamState,
  type TeamTask,
} from './types.ts'

import { taskEvidenceError } from './qg-create-completion.ts'
import { contractStaleness, splitArtifactDrift } from './qg-drift.ts'
import { FOLLOW_UP_VISIBLE_STATUSES, OPEN_FOLLOW_UP_STATUSES, VERDICT_KINDS, isQualityKind, taskKindOf } from './qg-kinds.ts'
import { classifyChangedPath, isDirectoryPattern, normalizeWorkspacePath, pathMatchesScope } from './qg-paths.ts'
import { reviewBlocker, reviewEligibilityError, reviewedLineage, reviewedTargetOf } from './qg-review-chain.ts'
import { dependencyClosureContains } from './qg-shared.ts'
import { bindsRecordedRevision, boundPaths, verdictBindingIssues, verdictDrift } from './qg-verdict.ts'
import { findingRecords } from './qg-findings.ts'

export interface DeliveryResult {
  ok: boolean
  blockers: string[]
  /**
   * Non-blocking observations: gates that legitimately drifted because a later
   * revision superseded them, and generated work orders whose cited files
   * moved on. Delivery is still allowed, but never silently.
   */
  warnings: string[]
}

/**
 * Current workspace bytes handed to the delivery check. The rules stay pure:
 * the caller (which owns the workspace path) reads the digests and passes them
 * in. Omit it when no workspace is available — the attempt-level staleness
 * checks still run, and content checks simply cannot be made.
 */

export interface ScopeEntry {
  path: string
  present: boolean
}

export interface DeliveryAudit {
  /** Current bytes of the paths recorded by verdicts and work orders. */
  artifacts?: readonly ArtifactDigest[]
  /**
   * Current contents of the scope patterns recorded verdicts bound. A path that
   * appears here but not in the verdict's recorded artifacts was never
   * reviewed, so a broad scope cannot silently absorb it.
   */
  expandedScope?: readonly ScopeEntry[]
  /**
   * Parts of the *current* read that could not be completed (expansion cap,
   * unreadable directory or file, illegal pattern). A non-empty list means the
   * audit itself is incomplete, so no verdict may be confirmed from it.
   */
  gaps?: readonly ArtifactScopeGap[]
}

export function deliveryScopePatterns(team: TeamState): string[] {
  const patterns = new Set<string>()
  for (const task of team.tasks) {
    const kind = taskKindOf(task)
    if (!(VERDICT_KINDS as readonly string[]).includes(kind) || task.status !== 'completed') continue
    for (const pattern of task.reviewedScope ?? []) patterns.add(pattern)
  }
  return [...patterns]
}

export function deliveryArtifactPaths(team: TeamState): string[] {
  const paths = new Set<string>()
  for (const task of team.tasks) {
    for (const artifact of task.reviewedArtifacts ?? []) paths.add(artifact.path)
    for (const artifact of task.contractSnapshot?.artifacts ?? []) paths.add(artifact.path)
  }
  // Legacy verdicts carry no digests; the changed paths of the task they
  // judged still let the delivery check detect a later edit by mtime.
  for (const task of team.tasks) {
    const kind = taskKindOf(task)
    if (!(VERDICT_KINDS as readonly string[]).includes(kind)) continue
    if (task.status !== 'completed') continue
    if ((task.reviewedArtifacts?.length ?? 0) > 0) continue
    for (const changed of reviewedTargetOf(team, task)?.changedPaths ?? []) {
      const normalized = normalizeWorkspacePath(changed)
      if (normalized !== undefined) paths.add(normalized)
    }
  }
  return [...paths]
}

/**
 * File mtimes carry sub-millisecond precision while task stamps are whole
 * milliseconds, so a file written in the same millisecond as the verdict would
 * otherwise read as "modified after". Only a clearly later write counts;
 * content digests are exact and need no tolerance.
 */

export interface WorkOrderWarning {
  taskId: string
  message: string
}

/**
 * Open auto-generated work orders whose cited bytes moved on (issue #174).
 * A repair round's acceptance/inScope is a snapshot of the workspace at
 * finding-generation time; every later round invalidates it, and nothing used
 * to say so — a member following it literally edits the wrong line or redoes
 * work that is already done.
 */

export function workOrderWarnings(team: TeamState, current: readonly ArtifactDigest[] | undefined): WorkOrderWarning[] {
  if (current === undefined) return []
  const warnings: WorkOrderWarning[] = []
  for (const task of team.tasks) {
    if (task.contractSnapshot === undefined) continue
    if (!OPEN_FOLLOW_UP_STATUSES.includes(task.status)) continue
    const stale = contractStaleness(task, current)
    if (stale.length === 0) continue
    warnings.push({
      taskId: task.id,
      message: `${stale.join('; ')}. Its auto-generated acceptance/inScope describe the workspace as it was then: locate the cited code by content anchor, and amend the contract if the target is gone.`,
    })
  }
  return warnings
}

/** Statuses in which a repair still counts as the follow-up of a failed gate. */

function hasFollowUpRepair(team: TeamState, item: TeamTask): boolean {
  const kind = taskKindOf(item)
  if (kind === 'requirements') {
    return team.tasks.some((candidate) => (
      taskKindOf(candidate) === 'requirements' && (candidate.round ?? 1) > (item.round ?? 1)
    ))
  }
  const findingIds = new Set((item.findings ?? []).map((finding) => finding.id))
  const upstreams = new Set(
    [item.id, item.reviewedTaskId ?? item.sourceTaskId].filter((id): id is string => id !== undefined),
  )
  return team.tasks.some((candidate) => {
    if (taskKindOf(candidate) !== 'repair' || !FOLLOW_UP_VISIBLE_STATUSES.includes(candidate.status)) return false
    if (candidate.sourceTaskId !== undefined && upstreams.has(candidate.sourceTaskId)) return true
    if (candidate.dependencies.includes(item.id)) return true
    if (candidate.findingSourceTaskIds?.includes(item.id) === true) return true
    return candidate.sourceFindingIds !== undefined
      && candidate.sourceFindingIds.some((findingId) => findingIds.has(findingId))
  })
}

/** Failed gates with no follow-up at all: work that genuinely remains. */

export function unresolvedGates(team: TeamState): TeamTask[] {
  return team.tasks.filter((item) => isQualityKind(taskKindOf(item))
    && item.status === 'failed'
    && !hasFollowUpRepair(team, item))
}

/**
 * Why this review fails to cover the current revision, or `undefined` when it
 * does. A review must bind every write it judges, not just the last repair's
 * subset; the reason names the offending task/path so the captain knows what to
 * re-review instead of reading one opaque "binding is missing" for every cause
 * (C3-05: delivery blockers must name the uncovered task id).
 */

export function reviewCoverageIssue(team: TeamState, review: TeamTask, audit: DeliveryAudit): string | undefined {
  const eligibility = reviewEligibilityError(team, review, review.assignee, true)
  if (eligibility !== undefined) return eligibility
  const target = reviewedTargetOf(team, review)
  if (target === undefined) return 'reviewed target cannot be resolved'
  if (review.reviewedAttempt !== (target.attempt ?? 0)) {
    return `${target.id} is on attempt ${target.attempt ?? 0} but this verdict bound attempt ${review.reviewedAttempt ?? '(none)'}`
  }
  if (!bindsRecordedRevision(team, review, audit)) {
    const gaps = review.reviewedGaps ?? []
    if (gaps.length > 0) return `the reviewed scope was only partially enumerated (${gaps.map(gap => gap.pattern).join(', ')})`
    const during = review.reviewedDuringDrift ?? []
    if (during.length > 0) return `the workspace changed while the verdict was being formed (${during.join(', ')})`
    if ((review.reviewedArtifacts?.length ?? 0) === 0) return 'no artifact bytes were recorded, so the judged revision cannot be identified'
    if (audit.artifacts === undefined) return 'the workspace was not audited, so the recorded bytes cannot be confirmed'
    return `the recorded bytes no longer match (${splitArtifactDrift(review.reviewedArtifacts, boundPaths(review), audit.artifacts).blockers.map(entry => entry.message).join('; ') || 'artifact digests differ'})`
  }
  const drift = verdictDrift(team, review, audit)
  if (drift.length > 0) return drift.map(entry => entry.message).join('; ')
  const bound = new Set((review.reviewedArtifacts ?? []).map(item => item.path))
  for (const write of reviewedLineage(team, review).writes) {
    const paths = write.changedPaths ?? []
    if (paths.length > 0) {
      const uncovered = paths.filter(path => !bound.has(normalizeWorkspacePath(path) ?? path))
      if (uncovered.length > 0) return `${write.id} changed ${uncovered.join(', ')} and this verdict bound no bytes for it`
    } else {
      const scope = write.inScope ?? write.deliverables ?? []
      if (scope.length === 0) return `${write.id} records neither changedPaths nor a scope this verdict could bind`
      for (const pattern of scope) {
        if (isDirectoryPattern(pattern)) {
          // `audit.expandedScope` only enumerates the scopes the verdict claimed,
          // so an empty result means "this verdict never looked here", not "the
          // directory is empty". Saying the latter contradicted a workspace that
          // clearly had files in it (F1).
          const entries = (audit.expandedScope ?? []).filter(entry => pathMatchesScope(entry.path, pattern))
          if (entries.length === 0) {
            const anyBound = [...bound].some(path => pathMatchesScope(path, pattern))
            if (!anyBound) return `${write.id} declares the directory scope ${pattern}, which this verdict never bound`
            continue
          }
          const unbound = entries.filter(entry => !bound.has(entry.path)).map(entry => entry.path)
          if (unbound.length > 0) return `${write.id} declares the directory scope ${pattern}, where ${unbound.join(', ')} was never bound`
        } else if (!bound.has(normalizeWorkspacePath(pattern) ?? pattern)) {
          return `${write.id} declares the scope ${pattern}, which this verdict never bound`
        }
      }
    }
  }
  return undefined
}

/**
 * Whether the quality gate is in play, as a fact about the team rather than a
 * reading of its subjects. Eleven real teams in two days ran 75 tasks, every
 * one kind=work, and each of them looked finished: the count has to be visible
 * where the captain reads status, and a delivery over ungated work must say
 * that nothing was evidence-checked.
 */

export interface QualityGateSummary {
  gates: 'on' | 'off'
  gated_tasks: number
  work_tasks: number
  verdicts_on_ungated_tasks?: number
}

export function qualityGateSummary(team: Pick<TeamState, 'tasks'>): QualityGateSummary {
  const gated = team.tasks.filter((task) => taskKindOf(task) !== 'work')
  const ungatedVerdicts = team.tasks.filter((task) => taskKindOf(task) === 'work' && task.verdict !== undefined).length
  return {
    gates: gated.length === 0 ? 'off' : 'on',
    gated_tasks: gated.length,
    work_tasks: team.tasks.length - gated.length,
    ...ungatedVerdicts === 0 ? {} : { verdicts_on_ungated_tasks: ungatedVerdicts },
  }
}

function completeWriteSnapshot(snapshot: ArtifactSnapshot | undefined, scope: readonly string[] | undefined): boolean {
  if (snapshot === undefined || scope === undefined || scope.length === 0 || (snapshot.gaps?.length ?? 0) > 0) return false
  return snapshot.artifacts.every(item => item.unreadable !== true && (!item.present || /^[a-f0-9]{64}$/u.test(item.sha256 ?? '')))
    && snapshot.artifacts.every((item, index, artifacts) => index === 0 || artifacts[index - 1]!.path < item.path)
}

function validatedCancelledWriteError(task: TeamTask): string | undefined {
  const record = task.cancelledWriteAudit
  const lifecycle = task.writeLifecycle ?? []
  const attempts = new Set<number>()
  let previous = 0
  for (const event of lifecycle) {
    if (event.seq !== ++previous || !Number.isFinite(event.at) || event.at <= 0 || !['created', 'baseline', 'capability-granted', 'capability-revoked', 'writer-quiescent', 'cancelled'].includes(event.event)) return 'write lifecycle is malformed or incomplete'
    if (event.attempt !== undefined) attempts.add(event.attempt)
  }
  if (record === undefined) return 'cancelled write audit is missing'
  if (record.state === 'residual-unknown') return record.reason ?? 'cancelled write evidence is unknown'
  if (record.state === 'audited-no-execution') {
    const grants = lifecycle.filter(event => event.event === 'capability-granted')
    const baselines = lifecycle.filter(event => event.event === 'baseline')
    const created = lifecycle.filter(event => event.event === 'created')
    const cancelled = lifecycle.filter(event => event.event === 'cancelled')
    if (grants.length > 0 || baselines.length > 0 || created.length !== 1 || cancelled.length !== 1 || lifecycle.some(event => event.event === 'writer-quiescent' || event.event === 'capability-revoked')) return 'audited-no-execution lacks a consistent never-started lifecycle proof'
    if (lifecycle.some(event => event.event === 'baseline' || event.event === 'capability-granted')) return 'audited-no-execution conflicts with write lifecycle'
    return undefined
  }
  if (record.state === 'audited-no-delta' || record.state === 'residual-detected') {
    const baseline = task.writeBaseline
    if (baseline === undefined || baseline.attempt !== task.attempt || baseline.attemptId === undefined
      || !completeWriteSnapshot(baseline.snapshot, baseline.scope)
      || !completeWriteSnapshot(record.baseline, record.scope)
      || !completeWriteSnapshot(record.final, record.scope)
      || JSON.stringify(record.scope) !== JSON.stringify(baseline.scope)
      || lifecycle.filter(event => event.event === 'capability-granted' && event.attemptId === baseline.attemptId).length !== 1
      || lifecycle.filter(event => event.event === 'capability-revoked' && event.attemptId === baseline.attemptId).length !== 1
      || lifecycle.filter(event => event.event === 'writer-quiescent' && event.attemptId === baseline.attemptId).length !== 1) return 'cancelled write audit lacks a complete bound baseline, revocation, writer quiescence or stable final snapshot'
    const baselineSnapshot = record.baseline
    const finalSnapshot = record.final
    if (baselineSnapshot === undefined || finalSnapshot === undefined) return 'cancelled write audit is missing a baseline or final snapshot'
    const before = baselineSnapshot.artifacts
    const after = finalSnapshot.artifacts
    const same = before.length === after.length && before.every((item, index) => {
      const other = after[index]
      return other !== undefined && item.path === other.path && item.present === other.present && (!item.present || item.sha256 === other.sha256)
    })
    const changed = before.filter((item, index) => {
      const other = after[index]
      return other === undefined || item.path !== other.path || item.present !== other.present || item.present && item.sha256 !== other.sha256
    }).map(item => item.path)
    if (record.state === 'audited-no-delta' && !same) return 'audited-no-delta does not match its snapshots'
    if (record.state === 'residual-detected' && (same || JSON.stringify([...changed].sort()) !== JSON.stringify([...(record.affectedPaths ?? [])].sort()))) return 'residual-detected paths do not match its snapshots'
  }
  return undefined
}

export function canDeclareDelivery(team: TeamState, audit: DeliveryAudit = {}): DeliveryResult {
  const blockers: string[] = []
  const warnings: string[] = []
  if (team.findingLedgerError !== undefined) blockers.push(`finding ledger integrity error: ${team.findingLedgerError}`)
  if (team.findingLedgerHead !== undefined && team.tasks.some(task => (task.findingHistory?.length ?? 0) === 0 && (task.findings?.length ?? 0) > 0)) blockers.push('finding ledger cannot reconcile current findings with immutable history')
  if (team.phase === 'staged') blockers.push('team plan is awaiting approval')
  if (team.halted === true) blockers.push('team is halted')
  if (team.escalated === true) blockers.push('team requires escalation resolution')
  if (team.tasks.length === 0) blockers.push('team has no completed work')
  for (const item of team.tasks.filter(item => !isQualityKind(taskKindOf(item)))) {
    if (item.status !== 'completed' && item.status !== 'cancelled') blockers.push(`${item.id} (${taskKindOf(item)}) is not completed`)
  }
  if (team.tasks.length > 0 && team.tasks.every(item => item.status === 'cancelled')) blockers.push('all work was cancelled')
  for (const record of findingRecords(team, (_source, review) => reviewCoverageIssue(team, review, audit) === undefined)) {
    const finding = record.finding
    const note = finding.disposition === undefined ? 'unnoted' : `${finding.disposition}${finding.dispositionReason ? `: ${finding.dispositionReason}` : ''}`
    blockers.push(`${record.taskId} attempt ${record.attempt ?? 'unknown'} finding ${finding.id}@${record.revision} (${finding.severity}) unresolved [${note}]: ${finding.problem}; requiredFix: ${finding.requiredFix}`)
  }
  const quality = team.tasks.filter((item) => isQualityKind(taskKindOf(item)))
  const implementations = quality.filter((item) => taskKindOf(item) === 'implementation' || taskKindOf(item) === 'repair')
  const reviews = quality.filter((item) => taskKindOf(item) === 'review')

  for (const item of quality) {
    const kind = taskKindOf(item)
    if (item.status === 'completed') {
      if ((kind === 'review' || kind === 'requirements') && item.verdict !== 'pass') {
        blockers.push(`${item.id} completed without verdict=pass`)
      }
      continue
    }
    if (item.status === 'failed') {
      if (!hasFollowUpRepair(team, item)) blockers.push(`${item.id} failed without a follow-up repair`)
      continue
    }
    if (item.status === 'cancelled') {
      if (kind === 'implementation' || kind === 'repair') {
        const error = validatedCancelledWriteError(item)
        if (error !== undefined) blockers.push(`${item.id}: cancelled write evidence is not sufficient (${error})`)
        else if (item.cancelledWriteAudit?.state === 'residual-detected') blockers.push(`${item.id}: cancelled write left residual paths ${(item.cancelledWriteAudit.affectedPaths ?? []).join(', ') || '(unknown paths)'}; complete and independently review a source-linked repair`)
      } else if (item.attempt !== undefined && item.attempt > 0) {
        blockers.push(`${item.id}: cancelled quality task has execution history and no write audit`)
      }
      continue
    }
    blockers.push(`${item.id} (${kind}) is not completed`)
  }

  // One memoised coverage verdict per review: the reason string now explains
  // *why* a review fails, so every consumer must see the same answer.
  const coverageIssues = new Map<string, string | undefined>()
  const coverageOf = (review: TeamTask): string | undefined => {
    if (!coverageIssues.has(review.id)) coverageIssues.set(review.id, reviewCoverageIssue(team, review, audit))
    return coverageIssues.get(review.id)
  }
  const coversWrite = (review: TeamTask, id: string): boolean => reviewedLineage(team, review).writes.some(write => write.id === id)
  const validReviews = reviews.filter(item => item.status === 'completed' && item.verdict === 'pass' && coverageOf(item) === undefined)
  for (const item of implementations.filter(item => item.status === 'completed')) {
    if (validReviews.some(review => coversWrite(review, item.id))) continue
    const reasons = [...new Set(reviews
      .filter(review => review.status === 'completed' && coversWrite(review, item.id))
      .map(review => coverageOf(review))
      .filter((reason): reason is string => reason !== undefined))]
    blockers.push(`${item.id}: no passing independent review covers its current attempt and all paths${reasons.length === 0 ? '' : ` (${reasons.join('; ')})`}; re-review the current revision`)
  }
  for (const item of quality.filter(item => item.status === 'completed')) {
    const error = taskEvidenceError(item)
    if (error === undefined) continue
    // A new, explicitly linked verification may replace legacy evidence only
    // when it proves the original contract, binds the current whole lineage and
    // is itself judged: the verification repairs the evidence, it does not
    // replace the review. Without a later sound review that depends on this
    // verification, delivery would report a revision nobody re-reviewed (E18).
    const replacement = quality.find(candidate => candidate.id !== item.id && candidate.kind === 'verification'
      && candidate.status === 'completed' && candidate.createdAt >= item.updatedAt
      && dependencyClosureContains(team.tasks, candidate.dependencies, item.id)
      && taskEvidenceError(candidate) === undefined && taskEvidenceError(item, candidate) === undefined
      && bindsRecordedRevision(team, candidate, audit) && verdictDrift(team, candidate, audit).length === 0
      && (item.changedPaths ?? []).every(path => candidate.reviewedArtifacts?.some(artifact => artifact.path === path)))
    if (replacement === undefined) {
      blockers.push(`${item.id}: invalid current delivery evidence (${error}); create linked verification of the original contract and re-review, without changing the historical result`)
      continue
    }
    // The re-review must be a genuinely valid verdict over the current bytes
    // (`coverageOf` already enforces attempt, full path binding and no drift),
    // must consume the replacement evidence, and must not predate it.
    const rereview = reviews.find(review => review.status === 'completed' && review.verdict === 'pass'
      && coverageOf(review) === undefined
      && coversWrite(review, item.id)
      && review.createdAt >= replacement.updatedAt
      && dependencyClosureContains(team.tasks, review.dependencies, replacement.id))
    if (rereview === undefined) {
      blockers.push(`${item.id}: historical evidence is invalid (${error}) and ${replacement.id} replaced it, but no independent review of ${replacement.id} is recorded; re-review the verified revision before delivery, without changing the historical result`)
      continue
    }
    warnings.push(`${item.id}: historical evidence is invalid (${error}); current evidence supplied by ${replacement.id} and re-reviewed by ${rereview.id}`)
  }
  for (const item of team.tasks) {
    const reason = reviewBlocker(team, item)
    if (reason !== undefined) blockers.push(reason)
  }

  for (const item of implementations) {
    for (const path of item.changedPaths ?? []) {
      if (classifyChangedPath(path, item.inScope ?? [], item.outOfScope ?? []) !== 'in_scope') {
        blockers.push(`${item.id} has unaudited path ${path}`)
      }
    }
  }

  const binding = verdictBindingIssues(team, audit)
  blockers.push(...binding.blockers)
  // Advisory drift is delivered as a warning, never a blocker: a later release
  // bump or regenerated build file is visible to the captain without
  // overturning the code review it never touched (REVIEW-BINDING F3).
  warnings.push(...binding.warnings)
  if (audit.artifacts !== undefined) {
    warnings.push(...workOrderWarnings(team, audit.artifacts).map((warning) => warning.message))
  }
  // An incomplete audit is not evidence: a scope that outgrew its cap, or a
  // path that cannot be read, must block instead of passing as a clean read.
  const auditGaps = audit.gaps ?? []
  if (auditGaps.length > 0 && (quality.length > 0 || blockers.length > 0 || audit.artifacts !== undefined)) {
    const shown = auditGaps.slice(0, 3).map((gap) => `${gap.pattern}: ${gap.reason}`)
    const more = auditGaps.length > shown.length ? ` (+${auditGaps.length - shown.length} more)` : ''
    blockers.push(`the current workspace audit is incomplete (${shown.join('; ')}${more}); no recorded verdict can be confirmed over partially enumerated or unreadable artifacts`)
  }

  return { ok: blockers.length === 0, blockers, warnings }
}

