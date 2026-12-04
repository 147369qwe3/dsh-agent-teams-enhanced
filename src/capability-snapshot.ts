import { createHash } from 'node:crypto'
import type { TeamMember, MemberCapabilitySnapshot } from './types.ts'

export const MEMBER_CAPABILITY_FIELDS = [
  'provider',
  'model',
  'reasoningEffort',
  'toolPolicy',
  'expert',
  'executionPromptDigest',
  'capturedAt',
] as const

export type MemberCapabilityField = (typeof MEMBER_CAPABILITY_FIELDS)[number]
export type MemberCapabilityFieldStatus = 'applied' | 'overridden' | 'not-persisted' | 'unverified'

/**
 * One field's verdict. Every property is required and JSON-valued so the
 * comparison can be returned from `agent_teams_status` without a cast.
 */
export type MemberCapabilityFieldComparison = {
  field: MemberCapabilityField
  status: MemberCapabilityFieldStatus
  /** `null` when there is no declared value to show. */
  declared: string | number | null
  /** `null` when the persisted member has no value for this field. */
  actual: string | number | null
  reason: 'not-persisted' | 'invalid-declared-value' | 'invalid-actual-value' | null
}

export type MemberCapabilityComparison = {
  status: MemberCapabilityFieldStatus
  fields: MemberCapabilityFieldComparison[]
}

function promptDigest(prompt: string | undefined): string | null {
  return prompt === undefined ? null : createHash('sha256').update(prompt).digest('hex')
}

/** Capture the effective member capability values without duplicating prompt text. */
export function createMemberCapabilitySnapshot(
  member: Pick<TeamMember, 'provider' | 'model' | 'reasoningEffort' | 'toolPolicy' | 'expert' | 'executionPrompt'>,
  capturedAt = Date.now(),
): MemberCapabilitySnapshot {
  return {
    provider: member.provider ?? null,
    model: member.model ?? null,
    reasoningEffort: member.reasoningEffort ?? null,
    toolPolicy: member.toolPolicy ?? null,
    expert: member.expert ?? null,
    executionPromptDigest: promptDigest(member.executionPrompt),
    capturedAt,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function severity(status: MemberCapabilityFieldStatus): number {
  if (status === 'overridden') return 3
  if (status === 'unverified') return 2
  if (status === 'not-persisted') return 1
  return 0
}

/**
 * Compare immutable creation evidence with the current durable member fields.
 * This function is read-only: it never fills missing keys or mutates the member.
 * A legacy member without a snapshot degrades to `unverified` + `not-persisted`
 * per field instead of throwing.
 */
export function compareMemberCapabilitySnapshot(member: TeamMember): MemberCapabilityComparison {
  const raw: unknown = member.capabilitySnapshot
  if (!isRecord(raw)) {
    return {
      status: 'unverified',
      fields: MEMBER_CAPABILITY_FIELDS.map(field => ({
        field,
        status: 'not-persisted',
        declared: null,
        actual: null,
        reason: 'not-persisted' as const,
      })),
    }
  }

  const actual: Record<Exclude<MemberCapabilityField, 'capturedAt'>, string | null> = {
    provider: member.provider ?? null,
    model: member.model ?? null,
    reasoningEffort: member.reasoningEffort ?? null,
    toolPolicy: member.toolPolicy ?? null,
    expert: member.expert ?? null,
    executionPromptDigest: promptDigest(member.executionPrompt),
  }
  const fields = MEMBER_CAPABILITY_FIELDS.map((field): MemberCapabilityFieldComparison => {
    if (!Object.hasOwn(raw, field)) {
      return { field, status: 'not-persisted', declared: null, actual: null, reason: 'not-persisted' }
    }
    const declared = raw[field]
    if (field === 'capturedAt') {
      if (typeof declared !== 'number' || !Number.isSafeInteger(declared) || declared <= 0) {
        return { field, status: 'unverified', declared: null, actual: null, reason: 'invalid-declared-value' }
      }
      return { field, status: 'applied', declared, actual: declared, reason: null }
    }
    if (!validNullableString(declared)) {
      return { field, status: 'unverified', declared: null, actual: null, reason: 'invalid-declared-value' }
    }
    const current = actual[field]
    if (!validNullableString(current)) {
      return { field, status: 'unverified', declared, actual: null, reason: 'invalid-actual-value' }
    }
    if (declared === current) {
      return { field, status: 'applied', declared, actual: current, reason: null }
    }
    return { field, status: 'overridden', declared, actual: current, reason: null }
  })
  const worst = fields.reduce<MemberCapabilityFieldStatus>((status, field) => (
    severity(field.status) > severity(status) ? field.status : status
  ), 'applied')
  return { status: worst === 'not-persisted' ? 'unverified' : worst, fields }
}
