/**
 * qg-review-chain: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  TERMINAL_TASK_STATUSES,
  type AutoCancelReason,
  type ReviewPolicy,
  type TaskStatus,
  type TeamState,
  type TeamTask,
} from './types.ts'

import { WRITE_KINDS, taskKindOf } from './qg-kinds.ts'
import { dependencyClosureContains, dependencyClosureIds, isRecord } from './qg-shared.ts'

export const DEFAULT_REVIEW_POLICY: Required<Pick<
  ReviewPolicy,
  'requirementsMinRounds' | 'requirementsMaxRounds' | 'codeMaxRounds' | 'autoExtendRounds' | 'maxRepairAttempts'
>> = {
  requirementsMinRounds: 1,
  requirementsMaxRounds: 4,
  codeMaxRounds: 3,
  autoExtendRounds: 3,
  maxRepairAttempts: 2,
}

export function resolveReviewPolicy(policy: ReviewPolicy | undefined): Required<typeof DEFAULT_REVIEW_POLICY> & ReviewPolicy {
  return {
    ...DEFAULT_REVIEW_POLICY,
    ...policy,
    requirementsMinRounds: policy?.requirementsMinRounds ?? DEFAULT_REVIEW_POLICY.requirementsMinRounds,
    requirementsMaxRounds: policy?.requirementsMaxRounds ?? DEFAULT_REVIEW_POLICY.requirementsMaxRounds,
    codeMaxRounds: policy?.codeMaxRounds ?? DEFAULT_REVIEW_POLICY.codeMaxRounds,
    autoExtendRounds: policy?.autoExtendRounds ?? DEFAULT_REVIEW_POLICY.autoExtendRounds,
    maxRepairAttempts: policy?.maxRepairAttempts ?? DEFAULT_REVIEW_POLICY.maxRepairAttempts,
  }
}

export function isReviewPolicy(value: unknown): value is ReviewPolicy {
  if (value === undefined) return true
  if (!isRecord(value)) return false
  const numbers = ['requirementsMinRounds', 'requirementsMaxRounds', 'codeMaxRounds', 'maxRepairAttempts'] as const
  for (const key of numbers) {
    const item = value[key]
    if (item === undefined) continue
    if (!Number.isSafeInteger(item) || (item as number) < 1) return false
  }
  const extension = value['autoExtendRounds']
  if (extension !== undefined && (!Number.isSafeInteger(extension) || (extension as number) < 0)) return false
  const min = (value['requirementsMinRounds'] as number | undefined) ?? DEFAULT_REVIEW_POLICY.requirementsMinRounds
  const max = (value['requirementsMaxRounds'] as number | undefined) ?? DEFAULT_REVIEW_POLICY.requirementsMaxRounds
  if (min > max) return false
  if (value['requiredReviewers'] !== undefined) {
    if (!Array.isArray(value['requiredReviewers'])) return false
    if (!value['requiredReviewers'].every((item) => typeof item === 'string' && item.trim() !== '')) return false
  }
  const allowed = new Set([...numbers, 'requiredReviewers'])
  return Object.keys(value).every((key) => allowed.has(key))
}

/** Normalize a workspace-relative POSIX path. `undefined` means illegal. */

type ReviewTask = Pick<TeamTask, 'kind' | 'reviewedTaskId' | 'sourceTaskId' | 'assignee'> & {
  /** Absent at plan/creation time; present once the task exists on the board. */
  status?: TeamTask['status']
  dependencies?: readonly string[]
}

interface WriteChain {
  writes: TeamTask[]
  error?: string
  /** Task ids that prove the chain invalid; only present alongside `error`. */
  blockedBy?: string[]
}

/**
 * Writes whose authorship disqualifies a reviewer: everything reachable from
 * the review's dependencies plus its explicit link (C2-2). A review that only
 * serialises behind another branch still counts that branch's author as
 * non-independent, even though it does not judge that branch.
 *
 * Validate the entire causal DAG, rather than treating a stopped walk as proof.
 */

