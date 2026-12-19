/**
 * tools-quality: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */

import { isValidFindingLine, planQualityFollowUp } from './state.ts'
import { memberRuntime } from './tools-profile.ts'
import { isFindingReference } from './qg-guards.ts'
import { type AcceptanceResult, type ArtifactSnapshot, type CommandResult, type ReviewFinding, type TaskKind, type TeamMember, type TeamState, type TeamTask } from './types.ts'
import { join } from 'node:path'

const QUALITY_STEP_PATTERN = /审查|复核|审阅|验证|验收|审计|review|verify|verification|audit|acceptance/iu

export function qualityStepHint(
  kind: TaskKind,
  subject: string,
  description: string | undefined,
  reviewedTaskId: string | undefined,
): string | undefined {
  if (kind !== 'work' || reviewedTaskId !== undefined) return undefined
  if (!QUALITY_STEP_PATTERN.test(`${subject}\n${description ?? ''}`)) return undefined
  return 'This task is kind=work: no gate binds it and it cannot record a verdict. If it is meant to judge another task, cancel it with agent_teams_edit_plan remove_task and recreate it as kind=review with reviewedTaskId; if it re-checks the change itself, use kind=verification with acceptance + verify.'
}

/**
 * Say up front when the assignee's declared policy cannot plausibly do the
 * work. Two real tasks in the last two days were handed to members restricted
 * to read/glob/grep: one needed to write a file, the other to re-run a test
 * suite. Neither plugin nor captain could see the mismatch until the member had
 * already reported around it. The check stays advisory: the policy names are
 * the owner's, so the plugin cannot prove which host tool writes a file.
 * @param member - the assigned member, when the task names one.
 * @param kind - the normalized task kind.
 * @param verify - the task's verification commands.
 * @returns one sentence for the captain, or undefined when nothing looks off.
 */

export function policyFitHint(member: TeamMember | undefined, kind: TaskKind, verify: string[] | undefined): string | undefined {
  const allow = member?.toolFilter?.allow
  if (member === undefined || allow === undefined) return undefined
  const needsWrite = kind === 'implementation' || kind === 'repair' || kind === 'integration'
  const needsExec = (verify ?? []).length > 0
  if (!needsWrite && !needsExec) return undefined
  const needs = needsWrite && needsExec
    ? 'write files and run its verify commands'
    : needsWrite ? 'write files' : 'run its verify commands'
  return `Tool policy check: "${member.name}" is restricted to [${allow.join(', ')}], but this task must ${needs}. If the policy hides those tools, the member will fail at evidence time — give it a policy that allows them, or reassign the task, before it claims the work.`
}

export function parseFindings(value: unknown): ReviewFinding[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error('findings must be an array')
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`findings[${index}] must be an object`)
    }
    const raw = item as Record<string, unknown>
    if (typeof raw['id'] !== 'string' || raw['id'].trim() === '') throw new Error(`findings[${index}].id is required`)
    if (raw['severity'] !== 'low' && raw['severity'] !== 'medium' && raw['severity'] !== 'high' && raw['severity'] !== 'blocker') {
      throw new Error(`findings[${index}].severity is invalid`)
    }
    if (typeof raw['problem'] !== 'string' || raw['problem'].trim() === '') throw new Error(`findings[${index}].problem is required`)
    if (typeof raw['requiredFix'] !== 'string' || raw['requiredFix'].trim() === '') throw new Error(`findings[${index}].requiredFix is required`)
    return {
      id: raw['id'].trim(),
      severity: raw['severity'],
      problem: raw['problem'],
      requiredFix: raw['requiredFix'],
      // A blank optional file must be omitted, not persisted: durable-state
      // validation requires non-empty optional strings (issue #105 class).
      ...typeof raw['file'] === 'string' && raw['file'].trim() !== '' ? { file: raw['file'] } : {},
      // Only a contract-valid line is persisted. A model that materializes
      // "no line number" as -1 (or sends a non-integer) must not write a record
      // the durable validator rejects on the next read, which used to brick the
      // entire team (issue #188). The predicate is shared with
      // `isReviewFinding`, so the two sides cannot drift apart again.
      ...isValidFindingLine(raw['line']) ? { line: raw['line'] } : {},
      ...typeof raw['resolved'] === 'boolean' ? { resolved: raw['resolved'] } : {},
      ...raw['disposition'] === 'defer' || raw['disposition'] === 'risk-acceptance' ? { disposition: raw['disposition'] } : {},
      ...typeof raw['dispositionReason'] === 'string' ? { dispositionReason: raw['dispositionReason'] } : {},
      ...typeof raw['resolves'] === 'object' && raw['resolves'] !== null ? { resolves: raw['resolves'] as ReviewFinding['resolves'] } : {},
      ...isFindingReference(raw['withdraws']) ? { withdraws: raw['withdraws'] as ReviewFinding['withdraws'] } : {},
      ...isFindingReference(raw['supersedes']) ? { supersedes: raw['supersedes'] as ReviewFinding['supersedes'] } : {},
    }
  })
}

export function parseAcceptanceResults(value: unknown): AcceptanceResult[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error('acceptanceResults must be an array')
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`acceptanceResults[${index}] must be an object`)
    }
    const raw = item as Record<string, unknown>
    if (typeof raw['criterion'] !== 'string' || raw['criterion'].trim() === '') {
      throw new Error(`acceptanceResults[${index}].criterion is required`)
    }
    if (raw['status'] !== 'passed' && raw['status'] !== 'failed') {
      throw new Error(`acceptanceResults[${index}].status must be passed or failed`)
    }
    return {
      criterion: raw['criterion'],
      status: raw['status'],
      ...typeof raw['evidence'] === 'string' ? { evidence: raw['evidence'] } : {},
    }
  })
}

