import { createHash } from 'node:crypto';
export const MEMBER_CAPABILITY_FIELDS = [
    'provider',
    'model',
    'reasoningEffort',
    'toolPolicy',
    'expert',
    'executionPromptDigest',
    'capturedAt',
];
function promptDigest(prompt) {
    return prompt === undefined ? null : createHash('sha256').update(prompt).digest('hex');
}
/** Capture the effective member capability values without duplicating prompt text. */
export function createMemberCapabilitySnapshot(member, capturedAt = Date.now()) {
    return {
        provider: member.provider ?? null,
        model: member.model ?? null,
        reasoningEffort: member.reasoningEffort ?? null,
        toolPolicy: member.toolPolicy ?? null,
        expert: member.expert ?? null,
        executionPromptDigest: promptDigest(member.executionPrompt),
        capturedAt,
    };
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function validNullableString(value) {
    return value === null || typeof value === 'string';
}
function severity(status) {
    if (status === 'overridden')
        return 3;
    if (status === 'unverified')
        return 2;
    if (status === 'not-persisted')
        return 1;
    return 0;
}
/**
 * Compare immutable creation evidence with the current durable member fields.
 * This function is read-only: it never fills missing keys or mutates the member.
 * A legacy member without a snapshot degrades to `unverified` + `not-persisted`
 * per field instead of throwing.
 */
export function compareMemberCapabilitySnapshot(member) {
    const raw = member.capabilitySnapshot;
    if (!isRecord(raw)) {
        return {
            status: 'unverified',
            fields: MEMBER_CAPABILITY_FIELDS.map(field => ({
                field,
                status: 'not-persisted',
                declared: null,
                actual: null,
                reason: 'not-persisted',
            })),
        };
    }
    const actual = {
        provider: member.provider ?? null,
        model: member.model ?? null,
        reasoningEffort: member.reasoningEffort ?? null,
        toolPolicy: member.toolPolicy ?? null,
        expert: member.expert ?? null,
        executionPromptDigest: promptDigest(member.executionPrompt),
    };
    const fields = MEMBER_CAPABILITY_FIELDS.map((field) => {
        if (!Object.hasOwn(raw, field)) {
            return { field, status: 'not-persisted', declared: null, actual: null, reason: 'not-persisted' };
        }
        const declared = raw[field];
        if (field === 'capturedAt') {
            if (typeof declared !== 'number' || !Number.isSafeInteger(declared) || declared <= 0) {
                return { field, status: 'unverified', declared: null, actual: null, reason: 'invalid-declared-value' };
            }
            return { field, status: 'applied', declared, actual: declared, reason: null };
        }
        if (!validNullableString(declared)) {
            return { field, status: 'unverified', declared: null, actual: null, reason: 'invalid-declared-value' };
        }
        const current = actual[field];
        if (!validNullableString(current)) {
            return { field, status: 'unverified', declared, actual: null, reason: 'invalid-actual-value' };
        }
        if (declared === current) {
            return { field, status: 'applied', declared, actual: current, reason: null };
        }
        return { field, status: 'overridden', declared, actual: current, reason: null };
    });
    const worst = fields.reduce((status, field) => (severity(field.status) > severity(status) ? field.status : status), 'applied');
    return { status: worst === 'not-persisted' ? 'unverified' : worst, fields };
}
