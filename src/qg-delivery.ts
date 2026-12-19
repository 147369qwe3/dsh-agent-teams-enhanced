/**
 * qg-delivery: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  type ArtifactDigest,
  type ArtifactScopeGap,
  type TeamState,
  type TeamTask,
} from './types.ts'

import { environmentRecoveryContractError, hasEnvironmentRecovery } from './environment-recovery.ts'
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
    // A gate that failed without publishing findings (t19 shape) records the
    // take-over in `sourceGateTaskId` instead; without this the repair existed
    // but the gate still read as unresolved work.
    if (candidate.sourceGateTaskId !== undefined && upstreams.has(candidate.sourceGateTaskId)) return true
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
  if (review.verdictStartScope !== undefined) {
    const recorded = new Set(review.reviewedScope ?? [])
    for (const entry of review.verdictStartScope) {
      if (!recorded.has(entry)) return `the frozen review scope ${entry} was not persisted by this verdict`
      if (!isDirectoryPattern(entry) && !bound.has(normalizeWorkspacePath(entry) ?? entry)) return `the explicit review scope ${entry} bound no bytes`
    }
  }
  // A literal `lib/**` used to bind as an absent file and satisfy this check
  // without reviewing anything. Scopes have no glob semantics: name the
  // wildcard instead of treating it as one concrete path.
  const wildcard = (pattern: string): boolean => pattern.includes('*') || pattern.includes('?')
  for (const write of reviewedLineage(team, review).writes) {
    const paths = write.changedPaths ?? []
    if (paths.length > 0) {
      for (const path of paths) {
        if (wildcard(path)) return `${write.id} declares the wildcard path ${path}; workspace scopes have no glob semantics — declare concrete files`
      }
      const uncovered = paths.filter(path => !bound.has(normalizeWorkspacePath(path) ?? path))
      if (uncovered.length > 0) return `${write.id} changed ${uncovered.join(', ')} and this verdict bound no bytes for it`
    } else {
      const scope = write.inScope ?? write.deliverables ?? []
      if (scope.length === 0) return `${write.id} records neither changedPaths nor a scope this verdict could bind`
      for (const pattern of scope) {
        if (wildcard(pattern)) return `${write.id} declares the wildcard scope ${pattern}; workspace scopes have no glob semantics — declare concrete files or a trailing-slash directory`
        if (isDirectoryPattern(pattern)) {
          // `audit.expandedScope` enumerates the scopes the verdict claimed. An
          // empty result means "this verdict never enumerated here", not "the
          // directory is empty": a single bound path cannot stand in for the
          // enumeration, or a broad directory scope silently absorbs the rest.
          const entries = (audit.expandedScope ?? []).filter(entry => pathMatchesScope(entry.path, pattern))
          if (entries.length === 0) return `${write.id} declares the directory scope ${pattern}, which this verdict never enumerated; re-audit the current revision and bind concrete files`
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

function validatedCancelledWriteError(task: TeamTask): string | undefined {
  const record = task.cancelledWriteAudit
  const lifecycle = task.writeLifecycle ?? []
  let previous = 0
  for (const event of lifecycle) {
    if (event.seq !== ++previous || !Number.isFinite(event.at) || event.at <= 0 || !['created', 'baseline', 'capability-granted', 'capability-revoked', 'writer-quiescent', 'cancelled'].includes(event.event)) return 'write lifecycle is malformed or incomplete'
  }
  if (record === undefined) return 'cancelled write audit is missing'
  if (record.state === 'residual-unknown') return record.reason ?? 'cancelled write evidence is unknown'
  if (record.state === 'audited-no-execution') {
    const grants = lifecycle.filter(event => event.event === 'capability-granted')
    const baselines = lifecycle.filter(event => event.event === 'baseline')
    const created = lifecycle.filter(event => event.event === 'created')
    const cancelled = lifecycle.filter(event => event.event === 'cancelled')
    if (grants.length > 0 || baselines.length > 0 || created.length !== 1 || cancelled.length !== 1 || lifecycle.some(event => event.event === 'writer-quiescent' || event.event === 'capability-revoked')) return 'audited-no-execution lacks a consistent never-started lifecycle proof'
    return undefined
  }
  // audited-no-delta and residual-detected need a proven writer cohort and a
  // stable final snapshot over the same frozen scope. The host exposes neither
  // a workspace lease nor writer events, and this plugin never writes the
  // `writer-quiescent` event that would attest it, so a record claiming either
  // state is unknown evidence: fail closed rather than trust its snapshots.
  return `cancelled write audit state "${record.state}" cannot be proven from the host APIs; only audited-no-execution and residual-unknown are accepted`
}

/**
 * Kinds whose *own* completed run can stand in for a cancelled record's
 * unproven write delta. A cancelled record's audit stays unprovable — the host
 * exposes no lease and no writer events — but "the same paths were later redone
 * and fully verified by a completed write task" is a fact the ledger can carry.
 * Only that fact is accepted here: verdict kinds cannot vouch for a write, and
 * time ordering alone never counts.
 */
