/** Shared versioned wire contracts for workflow improvements. */
import type { ControlledRun } from './goal-controller.ts'
/** Sequence identities are numbers, never coercible strings/null or guessed zeroes. */
export function validSessionSequence(value: unknown, minimum = 0): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value >= minimum }
/** Durable validation must not import controller effects into state-only consumers. */
export function validateControlledRun(value:unknown):boolean{if(!value||typeof value!=='object')return false;const r=value as ControlledRun;return r.version===1&&typeof r.runId==='string'&&typeof r.armed==='boolean'&&typeof r.revision==='number'&&typeof r.round==='number'&&!!r.authorization&&typeof r.authorization.goal==='string'&&!!r.checkpoint&&Number.isInteger(r.checkpoint.leaseEpoch)&&(r.checkpoint.afterSeq===undefined||validSessionSequence(r.checkpoint.afterSeq))&&(r.checkpoint.lastObservedSeq===undefined||validSessionSequence(r.checkpoint.lastObservedSeq,r.checkpoint.afterSeq??0))&&Array.isArray(r.fingerprints)&&Array.isArray(r.decisions)&&Array.isArray(r.coveredEvidence)&&!!r.coverage&&['awaiting_approval','planning','dispatching','executing','verifying','reviewing','repairing','replanning','recovering','paused','stopping','succeeded','exhausted','blocked','cancelled','failed'].includes(r.status)}
export type ScopeSyntax = 'exact-v1'
export interface WorkflowErrorBody {
  error: string
  code: string
  phase: string
  retryable: boolean
  remediation: string
  details?: unknown
}
export class WorkflowError extends Error {
  readonly code: string
  readonly status: number
  readonly phase: string
  readonly remediation: string
  readonly details?: unknown
  constructor(code: string, message: string, status = 400, phase = 'validation', remediation = 'Correct the request and retry.', details?: unknown) { super(message); this.code = code; this.status = status; this.phase = phase; this.remediation = remediation; this.details = details }
  toJSON(): WorkflowErrorBody { return { error: this.message, code: this.code, phase: this.phase, retryable: this.status === 409, remediation: this.remediation, ...(this.details === undefined ? {} : { details: this.details }) } }
}
export interface ScopeContract {
  scopeSyntax?: ScopeSyntax
  inScope?: readonly string[]
  outOfScope?: readonly string[]
}
export interface ParsedScopeEntry {
  raw: string
  normalized?: string
  kind: 'file' | 'directory' | 'invalid'
  valid: boolean
  code?: string
  suggestions: string[]
}
export interface ScopePathResult {
  path: string
  classification: 'in_scope' | 'out_of_scope' | 'undeclared' | 'illegal'
  matchedIn?: string
  matchedOut?: string
  defaultExclusion?: string
  conflict?: boolean
  remediation: string
}
export interface ScopePreviewInput extends ScopeContract {
  verifyWrites?: readonly string[]
  deliverables?: readonly string[]
  changedPaths?: readonly string[]
}
export interface ScopePreviewResult {
  schemaVersion: 1
  syntax: ScopeSyntax | 'legacy'
  entries: ParsedScopeEntry[]
  paths: ScopePathResult[]
  coverage: { complete: boolean; fileCount: number; cap: number }
  gaps: Array<{ pattern: string; reason: string }>
  warnings: string[]
  contractConflicts: string[]
  checkedAt: number
}
