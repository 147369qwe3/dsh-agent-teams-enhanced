import { validSessionSequence } from "./workflow-types.js";
import { normalizedUsage } from "./model-probe.js";
export const newMetricsState = () => ({ version: 1, records: [], cursors: [], gaps: [], updatedAt: Date.now() });
export function validMetricsState(v) { if (!v || typeof v !== 'object')
    return false; const m = v; return m.version === 1 && Array.isArray(m.records) && m.records.every(r => r && r.version === 1 && typeof r.id === 'string' && typeof r.sourceRef === 'string' && typeof r.teamId === 'string' && Array.isArray(r.gaps)) && Array.isArray(m.cursors) && m.cursors.every(c => c && typeof c.sessionId === 'string' && validSessionSequence(c.afterSeq) && validSessionSequence(c.lastSeq, c.afterSeq) && (c.endSeq === undefined || validSessionSequence(c.endSeq, c.lastSeq)) && (c.endedAt === undefined || c.endSeq !== undefined && Number.isFinite(c.endedAt))) && Array.isArray(m.gaps) && Number.isFinite(m.updatedAt); }
/** Close only a measured interval; an unknown boundary remains recoverable and visibly open. */
export function closeMetricsCursor(state, cursor, sequence) {
    if (!validSessionSequence(sequence, Math.max(cursor.afterSeq, cursor.lastSeq))) {
        if (!state.gaps.includes('session_sequence_unavailable'))
            state.gaps.push('session_sequence_unavailable');
        return false;
    }
    if (cursor.endSeq === undefined) {
        cursor.endSeq = sequence;
        cursor.endedAt = Date.now();
    }
    return true;
}
export function intervalUnion(intervals) { const rows = intervals.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b >= a).map(([a, b]) => [a, b]).sort((a, b) => a[0] - b[0]); if (!rows.length)
    return null; let sum = 0, [start, end] = rows[0]; for (const [a, b] of rows.slice(1)) {
    if (a <= end)
        end = Math.max(end, b);
    else {
        sum += end - start;
        start = a;
        end = b;
    }
} return sum + end - start; }
export function estimateCharge(usage, route, price) { if (!price || !usage || !route || price.provider !== route.provider || price.model !== route.model || !price.currency || !Number.isFinite(price.effectiveAt) || (!price.sourceURL && !price.documentRef) || !Number.isFinite(price.perTokens) || price.perTokens <= 0 || !Number.isFinite(price.inputRate) || price.inputRate < 0 || !Number.isFinite(price.outputRate) || price.outputRate < 0 || !price.conditions)
    return { status: 'unknown' }; let subtotal = 0, known = false; for (const [n, rate] of [[usage.inputTokens, price.inputRate], [usage.outputTokens, price.outputRate]])
    if (n !== null) {
        subtotal += n * rate / price.perTokens;
        known = true;
    } if (!known)
    return { status: 'unknown' }; const complete = usage.inputTokens !== null && usage.outputTokens !== null && price.cacheBilling === 'included' && price.reasoningBilling === 'included'; return { status: complete ? 'available' : 'partial', subtotal, currency: price.currency, sourceRef: price.sourceURL ?? price.documentRef }; }