const SUPERSEDING_WRITE_KINDS: readonly string[] = ['implementation', 'repair', 'integration']

/**
 * A declared scope entry with the shape it was declared in. `normalizeWorkspacePath`
 * trims the trailing slash, so comparing its output alone would make the
 * directory scope `src/` and the file scope `src` accept each other — the same
 * invariant `verdictScopePatterns` protects in qg-verdict.ts (a directory scope
 * has to be enumerated, a file scope is hashed as one file). The shape is
 * restored here, inside this module: `normalizeWorkspacePath` is shared
 * semantics and must not move for the sake of one gate.
 */
function shapedScopePath(entry: string): string | undefined {
  const normalized = normalizeWorkspacePath(entry)
  if (normalized === undefined) return undefined
  const raw = entry.trim().replaceAll('\\', '/')
  const directory = raw.endsWith('/') || raw === '.' || raw === './'
  if (!directory) return normalized
  return normalized === '' ? './' : `${normalized}/`
}

/** A declared entry that names more than one file: a directory pattern or a glob. */
const GLOB_ENTRY = /[*?[\]{}]/

function isPatternEntry(entry: string): boolean {
  const raw = entry.trim().replaceAll('\\', '/')
  return raw.endsWith('/') || raw === '.' || raw === './' || GLOB_ENTRY.test(raw)
}

/** Normalize a declared scope, keeping each entry's shape; one unusable entry voids the scope. */
function shapedScope(scope: readonly string[] | undefined): string[] | undefined {
  const shaped: string[] = []
  for (const entry of scope ?? []) {
    const path = shapedScopePath(entry)
    if (path === undefined) return undefined
    shaped.push(path)
  }
  return shaped
}

/**
 * Whether `cover` declares every path `target` declared, compared entry by
 * entry on shaped paths. String prefixes are deliberately not accepted
 * (`src/a.tsx` does not cover `src/a.ts`), a directory scope only ever matches
 * the identical directory scope (`src/` and `src` are different declarations,
 * and proving a superset out of a pattern would need a filesystem walk this
 * check cannot do), and two empty scopes prove nothing: without a declared path
 * there is no path anyone re-verified.
 */
function scopeCoversScope(cover: readonly string[] | undefined, target: readonly string[] | undefined): boolean {
  const wanted = shapedScope(target)
  const offered = shapedScope(cover)
  if (wanted === undefined || offered === undefined || wanted.length === 0) return false
  const offeredSet = new Set(offered)
  return wanted.every(path => offeredSet.has(path))
}

/** The concrete paths `cover` actually wrote, normalized. */
function writtenPathsOf(cover: TeamTask): Set<string> {
  const written = new Set<string>()
  for (const path of cover.changedPaths ?? []) {
    const normalized = normalizeWorkspacePath(path)
    if (normalized !== undefined) written.add(normalized)
  }
  return written
}

