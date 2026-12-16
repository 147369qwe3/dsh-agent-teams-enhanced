/**
 * qg-findings: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { createHash, randomUUID } from 'node:crypto';
import { isDefaultExcludedPath, isDirectoryPattern, normalizeWorkspacePath, pathMatchesScope } from "./qg-paths.js";
import { nonemptyString } from "./qg-shared.js";
import { reviewedLineage, reviewedTargetOf } from "./qg-review-chain.js";
export function findingRevision(finding) {
    return createHash('sha256').update(JSON.stringify({
        id: finding.id, severity: finding.severity, file: finding.file, line: finding.line,
        problem: finding.problem, requiredFix: finding.requiredFix,
    })).digest('hex');
}
export function recordFindingHistory(task, findings, actor) {
    const history = task.findingHistory ?? [];
    const priorEvent = (reference) => history.find((event) => (event.attempt === reference.attempt
        && event.finding.id === reference.findingId
        && event.revision === reference.revision
        && event.action !== 'resolved'
        && event.action !== 'withdrawn'));
    for (const finding of findings) {
        const revision = findingRevision(finding);
        if (finding.withdraws !== undefined) {
            const prior = priorEvent(finding.withdraws);
            if (prior === undefined)
                throw new Error(`finding ${finding.id} cannot withdraw ${finding.withdraws.findingId}@${finding.withdraws.revision}: no matching observation in this task's history`);
            history.push({
                seq: history.length + 1, attempt: task.attempt, at: Date.now(), actor, finding, revision,
                eventId: randomUUID(), action: 'withdrawn', supersedesEventId: prior.eventId,
            });
            continue;
        }
        if (finding.supersedes !== undefined) {
            const prior = priorEvent(finding.supersedes);
            if (prior === undefined)
                throw new Error(`finding ${finding.id} cannot supersede ${finding.supersedes.findingId}@${finding.supersedes.revision}: no matching observation in this task's history`);
            // One immutable audit marker for the replaced revision, then the new
            // revision as a fresh observation; neither is ever reported as resolved.
            history.push({
                seq: history.length + 1, attempt: prior.attempt, at: Date.now(), actor,
                finding: prior.finding, revision: prior.revision, eventId: randomUUID(),
                action: 'superseded', supersedesEventId: prior.eventId,
            });
            history.push({
                seq: history.length + 1, attempt: task.attempt, at: Date.now(), actor, finding, revision,
                eventId: randomUUID(), action: 'observed',
            });
            continue;
        }
        const base = { seq: history.length + 1, attempt: task.attempt, at: Date.now(), actor, finding, revision, eventId: randomUUID() };
        if (finding.resolved === true && finding.resolves !== undefined) {
            history.push({ ...base, action: 'resolved', resolvingReviewTaskId: task.id, resolvingReviewAttempt: task.attempt });
            continue;
        }
        history.push({ ...base, action: 'observed' });
        if (finding.disposition !== undefined) {
            history.push({ ...base, seq: history.length + 1, eventId: randomUUID(), action: finding.disposition === 'defer' ? 'defer-note' : 'risk-acceptance-note' });
        }
    }
    task.findingHistory = history;
}
export function unresolvedFindings(task) {
    return (task.findings ?? []).filter((finding) => finding.resolved !== true);
}
/** Bind the finding's reviewed write to an explicit, finding-linked repair lineage. */
function resolutionTargetsWrite(team, source, review) {
    const origin = team.tasks.find(task => task.id === source.taskId);
    if (!origin || origin.attempt !== source.attempt)
        return false;
    const writeId = origin.kind === 'review' || origin.kind === 'verification' ? reviewedTargetOf(team, origin)?.id : origin.id;
    const isWrite = (task) => task.kind === 'implementation' || task.kind === 'repair';
    const root = team.tasks.find(task => task.id === writeId);
    const target = team.tasks.find(task => task.id === review.reviewedTaskId);
    if (!root || !isWrite(root) || !target || !isWrite(target) || review.reviewedAttempt !== (target.attempt ?? 0))
        return false;
    const lineage = reviewedLineage(team, review);
    if (lineage.error !== undefined)
        return false;
    const judged = new Map(lineage.writes.map(write => [write.id, write]));
    // Only the formal judged chain is eligible. A dependency sibling can affect
    // reviewer independence without being a repair this verdict actually judged.
    // The production resolution callback still audits every author's identity and
    // all recorded bytes; this check establishes finding provenance, not coverage.
    return lineage.writes.some(candidate => {
        if (candidate.status !== 'completed')
            return false;
        if (candidate.id === root.id && candidate.id === target.id)
            return true;
        if (candidate.kind !== 'repair'
            || candidate.findingSourceTaskIds?.includes(source.taskId) !== true
            || candidate.sourceFindingIds?.includes(source.finding.id) !== true)
            return false;
        // A retried repair must have current execution evidence, not an association
        // retained from a previous generation. Legacy first attempts remain readable.
        if (candidate.writeBaseline !== undefined
            && (candidate.writeBaseline.attempt !== candidate.attempt || candidate.writeBaseline.snapshot.at > review.updatedAt))
            return false;
        if ((candidate.attempt ?? 0) > 1 && candidate.writeBaseline === undefined)
            return false;
        const seen = new Set();
        let cursor = candidate;
        while (cursor !== undefined) {
            if (seen.has(cursor.id) || !isWrite(cursor) || !judged.has(cursor.id))
                return false;
            seen.add(cursor.id);
            if (cursor.id === root.id)
                return true;
            if (cursor.kind !== 'repair' || cursor.sourceTaskId === undefined)
                return false;
            cursor = judged.get(cursor.sourceTaskId);
        }
        return false;
    });
}
/** Stable unresolved source records; a newer attempt never erases an older finding. */
export function findingRecords(team, validResolution = () => false) {
    const records = [];
    const entries = [];
    const seen = new Set();
    const excludedEventIds = new Set();
    const excludedKeys = new Set();
    const eventKey = (task, event) => `${task.id}\0${event.attempt ?? 'unknown'}\0${event.finding.id}\0${event.revision}`;
    // Resolve supersede/withdraw links first: each audit marker points at the
    // exact earlier event, so no observation carrying that identity stays open.
    for (const task of team.tasks) {
        const events = task.findingHistory ?? [];
        const byId = new Map(events.map(event => [event.eventId, event]));
        for (const event of events) {
            if (event.supersedesEventId === undefined)
                continue;
            const prior = byId.get(event.supersedesEventId);
            if (prior === undefined)
                continue;
            excludedEventIds.add(prior.eventId);
            excludedKeys.add(eventKey(task, prior));
        }
    }
    for (const task of team.tasks) {
        const observations = (task.findingHistory
            ?.filter(event => (event.action === 'observed' || event.action === 'defer-note' || event.action === 'risk-acceptance-note')
            && !excludedEventIds.has(event.eventId)
            && !excludedKeys.has(eventKey(task, event)))
            .map(event => ({ attempt: event.attempt, finding: event.finding })))
            ?? (task.findings ?? []).map(finding => ({ attempt: task.attempt, finding }));
        for (const entry of observations) {
            const revision = findingRevision(entry.finding);
            const key = `${task.id}\0${entry.attempt ?? 'unknown'}\0${entry.finding.id}\0${revision}`;
            if (seen.has(key))
                continue;
            seen.add(key);
            entries.push({ taskId: task.id, attempt: entry.attempt, finding: entry.finding, revision });
        }
    }
    for (const source of entries) {
        const resolved = team.tasks.some(task => task.status === 'completed' && task.kind === 'review' && task.verdict === 'pass'
            && task.findings?.some(finding => finding.resolved === true
                && finding.resolves?.taskId === source.taskId
                && finding.resolves.attempt === source.attempt
                && finding.resolves.findingId === source.finding.id
                && finding.resolves.revision === source.revision
                // Exact finding provenance is separate from the write revision being judged.
                && resolutionTargetsWrite(team, source, task)
                && task.reviewedArtifacts !== undefined && task.reviewedArtifacts.length > 0
                && (task.reviewedGaps?.length ?? 0) === 0 && validResolution(source, task)));
        if (!resolved)
            records.push(source);
    }
    return records;
}
const LINE_ANCHOR_PATTERN = /(?<!\/\/)(?<=[A-Za-z_./\\-][A-Za-z0-9_./\\-]*):\d+(?:-\d+)?\b/gu;
function normalizeCandidate(raw) {
    if (typeof raw !== 'string')
        return undefined;
    const normalized = normalizeWorkspacePath(raw);
    if (normalized === undefined || isDefaultExcludedPath(normalized))
        return undefined;
    return normalized;
}
/**
 * Derive an auto-generated repair task's `inScope` from the implementation it
 * repairs, not from the reviewing text (iteration-trial finding, hardened by
 * REVIEW-BINDING F4).
 *
 * `finding.file` records where a problem was OBSERVED; `requiredFix` is prose
 * written for a human. Parsing that prose for paths kept producing audits that
 * demanded — or forbade — files the fix never touched ("console/stream write"
 * became a "path"), so a contract built from it could contradict itself. The
 * write this repair is fixing already recorded the truth in `changedPaths`,
 * including build output, so that list is the scope. Directory patterns the
 * source already declared are kept only when they actually cover a recorded
 * change, which keeps the audit shape familiar without inventing coverage.
 *
 * A finding's `file` never widens the scope: a cited path the repaired
 * revision did not change is either untouched by this repair or belongs to a
 * different change, and demanding it here would hand the member a write it was
 * never authorised to make. Such findings are excluded with the reason
 * (see {@link citedOutsideScope}).
 *
 * Fallbacks, in order:
 * 1. `changedPaths` of the repaired implementation (normal case);
 * 2. the source task's `inScope`, unchanged from the legacy generator.
 */
