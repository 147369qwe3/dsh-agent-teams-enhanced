/**
 * qg-follow-up: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  type ReviewFinding,
  type TaskKind,
  type TeamState,
  type TeamTask,
} from './types.ts'

import { DEFAULT_REVIEW_OBJECTIVE, sanitizeReviewAcceptance, sanitizeReviewObjective } from './qg-contract.ts'
import { excludedFindingsOf, repairScopeFromFindings, stripLineAnchors, unresolvedFindings } from './qg-findings.ts'
import { OPEN_FOLLOW_UP_STATUSES, taskKindOf } from './qg-kinds.ts'
import { inScopeOverlap } from './qg-paths.ts'
import { resolveReviewPolicy, reviewEligibilityError, reviewedTargetOf } from './qg-review-chain.ts'
import { findingKey } from './qg-shared.ts'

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
): string {
  const lines = [
    `Auto-generated repair round derived from the findings of ${closed.id} (${taskKindOf(closed)}).`,
    'The plugin did not verify the finding text: line numbers were removed because an edit anywhere above them invalidates them, and claims such as a target count, a symbol that still exists, or an action the product supports are the reporter\'s, not confirmed facts. Locate the cited code by content anchor (symbol, string, call site) and check every acceptance item against the current workspace before editing; if an item is already satisfied or impossible as written, report that instead of forcing a change.',
  ]
  if (excluded.length > 0) {
    lines.push(`Excluded from this contract on purpose: ${excluded.map((finding) => finding.file ?? finding.id).join(', ')} — the completion gate refuses those paths by default, so they need a human decision rather than a member edit.`)
  }
  return lines.join(' ')
}

export interface PlanQualityFollowUpOptions {
  /**
   * Whether a derived path exists in the workspace. Used only to classify a
   * finding as excluded-only; without it every derived path counts.
   */
  pathExists?: (path: string) => boolean
}

export function planQualityFollowUp(
  team: TeamState,
  closed: TeamTask,
  options: PlanQualityFollowUpOptions = {},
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
  if (nextRound > maxRounds) return escalate(`${closed.id} reached the ${kind} round ceiling (${maxRounds}); the loop cannot open round ${nextRound}`)

  if (kind === 'requirements') {
    const next: PlannedFollowUpTask = {
      kind: 'requirements',
      subject: `requirements-round-${nextRound}`,
      assignee: closed.assignee,
      dependencies: [],
      round: nextRound,
      objective: sanitizeReviewObjective(closed.objective, 'Converge remaining open questions'),
      acceptance: sanitizeReviewAcceptance(unresolvedFindings(closed).map((finding) => finding.requiredFix)),
    }
    return { created: [next], tasks: [next] }
  }

  const target = reviewedTargetOf(team, closed)
  const sourceId = closed.reviewedTaskId ?? closed.sourceTaskId ?? target?.id
  if (sourceId === undefined) return empty
  const source = team.tasks.find((item) => item.id === sourceId)
  const findings = unresolvedFindings(closed)
  const excluded = excludedFindingsOf(findings, options.pathExists)
  const actionable = findings.filter((finding) => !excluded.includes(finding))
  if (findings.length > 0 && actionable.length === 0) {
    return {
      ...empty,
      escalated: true,
      status: 'escalated',
      reason: `every finding of ${closed.id} cites only default-excluded paths (${excluded.map((finding) => finding.file ?? finding.id).join(', ')}); the completion gate classifies those out_of_scope, so no honest repair contract exists — a human must decide`,
      excludedFindings: excluded.map((finding) => finding.id),
    }
  }
  const findingIds = actionable.map((finding) => finding.id)
  if (hasOpenFollowUp(team, sourceId, findingIds)) return empty
  if (countRepairAttempts(team, sourceId, findingIds) >= policy.maxRepairAttempts) {
    return escalate(`${sourceId} already used ${policy.maxRepairAttempts} automatic repair attempts for these findings`)
  }

  // inScope is derived from the actionable findings below: the observed file
  // plus any workspace-relative paths referenced by the requiredFix
  // instructions, minus everything the completion gate refuses by default.
  const repairScope = repairScopeFromFindings(actionable, source?.inScope)
  const verifyCommands = source?.verify ?? closed.verify
  const implementer = schedulableAssignee(source?.assignee, team)
  // The causal edge to the failed gate is recorded explicitly: it cannot be a
  // `dependencies` entry, because a failed task never reaches `completed` and
  // `unsatisfiedDependencies` would then make this repair unclaimable forever.
  const repairDependencies = [sourceId]
  const repair: PlannedFollowUpTask = {
    id: `repair-round-${nextRound}`,
    kind: 'repair',
    subject: `repair-round-${nextRound}`,
    description: generatedRepairDescription(closed, excluded),
    assignee: implementer,
    dependencies: repairDependencies,
    round: nextRound,
    objective: source?.objective ?? closed.objective ?? `Fix findings from ${sourceId}`,
    inScope: repairScope,
    outOfScope: withoutScopeConflicts(source?.outOfScope, repairScope),
    verify: verifyCommands,
    acceptance: actionable.length > 0
      ? actionable.map((finding) => stripLineAnchors(finding.requiredFix))
      : verificationFailureAcceptance(closed),
    sourceTaskId: sourceId,
    sourceFindingIds: findingIds,
    findingSourceTaskIds: [closed.id],
    contractPaths: repairScope,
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