/**
 * Whether the covering task proved it *wrote* every path the cancelled record
 * declared. Declaring the same scope is not enough: the audit surface of this
 * gate reads `changedPaths`, so a cover that declared `src/a.ts` but only
 * changed `src/b.ts` would release the record while `src/a.ts` never enters the
 * audit at all. A record with no `changedPaths` therefore releases nothing.
 */
function coveringWritesProven(cover: TeamTask, cancelled: TeamTask): boolean {
  const written = writtenPathsOf(cover)
  if (written.size === 0) return false
  for (const entry of cancelled.inScope ?? []) {
    const path = normalizeWorkspacePath(entry)
    if (path === undefined || !written.has(path)) return false
  }
  return true
}

/**
 * The completed task that took over a cancelled record's work, if the ledger
 * proves one. Every condition is required; anything less leaves the cancelled
 * record exactly as fail-closed as before.
 */
function coveringTaskOf(team: TeamState, cancelled: TeamTask): TeamTask | undefined {
  const declared = cancelled.inScope ?? []
  // A directory or glob declaration names more than one file, so no set of
  // concrete writes can be matched against it. Keep the record fail-closed
  // instead of inferring coverage from a pattern.
  if (declared.length === 0 || declared.some(isPatternEntry)) return undefined
  return team.tasks.find((candidate) => candidate.id !== cancelled.id
    && SUPERSEDING_WRITE_KINDS.includes(taskKindOf(candidate))
    && candidate.status === 'completed'
    && candidate.attempt !== undefined && candidate.attempt > 0
    && (candidate.supersedes ?? []).includes(cancelled.id)
    && scopeCoversScope(candidate.inScope, cancelled.inScope)
    && coveringWritesProven(candidate, cancelled))
}

/**
 * A cancelled write record stays fail-closed, but its reason text never says
 * how it can ever stop blocking: only a completed write task that lists this
 * id in `supersedes`, declares every one of those concrete paths and records them all in
 * `changedPaths` releases it. That guidance belongs beside the blocker, not
 * inside its reason — the fail-closed string is asserted by tests and must not
 * move just because the explanation grew.
 */
