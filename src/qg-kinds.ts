/**
 * qg-kinds: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  FINDING_SEVERITIES,
  REVIEW_VERDICTS,
  TASK_KINDS,
  type FindingSeverity,
  type ReviewVerdict,
  type TaskKind,
  type TaskStatus,
  type TeamTask,
} from './types.ts'

export const QUALITY_KINDS: readonly TaskKind[] = [
  'requirements',
  'implementation',
  'verification',
  'review',
  'repair',
  'integration',
]

export const WRITE_KINDS: readonly TaskKind[] = ['implementation', 'repair']

export const OPEN_STATUSES: readonly TaskStatus[] = ['pending', 'claimed', 'in_progress']

export function taskKindOf(task: Pick<TeamTask, 'kind'> | undefined): TaskKind {
  return task?.kind ?? 'work'
}

export function isQualityKind(kind: TaskKind | undefined): boolean {
  return kind !== undefined && kind !== 'work' && (QUALITY_KINDS as readonly string[]).includes(kind)
}

export const OPEN_FOLLOW_UP_STATUSES: readonly TaskStatus[] = ['pending', 'claimed', 'in_progress']

export const VERDICT_KINDS: readonly TaskKind[] = ['review', 'requirements', 'verification']

/** Kinds whose completion is a verdict about a revision. */

export function isVerdictKind(kind: TaskKind | undefined): boolean {
  return kind !== undefined && (VERDICT_KINDS as readonly string[]).includes(kind)
}

export const FOLLOW_UP_VISIBLE_STATUSES: readonly TaskStatus[] = ['pending', 'claimed', 'in_progress', 'completed']

/**
 * Does a repair exist that addresses this failed gate's findings? The causal
 * link can be recorded three ways, and all of them count: the repair's
 * declared source, an explicit dependency edge on the failed gate, or the
 * finding ids the repair was opened for (issue #175A — the transcript edge
 * used to be invisible to the graph, so delivery reported
 * `failed without a follow-up repair` for loops that were already closed).
 */

export function isTaskKind(value: unknown): value is TaskKind {
  return typeof value === 'string' && (TASK_KINDS as readonly string[]).includes(value)
}

export function isReviewVerdict(value: unknown): value is ReviewVerdict {
  return typeof value === 'string' && (REVIEW_VERDICTS as readonly string[]).includes(value)
}

export function isFindingSeverity(value: unknown): value is FindingSeverity {
  return typeof value === 'string' && (FINDING_SEVERITIES as readonly string[]).includes(value)
}

