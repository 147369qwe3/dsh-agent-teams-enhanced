/**
 * qg-loop: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  type TaskKind,
  type TeamState,
} from './types.ts'

import { DEFAULT_REVIEW_ACCEPTANCE, DEFAULT_REVIEW_OBJECTIVE } from './qg-contract.ts'
import { canDeclareDelivery, type DeliveryAudit, unresolvedGates } from './qg-delivery.ts'
import { isReviewFinding } from './qg-guards.ts'
import { OPEN_STATUSES, QUALITY_KINDS, WRITE_KINDS, taskKindOf } from './qg-kinds.ts'
import { nonemptyString } from './qg-shared.ts'

export interface ResumeTeamResult {
  ok?: boolean
  status: 'resumed' | 'already_running' | 'rejected'
  team?: TeamState
  error?: string
}

export type QualityLoopState = 'running' | 'halted' | 'escalated' | 'deliverable' | 'blocked'

export interface QualityLoopSnapshot {
  state: QualityLoopState
  halted: boolean
  escalated: boolean
  deliverable: boolean
  summary: string
  /** Non-blocking gate observations (stale verdicts and work orders). */
  warnings: string[]
}

/** Keep a single-line summary readable: first few distinct warnings, then a count. */
const MAX_SUMMARY_WARNINGS = 3

function cappedWarnings(warnings: readonly string[]): string[] {
  const unique = [...new Set(warnings)]
  if (unique.length <= MAX_SUMMARY_WARNINGS) return unique
  return [...unique.slice(0, MAX_SUMMARY_WARNINGS), `…and ${unique.length - MAX_SUMMARY_WARNINGS} more warning(s)`]
}

export interface QualityGraphDraft {
  subject: string
  kind: TaskKind
  assignee?: string
  dependencies: string[]
  objective: string
  acceptance: string[]
  inScope?: string[]
  verify?: string[]
  coverageOf?: string[]
}

export function resumeTeamState(team: TeamState, reason: string): ResumeTeamResult {
  if (!nonemptyString(reason)) {
    return { ok: false, status: 'rejected', error: 'resume requires a non-empty reason' }
  }
  if (team.halted !== true) {
    return { ok: true, status: 'already_running', team }
  }
  return {
    ok: true,
    status: 'resumed',
    team: {
      ...team,
      halted: false,
      haltedAt: undefined,
    },
  }
}

/**
 * The durable `findings[].line` contract, shared by the write-side parser
 * (`parseFindings`) and the durable validator (`isReviewFinding`) so the two
 * cannot drift apart again (issue #188, #105 class).
 */

export function defaultQualityDeliveryGraph(input: {
  goal: string
  implementer?: string
  reviewer?: string
  analyst?: string
  tester?: string
  integrator?: string
}): QualityGraphDraft[] {
  const goal = input.goal.trim() || 'the stated user goal'
  const analyst = input.analyst
  const implementer = input.implementer
  const tester = input.tester ?? input.implementer
  const reviewer = input.reviewer
  const integrator = input.integrator ?? input.reviewer
  return [
    {
      subject: 'requirements-round-1',
      kind: 'requirements',
      assignee: analyst,
      dependencies: [],
      objective: `Converge requirements for: ${goal}`,
      acceptance: ['Open questions are closed or explicitly deferred', 'Acceptance criteria are testable'],
      coverageOf: [goal],
    },
    {
      subject: 'implementation',
      kind: 'implementation',
      assignee: implementer,
      dependencies: ['requirements-round-1'],
      objective: `Implement the approved requirements for: ${goal}`,
      acceptance: ['The implementation matches the approved requirements'],
      inScope: ['src/'],
      verify: ['pnpm test'],
      coverageOf: [goal],
    },
    {
      subject: 'verification',
      kind: 'verification',
      assignee: tester,
      dependencies: ['implementation'],
      objective: `Verify the implementation of: ${goal}`,
      acceptance: ['Declared verification commands pass'],
      coverageOf: [goal],
    },
    {
      subject: 'review-round-1',
      kind: 'review',
      assignee: reviewer,
      dependencies: ['verification'],
      objective: DEFAULT_REVIEW_OBJECTIVE,
      acceptance: [...DEFAULT_REVIEW_ACCEPTANCE],
      coverageOf: [goal],
    },
    {
      subject: 'integration',
      kind: 'integration',
      assignee: integrator,
      dependencies: ['review-round-1'],
      objective: `Confirm the team can declare delivery for: ${goal}`,
      acceptance: ['All required quality tasks are completed with passing reviews'],
      coverageOf: [goal],
    },
  ]
}

