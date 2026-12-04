/**
 * tools-preflight: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */

// Preflight drafts/approvals are durable (V3): they live in the state-root
// ledger so an explicit plan approval survives a plugin/GUI restart. The old
// process-local Maps lost every pending approval on restart, letting a reload
// bypass the approval gate.

import { readPreflightLedger, type PreflightApprovalRecord, type PreflightDraftRecord } from './state.ts'

export async function loadPreflightDraft(stateRoot: string, ownerId: string): Promise<PreflightDraftRecord | undefined> {
  const ledger = await readPreflightLedger(stateRoot)
  return ledger.drafts[ownerId]
}

export async function loadPreflightApproval(stateRoot: string, ownerId: string): Promise<PreflightApprovalRecord | undefined> {
  const ledger = await readPreflightLedger(stateRoot)
  return ledger.approvals[ownerId]
}

// The rendered tool text wraps surrounding instructions around the clean plan,
// so a model copying the visible text can never reproduce the bare draft byte
// for byte. Mark the clean span explicitly and unwrap before every comparison;
// the stored draft/approval remain the bare synthesis text.

const CLEAN_PLAN_BEGIN = '-----BEGIN CLEAN PLAN-----'

const CLEAN_PLAN_END = '-----END CLEAN PLAN-----'

export function wrapCleanPlan(plan: string): string {
  return `${CLEAN_PLAN_BEGIN}\n${plan}\n${CLEAN_PLAN_END}`
}

export function extractCleanPlan(text: string | undefined): string {
  if (text === undefined) return ''
  const begin = text.indexOf(CLEAN_PLAN_BEGIN)
  if (begin < 0) return text
  const bodyStart = begin + CLEAN_PLAN_BEGIN.length
  const end = text.indexOf(CLEAN_PLAN_END, bodyStart)
  if (end < 0) return text
  return text.slice(bodyStart, end).trim()
}

/** Resolved plugin config consumed by the tools. */

