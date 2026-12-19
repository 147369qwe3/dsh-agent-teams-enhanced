/**
 * qg-contract: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import { environmentRecoveryContractError } from './environment-recovery.ts'
import {
  TERMINAL_TASK_STATUSES,
  type TaskRevision,
  type TeamState,
  type TeamTask,
} from './types.ts'

import { OPEN_STATUSES, WRITE_KINDS, taskKindOf } from './qg-kinds.ts'
import { parseScopeEntry, inScopeOverlap, isDefaultExcludedPath, looksLikePath, normalizeRerunDir, normalizeWorkspacePath, pathMatchesScope } from './qg-paths.ts'
import { contractKeyError, nonemptyString, nonemptyStringList } from './qg-shared.ts'

/** Kinds whose contract actually drives a write; only these get the soft checks. */
const CONTRACT_WRITE_KINDS: readonly string[] = ['work', 'implementation', 'repair', 'integration']

export const DEFAULT_REVIEW_ACCEPTANCE = [
  'The latest implementation meets the user goal',
  'No unresolved blocker or high findings',
] as const

export const DEFAULT_REVIEW_OBJECTIVE = 'Review whether the latest implementation satisfies the user goal'

const GATE_TEST_CONTRACT = /needs[_ ]revision|拒绝路径|verdict\s*=\s*needs_revision|cannot complete|不能完成|触发拒绝/iu

export interface ContractAmendmentInput {
  scopeSyntax?: import('./workflow-types.ts').ScopeSyntax
  objective?: string
  acceptance?: string[]
  verify?: string[]
  inScope?: string[]
  outOfScope?: string[]
  verifyWrites?: string[]
  rerunCwd?: string
}

export interface AmendTaskContractResult {
  ok: boolean
  error?: string
  task?: TeamTask
  revision?: TaskRevision
}

const AMENDABLE_CONTRACT_FIELDS = ['objective', 'acceptance', 'verify', 'inScope', 'outOfScope', 'verifyWrites', 'rerunCwd', 'scopeSyntax'] as const

/**
 * Controlled contract amendment (the pure rule; tooling keeps it
 * captain-only). When a quality contract is wrong — a verify command that
 * cannot pass, an inScope that forbids the file the objective names — the
 * worker has no honest completion and either dead-locks or games the gate.
 * Instead the captain may fix the contract mid-flight: every amendment is
 * recorded on the task as a {@link TaskRevision} (previous values + reason),
 * and once a review/requirements task has passed judgment on this task the
 * contract is frozen. Amendments replace whole fields (lists are full
 * replacements, not deltas); the implementer re-reads the amended contract
 * before its next quality gate. Completion gates need no special casing:
 * they read the task's current fields, so they naturally evaluate the
 * amended contract.
 */