export function authorLineage(team: TeamState, task: ReviewTask): WriteChain {
  const byId = new Map(team.tasks.map(item => [item.id, item]))
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const writes: TeamTask[] = []
  let error: string | undefined
  let blockedBy: string[] | undefined
  const walk = (id: string): void => {
    if (error !== undefined) return
    if (visiting.has(id)) { error = `review source/dependency cycle at ${id}`; blockedBy = [...visiting]; return }
    if (visited.has(id)) return
    const item = byId.get(id)
    if (item === undefined) { error = `review source/dependency ${id} does not exist`; blockedBy = [id]; return }
    visiting.add(id)
    if (WRITE_KINDS.includes(taskKindOf(item))) writes.push(item)
    if (taskKindOf(item) === 'repair' && item.sourceTaskId === undefined) { error = `repair ${id} has no sourceTaskId`; blockedBy = [id] }
    if (item.sourceTaskId !== undefined) {
      const source = byId.get(item.sourceTaskId)
      if (source === undefined || !WRITE_KINDS.includes(taskKindOf(source))) { error = `task ${id} has invalid source ${item.sourceTaskId}`; blockedBy = [id, item.sourceTaskId] }
      else walk(source.id)
    }
    if (item.reviewedTaskId !== undefined) walk(item.reviewedTaskId)
    for (const dependency of item.dependencies) walk(dependency)
    visiting.delete(id)
    visited.add(id)
  }
  for (const id of [...(task.dependencies ?? []), ...(task.reviewedTaskId === undefined ? [] : [task.reviewedTaskId])]) walk(id)
  return { writes, ...error === undefined ? {} : { error, ...(blockedBy === undefined ? {} : { blockedBy }) } }
}

/**
 * Writes this gate actually judges and must therefore bind: the explicit
 * `reviewedTaskId`/`sourceTaskId`, its repair chain upward through
 * `sourceTaskId`, and the fix rounds this review actually waited for.
 *
 * Dependency siblings are deliberately excluded. A review of A that merely
 * waits for C used to inherit C's authorship set, so finishing it silently
 * "covered" C and C's attempt was never bound (probe: `dependencies:['A','C']`
 * with `reviewedTaskId:'A'` passed delivery although C was never inspected).
 * A *repair of the judged chain* is different: when the review depends on that
 * repair (the S-BC shape `t1 <- t5(repair) <- t6(verify) <- t4(review of t1)`),
 * it judged the fixed revision, so the repair belongs to the scope it must bind.
 * C3-6 keeps the multi-branch case: only branches the verdict chain names count,
 * and this version adds no multi-target field — other branches need their own
 * review.
 */

export function reviewedLineage(team: TeamState, task: ReviewTask): WriteChain {
  const byId = new Map(team.tasks.map(item => [item.id, item]))
  const explicit = task.reviewedTaskId ?? task.sourceTaskId
    ?? (task.dependencies ?? []).find(id => {
      const item = byId.get(id)
      return item !== undefined && WRITE_KINDS.includes(taskKindOf(item))
    })
  if (explicit === undefined) return { writes: [] }
  const root = byId.get(explicit)
  if (root === undefined) return { writes: [], error: `reviewed task ${explicit} does not exist`, blockedBy: [explicit] }
  if (!WRITE_KINDS.includes(taskKindOf(root))) return { writes: [], error: `reviewed task ${explicit} must be an existing implementation/repair`, blockedBy: [explicit] }
  const writes: TeamTask[] = []
  const seen = new Set<string>()
  let cursor: TeamTask | undefined = root
  while (cursor !== undefined && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    writes.push(cursor)
    cursor = cursor.sourceTaskId === undefined ? undefined : byId.get(cursor.sourceTaskId)
  }
  // Fix rounds the review actually waited for. Requiring the dependency edge is
  // what separates "this verdict judged the repaired revision" from "this verdict
  // predates the repair": a repair created after the verdict is not in its
  // closure and must still get its own review.
  const dependencies = task.dependencies ?? []
  let grew = true
  while (grew) {
    grew = false
    for (const candidate of team.tasks) {
      if (seen.has(candidate.id) || taskKindOf(candidate) !== 'repair') continue
      if (candidate.sourceTaskId === undefined || !seen.has(candidate.sourceTaskId)) continue
      if (!dependencyClosureContains(team.tasks, dependencies, candidate.id)) continue
      seen.add(candidate.id)
      writes.push(candidate)
      grew = true
    }
  }
  return { writes }
}

