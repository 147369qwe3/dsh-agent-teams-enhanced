/**
 * qg-follow-up: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  type RepairScopeBasis,
  type ReviewFinding,
  type TaskKind,
  type TeamState,
  type TeamTask,
} from './types.ts'

import { DEFAULT_REVIEW_OBJECTIVE, sanitizeReviewAcceptance, sanitizeReviewObjective, validateContractCoherence } from './qg-contract.ts'
import { citedOutsideScope, excludedFindingsOf, repairScopeFromRevision, stripLineAnchors, unresolvedFindings } from './qg-findings.ts'
import { OPEN_FOLLOW_UP_STATUSES, taskKindOf } from './qg-kinds.ts'
import { inScopeOverlap } from './qg-paths.ts'
import { DEFAULT_REVIEW_POLICY, resolveReviewPolicy, reviewEligibilityError, reviewedTargetOf } from './qg-review-chain.ts'
import { findingKey } from './qg-shared.ts'

/** An explicit zero keeps legacy callers/tests able to request the old hard stop. */
export const DEFAULT_AUTO_EXTEND_ROUNDS = DEFAULT_REVIEW_POLICY.autoExtendRounds

export interface PlannedFollowUpTask {
  id?: string
  kind: TaskKind
  subject?: string
  description?: string
  assignee?: string
  dependencies?: string[]
  round?: number
  objective?: string
  inScope?: string[]
  outOfScope?: string[]
  acceptance?: string[]
  verify?: string[]
  sourceTaskId?: string
  sourceFindingIds?: string[]
  findingSourceTaskIds?: string[]
  reviewedTaskId?: string
  /** Findings refused as contract material: default-excluded or cited outside the repaired scope. */
  excludedFindingIds?: string[]
  nonGoals?: string[]
  /** Where a generated repair's inScope came from; recorded on the task. */
  scopeBasis?: RepairScopeBasis
  /**
   * Paths whose current bytes the generated contract was derived from. The
   * caller snapshots them so the work order can later be marked stale.
   */
  contractPaths?: string[]
}

export interface PlanQualityFollowUpResult {
  created: PlannedFollowUpTask[]
  tasks: PlannedFollowUpTask[]
  escalated?: boolean
  status?: 'escalated'
  /** Why the automatic loop stopped; surfaced to the captain. */
  reason?: string
  /** Findings that were refused as contract material (default-excluded paths). */
  excludedFindings?: string[]
}

export interface CoverageRow {
  goal_item: string
  task_ids: string[]
  status: 'missing' | 'in_progress' | 'passed' | 'blocked'
  evidence?: string
}

const CAPTAIN_ASSIGNEE = 'captain'

function schedulableAssignee(preferred: string | undefined, team: TeamState, forbidden?: string): string | undefined {
  if (preferred !== undefined && preferred !== CAPTAIN_ASSIGNEE && preferred !== forbidden) {
    const live = team.members.find((member) => member.name === preferred && member.status !== 'removed')
    if (live !== undefined) return live.name
  }
  return team.members.find((member) => (
    member.status !== 'removed'
    && member.name !== CAPTAIN_ASSIGNEE
    && member.name !== forbidden
  ))?.name
}

function countRepairAttempts(team: TeamState, sourceTaskId: string, findingIds: readonly string[]): number {
  const key = findingKey(findingIds)
  return team.tasks.filter((item) => (
    taskKindOf(item) === 'repair'
    && item.sourceTaskId === sourceTaskId
    && findingKey(item.sourceFindingIds ?? []) === key
  )).length
}

function hasOpenFollowUp(team: TeamState, sourceTaskId: string, findingIds: readonly string[]): boolean {
  const key = findingKey(findingIds)
  return team.tasks.some((item) => (
    taskKindOf(item) === 'repair'
    && item.sourceTaskId === sourceTaskId
    && findingKey(item.sourceFindingIds ?? []) === key
    && OPEN_FOLLOW_UP_STATUSES.includes(item.status)
  ))
}

/** Drop previous-round exclusions that intersect this generated repair's scope. */

function withoutScopeConflicts(
  outOfScope: readonly string[] | undefined,
  inScope: readonly string[] | undefined,
): string[] | undefined {
  if (outOfScope === undefined) return undefined
  const conflicting = new Set(inScopeOverlap(outOfScope, inScope ?? []))
  return outOfScope.filter((pattern) => !conflicting.has(pattern))
}