export function amendTaskContract(
  team: TeamState,
  task: TeamTask,
  input: ContractAmendmentInput,
  by: string,
  reason: string,
): AmendTaskContractResult {
  if (!nonemptyString(by)) return { ok: false, error: 'contract amendment requires a non-empty author identity' }
  if (!nonemptyString(reason)) return { ok: false, error: 'contract amendment requires a non-empty reason' }
  if (TERMINAL_TASK_STATUSES.includes(task.status)) {
    return { ok: false, error: `task ${task.id} is ${task.status}; terminal contracts are immutable` }
  }
  if (taskKindOf(task) === 'work' && !hasContractFields(task)) {
    return { ok: false, error: `task ${task.id} has kind=work and no contract to amend (declare objective/inScope/acceptance/verify first)` }
  }
  if (!AMENDABLE_CONTRACT_FIELDS.some((field) => input[field] !== undefined)) {
    return { ok: false, error: `amendment requires at least one of: ${AMENDABLE_CONTRACT_FIELDS.join(', ')}` }
  }
  if (input.scopeSyntax !== undefined && input.scopeSyntax !== 'exact-v1') return { ok: false, error: 'unknown scope syntax' }
  const next: Record<string, unknown> = {}
  const previous: Record<string, unknown> = {}
  if (input.scopeSyntax !== undefined) { next['scopeSyntax'] = input.scopeSyntax; previous['scopeSyntax'] = task.scopeSyntax }
  if (input.objective !== undefined) {
    if (!nonemptyString(input.objective)) {
      return { ok: false, error: 'amended objective must be a non-empty string' }
    }
    next['objective'] = input.objective
    previous['objective'] = task.objective
  }
  for (const field of ['acceptance', 'verify'] as const) {
    const value = input[field]
    if (value === undefined) continue
    if (!nonemptyStringList(value)) {
      return { ok: false, error: `amended ${field} must be a non-empty list of non-empty strings` }
    }
    const duplicate = contractKeyError(value, field)
    if (duplicate !== undefined) return { ok: false, error: duplicate }
    next[field] = value
    previous[field] = task[field]
  }
  for (const field of ['inScope', 'outOfScope'] as const) {
    const value = input[field]
    if (value === undefined) continue
    if (!nonemptyStringList(value)) {
      return { ok: false, error: `amended ${field} must be a non-empty list of non-empty strings` }
    }
    for (const entry of value) {
      if (normalizeWorkspacePath(entry) === undefined) {
        return {
          ok: false,
          error: `amended ${field} entry "${entry}" is not a workspace-relative path (absolute paths and ".." can never match scope patterns)`,
        }
      }
    }
    next[field] = value
    previous[field] = task[field]
  }
  if (input.verifyWrites !== undefined) {
    if (!nonemptyStringList(input.verifyWrites)) {
      return { ok: false, error: 'amended verifyWrites must be a non-empty list of non-empty strings' }
    }
    for (const entry of input.verifyWrites) {
      if (normalizeWorkspacePath(entry) === undefined) {
        return {
          ok: false,
          error: `amended verifyWrites entry "${entry}" is not a workspace-relative path (absolute paths and ".." can never match scope patterns)`,
        }
      }
    }
    next['verifyWrites'] = input.verifyWrites
    previous['verifyWrites'] = task.verifyWrites
  }
  if (input.rerunCwd !== undefined) {
    const resolved = normalizeRerunDir(input.rerunCwd)
    if (!resolved.ok) return { ok: false, error: `amended rerunCwd is invalid: ${resolved.reason}` }
    // '.' is the explicit root marker: it must survive the round trip so a
    // task can override an inherited team rerunCwd with "run at the root".
    next['rerunCwd'] = resolved.relative === '' ? '.' : resolved.relative
    previous['rerunCwd'] = task.rerunCwd
  }
  const recoverySource = team.tasks.find(item => item.id === task.sourceTaskId)
  if (recoverySource !== undefined) {
    const recoveryError = environmentRecoveryContractError(recoverySource, { ...task, ...next })
    if (recoveryError !== undefined) return { ok: false, error: recoveryError }
  }
  const reviewPassed = team.tasks.some((item) => (
    (taskKindOf(item) === 'review' || taskKindOf(item) === 'requirements')
    && item.reviewedTaskId === task.id
    && item.verdict === 'pass'
  ))
  if (reviewPassed) {
    return { ok: false, error: `task ${task.id} already passed review; its contract is frozen` }
  }
  const coherence = validateContractCoherence(team, {
    scopeSyntax: 'exact-v1',
    kind: taskKindOf(task),
    objective: input.objective ?? task.objective,
    inScope: input.inScope ?? task.inScope,
    outOfScope: input.outOfScope ?? task.outOfScope,
    acceptance: input.acceptance ?? task.acceptance,
    verify: input.verify ?? task.verify,
    deliverables: task.deliverables,
    verifyWrites: input.verifyWrites ?? task.verifyWrites,
  }, task.id)
  if (coherence.conflicts.length > 0) {
    return { ok: false, error: `contract amendment rejected: ${coherence.conflicts.join('; ')}` }
  }
  const revision: TaskRevision = {
    at: Date.now(),
    by,
    reason,
    fields: Object.keys(next),
    previous,
  }
  return {
    ok: true,
    revision,
    task: {
      ...task,
      ...next,
      ...coherence.warnings.length === 0 ? { contractWarnings: undefined } : { contractWarnings: coherence.warnings },
      revisions: [...(task.revisions ?? []), revision],
      updatedAt: Date.now(),
    } as TeamTask,
  }
}

function hasContractFields(task: TeamTask): boolean {
  return nonemptyString(task.objective)
    || (task.inScope?.length ?? 0) > 0
    || (task.outOfScope?.length ?? 0) > 0
    || (task.acceptance?.length ?? 0) > 0
    || (task.verify?.length ?? 0) > 0
    || (task.verifyWrites?.length ?? 0) > 0
}

export function looksLikeGateTestContract(value: string | undefined): boolean {
  return typeof value === 'string' && GATE_TEST_CONTRACT.test(value)
}

export function sanitizeReviewObjective(value: string | undefined, fallback = DEFAULT_REVIEW_OBJECTIVE): string {
  if (!nonemptyString(value) || looksLikeGateTestContract(value)) return fallback
  return value.trim()
}