/**
 * A completed repair in this chain that replaced a failed/cancelled write. The
 * failed record itself is never rewritten (#48, E18); only the delivery
 * decision may rely on the repair that superseded it. A still-active ancestor
 * (pending/claimed/in_progress) is never superseded: its work is not history,
 * and letting a review pass over it would hide an unfinished write.
 */

export function supersedingRepair(item: TeamTask, writes: readonly TeamTask[]): TeamTask | undefined {
  if (item.status === 'completed' || item.status === 'pending' || item.status === 'claimed' || item.status === 'in_progress') return undefined
  const inChain = new Map(writes.map(write => [write.id, write]))
  for (const candidate of writes) {
    if (candidate.id === item.id || candidate.status !== 'completed' || taskKindOf(candidate) !== 'repair') continue
    let cursor: TeamTask | undefined = candidate
    const visited = new Set<string>()
    while (cursor !== undefined && !visited.has(cursor.id)) {
      visited.add(cursor.id)
      const sourceId: string | undefined = cursor.sourceTaskId
      if (sourceId === undefined) break
      if (sourceId === item.id) return candidate
      cursor = inChain.get(sourceId)
    }
  }
  return undefined
}

/** Shared by planning, execution, automatic scheduling and final delivery. */

export function reviewEligibilityError(team: TeamState, task: ReviewTask, reviewer = task.assignee, execution = false): string | undefined {
  const link = reviewLinkError(team, task, reviewer, execution)
  if (link !== undefined) return link
  if (!execution) return undefined
  return reviewWriteStateError(team, task)
}

/**
 * Whether the review's *chain* is permanently dead: a bad target/source linkage,
 * a failed or cancelled dependency with no completed repair behind it, an
 * unknown historical author, or a judged write that already failed or was
 * cancelled and nothing in the chain supersedes it.
 *
 * An ancestor that is merely still running is **not** included. It may finish,
 * so the review is waiting, not doomed, and cancelling it would throw away work
 * that becomes runnable a moment later. Roster troubles (nobody independent, the
 * current owner authored a write) are excluded for the same reason: reassigning
 * fixes those.
 */

export function reviewChainDead(team: TeamState, task: ReviewTask): boolean {
  if (taskKindOf(task as TeamTask) !== 'review') return false
  if (authorLineage(team, task).error !== undefined) return true
  if (failedDependencyError(team, task) !== undefined) return true
  const lineage = authorLineage(team, task)
  for (const item of lineage.writes) {
    if (item.status === 'failed' || item.status === 'cancelled') {
      if (supersedingRepair(item, lineage.writes) === undefined) return true
      continue
    }
    if ((item.attempt ?? 0) > 0 && item.writeAuthorsComplete !== true) return true
  }
  return false
}

/** Structural failure that already doomed a never-started verdict chain. */
export interface VerdictChainFailure {
  code: AutoCancelReason['code']
  reason: string
  blockedBy: string[]
}

/** One never-started verdict task the plugin cancelled, with its reason. */
export interface OrphanVerdictCancellation {
  taskId: string
  kind: 'review' | 'verification'
  reason: AutoCancelReason
}

