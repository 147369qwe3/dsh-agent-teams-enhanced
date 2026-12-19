import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { canDeclareDelivery, reviewCoverageIssue } from "./qg-delivery.js";
import { auditTeamWorkspace } from "./workspace-audit.js";
import { readTeam, stateLockKey, withTeamLock, writeTeam } from "./state.js";
import { sessionLeadsTeamAsync } from "./lineage.js";
const NAME = 'agent-teams-resolve-escalation';
/** A read-only projection: only the escalation marker is ignored. */
export function escalationPrecheck(workspace, team) {
    const audit = auditTeamWorkspace(workspace, team);
    const delivery = canDeclareDelivery({ ...team, escalated: false }, audit);
    const integrations = team.tasks.filter(task => task.kind === 'integration' && task.status === 'completed');
    if (integrations.length === 0)
        delivery.blockers.push('no completed technical integration is recorded');
    const reviews = team.tasks.filter(task => task.kind === 'review' && task.status === 'completed' && task.verdict === 'pass' && reviewCoverageIssue(team, task, audit) === undefined);
    if (reviews.length === 0)
        delivery.blockers.push('no valid independent review is recorded');
    delivery.ok = delivery.blockers.length === 0;
    // Complete state binds contracts, generations, ledger, history and all evidence;
    // current digests additionally bind bytes changed outside task bookkeeping.
    const decisionDigest = createHash('sha256').update(JSON.stringify({ team, audit })).digest('hex');
    return { decisionDigest, delivery, audit, judgedTasks: [...reviews, ...integrations].map(task => ({ taskId: task.id, attempt: task.attempt ?? 0 })) };
}
function parse(raw) {
    const value = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        throw new Error('Expected a JSON object');
    const obj = value;
    if (Object.keys(obj).some(key => !['action', 'teamId', 'expectedDecisionDigest', 'reason'].includes(key)) || !['check', 'resolve'].includes(String(obj['action'])) || typeof obj['teamId'] !== 'string' || !/^[a-zA-Z0-9_-]+$/u.test(obj['teamId']))
        throw new Error('Invalid escalation command input');
    if (obj['action'] === 'resolve' && (typeof obj['expectedDecisionDigest'] !== 'string' || !/^[a-f0-9]{64}$/u.test(obj['expectedDecisionDigest']) || typeof obj['reason'] !== 'string' || obj['reason'].trim().length === 0 || obj['reason'].length > 2000))
        throw new Error('Resolve requires the checked digest and a reason (1–2000 characters)');
    return obj;
}
/** User commands only. No Tool, HTTP endpoint or gesture grants this authority. */
export function registerEscalationResolutionCommand(ctx, stateDir) {
    const pending = new Map();
    const lifetime = new AbortController();
    ctx.effect(() => ctx.commands.register({ name: NAME, description: 'check delivery evidence and resolve a team escalation after technical integration', input: { hint: '{"action":"check|resolve","teamId":"…","expectedDecisionDigest":"…","reason":"…"}' },
        async handler(invocation) {
            try {
                invocation.signal.throwIfAborted();
                const request = parse(invocation.rawInput);
                const agent = invocation.agent;
                if (agent.session.header.origin === 'subagent' || (agent.session.header.delegationDepth ?? 0) > 0)
                    throw new Error('Only the owning human session can resolve escalation');
                const events = agent.session.ownEvents();
                const run = events.find(event => event.type === 'command/run' && event.data['commandId'] === invocation.commandId && event.data['name'] === NAME && event.data['args'] === invocation.rawInput && event.data['source']?.kind === 'user');
                if (!run)
                    throw new Error('Host command/run evidence is unavailable');
                const done = events.find(event => event.type === 'command/done' && event.data['commandId'] === invocation.commandId);
                const workspace = agent.session.header.cwd;
                if (!workspace)
                    throw new Error('Owner workspace is unavailable');
                const root = join(workspace, stateDir);
                const result = await withTeamLock(stateLockKey('team', root, request.teamId), async () => {
                    const team = await readTeam(root, request.teamId);
                    if (!team || !await sessionLeadsTeamAsync(ctx, team, agent.id))
                        throw new Error('Team is not owned by this session');
                    const existing = team.escalationResolutions?.find(item => item.commandId === invocation.commandId);
                    if (existing) {
                        if (request.action !== 'resolve' || existing.ownerSessionId !== agent.id || existing.commandRunSeq !== run.seq || existing.commandDoneSeq !== done?.seq || done.data['kind'] !== 'success' || existing.decisionDigest !== request.expectedDecisionDigest || existing.reason !== request.reason)
                            throw new Error('Command id payload or host evidence conflict');
                        return 'Resolution already committed.';
                    }
                    if (done)
                        throw new Error('Host command is already settled without a committed resolution; run a new check');
                    if (lifetime.signal.aborted)
                        throw new Error('Escalation command is unloaded');
                    const checked = escalationPrecheck(workspace, team);
                    if (request.action === 'check')
                        return JSON.stringify({ decisionDigest: checked.decisionDigest, delivery: checked.delivery });
                    if (!team.escalated)
                        throw new Error('Team is not escalated');
                    if (checked.decisionDigest !== request.expectedDecisionDigest)
                        throw new Error('Escalation decision is stale; check the current revision');
                    if (!checked.delivery.ok)
                        throw new Error(`Delivery remains blocked: ${checked.delivery.blockers.join('; ')}`);
                    pending.set(invocation.commandId, { invocation, request, runSeq: run.seq });
                    return 'Resolution admitted. State commits only after the host records command/done success and flushes command evidence; check team status for the durable result.';
                });
                return { kind: 'success', text: result };
            }
            catch (error) {
                return { kind: 'error', text: error instanceof Error ? error.message : 'Escalation command failed' };
            }
        },
    }), 'agent-teams: escalation command');
    ctx.on('session/event', (session, rawEvent) => {
        const event = rawEvent;
        if (event.type !== 'command/done')
            return;
        const key = String(event.data['commandId']);
        const entry = pending.get(key);
        if (!entry || entry.invocation.agent.session !== session)
            return;
        pending.delete(key);
        if (event.data['kind'] !== 'success')
            return;
        void commit(entry.invocation.agent, key, entry.request, entry.runSeq, event.seq, AbortSignal.any([entry.invocation.signal, lifetime.signal])).catch(error => ctx.logger.warn(`agent-teams: escalation resolution not committed: ${error instanceof Error ? error.message : 'unknown error'}`));
    });
    ctx.effect(() => () => { lifetime.abort(); pending.clear(); }, 'agent-teams: escalation admission cleanup');
    async function commit(agent, commandId, request, runSeq, doneSeq, signal) {
        signal.throwIfAborted();
        const sessions = ctx.get('sessions');
        if (!sessions?.flush || !await sessions.flush(agent.session))
            throw new Error('Host cannot durably flush command evidence');
        const workspace = agent.session.header.cwd;
        if (!workspace)
            throw new Error('Owner workspace disappeared');
        const root = join(workspace, stateDir);
        await withTeamLock(stateLockKey('team', root, request.teamId), async () => {
            const team = await readTeam(root, request.teamId);
            if (!team || !await sessionLeadsTeamAsync(ctx, team, agent.id))
                throw new Error('Owner changed');
            const prior = team.escalationResolutions?.find(item => item.commandId === commandId);
            if (prior) {
                if (prior.decisionDigest !== request.expectedDecisionDigest || prior.reason !== request.reason)
                    throw new Error('Command id payload conflict');
                return;
            }
            const checked = escalationPrecheck(workspace, team);
            if (!team.escalated || checked.decisionDigest !== request.expectedDecisionDigest || !checked.delivery.ok)
                throw new Error('Evidence changed before durable resolution; run check again');
            const record = { version: 1, commandId, commandRunSeq: runSeq, commandDoneSeq: doneSeq, ownerSessionId: agent.id, at: Date.now(), reason: request.reason, decisionDigest: checked.decisionDigest, findingLedgerHead: team.findingLedgerHead ?? 0, before: true, after: false, judgedTasks: checked.judgedTasks, sourceFindings: team.tasks.flatMap(task => (task.findingHistory ?? []).map(item => ({ taskId: task.id, attempt: item.attempt ?? 0, findingId: item.finding.id, revision: item.revision }))) };
            team.escalationResolutions = [...(team.escalationResolutions ?? []), record];
            team.escalated = false;
            signal.throwIfAborted();
            await writeTeam(root, team, { signal, onCommit: () => { } });
        });
    }
}
