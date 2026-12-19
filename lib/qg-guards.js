/**
 * qg-guards: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { FINDING_SEVERITIES, REVIEW_VERDICTS, TASK_KINDS, TERMINAL_TASK_STATUSES, } from "./types.js";
import { normalizeWorkspacePath } from "./qg-paths.js";
import { isRecord, nonemptyString, nonemptyStringList } from "./qg-shared.js";
export function isValidFindingLine(value) {
    return Number.isSafeInteger(value) && value >= 0;
}
/** Exact earlier-finding identity used by `resolves`, `withdraws` and `supersedes`. */
export function isFindingReference(value) {
    if (!isRecord(value))
        return false;
    return nonemptyString(value['taskId'])
        && Number.isSafeInteger(value['attempt']) && value['attempt'] >= 0
        && nonemptyString(value['findingId'])
        && nonemptyString(value['revision']);
}
export function isReviewFinding(value) {
    if (!isRecord(value))
        return false;
    return nonemptyString(value['id'])
        && FINDING_SEVERITIES.includes(value['severity'])
        && nonemptyString(value['problem'])
        && nonemptyString(value['requiredFix'])
        && (value['file'] === undefined || nonemptyString(value['file']))
        && (value['line'] === undefined || isValidFindingLine(value['line']))
        && (value['resolved'] === undefined || typeof value['resolved'] === 'boolean')
        && (value['resolves'] === undefined || isFindingReference(value['resolves']))
        && (value['withdraws'] === undefined || isFindingReference(value['withdraws']))
        && (value['supersedes'] === undefined || isFindingReference(value['supersedes']))
        && !(value['withdraws'] !== undefined && value['supersedes'] !== undefined);
}
export function isAcceptanceResult(value) {
    if (!isRecord(value))
        return false;
    return nonemptyString(value['criterion'])
        && (value['status'] === 'passed' || value['status'] === 'failed')
        && (value['evidence'] === undefined || typeof value['evidence'] === 'string');
}
export function isCommandResult(value) {
    if (!isRecord(value))
        return false;
    return nonemptyString(value['command'])
        && (['passed', 'failed', 'not_run', 'blocked'].includes(value['status']))
        && (!['not_run', 'blocked'].includes(value['status']) || value['exitCode'] === undefined)
        && (value['exitCode'] === undefined || (Number.isSafeInteger(value['exitCode'])))
        && (value['evidence'] === undefined || typeof value['evidence'] === 'string');
}
export function isTaskRevision(value) {
    if (!isRecord(value))
        return false;
    return Number.isSafeInteger(value['at'])
        && nonemptyString(value['by'])
        && nonemptyString(value['reason'])
        && nonemptyStringList(value['fields'])
        && isRecord(value['previous']);
}
export function isArtifactDigest(value) {
    if (!isRecord(value))
        return false;
    if (!nonemptyString(value['path']) || normalizeWorkspacePath(value['path']) === undefined)
        return false;
    if (typeof value['present'] !== 'boolean')
        return false;
    if (value['sha256'] !== undefined && !(typeof value['sha256'] === 'string' && /^[0-9a-f]{64}$/u.test(value['sha256'])))
        return false;
    if (value['size'] !== undefined && !(Number.isSafeInteger(value['size']) && value['size'] >= 0))
        return false;
    if (value['mtimeMs'] !== undefined && !(typeof value['mtimeMs'] === 'number' && Number.isFinite(value['mtimeMs'])))
        return false;
    if (value['unreadable'] !== undefined && typeof value['unreadable'] !== 'boolean')
        return false;
    if (value['reason'] !== undefined && !nonemptyString(value['reason']))
        return false;
    if (value['present'] === true && value['sha256'] === undefined)
        return false;
    return true;
}
export function isArtifactScopeGap(value) {
    return isRecord(value) && nonemptyString(value['pattern']) && nonemptyString(value['reason']);
}
export function isArtifactSnapshot(value) {
    if (!isRecord(value))
        return false;
    if (!Number.isSafeInteger(value['at']) || value['at'] < 0)
        return false;
    if (!Array.isArray(value['artifacts']) || !value['artifacts'].every(isArtifactDigest))
        return false;
    return value['gaps'] === undefined
        || (Array.isArray(value['gaps']) && value['gaps'].length > 0 && value['gaps'].every(isArtifactScopeGap));
} // Optional fields whose persisted values must be non-empty when present
// (mirrors the checks in hasValidQualityTaskFields). Some models materialize
// optional tool parameters as "" instead of omitting them (e.g. GPT-5.6
// sending reviewedTaskId:"" or profile:""), which would otherwise be written
// to team.json and then brick the whole team state on reload.
const BLANK_SENSITIVE_STRING_FIELDS = ['objective', 'reviewedTaskId', 'sourceTaskId', 'sourceGateTaskId', 'toolPolicy', 'rerunCwd'];
const BLANK_SENSITIVE_STRING_LIST_FIELDS = [
    'inScope',
    'outOfScope',
    'acceptance',
    'verify',
    'verifyWrites',
    'deliverables',
    'nonGoals',
    'changedPaths',
    'sourceFindingIds',
    'excludedFindingIds',
    'supersedes',
    'coverageOf',
];
/**
 * Normalize blank optional task fields to omitted ("blank means absent").
 * Blank string scalars are deleted; string lists have blank entries filtered
 * out, and a list that only contained blanks is omitted entirely. Non-blank
 * values and every other field are passed through untouched, so durable-state
 * validation stays strict.
 */