/** Repairs that have not died: a pending/running/completed repair is still the plan. */
const SETTLED_REPAIR_STATUSES: readonly TaskStatus[] = ['pending', 'claimed', 'in_progress', 'completed']

/**
 * The terminal fact that makes a never-started review/verification chain
 * impossible to complete, or `undefined` when it can still run. Mirrors
 * `reviewChainDead` and applies the same structural test to verification: a
 * chain that already lost a judged write, a dependency or its authorship can
 * never become ready.
 *
 * Still-running ancestors, roster troubles and a failed write already covered by
 * a pending/completed repair are NOT terminal facts: those tasks are waiting or
 * fixable and must not be auto-cancelled.
 */
export function verdictChainFailure(team: TeamState, task: TeamTask): VerdictChainFailure | undefined {
  const kind = taskKindOf(task)
  if (kind !== 'review' && kind !== 'verification') return undefined
  const lineage = authorLineage(team, task)
  if (lineage.error !== undefined) {
    return { code: 'invalid-lineage', reason: lineage.error, blockedBy: lineage.blockedBy ?? [] }
  }
  for (const dependency of task.dependencies) {
    const upstream = team.tasks.find(item => item.id === dependency)
    if (upstream === undefined) continue
    if (upstream.status !== 'failed' && upstream.status !== 'cancelled') continue
    if (repairCoversDependency(team.tasks, task, dependency, SETTLED_REPAIR_STATUSES)) continue
    return {
      code: 'dead-dependency',
      reason: `${kind} must not depend on ${upstream.status} task "${dependency}" and no live repair in this chain supersedes it`,
      blockedBy: [dependency],
    }
  }
  for (const item of lineage.writes) {
    if (item.status === 'failed' || item.status === 'cancelled') {
      if (supersedingRepair(item, lineage.writes) !== undefined) continue
      if (repairCoversDependency(team.tasks, task, item.id, SETTLED_REPAIR_STATUSES)) continue
      return {
        code: 'dead-write',
        reason: `judged write ${item.id} is ${item.status} and no repair in this chain supersedes it`,
        blockedBy: [item.id],
      }
    }
    if ((item.attempt ?? 0) > 0 && item.writeAuthorsComplete !== true) {
      return {
        code: 'incomplete-authors',
        reason: `judged write ${item.id} has unknown historical write authors (attempt ${item.attempt ?? 0}); independent ${kind} is blocked`,
        blockedBy: [item.id],
      }
    }
  }
  return undefined
}

/**
 * Deterministically cancel never-started verdict tasks whose chain is already
 * dead: `pending`, attempt 0, not handoff-quiescing, kind review/verification,
 * and `verdictChainFailure` names a terminal fact with no live repair ahead of
 * it. Running, already-attempted, waiting-on-live-upstream and repaired tasks
 * are left exactly as they are. Dependencies are never rewritten: downstream
 * pending work is the captain's to replan through `edit_plan`.
 *
 * Mutates the in-memory team only; the caller persists it under its lock.
 */
export function cancelOrphanVerdictTasks(team: TeamState, now: number = Date.now()): OrphanVerdictCancellation[] {
  const cancelled: OrphanVerdictCancellation[] = []
  // A cancelled verdict can itself be the dead upstream that strands the next
  // verdict in a chain, so one pass in array order is not enough: iterate to a
  // fixed point. Each task is cancelled at most once and no task is ever
  // created here, so the loop terminates in at most `team.tasks.length` passes.
  let changed = true
  while (changed) {
    changed = false
    for (const task of team.tasks) {
      if (task.status !== 'pending' || (task.attempt ?? 0) !== 0 || task.reassigning === true) continue
      const kind = taskKindOf(task)
      if (kind !== 'review' && kind !== 'verification') continue
      const failure = verdictChainFailure(team, task)
      if (failure === undefined) continue
      const reason: AutoCancelReason = { code: failure.code, reason: failure.reason, blockedBy: failure.blockedBy, at: now }
      task.status = 'cancelled'
      task.autoCancelReason = reason
      if (task.output === undefined) task.output = `Auto-cancelled before start: ${failure.reason}`
      task.updatedAt = now
      cancelled.push({ taskId: task.id, kind, reason })
      changed = true
    }
  }
  return cancelled
}

