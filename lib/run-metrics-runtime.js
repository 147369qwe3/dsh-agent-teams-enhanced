import { findTeamByParticipant, readTeam, withTeamLock, writeTeam } from "./state.js";
import { sessionOwnEvents } from "./harness-compat.js";
import { workspaceOf, stateRootOf, teamLockKey } from "./tools-guards.js";
import { closeMetricsCursor, mergeMetric, metricsSnapshot, newMetricsState, sessionMetric } from "./run-metrics.js";
import { validSessionSequence } from "./workflow-types.js";
export function installRunMetrics(ctx, config) {
    const collect = async (captain, teamId) => {
        const root = stateRootOf(workspaceOf(captain), config);
        await withTeamLock(teamLockKey(root, teamId), async () => {
            const team = await readTeam(root, teamId);
            if (!team || team.captainSessionId !== captain.id || !team.metrics)
                return;
            let changed = false;
            const gap = (reason) => { if (!team.metrics.gaps.includes(reason)) {
                team.metrics.gaps.push(reason);
                changed = true;
            } };
            for (const cursor of team.metrics.cursors) {
                const agent = ctx.agents.get(cursor.sessionId);
                if (!agent) {
                    gap('session_unavailable');
                    continue;
                }
                const task = team.tasks.find(t => t.id === cursor.taskId);
                // An open interval cannot safely consume a later attempt on a reused session.
                if (cursor.endSeq === undefined && cursor.attemptId !== undefined && (task?.attemptId !== cursor.attemptId || team.metrics.cursors.some(c => c !== cursor && c.sessionId === cursor.sessionId && c.attemptId !== cursor.attemptId && c.afterSeq >= cursor.afterSeq))) {
                    gap('attempt_boundary_unavailable');
                    continue;
                }
                const events = sessionOwnEvents(agent.session);
                for (const event of events) {
                    const seq = event.seq;
                    if (!validSessionSequence(seq)) {
                        gap('session_sequence_unavailable');
                        continue;
                    }
                    if (seq <= cursor.lastSeq || cursor.endSeq !== undefined && seq > cursor.endSeq)
                        continue;
                    const record = sessionMetric(teamId, cursor, { ...event, seq });
                    if (record)
                        mergeMetric(team.metrics, record);
                    cursor.lastSeq = seq;
                    changed = true;
                }
                // Collect first, so a stale session.seq cannot close below a known event.
                if (cursor.endSeq === undefined && agent.status !== 'running' && task && task.attemptId === cursor.attemptId && ['completed', 'failed', 'cancelled'].includes(task.status)) {
                    closeMetricsCursor(team.metrics, cursor, agent.session.seq);
                    changed = true;
                }
            }
            if (changed)
                await writeTeam(root, team);
        });
    };
    const boundary = async (captain, teamId, cursor) => { const root = stateRootOf(workspaceOf(captain), config); await withTeamLock(teamLockKey(root, teamId), async () => { const team = await readTeam(root, teamId); if (!team || team.captainSessionId !== captain.id)
        return; team.metrics ??= newMetricsState(); if (!validSessionSequence(cursor.afterSeq) || cursor.endSeq !== undefined && !validSessionSequence(cursor.endSeq, cursor.afterSeq) || cursor.endedAt !== undefined && (cursor.endSeq === undefined || !Number.isFinite(cursor.endedAt))) {
        if (!team.metrics.gaps.includes('session_sequence_unavailable'))
            team.metrics.gaps.push('session_sequence_unavailable');
        await writeTeam(root, team);
        return;
    } if (!team.metrics.cursors.some(c => c.sessionId === cursor.sessionId && c.afterSeq === cursor.afterSeq && c.attemptId === cursor.attemptId))
        team.metrics.cursors.push({ ...cursor, lastSeq: cursor.afterSeq }); await writeTeam(root, team); }); };
    const record = async (captain, teamId, record) => { const root = stateRootOf(workspaceOf(captain), config); await withTeamLock(teamLockKey(root, teamId), async () => { const team = await readTeam(root, teamId); if (!team || team.captainSessionId !== captain.id)
        return; team.metrics ??= newMetricsState(); mergeMetric(team.metrics, record); await writeTeam(root, team); }); };
    const snapshot = async (captain, teamId, runId) => { await collect(captain, teamId); const team = await readTeam(stateRootOf(workspaceOf(captain), config), teamId); if (!team || team.captainSessionId !== captain.id)
        throw new Error('Team not owned by this session.'); return metricsSnapshot(team, runId, true); };
    // Session events only wake incremental collection; cursors survive plugin reload.
    ctx.on('agent/status', ({ agent, status }) => { if (status === 'running')
        return; void (async () => { const team = await findTeamByParticipant(stateRootOf(workspaceOf(agent), config), agent.id); const captain = team ? ctx.agents.get(team.captainSessionId) : undefined; if (team?.metrics && captain)
        await collect(captain, team.id); })().catch(() => undefined); });
    return { collect, boundary, record, snapshot };
}