export function parseCommandResults(value: unknown): CommandResult[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error('commandsRun must be an array')
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`commandsRun[${index}] must be an object`)
    }
    const raw = item as Record<string, unknown>
    if (typeof raw['command'] !== 'string' || raw['command'].trim() === '') {
      throw new Error(`commandsRun[${index}].command is required`)
    }
    if (raw['status'] !== 'passed' && raw['status'] !== 'failed' && raw['status'] !== 'not_run' && raw['status'] !== 'blocked') {
      throw new Error(`commandsRun[${index}].status must be passed, failed, not_run or blocked`)
    }
    if ((raw['status'] === 'not_run' || raw['status'] === 'blocked') && raw['exitCode'] !== undefined) {
      throw new Error(`commandsRun[${index}]: unexecuted checks cannot have an exitCode`)
    }
    // Same predicate as `isCommandResult`: an exit code is persisted only when
    // the durable reader will accept it. `1.5`/`1e21` are numbers but not safe
    // integers, and writing them used to brick team.json permanently —the
    // write succeeded, then every later read threw (issue #188/#105 class).
    if (raw['exitCode'] !== undefined && !Number.isSafeInteger(raw['exitCode'])) {
      throw new Error(`commandsRun[${index}].exitCode must be a safe integer (got ${JSON.stringify(raw['exitCode'])})`)
    }
    return {
      command: raw['command'],
      status: raw['status'],
      ...raw['exitCode'] === undefined ? {} : { exitCode: raw['exitCode'] as number },
      ...typeof raw['evidence'] === 'string' ? { evidence: raw['evidence'] } : {},
    }
  })
}

export function applyQualityFollowUp(
  team: TeamState,
  closed: TeamTask,
  snapshotPaths?: (paths: readonly string[]) => ArtifactSnapshot,
  pathExists?: (path: string) => boolean,
): { created: TeamTask[]; escalated: boolean; reason?: string; excludedFindings?: string[] } {
  const planned = planQualityFollowUp(team, closed)
  if (planned.escalated === true) team.escalated = true
  const created: TeamTask[] = []
  const existing = [...team.tasks]
  const now = Date.now()
  const idBySubject = new Map<string, string>()
  for (const draft of planned.created) {
    team.taskSeq += 1
    const id = `t${team.taskSeq}`
    if (draft.id !== undefined) idBySubject.set(draft.id, id)
    if (draft.subject !== undefined) idBySubject.set(draft.subject, id)
    const dependencies = (draft.dependencies ?? []).map((dependency) => {
      if (team.tasks.some((item) => item.id === dependency)) return dependency
      return idBySubject.get(dependency) ?? dependency
    })
    // Record the workspace the generated work order was derived from, so a
    // later round that changes a cited file can mark it stale instead of
    // letting a member read a frozen snapshot as authoritative (issue #174).
    const contractSnapshot = draft.contractPaths === undefined || draft.contractPaths.length === 0 || snapshotPaths === undefined
      ? undefined
      : snapshotPaths(draft.contractPaths)
    const next: TeamTask = {
      id,
      subject: draft.subject ?? `${draft.kind}-round-${draft.round ?? 1}`,
      status: 'pending',
      assignee: draft.assignee,
      dependencies,
      attempt: 0,
      createdAt: now,
      updatedAt: now,
      kind: draft.kind,
      ...draft.description === undefined ? {} : { description: draft.description },
      ...draft.round === undefined ? {} : { round: draft.round },
      ...draft.objective === undefined ? {} : { objective: draft.objective },
      ...draft.inScope === undefined ? {} : { inScope: draft.inScope },
      ...draft.outOfScope === undefined ? {} : { outOfScope: draft.outOfScope },
      ...draft.acceptance === undefined ? {} : { acceptance: draft.acceptance },
      ...draft.verify === undefined ? {} : { verify: draft.verify },
      ...draft.sourceTaskId === undefined ? {} : { sourceTaskId: draft.sourceTaskId },
      ...draft.sourceFindingIds === undefined ? {} : { sourceFindingIds: draft.sourceFindingIds },
      ...draft.excludedFindingIds === undefined ? {} : { excludedFindingIds: draft.excludedFindingIds },
      ...draft.nonGoals === undefined ? {} : { nonGoals: draft.nonGoals },
      ...draft.findingSourceTaskIds === undefined ? {} : { findingSourceTaskIds: draft.findingSourceTaskIds },
      ...draft.reviewedTaskId === undefined ? {} : { reviewedTaskId: idBySubject.get(draft.reviewedTaskId) ?? draft.reviewedTaskId },
      ...draft.scopeBasis === undefined ? {} : { scopeBasis: draft.scopeBasis },
      ...contractSnapshot === undefined ? {} : { contractSnapshot },
    }
    team.tasks.push(next)
    created.push(next)
  }
  // A staged full delivery plan may already contain downstream integration
  // work that points at the first requirements/review gate. When that gate
  // opens an automatic revision loop, move only still-pending downstream
  // edges to the new terminal gate so the approved plan can continue after
  // the repair instead of waiting forever on an intentionally failed task.
  const replacement = created.at(-1)
  if (replacement !== undefined) {
    for (const task of existing) {
      if (task.status !== 'pending' || !task.dependencies.includes(closed.id)) continue
      task.dependencies = task.dependencies.map((dependency) => (
        dependency === closed.id ? replacement.id : dependency
      ))
      task.updatedAt = now
    }
  }
  return {
    created,
    escalated: planned.escalated === true,
    ...planned.reason === undefined ? {} : { reason: planned.reason },
    ...planned.excludedFindings === undefined ? {} : { excludedFindings: planned.excludedFindings },
  }
}

/** Build the `memberRuntime` config handed to member helpers. */