/**
 * Causality and authorship of the review itself: does it name a real write, does
 * its dependency closure reach that write, is the reviewer an independent active
 * member, and was every write's authorship accumulated rather than guessed.
 */

function reviewLinkError(
  team: TeamState,
  task: ReviewTask,
  reviewer: string | undefined,
  execution: boolean,
): string | undefined {
  if (taskKindOf(task as TeamTask) !== 'review') return undefined
  const target = team.tasks.find(item => item.id === task.reviewedTaskId)
  if (target === undefined || !WRITE_KINDS.includes(taskKindOf(target))) return `reviewed task ${task.reviewedTaskId ?? '(missing)'} must be an existing implementation/repair`
  if (!dependencyClosureContains(team.tasks, task.dependencies ?? [], target.id)) return `review must depend on reviewed task ${target.id} (directly or transitively)`
  const lineage = authorLineage(team, task)
  if (lineage.error !== undefined) return lineage.error
  // A hand-written or migrated record can carry an edge the create path never
  // allows. Re-check it here so such a review fails closed with the same wording
  // the planner uses, instead of looking schedulable forever.
  const failedEdge = failedDependencyError(team, task)
  if (failedEdge !== undefined) return failedEdge
  if (reviewer !== undefined && reviewer !== 'captain') {
    const known = team.members.some(member => member.name === reviewer)
    const active = team.members.some(member => member.name === reviewer && member.status !== 'removed')
    // A verdict can only be recorded while its owner holds the task, so a finished
    // review's reviewer is historical provenance. Removing that member later used
    // to void every review they had passed (`reviewer … is not an active member`),
    // retroactively, for work nobody could redo. Live reviews still need an active
    // owner because their next update would come from them.
    if (!(task.status !== undefined && TERMINAL_TASK_STATUSES.includes(task.status) ? known : active)) return `reviewer ${reviewer} is not an active member`
  }
  if (execution && reviewer === undefined) return 'review requires an independent owner'
  for (const item of lineage.writes) {
    if (reviewer !== undefined && (item.assignee === reviewer || item.writeAuthors?.includes(reviewer))) return `reviewer ${reviewer} authored ${item.id}; choose an independent reviewer`
    if ((item.attempt ?? 0) > 0 && item.writeAuthorsComplete !== true) {
      return `task ${item.id} has unknown historical write authors; independent review is blocked (the record predates author tracking and cannot be back-filled — recreate the chain with a complete source)`
    }
  }
  return undefined
}

/**
 * A review may not depend on a failed/cancelled task: that edge can never be
 * satisfied, so the review would wait forever with no visible reason.
 *
 * The exception is the same one `pendingWriteDependencies` and
 * `supersedingRepair` apply: once a completed repair in this task's own chain
 * carries the revision of that failed write, the causal edge has moved to
 * `sourceTaskId` and the dependency is history. Without the exception, a review
 * planned while the ancestor was still running would be locked out forever the
 * moment the ancestor failed — which is exactly the dead end F4 describes.
 */

function failedDependencyError(team: TeamState, task: ReviewTask): string | undefined {
  for (const dependency of task.dependencies ?? []) {
    const upstream = team.tasks.find(item => item.id === dependency)
    if (upstream === undefined) continue
    if (upstream.status !== 'failed' && upstream.status !== 'cancelled') continue
    if (repairCoversDependency(team.tasks, task as TeamTask, dependency)) continue
    return `${taskKindOf(task as TeamTask)} must not depend on ${upstream.status} task "${dependency}"`
  }
  return undefined
}