/** Reads only final session records: live usage chunks inside a commit are never added again. */
export function sessionMetric(teamId, cursor, event) {
    if (!validSessionSequence(event.seq) || event.seq <= cursor.afterSeq || cursor.endSeq !== undefined && event.seq > cursor.endSeq || !['assistant/message', 'assistant/attempt'].includes(event.type))
        return undefined;
    const d = event.data;
    const stream = Array.isArray(d.stream) ? d.stream : [];
    const embedded = stream.filter(c => c.type === 'chunk' && c.chunk?.type === 'usage').map(c => normalizedUsage(c.chunk.usage)).filter((x) => x !== undefined);
    const direct = normalizedUsage(d.usage);
    const usage = direct ?? (embedded.length === 1 ? embedded[0] : undefined);
    const times = stream.flatMap(c => typeof c.time === 'number' ? [c.time] : typeof c.time0 === 'number' ? [c.time0, c.time0 + (c.dt ?? 0)] : []).filter((x) => typeof x === 'number' && Number.isFinite(x));
    const startedAt = times.length ? Math.min(...times) : undefined;
    const endedAt = times.length ? Math.max(...times) : undefined;
    const gaps = [];
    if (!usage)
        gaps.push(embedded.length > 1 ? 'ambiguous_embedded_usage' : 'usage_not_reported');
    if (usage && (usage.inputTokens === null || usage.outputTokens === null))
        gaps.push('incomplete_usage');
    if (!cursor.taskId)
        gaps.push('attempt_boundary_unknown');
    if (!startedAt)
        gaps.push('request_timing_unknown');
    return { version: 1, id: `${cursor.sessionId}/${event.seq}`, source: 'session_event', sourceRef: `session:${cursor.sessionId}/seq:${event.seq}`, teamId, runId: cursor.runId, taskId: cursor.taskId, attemptId: cursor.attemptId, sessionId: cursor.sessionId, seq: event.seq, phase: cursor.taskId ? cursor.phase : 'unattributed', route: cursor.route, startedAt, endedAt, usage, coverage: gaps.length ? 'partial' : 'available', gaps };
}
export function mergeMetric(state, record) { const previous = state.records.find(r => r.id === record.id); if (previous) {
    if (record.source === 'session_event' && previous.source !== 'session_event')
        Object.assign(previous, record);
    return;
} state.records.push(record); state.updatedAt = Date.now(); if (state.records.length > 10000) {
    state.records.splice(0, state.records.length - 10000);
    if (!state.gaps.includes('retention_limit'))
        state.gaps.push('retention_limit');
} }
export function metricsSnapshot(team, runId, details = false) {
    const m = team.metrics, records = (m?.records ?? []).filter(r => runId === undefined || r.runId === runId), cursors = (m?.cursors ?? []).filter(c => runId === undefined || c.runId === runId), gaps = [...new Set([...(m?.gaps ?? []), ...records.flatMap(r => r.gaps)])];
    if (!records.length)
        gaps.push('no_recorded_requests');
    if (cursors.some(c => c.endSeq === undefined))
        gaps.push('open_session_interval');
    if (!m)
        gaps.push('historical_coverage_unknown');
    const sum = (key) => { const values = records.map(r => r.usage?.[key]).filter((v) => typeof v === 'number'); return values.length ? values.reduce((a, b) => a + b, 0) : null; };
    let total = 0, known = 0, adapter = 0, derived = 0;
    for (const r of records) {
        const u = r.usage;
        if (u?.totalTokens !== undefined) {
            total += u.totalTokens;
            known++;
            adapter++;
        }
        else if (u && u.inputTokens !== null && u.outputTokens !== null) {
            total += u.inputTokens + u.outputTokens;
            known++;
            derived++;
        }
    }
    const interval = (r) => r.startedAt !== undefined && r.endedAt !== undefined ? [[r.startedAt, r.endedAt]] : [];
    const started = team.controlledRun?.authorization.approvedAt ?? team.approvedAt;
    const end = team.controlledRun?.endedAt ?? Date.now();
    return { version: 1, teamId: team.id, runId, status: records.length === 0 ? 'unknown' : gaps.length ? 'partial' : 'available', knownRequests: records.length, observedRequests: records.filter(r => r.usage !== undefined).length, usage: { inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), totalTokens: known ? total : null, totalBasis: adapter && derived ? 'mixed' : adapter ? 'adapter' : derived ? 'derived' : 'unknown', cacheReadTokens: sum('cacheReadTokens'), cacheWriteTokens: sum('cacheWriteTokens'), reasoningTokens: sum('reasoningTokens') }, wallElapsedMs: started === undefined ? null : Math.max(0, end - started), activeElapsedMs: intervalUnion(cursors.flatMap(c => c.startedAt !== undefined && c.endedAt !== undefined ? [[c.startedAt, c.endedAt]] : [])), requestElapsedMs: intervalUnion(records.flatMap(interval)), queueElapsedMs: null, testElapsedMs: null, reviewElapsedMs: intervalUnion(records.filter(r => r.phase === 'reviewer').flatMap(interval)), taskRetries: team.tasks.reduce((n, t) => n + Math.max(0, (t.attempt ?? 0) - 1), 0), requestRetries: null, repairs: team.tasks.filter(t => t.kind === 'repair' && (t.sourceTaskId || t.sourceFindingIds?.length)).length, replans: team.controlledRun?.replanCount ?? 0, priceStatus: 'unknown', actualCharge: null, gaps: [...new Set(gaps)], coverageIntervals: cursors, ...details ? { records } : {} };
}