export function sanitizeReviewAcceptance(values: readonly string[] | undefined): string[] {
  const cleaned = (values ?? []).map((item) => item.trim()).filter((item) => item !== '' && !looksLikeGateTestContract(item))
  return cleaned.length > 0 ? cleaned : [...DEFAULT_REVIEW_ACCEPTANCE]
}

/* -------------------------------------------------------------------------- *
 * Contract coherence
 *
 * iteration-trial exposed a work task whose contract could not be satisfied as
 * written: its verify chain had to edit files the same contract put in
 * outOfScope, and `kind=work` had no amend path, so the only honest outcome was
 * a cancelled task. The checks below are deliberately conservative on prose:
 * only a token that is unambiguously a workspace path (multiple segments or a
 * known source suffix) counts, and only when it is inside `outOfScope` and not
 * covered by `inScope`. A hard conflict means the contract cannot hold; a
 * warning is recorded on the task and surfaced in status so the captain can
 * decide, but never silently changes the contract.
 * -------------------------------------------------------------------------- */

export interface ContractCoherenceInput {
  kind?: string
  scopeSyntax?: import('./workflow-types.ts').ScopeSyntax
  objective?: string
  description?: string
  inScope?: string[]
  outOfScope?: string[]
  acceptance?: string[]
  verify?: string[]
  deliverables?: string[]
  verifyWrites?: string[]
  /** Set for contracts the plugin derives itself (auto-generated repairs). */
  generated?: boolean
}

export interface ContractCoherence {
  conflicts: string[]
  warnings: string[]
}