/**
 * Can the judged writes actually be reviewed now? A failed/cancelled write that
 * a completed repair in this chain replaced is history, not an open gap: the
 * repair carries the current revision and its own complete authorship. A
 * still-active ancestor keeps failing closed.
 */

function reviewWriteStateError(team: TeamState, task: ReviewTask): string | undefined {
  const lineage = authorLineage(team, task)
  if (lineage.error !== undefined) return lineage.error
  for (const item of lineage.writes) {
    if (item.status !== 'completed' && supersedingRepair(item, lineage.writes) !== undefined) continue
    if (item.status !== 'completed') {
      return `task ${item.id} is ${item.status} and no completed repair of it exists in this review chain; complete the repair (or re-review the repair that supersedes it) before reviewing`
    }
    if (item.assignee === undefined || item.writeAuthorsComplete !== true || !item.writeAuthors?.includes(item.assignee)) return `task ${item.id} has incomplete write authors or is not completed`
  }
  return undefined
}

/** Read-only, actionable scheduling diagnostic; never rotates an attempt. */

export function reviewBlocker(team: TeamState, task: TeamTask): string | undefined {
  if (taskKindOf(task) !== 'review' || TERMINAL_TASK_STATUSES.includes(task.status)) return undefined
  // Ownership is a scheduling detail here, not a reason a pending review cannot
  // run: report the chain blockage with the same sentence a claim would fail
  // with, so a stalled review is never silent (F2).
  const structural = reviewLinkError(team, task, task.assignee, false) ?? reviewWriteStateError(team, task)
  if (structural !== undefined) return `${task.id}: ${structural}`
  const candidates = team.members.filter(member => member.status !== 'removed'
    && (task.assignee === undefined || task.assignee === member.name)
    && reviewEligibilityError(team, task, member.name) === undefined)
  if (task.assignee === 'captain') return undefined
  if (candidates.length === 0) return `${task.id}: no independent reviewer; add/select a non-author member or eligible captain takeover`
  if (candidates.every(member => member.status === 'working' || member.stopping === true)) return `${task.id}: waiting for an independent reviewer to become available`
  return undefined
}

export function reviewedTargetOf(team: TeamState, task: TeamTask): TeamTask | undefined {
  const explicit = task.reviewedTaskId ?? task.sourceTaskId
  if (taskKindOf(task) === 'verification') {
    // A verification judges one write frontier, never every causal ancestor.
    // Validate the whole DAG before treating a stopped walk as proof.
    if (authorLineage(team, task).error !== undefined) return undefined
    const byId = new Map(team.tasks.map(item => [item.id, item])), targets = new Set<string>(), seen = new Set<string>()
    const walk = (id: string): void => { if (seen.has(id)) return; seen.add(id); const item = byId.get(id); if (!item) return; if (WRITE_KINDS.includes(taskKindOf(item))) { targets.add(id); return }; for (const dependency of item.dependencies) walk(dependency) }
    for (const dependency of task.dependencies) walk(dependency)
    if (targets.size !== 1) return undefined
    const id = [...targets][0]!
    if (explicit !== undefined && explicit !== id) return undefined
    return byId.get(id)
  }
  if (explicit !== undefined) return team.tasks.find(item => item.id === explicit && WRITE_KINDS.includes(taskKindOf(item)))
  const targets = task.dependencies.map(id => team.tasks.find(item => item.id === id)).filter((item): item is TeamTask => item !== undefined && WRITE_KINDS.includes(taskKindOf(item)))
  return targets.length === 1 ? targets[0] : undefined
}

/**
 * Bind a closing verdict to the revision it judged: the target's execution
 * generation plus the bytes of the paths it changed. Without this a `pass` is
 * only a task record, and delivery cannot tell that the reviewed bytes were
 * edited or deleted afterwards. `gaps` carries the parts of the reviewed scope
 * that could not be enumerated, `scope` the patterns it bound, and
 * `duringDrift` any change observed between claim and close — partial or
 * moving coverage is never read as complete.
 */