/**
 * Line anchors (`file.ts:42`, `deliver.go:503-505`) cannot survive an edit
 * anywhere above them, so generated text never asserts one. Callers locate the
 * cited code by content anchor instead. Fully anchored numbers (`12:30`, a
 * version, a URL port) are left alone.
 */

function verificationFailureAcceptance(closed: TeamTask): string[] {
  const items: string[] = []
  for (const result of closed.acceptanceResults ?? []) {
    if (result.status === 'failed') items.push(`Satisfy the failed acceptance item recorded by ${closed.id}: ${stripLineAnchors(result.criterion)}`)
  }
  for (const command of closed.commandsRun ?? []) {
    if (command.status !== 'failed') continue
    items.push(`Make \`${command.command}\` pass (it failed${command.exitCode === undefined ? '' : ` with exit code ${command.exitCode}`})`)
  }
  if (items.length === 0) {
    items.push(`Resolve what failed in ${closed.id}${closed.output === undefined ? '' : `: ${closed.output.slice(0, 200)}`}`)
  }
  return items
}

/**
 * What the generator tells the member about a work order it derived from
 * someone else's findings. The plugin cannot verify a finding's claims (a
 * target count, a symbol that still exists, an action the product supports),
 * and says so instead of lending them authority.
 */

function generatedRepairDescription(
  closed: TeamTask,
  excluded: readonly ReviewFinding[],
  outside: readonly ReviewFinding[],
  basis: RepairScopeBasis,
  sourceId: string,
): string {
  const lines = [
    `Auto-generated repair round derived from the findings of ${closed.id} (${taskKindOf(closed)}).`,
    'The plugin did not verify the finding text: line numbers were removed because an edit anywhere above them invalidates them, and claims such as a target count, a symbol that still exists, or an action the product supports are the reporter\'s, not confirmed facts. Locate the cited code by content anchor (symbol, string, call site) and check every acceptance item against the current workspace before editing; if an item is already satisfied or impossible as written, report that instead of forcing a change.',
  ]
  if (basis === 'changedPaths') {
    lines.push(`inScope is what ${sourceId} actually recorded as changed (including build output); it was not parsed out of the finding text.`)
  } else {
    lines.push(`${sourceId} recorded no changedPaths, so inScope keeps the source task's own declared scope.`)
  }
  if (excluded.length > 0) {
    lines.push(`Excluded from this contract on purpose: ${excluded.map((finding) => finding.file ?? finding.id).join(', ')} — the completion gate refuses those paths by default, so they need a human decision rather than a member edit.`)
  }
  if (outside.length > 0) {
    lines.push(`Also excluded: ${outside.map((finding) => finding.file ?? finding.id).join(', ')} — each cites a path ${sourceId} never changed, so a repair limited to the repaired revision cannot own it; open a separate task if the finding is real.`)
  }
  return lines.join(' ')
}

export interface PlanQualityFollowUpOptions {
  /**
   * Deprecated and unused: a finding's prose is no longer parsed for paths, so
   * there is nothing to test for existence. Kept so older callers still type-check.
   */
  pathExists?: (path: string) => boolean
}