export function repairScopeFromRevision(source, findings) {
    void findings;
    const changed = [];
    for (const raw of source?.changedPaths ?? []) {
        const normalized = normalizeCandidate(raw);
        if (normalized === undefined || changed.includes(normalized))
            continue;
        changed.push(normalized);
    }
    if (changed.length > 0) {
        const scope = [...changed];
        for (const pattern of source?.inScope ?? []) {
            if (!isDirectoryPattern(pattern))
                continue;
            const normalized = normalizeWorkspacePath(pattern);
            if (normalized === undefined || isDefaultExcludedPath(normalized))
                continue;
            const trimmed = pattern.trim().replaceAll('\\', '/');
            if (scope.includes(trimmed))
                continue;
            if (!changed.some((path) => pathMatchesScope(path, trimmed)))
                continue;
            scope.push(trimmed);
        }
        return { scope, basis: 'changedPaths' };
    }
    const fallback = [];
    for (const pattern of source?.inScope ?? []) {
        const trimmed = pattern.trim().replaceAll('\\', '/');
        const normalized = normalizeWorkspacePath(trimmed);
        if (normalized === undefined || isDefaultExcludedPath(normalized))
            continue;
        const kept = normalized === '' ? '.' : isDirectoryPattern(trimmed) ? `${normalized}/` : normalized;
        if (!fallback.includes(kept))
            fallback.push(kept);
    }
    return fallback.length > 0 ? { scope: fallback, basis: 'sourceInScope' } : { scope: undefined, basis: 'sourceInScope' };
}
/**
 * Findings whose own `file` is outside the derived repair scope. The fix did
 * not touch that path, so requiring it would widen the write surface beyond the
 * revision under repair; they are surfaced as `excludedFindingIds`/`nonGoals`
 * for the captain instead of silently dropped.
 */