function cancelledWriteExitHint(task: TeamTask): string {
  const declared = task.inScope ?? []
  const unusable = declared.some(entry => isPatternEntry(entry) || shapedScopePath(entry) === undefined)
  if (declared.length === 0 || unusable) {
    return `${task.id} declared a directory, a glob, an unusable path or nothing, so no completed write task can cover this record: its scope cannot be proven from changedPaths and the cancellation recorded no directory baseline. A replacement task has to declare the concrete files.`
  }
  return `${task.id} can still be cleared: a completed implementation/repair/integration task that lists ${task.id} in supersedes, declares the same concrete paths, and records all of them in changedPaths.`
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
      // A cancelled task is history. The runtime can never prove a negative about
      // a workspace it never snapshotted, so this stays fail-closed, but the text
      // now labels the category: a captain needs to tell "this delivery is unsafe"
      // from "this record predates the evidence we can produce" before explaining
      // it to the user.
      const historical = 'historical evidence gap (cancelled, no live work to verify)'
      // A later task that says it replaced this record, completed, and can show
      // writes covering every path this one declared is a proof of the *paths*,
      // not of the cancelled attempt: the record stops blocking delivery and
      // stays visible as a warning naming both sides, so nothing claims a
      // no-delta it cannot show.
      const cover = coveringTaskOf(team, item)
      if (cover !== undefined) {
        const proven = (item.inScope ?? []).flatMap((entry) => {
          const path = normalizeWorkspacePath(entry)
          return path === undefined ? [] : [path]
        })
        warnings.push(`${item.id} cancelled -> covered by ${cover.id} (${taskKindOf(cover)}, completed on attempt ${cover.attempt}); its changedPaths prove it wrote every path ${item.id} declared (${proven.join(', ')}), so the delivery audit reads those writes rather than this record's declaration; the cancelled attempt's own write audit stays unproven and is not credited`)
        continue
      }
      if (kind === 'implementation' || kind === 'repair') {
        const error = validatedCancelledWriteError(item)
        if (error !== undefined) {
          blockers.push(`${item.id}: ${historical}: cancelled write evidence is not sufficient (${error})`)
          warnings.push(cancelledWriteExitHint(item))
        }
      } else if (item.attempt !== undefined && item.attempt > 0) {
        blockers.push(`${item.id}: ${historical}: cancelled quality task has execution history and no write audit`)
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
    // Environment recovery must close a fresh verification -> independent review
    // chain. A prior green verdict or the writer's own checks cannot replace it.
    const lineage = reviewedLineage(team, { kind: 'verification', sourceTaskId: item.id }).writes
    for (const write of lineage) {
      const source = lineage.find(previous => previous.id === write.sourceTaskId)
      if (taskKindOf(write) === 'repair' && !(write.sourceFindingIds?.length) && write.sourceGateTaskId === undefined
        && source?.environmentFailure !== undefined && !hasEnvironmentRecovery(source)) {
        blockers.push(`${write.id}: environment recovery source ${source.id} has no verified effective-directory attestation; do not reuse a v4 source-only recovery`)
      }
    }
    if (lineage.some(hasEnvironmentRecovery)) {
      for (const write of lineage) {
        const source = lineage.find(previous => previous.id === write.sourceTaskId)
        const contractError = source === undefined ? undefined : environmentRecoveryContractError(source, write)
        if (contractError !== undefined) blockers.push(`${write.id}: ${contractError}`)
      }
      const requiredCommands = [...new Set(lineage.flatMap(write => write.verify ?? []))]
      const verification = quality.find(candidate => taskKindOf(candidate) === 'verification'
        && candidate.status === 'completed' && (candidate.attempt ?? 0) > 0
        && candidate.assignee !== undefined && team.members.some(member => member.name === candidate.assignee)
        && lineage.every(write => write.writeAuthorsComplete === true
          && write.assignee !== candidate.assignee && !write.writeAuthors?.includes(candidate.assignee!))
        && dependencyClosureContains(team.tasks, candidate.dependencies, item.id)
        && reviewedLineage(team, candidate).writes.some(write => write.id === item.id)
        && requiredCommands.every(command => candidate.commandsRun?.some(result => result.command.trim() === command.trim()
          && result.status === 'passed' && (result.exitCode === undefined || result.exitCode === 0)))
        && taskEvidenceError(candidate) === undefined && reviewCoverageIssue(team, candidate, audit) === undefined
        && validReviews.some(review => coversWrite(review, item.id)
          && dependencyClosureContains(team.tasks, review.dependencies, candidate.id)))
      if (verification === undefined) blockers.push(`${item.id}: environment recovery requires fresh independent verification of its verify contract and a passing independent review that depends on it`)
    }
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

/**
 * 四段式交付：结论 / 依据 / 未决点 / 待用户决定。
 *
 * 段名与顺序是契约：上游文档（docs/research-2026-12-05.md）与下游渲染（
 * `agent_teams_status` 的文本输出）都按这个顺序读，改名字等于换交付格式。
 *
 * 为什么不是「记一笔未决点」：任何持久化的未决点清单都是写入方自己声明自己
 * 干净，一条漏记就等于未决项消失。所以这里一个字段都不新增——全部从现有
 * team state 现算（任务、finding history、取消记录、评审范围缺口、workspace
 * audit）。手改 team.json 改不动这些数字，因为它们不来自 team.json。
 *
 * 核心目标：低/中级 finding、被排除的异常、范围缺口在 review pass 之后
 * 仍然出现在「未决点」段，并各自带一个去向；高/blocker 依旧是硬阻断。
 */

export const DELIVERY_SECTIONS = ['结论', '依据', '未决点', '待用户决定'] as const

/** 没有负责人时的显式写法：留空会被读成「没人需要管」。 */
export const UNASSIGNED_OWNER = '未指派'

/**
 * 未决项的去向。四个值都是终态，不允许「待定」：一条 finding 停在
 * 「待定」时读者无法判断它是否还挡着交付。
 */
export type DeliveryDestination = '接受风险' | '推迟并有负责人' | '阻断交付' | '已修复并复核'

export type DeliveryOpenCategory = 'finding' | 'exception' | 'scope-gap'

export interface DeliveryOpenItem {
  /** 回指用：任务 id（finding 行附带 attempt/severity 在 problem 与 detail 里）。 */
  ref: string
  category: DeliveryOpenCategory
  severity?: string
  problem: string
  destination: DeliveryDestination
  owner: string
  detail?: string
}

export interface DeliveryCounts {
  tasks: number
  findings: number
  exceptions: number
}

export interface DeliveryReport {
  conclusion: string
  evidence: string[]
  /** 仍然未决的项（去向：接受风险 / 推迟并有负责人 / 阻断交付）。 */
  open_items: DeliveryOpenItem[]
  /** 曾经未决、已被一次通过的评审关闭的项（去向：已修复并复核）。 */
  resolved_items: DeliveryOpenItem[]
  open_summary: string
  user_decisions: string[]
  counts: DeliveryCounts
}

function findingRecordKey(record: { taskId: string; attempt: number | undefined; revision: string; finding: { id: string } }): string {
  return `${record.taskId}\u0000${record.attempt ?? 'unknown'}\u0000${record.finding.id}\u0000${record.revision}`
}

/**
 * 一条 finding 的去向。高/blocker 永远阻断（四段式不得把硬阻断弱化成一段
 * 文字）；低/中级按 disposition 分，没有 disposition 的也阻断——因为 gate 真的
 * 在拦它，给一个比实测更温和的标签就是第二份真相。
 */
function findingDestination(finding: { severity: string; disposition?: 'defer' | 'risk-acceptance' }): DeliveryDestination {
  if (finding.severity === 'high' || finding.severity === 'blocker') return '阻断交付'
  if (finding.disposition === 'risk-acceptance') return '接受风险'
  if (finding.disposition === 'defer') return '推迟并有负责人'
  return '阻断交付'
}

export function deliveryReport(team: TeamState, result: DeliveryResult, audit: DeliveryAudit = {}): DeliveryReport {
  // 与 canDeclareDelivery 同一套覆盖判定：一条 finding 只有被「真正覆盖当前
  // 字节」的通过评审关闭才算已复核，否则它在两处会得到不同答案。
  const coverage = new Map<string, string | undefined>()
  const coverageOf = (review: TeamTask): string | undefined => {
    if (!coverage.has(review.id)) coverage.set(review.id, reviewCoverageIssue(team, review, audit))
    return coverage.get(review.id)
  }
  const taskById = new Map(team.tasks.map((task) => [task.id, task]))
  const ownerOf = (task: TeamTask | undefined): string => task?.assignee ?? UNASSIGNED_OWNER

  const openItems: DeliveryOpenItem[] = []
  const resolvedItems: DeliveryOpenItem[] = []

  const allFindings = findingRecords(team)
  const liveFindings = findingRecords(team, (_source, review) => coverageOf(review) === undefined)
  const liveKeys = new Set(liveFindings.map((record) => findingRecordKey(record)))
  for (const record of allFindings) {
    const owner = ownerOf(taskById.get(record.taskId))
    const attempt = `attempt ${record.attempt ?? 'unknown'}`
    if (liveKeys.has(findingRecordKey(record))) {
      const destination = findingDestination(record.finding)
      const note = record.finding.disposition === undefined
        ? 'no disposition recorded'
        : `${record.finding.disposition}${record.finding.dispositionReason ? `: ${record.finding.dispositionReason}` : ''}`
      openItems.push({
        ref: `${record.taskId} ${attempt}`,
        category: 'finding',
        severity: record.finding.severity,
        problem: `${record.finding.id}@${record.revision}: ${record.finding.problem}; requiredFix: ${record.finding.requiredFix}`,
        destination,
        owner,
        detail: note,
      })
      continue
    }
    // 曾经未决、被一次通过且覆盖当前字节的评审关闭：留档，不当作从未出现过。
    const resolvedEvent = team.tasks
      .flatMap((task) => task.findingHistory ?? [])
      .find((event) => event.action === 'resolved'
        && event.finding.id === record.finding.id
        && event.revision === record.revision)
    const resolver = resolvedEvent?.resolvingReviewTaskId === undefined
      ? undefined
      : `${resolvedEvent.resolvingReviewTaskId}${resolvedEvent.resolvingReviewAttempt === undefined ? '' : ` attempt ${resolvedEvent.resolvingReviewAttempt}`}`
    resolvedItems.push({
      ref: `${record.taskId} ${attempt}`,
      category: 'finding',
      severity: record.finding.severity,
      problem: `${record.finding.id}@${record.revision}: ${record.finding.problem}; requiredFix: ${record.finding.requiredFix}`,
      destination: '已修复并复核',
      owner,
      detail: resolver === undefined ? 'closed by a passing review' : `closed by ${resolver}`,
    })
  }

  let exceptions = 0
  const pushException = (item: Omit<DeliveryOpenItem, 'category'>, resolvedBy?: string): void => {
    exceptions += 1
    const row: DeliveryOpenItem = { ...item, category: 'exception' }
    if (resolvedBy === undefined) openItems.push(row)
    else resolvedItems.push({ ...row, destination: '已修复并复核', detail: resolvedBy })
  }
  if (team.halted === true) {
    pushException({ ref: 'team', problem: '团队处于 halted 状态：交付不得声明为 ok，是否解除需要用户明确指示', destination: '阻断交付', owner: UNASSIGNED_OWNER })
  }
  if (team.escalated === true) {
    pushException({ ref: 'team', problem: '团队处于 escalated 状态：交付不得声明为 ok，需要用户裁决', destination: '阻断交付', owner: UNASSIGNED_OWNER })
  }
  for (const item of team.tasks) {
    if (item.status !== 'cancelled') continue
    const kind = taskKindOf(item)
    const cover = coveringTaskOf(team, item)
    if (cover !== undefined) {
      pushException(
        { ref: item.id, problem: `cancelled ${kind} 的工作由 ${cover.id} 接替完成`, destination: '阻断交付', owner: ownerOf(item) },
        `written again by ${cover.id} (${taskKindOf(cover)}, completed on attempt ${cover.attempt}); the cancelled attempt's own write audit stays unproven`,
      )
      continue
    }
    if (kind === 'implementation' || kind === 'repair') {
      const error = validatedCancelledWriteError(item)
      if (error !== undefined) {
        pushException({
          ref: item.id,
          problem: `cancelled ${kind}: write audit is unproven (${error})`,
          destination: '阻断交付',
          owner: ownerOf(item),
          detail: `cancelled, no live work to verify; whether to accept the unknown write is a user decision. ${cancelledWriteExitHint(item)}`,
        })
      }
      continue
    }
    if (item.attempt !== undefined && item.attempt > 0) {
      pushException({
        ref: item.id,
        problem: `cancelled ${kind} with execution history and no write audit`,
        destination: '阻断交付',
        owner: ownerOf(item),
      })
    }
  }
  // 评审范围没闭合（reviewedGaps）：这条 verdict 覆盖了它没看全的字节。
  for (const item of team.tasks) {
    for (const gap of item.reviewedGaps ?? []) {
      exceptions += 1
      openItems.push({
        ref: item.id,
        category: 'scope-gap',
        problem: `${item.id} 的评审范围未覆盖 ${gap.pattern}`,
        destination: '阻断交付',
        owner: ownerOf(item),
        detail: gap.reason,
      })
    }
  }
  for (const gap of audit.gaps ?? []) {
    exceptions += 1
    openItems.push({
      ref: 'workspace audit',
      category: 'scope-gap',
      problem: `当前 workspace audit 不完整：${gap.pattern}`,
      destination: '阻断交付',
      owner: UNASSIGNED_OWNER,
      detail: gap.reason,
    })
  }

  const counts: DeliveryCounts = { tasks: team.tasks.length, findings: allFindings.length, exceptions }
  const checked = `已核查：${counts.tasks} 个任务 / ${counts.findings} 条 finding / ${counts.exceptions} 个异常`
  const openSummary = openItems.length === 0
    ? `本次无未决项（${checked}）`
    : `未决项 ${openItems.length} 条（${checked}）；另有 ${resolvedItems.length} 条已复核关闭`

  const completed = team.tasks.filter((task) => task.status === 'completed')
  const passing = team.tasks.filter((task) => task.status === 'completed' && task.verdict === 'pass')
  const writes = team.tasks.filter((task) => ['implementation', 'repair', 'integration'].includes(taskKindOf(task)) && task.status === 'completed')
  const blockingRefs = [...new Set(openItems.filter((item) => item.destination === '阻断交付').map((item) => item.ref))]
  const implicated = blockingRefs.length > 0
    ? blockingRefs.slice(0, 3).join('、')
    : [...new Set(result.blockers.map((blocker) => /\bt\d+\b/.exec(blocker)?.[0]).filter((id): id is string => id !== undefined))].slice(0, 3).join('、')
  const conclusion = result.ok
    ? `交付成立：${completed.length} 个任务已收口、${passing.length} 个评审通过；未决项 ${openItems.length} 条（去向均已标注）`
    : `交付不成立：${result.blockers.length} 条硬阻断未解决${implicated === '' ? '' : `，涉及 ${implicated}`}`

  const commandsRun = team.tasks.flatMap((task) => task.commandsRun ?? [])
  const commandCount = (status: string): number => commandsRun.filter(command => command.status === status).length
  const tasksWithCommands = team.tasks.filter((task) => (task.commandsRun?.length ?? 0) > 0).length
  const evidence = [
    `tasks: 共 ${team.tasks.length} 个，完成 ${completed.length} / 失败 ${team.tasks.filter((task) => task.status === 'failed').length} / 其他未终态 ${team.tasks.filter((task) => task.status !== 'completed' && task.status !== 'failed' && task.status !== 'cancelled').length} / 取消 ${team.tasks.filter((task) => task.status === 'cancelled').length}`,
    passing.length === 0
      ? 'reviews: 本次无评审通过'
      : `reviews: ${passing.map((task) => `${task.id} -> ${task.reviewedTaskId ?? 'unknown'} attempt ${task.reviewedAttempt ?? 'unknown'} (${task.reviewedArtifacts?.length ?? 0} artifact(s))`).join('; ')}`,
    writes.length === 0
      ? 'writes: 本次无完成的写入任务'
      : `writes: ${writes.map((task) => `${task.id} (${task.changedPaths?.length ?? 0} path(s))`).join('; ')}`,
    `commands: ${commandCount('passed')} passed, ${commandCount('failed')} failed, ${commandCount('not_run')} not_run, ${commandCount('blocked')} blocked across ${tasksWithCommands} task(s)`,
    `findings: ${liveFindings.length} unresolved, ${allFindings.length - liveFindings.length} closed by a passing review`,
  ]

  const userDecisions: string[] = []
  if (team.halted === true) userDecisions.push('halted 状态是否解除，需要用户明确指示')
  if (team.escalated === true) userDecisions.push('escalated 事项需要用户裁决')
  if (openItems.some((item) => item.category === 'finding' && item.destination === '推迟并有负责人' && item.owner === UNASSIGNED_OWNER)) {
    userDecisions.push('有 finding 标了推迟但没指定负责人：请指定负责人，或改为阻断交付')
  }
  for (const item of team.tasks) {
    if (item.status !== 'cancelled') continue
    if ((taskKindOf(item) === 'implementation' || taskKindOf(item) === 'repair')
      && validatedCancelledWriteError(item) !== undefined
      && coveringTaskOf(team, item) === undefined) {
      userDecisions.push(`${item.id}: 是否接受这次取消留下的未知写入风险`)
    }
  }
  if (userDecisions.length === 0) userDecisions.push('本次无待用户决定')

  return {
    conclusion,
    evidence,
    open_items: openItems,
    resolved_items: resolvedItems,
    open_summary: openSummary,
    user_decisions: userDecisions,
    counts,
  }
}