const PROSE_PATH_TOKEN = /(?:^|[\s'"`(（=:：])((?:[A-Za-z0-9_.@-]+\/)+[A-Za-z0-9_.@-]+|[A-Za-z0-9_.@-]+\.(?:tsx?|jsx?|mjs|cjs|json|mdx?|txt|ya?ml|py|rs|go|java|html?|css|scss|sass|sh|ps1|toml|xml|sql|lock))/gu

/**
 * Workspace paths mentioned in prose. The pattern is intentionally narrow:
 * words such as `plan/exit` in normal English stay out unless they match a
 * known file suffix, and URLs (`https://…`), globs and CLI flags are skipped.
 */
export function contractPathTokens(text: string): string[] {
  const tokens: string[] = []
  for (const match of text.matchAll(PROSE_PATH_TOKEN)) {
    const raw = match[1]
    if (raw === undefined || raw === '') continue
    if (raw.includes('*') || raw.startsWith('-') || raw.startsWith('..') || raw.includes('://')) continue
    const normalized = normalizeWorkspacePath(raw.replace(/\/+$/u, ''))
    if (normalized === undefined || isDefaultExcludedPath(normalized)) continue
    if (!tokens.includes(normalized)) tokens.push(normalized)
  }
  return tokens
}

function outOfScopeHit(
  path: string,
  inScope: readonly string[],
  outOfScope: readonly string[],
): string | undefined {
  if (inScope.some((pattern) => pathMatchesScope(path, pattern))) return undefined
  return outOfScope.find((pattern) => pathMatchesScope(path, pattern))
}

function uniquePush(list: string[], message: string): void {
  if (!list.includes(message)) list.push(message)
}

/**
 * Check a task contract for contradictions before it becomes durable. Returns
 * hard `conflicts` (the caller refuses the create/amend) and `warnings` (the
 * contract is suspicious but legal; recorded on the task for readers).
 */
export function validateContractCoherence(
  team: TeamState | undefined,
  input: ContractCoherenceInput,
  selfId?: string,
): ContractCoherence {
  const conflicts: string[] = []
  const warnings: string[] = []
  const kind = input.kind ?? 'work'
  const writes = CONTRACT_WRITE_KINDS.includes(kind)
  const inScope = input.inScope ?? []
  const outOfScope = input.outOfScope ?? []
  for (const field of ['inScope', 'outOfScope', 'verifyWrites'] as const) {
    for (const raw of input[field] ?? []) {
      const entry = parseScopeEntry(raw, input.scopeSyntax)
      if (!entry.valid) conflicts.push(`${entry.code}: ${raw}; ${entry.suggestions.join(' ')}`)
    }
  }
  for (const hit of inScopeOverlap(inScope, outOfScope)) {
    const forbidden = outOfScope.find((pattern) => pattern === hit || pathMatchesScope(hit, pattern) || pathMatchesScope(pattern, hit)) ?? hit
    conflicts.push(hit === forbidden
      ? `"${hit}" is listed in both inScope and outOfScope; remove it from one side or split the task`
      : `inScope "${hit}" overlaps outOfScope "${forbidden}": the same paths cannot be both required and forbidden; remove one entry or split the task`)
  }
  const verifyWrites = input.verifyWrites ?? []
  if (verifyWrites.length > 0 && inScope.length === 0) {
    conflicts.push('verifyWrites requires a declared inScope; a verify chain with nowhere to write cannot report success honestly')
  }
  for (const entry of verifyWrites) {
    const normalized = normalizeWorkspacePath(entry)
    if (normalized === undefined) {
      conflicts.push(`verifyWrites entry "${entry}" is not a workspace-relative path`)
      continue
    }
    const out = outOfScopeHit(normalized, inScope, outOfScope)
    if (out !== undefined) {
      conflicts.push(`verifyWrites entry "${normalized}" is inside outOfScope "${out}"; a verify chain cannot be asked to write what the contract forbids`)
      continue
    }
    if (inScope.length > 0 && !inScope.some((pattern) => pathMatchesScope(normalized, pattern))) {
      conflicts.push(`verifyWrites entry "${normalized}" is outside inScope; the chain would write an undeclared path`)
    }
  }
  for (const item of input.deliverables ?? []) {
    const normalized = normalizeWorkspacePath(item)
    if (normalized === undefined) continue
    // `deliverables` also carries labels ("version bump"): a pure name has no
    // scope to violate, so only values shaped like a path are range-checked.
    if (!looksLikePath(item)) continue
    const out = outOfScopeHit(normalized, inScope, outOfScope)
    if (out !== undefined) {
      conflicts.push(`deliverable "${normalized}" is inside outOfScope "${out}"; it can never be produced within the contract`)
      continue
    }
    if (inScope.length > 0 && !inScope.some((pattern) => pathMatchesScope(normalized, pattern))) {
      conflicts.push(`deliverable "${normalized}" is outside inScope; it can never be produced within the contract`)
    }
  }
  for (const item of input.acceptance ?? []) {
    for (const token of contractPathTokens(item)) {
      const out = outOfScopeHit(token, inScope, outOfScope)
      if (out === undefined) continue
      if (writes && input.generated !== true) {
        uniquePush(conflicts, `acceptance names "${token}", which is inside outOfScope "${out}"; the acceptance criterion and the write scope cannot both hold`)
      } else if (writes) {
        // A generated repair copies the reviewer's prose into acceptance; that
        // text routinely says "do not touch X" about an out-of-scope path. The
        // derived scope is authoritative, so this is surfaced, not refused.
        uniquePush(warnings, `acceptance text mentions "${token}", which is inside outOfScope "${out}"; a generated repair keeps the reporter's wording and its scope stays authoritative`)
      } else {
        uniquePush(warnings, `acceptance names "${token}", which is inside outOfScope "${out}"; tolerated only because ${kind} tasks do not write`)
      }
    }
  }
  for (const command of input.verify ?? []) {
    for (const token of contractPathTokens(command)) {
      const out = outOfScopeHit(token, inScope, outOfScope)
      if (out === undefined) continue
      uniquePush(warnings, `verify command references "${token}", which is inside outOfScope "${out}"; if the chain must write it, declare it in verifyWrites`)
    }
  }
  for (const text of [input.objective, input.description]) {
    if (typeof text !== 'string') continue
    for (const token of contractPathTokens(text)) {
      const out = outOfScopeHit(token, inScope, outOfScope)
      if (out === undefined) continue
      uniquePush(warnings, `objective/description mentions "${token}", which is inside outOfScope "${out}"; confirm the task can still meet it`)
    }
  }
  if (kind === 'work' && team !== undefined) {
    for (const other of team.tasks) {
      if (other.id === selfId) continue
      if (!OPEN_STATUSES.includes(other.status)) continue
      if (!WRITE_KINDS.includes(taskKindOf(other))) continue
      const overlap = inScopeOverlap(inScope, other.inScope)
      if (overlap.length === 0) continue
      uniquePush(warnings, `work inScope overlaps the open write task ${other.id} at ${overlap.join(', ')}; serialize these tasks or let one write task own the paths`)
    }
  }
  if (kind === 'work' && !nonemptyString(input.objective)) {
    const declared = inScope.length > 0 || outOfScope.length > 0
      || (input.acceptance?.length ?? 0) > 0 || (input.verify?.length ?? 0) > 0
    if (declared) warnings.push('work task declares a contract but no objective; readers cannot tell what the contract is for')
  }
  return { conflicts, warnings }
}