export function citedOutsideScope(findings, scope) {
    if (scope === undefined || scope.length === 0)
        return [];
    return findings.filter((finding) => {
        const paths = findingDerivedPaths(finding);
        if (paths.length === 0)
            return false;
        return paths.every((path) => !scope.some((pattern) => pathMatchesScope(path, pattern)));
    });
}
/**
 * Every workspace-relative path one finding actually cites: its own `file`.
 * `requiredFix` is prose and is never parsed for paths any more.
 */
export function findingDerivedPaths(finding) {
    if (!nonemptyString(finding.file))
        return [];
    const normalized = normalizeWorkspacePath(finding.file);
    return normalized === undefined ? [] : [normalized];
}
/**
 * Findings whose observed file is default-excluded. They cannot become an
 * honest repair contract (see {@link repairScopeFromRevision}), so they are
 * surfaced to the captain instead of silently disappearing or dead-locking a
 * member. A finding with no `file` is NOT excluded: it falls back to the judged
 * task's own scope, exactly as before.
 */
export function excludedFindingsOf(findings) {
    return findings.filter((finding) => {
        const paths = findingDerivedPaths(finding);
        if (paths.length === 0)
            return false;
        return paths.every((path) => isDefaultExcludedPath(path));
    });
}
/** Captain-only amendment payload: replacement values for contract fields. */
/** Remove drifting line anchors from generated contract text. */
export function stripLineAnchors(text) {
    return text.replaceAll(LINE_ANCHOR_PATTERN, '');
}
/**
 * Acceptance items derived from a failed verification: the concrete failures
 * the member must resolve. A verification carries no review findings, so the
 * generator uses the evidence the task itself recorded.
 */