export function qualityPlanningPrompt(): string {
  return [
    'When the user explicitly requests full quality-mode planning, use this order unless a constraint forbids a stage: requirements → implementation → verification → review → integration.',
    'Build that entire DAG while the team is staged: an implementation may be created before requirements finishes when its dependency chain includes that requirements task. This is supported; do not wait for requirements to run and do not inspect plugin source to confirm it.',
    'A staged integration task may depend on review round 1. If that review later returns needs_revision, the system automatically rewires still-pending downstream dependencies to the generated repair + next-review gate, so keep integration in the original plan instead of omitting or manually recreating it.',
    'Derive inScope and verification commands from the actual workspace or explicit profile; never assume src/ or pnpm test.',
    'Structure the DAG in phases: shared setup first, then blocking foundations, then one independently testable slice per user goal (each with its own verification checkpoint), and cross-cutting polish last.',
    'Two tasks are parallel-safe only when their inScope files are disjoint and neither depends on the other; otherwise chain them. Two writers on one file are never parallel-safe.',
    'Every task names exact workspace-relative file paths in inScope; a task without concrete paths is not ready to dispatch.',
    'Deliver the highest-priority slice first: plan it so the first slice can be verified alone before later slices stack on it.',
    'Give every quality task a contract. Review acceptance must judge the latest implementation, not whether the gate rejects needs_revision.',
    'Do not write smoke-test scripts into tasks. Do not ask reviewers to submit needs_revision on purpose.',
    'Do not claim implementation or review yourself unless the user asked the captain to take over.',
    'After a failed review, wait for the automatic repair + next review. Do not recreate that loop by hand.',
    'halted means the human stopped the team; call agent_teams_resume before creating more work. escalated means the automatic review loop hit its ceiling; that is not halt.',
  ].join(' ')
}

export function describeQualityLoop(team: TeamState, audit: DeliveryAudit = {}): QualityLoopSnapshot {
  const delivery = canDeclareDelivery(team, audit)
  // The array stays complete for programmatic readers; only the single-line
  // `summary` is capped, because a delivery block often repeats one root cause
  // across many tasks and would otherwise bury the state itself.
  const warnings = [...delivery.warnings]
  const shown = cappedWarnings(warnings)
  const render = (text: string): string => `${text}${shown.length === 0 ? '' : ` Warnings: ${shown.join('; ')}`}`
  if (team.halted === true) {
    return {
      state: 'halted',
      halted: true,
      escalated: team.escalated === true,
      deliverable: false,
      summary: 'Team is halted. Call agent_teams_resume with a reason before creating more work.',
      warnings,
    }
  }
  if (delivery.ok) {
    return {
      state: 'deliverable',
      halted: false,
      escalated: team.escalated === true,
      deliverable: true,
      summary: render('All required work and quality gates passed. The captain may report delivery.'),
      warnings,
    }
  }
  if (team.escalated === true) {
    const unresolved = unresolvedGates(team)
    const idle = team.tasks.some((item) => OPEN_STATUSES.includes(item.status)) ? '' : ' No task is dispatchable right now: the scheduler is parked until this is resolved.'
    return {
      state: 'escalated',
      halted: false,
      escalated: true,
      deliverable: false,
      summary: `Automatic review/repair loop hit its hard ceiling. This is not halt: either raise reviewPolicy.autoExtendRounds / codeMaxRounds and resume the loop, or fix the remaining gate by hand and record the evidence.${idle}${unresolved.length === 0 ? '' : ` Genuinely unresolved gates: ${unresolved.map((item) => `${item.id} (${taskKindOf(item)})`).join(', ')}; any failed gate not listed here already has a follow-up repair.`}`,
      warnings,
    }
  }
  const open = team.tasks.some((item) => OPEN_STATUSES.includes(item.status))
  return {
    state: open ? 'running' : 'blocked',
    halted: false,
    escalated: false,
    deliverable: false,
    summary: open
      ? 'Work remains on the shared task list; wait for the scheduler or complete owned tasks.'
      : render(`Delivery is blocked: ${delivery.blockers.join('; ') || 'unresolved quality gates'}.`),
    warnings,
  }
}

export { QUALITY_KINDS, WRITE_KINDS }

/** Persisted evidence must remain loadable after process restart. */