export function normalizeBlankOptionalTaskFields(task) {
    const next = { ...task };
    for (const key of BLANK_SENSITIVE_STRING_FIELDS) {
        const value = next[key];
        if (typeof value === 'string' && value.trim() === '')
            delete next[key];
    }
    for (const key of BLANK_SENSITIVE_STRING_LIST_FIELDS) {
        const value = next[key];
        if (!Array.isArray(value))
            continue;
        const kept = value.filter((item) => !(typeof item === 'string' && item.trim() === ''));
        // Empty and all-blank lists are both "absent": persisting [] would be a
        // present-but-empty value the durable reader rejects (issue #105/#188
        // class), so the delete is unconditional.
        if (kept.length === 0) {
            delete next[key];
            continue;
        }
        next[key] = kept;
    }
    return normalizeSentinelNumericTaskFields(next);
}
/**
 * Numeric task fields whose durable contract is a bounded range, paired with
 * their minimum (`Number.isSafeInteger` plus the lower bound). Some models
 * materialize "no value" as a numeric sentinel (`line: -1`, `round: 0`,
 * `reviewedAttempt: -1`) that the write side used to persist verbatim and the
 * durable validator then rejected — bricking the whole team on the next read
 * (issue #188, #105 class).
 */
const SENTINEL_NUMERIC_TASK_FIELDS = [
    ['round', 1],
    ['reviewedAttempt', 0],
    ['attempt', 0],
];
/**
 * Treat an out-of-contract **numeric** sentinel as absent, including
 * `findings[].line` (contract: `isValidFindingLine`).
 *
 * Only numbers are healed. A value of any other type (`round: "oops"`,
 * `attempt: {}`, `line: "12"`) is left exactly as written and stays a hard,
 * named validation failure, so genuine corruption is never silently swallowed
 * while `-1`-style sentinels — the #188 brick — self-heal. Field order, unknown
 * fields and every in-range value are preserved.
 */
