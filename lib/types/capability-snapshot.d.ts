import type { TeamMember, MemberCapabilitySnapshot } from './types.ts';
export declare const MEMBER_CAPABILITY_FIELDS: readonly ["provider", "model", "reasoningEffort", "toolPolicy", "expert", "executionPromptDigest", "capturedAt"];
export type MemberCapabilityField = (typeof MEMBER_CAPABILITY_FIELDS)[number];
export type MemberCapabilityFieldStatus = 'applied' | 'overridden' | 'not-persisted' | 'unverified';
/**
 * One field's verdict. Every property is required and JSON-valued so the
 * comparison can be returned from `agent_teams_status` without a cast.
 */
export type MemberCapabilityFieldComparison = {
    field: MemberCapabilityField;
    status: MemberCapabilityFieldStatus;
    /** `null` when there is no declared value to show. */
    declared: string | number | null;
    /** `null` when the persisted member has no value for this field. */
    actual: string | number | null;
    reason: 'not-persisted' | 'invalid-declared-value' | 'invalid-actual-value' | null;
};
export type MemberCapabilityComparison = {
    status: MemberCapabilityFieldStatus;
    fields: MemberCapabilityFieldComparison[];
};
/** Capture the effective member capability values without duplicating prompt text. */
export declare function createMemberCapabilitySnapshot(member: Pick<TeamMember, 'provider' | 'model' | 'reasoningEffort' | 'toolPolicy' | 'expert' | 'executionPrompt'>, capturedAt?: number): MemberCapabilitySnapshot;
/**
 * Compare immutable creation evidence with the current durable member fields.
 * This function is read-only: it never fills missing keys or mutates the member.
 * A legacy member without a snapshot degrades to `unverified` + `not-persisted`
 * per field instead of throwing.
 */
export declare function compareMemberCapabilitySnapshot(member: TeamMember): MemberCapabilityComparison;