export function repairCoversDependency(
  tasks: readonly TeamTask[],
  task: TeamTask,
  dependencyId: string,
  /** Repair statuses that count as covering; default: only a completed repair is proof. */
  accepted: readonly TaskStatus[] = ['completed'],
): boolean {
  const byId = new Map(tasks.map(item => [item.id, item]))
  const dependency = byId.get(dependencyId)
  if (dependency === undefined) return false
  if (dependency.status !== 'failed' && dependency.status !== 'cancelled') return false
  if (!WRITE_KINDS.includes(taskKindOf(dependency))) return false
  const closure = dependencyClosureIds(tasks, [
    ...(task.dependencies ?? []),
    ...(task.reviewedTaskId === undefined ? [] : [task.reviewedTaskId]),
    ...(task.sourceTaskId === undefined ? [] : [task.sourceTaskId]),
  ])
  const candidates = [task, ...closure.map(id => byId.get(id)).filter((item): item is TeamTask => item !== undefined)]
  for (const candidate of candidates) {
    if (taskKindOf(candidate) !== 'repair' || !accepted.includes(candidate.status)) continue
    let cursor: TeamTask | undefined = candidate
    const visited = new Set<string>()
    while (cursor !== undefined && !visited.has(cursor.id)) {
      visited.add(cursor.id)
      const sourceId: string | undefined = cursor.sourceTaskId
      if (sourceId === undefined) break
      if (sourceId === dependencyId) return true
      cursor = byId.get(sourceId)
    }
  }
  return false
}

/**
 * Dependencies still owed, ignoring a failed write a completed repair already
 * replaced. Equivalent to `unsatisfiedDependencies` for every other case.
 */

export function pendingWriteDependencies(tasks: readonly TeamTask[], task: TeamTask): string[] {
  const byId = new Map(tasks.map(item => [item.id, item]))
  return (task.dependencies ?? []).filter((id) => {
    if (byId.get(id)?.status === 'completed') return false
    return !repairCoversDependency(tasks, task, id)
  })
}

export function lineageRoot(team: TeamState, task: TeamTask): string | undefined {
  let current = task
  const visited = new Set<string>()
  while (!visited.has(current.id)) {
    visited.add(current.id)
    const nextId = current.reviewedTaskId ?? current.sourceTaskId ?? current.dependencies[0]
    const next = nextId === undefined ? undefined : team.tasks.find((item) => item.id === nextId)
    if (next === undefined) break
    current = next
  }
  if (current.id === task.id) {
    const kind = taskKindOf(task)
    return kind === 'implementation' || kind === 'repair' ? task.id : undefined
  }
  return current.id
}

const VERDICT_WEIGHT: Readonly<Record<string, number>> = { verification: 1, review: 2, requirements: 2 }

/**
 * Does `candidate` cover `prior`'s evidence? A later sound verdict that either
 * depends on the prior gate or judges the same artifact lineage supersedes it,
 * so a legitimately changed revision does not block delivery forever behind an
 * old snapshot.
 */

export function supersedes(team: TeamState, candidate: TeamTask, prior: TeamTask): boolean {
  if (candidate.id === prior.id || candidate.status !== 'completed') return false
  if ((VERDICT_WEIGHT[taskKindOf(candidate)] ?? 0) < (VERDICT_WEIGHT[taskKindOf(prior)] ?? 0)) return false
  if (candidate.createdAt < prior.createdAt) return false
  if (candidate.createdAt === prior.createdAt && (candidate.round ?? 0) <= (prior.round ?? 0)) return false
  if (dependencyClosureContains(team.tasks, candidate.dependencies, prior.id)) return true
  const candidateRoot = lineageRoot(team, candidate)
  return candidateRoot !== undefined && candidateRoot === lineageRoot(team, prior)
}

/** Paths whose current bytes decide whether recorded verdicts and orders hold. */