export function planQualityFollowUp(
  team: TeamState,
  closed: TeamTask,
): PlanQualityFollowUpResult {
  const empty = { created: [] as PlannedFollowUpTask[], tasks: [] as PlannedFollowUpTask[] }
  const escalate = (reason: string): PlanQualityFollowUpResult => ({ ...empty, escalated: true, status: 'escalated', reason })
  const kind = taskKindOf(closed)
  if (closed.status !== 'failed') return empty
  if (kind === 'review' || kind === 'requirements') {
    if (closed.verdict === 'reject') return escalate(`${closed.id} returned verdict=reject; automatic repair is not a substitute for a human decision`)
    if (closed.verdict !== 'needs_revision') return empty
  } else if (kind !== 'verification') {
    // Both quality gates share the findings → repair → re-check contract, so
    // a failed verification self-heals exactly like a failed review (#175B).
    return empty
  }

  const policy = resolveReviewPolicy(team.reviewPolicy)
  const currentRound = closed.round ?? 1
  const nextRound = currentRound + 1
  const maxRounds = kind === 'requirements' ? policy.requirementsMaxRounds : policy.codeMaxRounds
  // The ceiling is a warning line, not a wall: stopping exactly at it leaves the
  // team idle with nothing dispatchable, which is indistinguishable from a hang.
  // The loop may open `autoExtendRounds` extra rounds past it before it needs a
  // human, and each extended round says so in its contract.
  const hardMax = maxRounds + policy.autoExtendRounds
  if (nextRound > hardMax) {
    return escalate(`${closed.id} reached the ${kind} round ceiling (${maxRounds}, extended by ${policy.autoExtendRounds}); the loop cannot open round ${nextRound}`)
  }
  const extensionNote = nextRound > maxRounds
    ? ` Round ${nextRound} extends beyond the configured ceiling of ${maxRounds} (autoExtendRounds=${policy.autoExtendRounds}); keep the contract tight and name any finding you cannot close instead of re-raising it.`
    : ''

  if (kind === 'requirements') {
    const next: PlannedFollowUpTask = {
      kind: 'requirements',
      subject: `requirements-round-${nextRound}`,
      assignee: closed.assignee,
      dependencies: [],
      round: nextRound,
      objective: `${sanitizeReviewObjective(closed.objective, 'Converge remaining open questions')}${extensionNote}`,
      acceptance: sanitizeReviewAcceptance(unresolvedFindings(closed).map((finding) => finding.requiredFix)),
    }
    return { created: [next], tasks: [next] }
  }

  const target = reviewedTargetOf(team, closed)
  const sourceId = closed.reviewedTaskId ?? closed.sourceTaskId ?? target?.id
  if (sourceId === undefined) return empty
  const source = team.tasks.find((item) => item.id === sourceId)
  const findings = unresolvedFindings(closed)
  const excluded = excludedFindingsOf(findings)
  const actionable = findings.filter((finding) => !excluded.includes(finding))
  if (findings.length > 0 && actionable.length === 0) {
    return {
      ...empty,
      escalated: true,
      status: 'escalated',
      reason: `every finding of ${closed.id} cites only default-excluded paths (${excluded.map((finding) => finding.file ?? finding.id).join(', ')}); the completion gate refuses those paths under the default policy, so no honest repair contract exists — a human must decide`,
      excludedFindings: excluded.map((finding) => finding.id),
    }
  }
  // The repair's write surface is the revision that is being repaired, never
  // the finding text and never a cited file the revision did not change: a
  // finding that points somewhere else describes a different change (REVIEW-
  // BINDING F4). Such findings are excluded with the reason, not silently.
  const repairScope = repairScopeFromRevision(source, actionable)
  const outside = citedOutsideScope(actionable, repairScope.scope)
  const repairable = actionable.filter((finding) => !outside.includes(finding))
  const excludedIds = [...excluded, ...outside].map((finding) => finding.id)
  if (actionable.length > 0 && repairable.length === 0) {
    return {
      ...empty,
      escalated: true,
      status: 'escalated',
      reason: `every finding of ${closed.id} that cites a path is outside the repaired revision's changedPaths (${[...excluded, ...outside].map((finding) => finding.file ?? finding.id).join(', ')}); a repair limited to ${sourceId} cannot own those paths — a human must decide`,
      excludedFindings: excludedIds,
    }
  }
  const findingIds = repairable.map((finding) => finding.id)
  if (repairable.length > 0 && hasOpenFollowUp(team, sourceId, findingIds)) return empty
  if (countRepairAttempts(team, sourceId, findingIds) >= policy.maxRepairAttempts) {
    return escalate(`${sourceId} already used ${policy.maxRepairAttempts} automatic repair attempts for these findings`)
  }

  const verifyCommands = source?.verify ?? closed.verify
  const implementer = schedulableAssignee(source?.assignee, team)
  // The causal edge to the failed gate is recorded explicitly: it cannot be a
  // `dependencies` entry, because a failed task never reaches `completed` and
  // `unsatisfiedDependencies` would then make this repair unclaimable forever.
  const repairDependencies = [sourceId]
  const objective = `${source?.objective ?? closed.objective ?? `Fix findings from ${sourceId}`}${extensionNote}`
  const outOfScope = withoutScopeConflicts(source?.outOfScope, repairScope.scope)
  const acceptance = repairable.length > 0
    ? repairable.map((finding) => stripLineAnchors(finding.requiredFix))
    : verificationFailureAcceptance(closed)
  // A generated contract must be internally coherent before it is handed out:
  // it was derived mechanically, so an overlap or an impossible acceptance item
  // is a bug in the derivation, not something the member can negotiate.
  const coherence = validateContractCoherence(team, {
    kind: 'repair',
    objective,
    inScope: repairScope.scope,
    outOfScope,
    acceptance,
    verify: verifyCommands,
    generated: true,
  }, `repair-round-${nextRound}`)
  if (coherence.conflicts.length > 0) {
    return escalate(`the generated repair contract for ${closed.id} is internally inconsistent: ${coherence.conflicts.join('; ')}`)
  }
  const repair: PlannedFollowUpTask = {
    id: `repair-round-${nextRound}`,
    kind: 'repair',
    subject: `repair-round-${nextRound}`,
    description: generatedRepairDescription(closed, excluded, outside, repairScope.basis, sourceId),
    assignee: implementer,
    dependencies: repairDependencies,
    round: nextRound,
    objective,
    inScope: repairScope.scope,
    outOfScope,
    nonGoals: excludedIds.length === 0 ? undefined : [`Excluded findings (not repaired here): ${excludedIds.join(', ')}`],
    verify: verifyCommands,
    acceptance,
    sourceTaskId: sourceId,
    sourceFindingIds: findingIds,
    findingSourceTaskIds: [closed.id],
    excludedFindingIds: excludedIds.length > 0 ? excludedIds : undefined,
    contractPaths: repairScope.scope,
    scopeBasis: repairScope.basis,
  }
  const checker = schedulableAssignee(
    closed.assignee !== implementer ? closed.assignee : undefined,
    team,
    implementer,
  )
  const recheck: PlannedFollowUpTask = kind === 'verification'
    ? {
      id: `verification-round-${nextRound}`,
      kind: 'verification',
      subject: `verification-round-${nextRound}`,
      assignee: checker,
      dependencies: [repair.id ?? `repair-round-${nextRound}`],
      round: nextRound,
      objective: closed.objective ?? `Re-verify ${sourceId} after ${repair.id ?? `repair-round-${nextRound}`}`,
      acceptance: sanitizeReviewAcceptance(closed.acceptance),
      verify: verifyCommands,
    }
    : {
      id: `review-round-${nextRound}`,
      kind: 'review',
      subject: `review-round-${nextRound}`,
      assignee: checker,
      dependencies: [repair.id ?? `repair-round-${nextRound}`],
      round: nextRound,
      objective: sanitizeReviewObjective(closed.objective, DEFAULT_REVIEW_OBJECTIVE),
      acceptance: sanitizeReviewAcceptance(closed.acceptance),
      reviewedTaskId: repair.id,
    }
  if (recheck.kind === 'review') {
    const plannedTeam: TeamState = { ...team, tasks: [...team.tasks, {
      ...repair, id: repair.id!, subject: repair.subject ?? 'repair', dependencies: repair.dependencies ?? [],
      status: 'pending', attempt: 0, createdAt: 0, updatedAt: 0,
    }] }
    const preferred = team.members.filter(member => member.status !== 'removed')
      .sort((a, b) => Number(b.name === checker) - Number(a.name === checker))
    recheck.assignee = preferred.find(member => reviewEligibilityError(plannedTeam, recheck, member.name) === undefined)?.name
  }
  const result: PlanQualityFollowUpResult = { created: [repair, recheck], tasks: [repair, recheck] }
  if (excluded.length > 0) result.excludedFindings = excluded.map((finding) => finding.id)
  return result
}

export function buildCoverageMatrix(goalItems: readonly string[], tasks: readonly TeamTask[]): CoverageRow[] {
  return goalItems.map((goalItem) => {
    const covering = tasks.filter((item) => item.coverageOf?.includes(goalItem))
    const taskIds = covering.map((item) => item.id)
    if (covering.length === 0) return { goal_item: goalItem, task_ids: taskIds, status: 'missing' }
    if (covering.some((item) => item.status === 'failed' || item.status === 'cancelled')) {
      return { goal_item: goalItem, task_ids: taskIds, status: 'blocked' }
    }
    if (covering.every((item) => item.status === 'completed')) {
      return { goal_item: goalItem, task_ids: taskIds, status: 'passed' }
    }
    return { goal_item: goalItem, task_ids: taskIds, status: 'in_progress' }
  })
}

/* ------------------------------------------------------------------------ *
 * Content-bound verdicts (issue #161) and generated work orders (issue #174) *
 * ------------------------------------------------------------------------ */
