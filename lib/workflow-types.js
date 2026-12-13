/** Sequence identities are numbers, never coercible strings/null or guessed zeroes. */
export function validSessionSequence(value, minimum = 0) { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value >= minimum; }
/** Durable validation must not import controller effects into state-only consumers. */
export function validateControlledRun(value) { if (!value || typeof value !== 'object')
    return false; const r = value; return r.version === 1 && typeof r.runId === 'string' && typeof r.armed === 'boolean' && typeof r.revision === 'number' && typeof r.round === 'number' && !!r.authorization && typeof r.authorization.goal === 'string' && !!r.checkpoint && Number.isInteger(r.checkpoint.leaseEpoch) && (r.checkpoint.afterSeq === undefined || validSessionSequence(r.checkpoint.afterSeq)) && (r.checkpoint.lastObservedSeq === undefined || validSessionSequence(r.checkpoint.lastObservedSeq, r.checkpoint.afterSeq ?? 0)) && Array.isArray(r.fingerprints) && Array.isArray(r.decisions) && Array.isArray(r.coveredEvidence) && !!r.coverage && ['awaiting_approval', 'planning', 'dispatching', 'executing', 'verifying', 'reviewing', 'repairing', 'replanning', 'recovering', 'paused', 'stopping', 'succeeded', 'exhausted', 'blocked', 'cancelled', 'failed'].includes(r.status); }
export class WorkflowError extends Error {
    code;
    status;
    phase;
    remediation;
    details;
    constructor(code, message, status = 400, phase = 'validation', remediation = 'Correct the request and retry.', details) { super(message); this.code = code; this.status = status; this.phase = phase; this.remediation = remediation; this.details = details; }
    toJSON() { return { error: this.message, code: this.code, phase: this.phase, retryable: this.status === 409, remediation: this.remediation, ...(this.details === undefined ? {} : { details: this.details }) }; }
}