export function normalizeSentinelNumericTaskFields(task) {
    const next = { ...task };
    let changed = false;
    for (const [key, minimum] of SENTINEL_NUMERIC_TASK_FIELDS) {
        const value = next[key];
        if (typeof value !== 'number')
            continue;
        if (Number.isSafeInteger(value) && value >= minimum)
            continue;
        delete next[key];
        changed = true;
    }
    if (Array.isArray(next['findings'])) {
        let findingsChanged = false;
        const findings = next['findings'].map((finding) => {
            if (!isRecord(finding))
                return finding;
            const line = finding['line'];
            if (typeof line !== 'number' || isValidFindingLine(line))
                return finding;
            const cleaned = { ...finding };
            delete cleaned['line'];
            findingsChanged = true;
            return cleaned;
        });
        if (findingsChanged) {
            next['findings'] = findings;
            changed = true;
        }
    }
    return (changed ? next : task);
}
/** Structured handoff brief: optional non-empty strings plus tool-recorded from/at. */
export function isTaskHandoff(value) {
    if (!isRecord(value))
        return false;
    for (const key of ['done', 'remaining', 'pitfalls', 'from']) {
        if (value[key] !== undefined && !nonemptyString(value[key]))
            return false;
    }
    if (value['at'] !== undefined && !(Number.isSafeInteger(value['at']) && value['at'] >= 0))
        return false;
    return value['done'] !== undefined || value['remaining'] !== undefined || value['pitfalls'] !== undefined;
}
export function hasValidQualityTaskFields(value) {
    if (value['environmentFailure'] !== undefined) {
        const proof = value['environmentFailure'];
        if (!isRecord(proof) || (proof['directoryEvidenceVersion'] !== undefined && proof['directoryEvidenceVersion'] !== 1) || !['attemptId', 'memberId', 'code', 'message', 'workspace'].every(key => nonemptyString(proof[key]))
            || proof['attempt'] !== 1 || !Number.isSafeInteger(proof['at']) || proof['at'] <= 0)
            return false;
    }
    if (value['writeAuthorsComplete'] !== undefined && typeof value['writeAuthorsComplete'] !== 'boolean')
        return false;
    if (value['writeAuthors'] !== undefined && (!Array.isArray(value['writeAuthors']) || !value['writeAuthors'].every(nonemptyString) || new Set(value['writeAuthors']).size !== value['writeAuthors'].length))
        return false;
    if (value['kind'] !== undefined && !TASK_KINDS.includes(value['kind']))
        return false;
    if (value['verdict'] !== undefined && !REVIEW_VERDICTS.includes(value['verdict']))
        return false;
    if (value['round'] !== undefined && !(Number.isSafeInteger(value['round']) && value['round'] >= 1))
        return false;
    if (value['objective'] !== undefined && !nonemptyString(value['objective']))
        return false;
    if (value['reviewedTaskId'] !== undefined && !nonemptyString(value['reviewedTaskId']))
        return false;
    if (value['sourceTaskId'] !== undefined && !nonemptyString(value['sourceTaskId']))
        return false;
    if (value['sourceGateTaskId'] !== undefined && !nonemptyString(value['sourceGateTaskId']))
        return false;
    if (value['reviewedAttempt'] !== undefined && !(Number.isSafeInteger(value['reviewedAttempt']) && value['reviewedAttempt'] >= 0)) {
        return false;
    }
    const stringLists = ['inScope', 'outOfScope', 'acceptance', 'verify', 'deliverables', 'nonGoals', 'changedPaths', 'sourceFindingIds', 'excludedFindingIds', 'findingSourceTaskIds', 'supersedes', 'coverageOf'];
    for (const key of stringLists) {
        if (value[key] === undefined)
            continue;
        if (!Array.isArray(value[key]) || !value[key].every(nonemptyString))
            return false;
    }
    if (value['findings'] !== undefined) {
        if (!Array.isArray(value['findings']) || !value['findings'].every(isReviewFinding))
            return false;
        const ids = value['findings'].map((finding) => finding.id);
        if (new Set(ids).size !== ids.length)
            return false;
    }
    if (value['acceptanceResults'] !== undefined) {
        if (!Array.isArray(value['acceptanceResults']) || !value['acceptanceResults'].every(isAcceptanceResult))
            return false;
    }
    if (value['commandsRun'] !== undefined) {
        if (!Array.isArray(value['commandsRun']) || !value['commandsRun'].every(isCommandResult))
            return false;
    }
    if (value['supplementalEvidence'] !== undefined && (!Array.isArray(value['supplementalEvidence']) || !value['supplementalEvidence'].every(isTaskEvidence)))
        return false;
    if (value['revisions'] !== undefined) {
        if (!Array.isArray(value['revisions']) || !value['revisions'].every(isTaskRevision))
            return false;
    }
    if (value['reviewedArtifacts'] !== undefined
        && (!Array.isArray(value['reviewedArtifacts']) || !value['reviewedArtifacts'].every(isArtifactDigest)))
        return false;
    if (value['reviewedSemanticArtifacts'] !== undefined
        && (!Array.isArray(value['reviewedSemanticArtifacts']) || !value['reviewedSemanticArtifacts'].every(isArtifactDigest)))
        return false;
    if (value['reviewedGaps'] !== undefined
        && (!Array.isArray(value['reviewedGaps']) || value['reviewedGaps'].length === 0 || !value['reviewedGaps'].every(isArtifactScopeGap)))
        return false;
    if (value['reviewedScope'] !== undefined && !nonemptyStringList(value['reviewedScope']))
        return false;
    if (value['reviewedDuringDrift'] !== undefined && !nonemptyStringList(value['reviewedDuringDrift']))
        return false;
    if (value['contractSnapshot'] !== undefined && !isArtifactSnapshot(value['contractSnapshot']))
        return false;
    if (value['verdictStartSnapshot'] !== undefined && !isArtifactSnapshot(value['verdictStartSnapshot']))
        return false;
    if (value['handoff'] !== undefined && !isTaskHandoff(value['handoff']))
        return false;
    if (value['rerun'] !== undefined && !isTaskRerun(value['rerun']))
        return false;
    if (value['verifyWrites'] !== undefined && !nonemptyStringList(value['verifyWrites']))
        return false;
    if (value['rerunCwd'] !== undefined && !nonemptyString(value['rerunCwd']))
        return false;
    if (value['scopeBasis'] !== undefined
        && value['scopeBasis'] !== 'changedPaths' && value['scopeBasis'] !== 'sourceInScope')
        return false;
    if (value['contractWarnings'] !== undefined && !nonemptyStringList(value['contractWarnings']))
        return false;
    if (value['strictBinding'] !== undefined && typeof value['strictBinding'] !== 'boolean')
        return false;
    if (value['landedAt'] !== undefined && !(Number.isSafeInteger(value['landedAt']) && value['landedAt'] >= 0))
        return false;
    if (value['landedCommit'] !== undefined && !nonemptyString(value['landedCommit']))
        return false;
    return true;
}
/** Plugin-side rerun record: finite at plus a non-empty list of well-formed outcomes. */
export function isTaskRerun(value) {
    if (!isRecord(value))
        return false;
    if (!(Number.isSafeInteger(value['at']) && value['at'] >= 0))
        return false;
    if (value['cwd'] !== undefined && typeof value['cwd'] !== 'string')
        return false;
    if (value['base'] !== undefined && value['base'] !== 'workspace' && value['base'] !== 'worktree')
        return false;
    if (!Array.isArray(value['results']) || value['results'].length === 0)
        return false;
    return value['results'].every((item) => {
        if (!isRecord(item))
            return false;
        if (!nonemptyString(item['command']))
            return false;
        if (typeof item['ok'] !== 'boolean')
            return false;
        return item['exitCode'] === null || Number.isSafeInteger(item['exitCode']);
    });
}
export function isTaskEvidence(value) {
    if (!isRecord(value))
        return false;
    return typeof value['at'] === 'number' && Number.isFinite(value['at'])
        && nonemptyString(value['by']) && Number.isSafeInteger(value['attempt']) && value['attempt'] >= 0
        && (value['attemptId'] === undefined || nonemptyString(value['attemptId']))
        && (value['note'] === undefined || nonemptyString(value['note']))
        && (value['acceptanceResults'] === undefined || (Array.isArray(value['acceptanceResults']) && value['acceptanceResults'].every(isAcceptanceResult)))
        && (value['commandsRun'] === undefined || (Array.isArray(value['commandsRun']) && value['commandsRun'].every(isCommandResult)))
        && (value['note'] !== undefined || (Array.isArray(value['acceptanceResults']) && value['acceptanceResults'].length > 0) || (Array.isArray(value['commandsRun']) && value['commandsRun'].length > 0));
}
/** Append observations without mutating the original result or its completion time. */
export function appendTaskEvidence(task, input, by) {
    if (!TERMINAL_TASK_STATUSES.includes(task.status))
        throw new Error('supplemental evidence requires a terminal task');
    // Key order must not turn a retried JSON object into a different observation.
    const stable = (value) => JSON.stringify(value, (_key, item) => typeof item === 'object' && item !== null && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
    for (const key of ['status', 'output', 'verdict', 'findings', 'changedPaths']) {
        if (input[key] !== undefined && stable(input[key]) !== stable(task[key])) {
            throw new Error(`terminal task ${task.id} is immutable: cannot change ${key}; append evidence with evidence_note, acceptanceResults or commandsRun instead. Do not reclaim or redo completed work.`);
        }
    }
    const prior = (task.supplementalEvidence ?? []).filter(row => row.by === by && row.attempt === (task.attempt ?? 0) && row.attemptId === task.attemptId);
    const freshItems = (items, existing) => {
        const seen = new Set(existing.map(stable));
        return (items ?? []).filter(item => { const key = stable(item); if (seen.has(key))
            return false; seen.add(key); return true; });
    };
    const acceptanceResults = freshItems(input.acceptanceResults, [...task.acceptanceResults ?? [], ...prior.flatMap(row => row.acceptanceResults ?? [])]);
    const commandsRun = freshItems(input.commandsRun, [...task.commandsRun ?? [], ...prior.flatMap(row => row.commandsRun ?? [])]);
    const trimmed = input.evidence_note?.trim();
    const note = trimmed && !prior.some(row => row.note === trimmed) ? trimmed : undefined;
    if (!note && acceptanceResults.length === 0 && commandsRun.length === 0)
        return false;
    // Name the offending field instead of the aggregate `isTaskEvidence` verdict:
    // a rejected append must tell the caller which value to fix, exactly as the
    // tool parser does before this point (CORE-D).
    for (const item of commandsRun) {
        if (item.exitCode !== undefined && !Number.isSafeInteger(item.exitCode)) {
            throw new Error(`commandsRun[${commandsRun.indexOf(item)}].exitCode must be a safe integer (got ${JSON.stringify(item.exitCode)})`);
        }
    }
    const entry = { at: Date.now(), by, attempt: task.attempt ?? 0,
        ...task.attemptId === undefined ? {} : { attemptId: task.attemptId },
        ...note === undefined ? {} : { note },
        ...acceptanceResults.length === 0 ? {} : { acceptanceResults },
        ...commandsRun.length === 0 ? {} : { commandsRun },
    };
    if (!isTaskEvidence(entry))
        throw new Error('invalid supplemental evidence');
    task.supplementalEvidence = [...task.supplementalEvidence ?? [], entry];
    return true;
}
