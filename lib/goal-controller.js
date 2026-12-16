import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { resolveExactRoute } from "./model-directory.js";
import { agentTeamsSource, observedSessionFormatVersion, sessionOwnEvents } from "./harness-compat.js";
import { readTeam, withTeamLock, writeTeam, validateCreateTask } from "./state.js";
import { teamLockKey, workspaceOf, stateRootOf } from "./tools-guards.js";
import { canDeclareDelivery, pendingWriteDependencies } from "./quality-gates.js";
import { reassignTaskApplication } from "./tool-reassign-task.js";
import { haltTeamWork } from "./tools-lifecycle.js";
import { WorkflowError, validSessionSequence } from "./workflow-types.js";
import { closeMetricsCursor, newMetricsState } from "./run-metrics.js";
import { safeModelError, normalizedUsage } from "./model-probe.js";
import { createHash, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { classifyScopePath, parseScopeEntry } from "./qg-paths.js";
import { onAgentReady } from "./harness-compat.js";
const operationKey = (r) => `${r.runId}/${r.checkpoint.taskId ?? ''}/${r.checkpoint.attemptId ?? ''}/${r.checkpoint.operationId}`;
function recoveryPhase(r) { const phase = r.status === 'paused' ? (r.resumePhase ?? 'planning') : r.status; if (phase === 'dispatching' || phase === 'executing' || phase === 'recovering')
    return r.settledOperations?.includes(operationKey(r)) ? 'planning' : 'recovering'; return phase; }
const terminal = new Set(['succeeded', 'exhausted', 'blocked', 'cancelled', 'failed']);
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const same = (a, b) => a?.provider === b?.provider && a?.model === b?.model && a?.reasoningEffort === b?.reasoningEffort;
export function hasControllerCaptainLease(team, task) { const r = team.controlledRun; return r?.version === 1 && r.armed && !terminal.has(r.status) && r.status !== 'paused' && r.status !== 'stopping' && r.authorization.executorTarget === 'current_session' && (task === undefined || r.checkpoint.taskId === task.id && r.checkpoint.attemptId === task.attemptId); }
export function validateControllerConfig(value, team) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new WorkflowError('INVALID_CONTROLLER', 'Controller configuration required.');
    const c = structuredClone(value);
    if (Array.isArray(c.scope) && c.scope.some(p => typeof p !== 'string' || !parseScopeEntry(p, 'exact-v1').valid))
        throw new WorkflowError('INVALID_SCOPE', 'Scope requires exact workspace files or trailing-slash directories.');
    for (const k of ['scope', 'acceptance', 'verify', 'nonGoals'])
        if (!Array.isArray(c[k]) || c[k].length > 200 || c[k].some(x => typeof x !== 'string' || x.length > 4096) || k !== 'nonGoals' && c[k].length === 0)
            throw new WorkflowError('INVALID_CONTROLLER', `Invalid ${k}.`);
    if (typeof c.goal !== 'string' || !c.goal.trim() || c.goal.length > 8192 || !Array.isArray(c.routeAllowlist) || c.routeAllowlist.length === 0 || c.routeAllowlist.length > 10 || !c.routeAllowlist.every(r => r && typeof r.provider === 'string' && r.provider.trim() && typeof r.model === 'string' && r.model.trim()))
        throw new WorkflowError('INVALID_CONTROLLER', 'Goal and exact route allowlist required.');
    if (!c.routeAllowlist.some(r => same(r, c.controllerRoute)) || !c.routeAllowlist.some(r => same(r, c.executorRoute)))
        throw new WorkflowError('NEEDS_AUTHORIZATION', 'Routes must appear in the initial allowlist.');
    if (c.executorTarget !== 'current_session' && !team.members.some(m => m.name === c.executorTarget && m.status !== 'removed'))
        throw new WorkflowError('INVALID_EXECUTOR', 'Select current_session or an active member.');
    for (const task of team.tasks.filter(t => ['implementation', 'repair', 'integration'].includes(t.kind ?? 'work') && !['completed', 'failed', 'cancelled'].includes(t.status))) {
        if (!task.inScope?.length || task.inScope.some(path => classifyScopePath(path, { scopeSyntax: 'exact-v1', inScope: c.scope }).classification !== 'in_scope') || task.verify?.some(command => !c.verify.includes(command)))
            throw new WorkflowError('NEEDS_AUTHORIZATION', 'An existing write task exceeds the controller scope or verify allowlist.');
    }
    const executor = team.members.find(m => m.name === c.executorTarget);
    if (executor && !same({ provider: executor.provider ?? '', model: executor.model ?? '', reasoningEffort: executor.reasoningEffort }, c.executorRoute))
        throw new WorkflowError('EXECUTOR_ROUTE_MISMATCH', 'The selected member must already have the approved execution route.');
    if (!team.members.some(m => m.name === c.reviewer && m.name !== c.executorTarget && m.status !== 'removed'))
        throw new WorkflowError('INVALID_REVIEWER', 'An independent active reviewer is required.');
    if (c.executorTarget === 'current_session' && team.tasks.some(t => t.toolPolicy !== undefined))
        throw new WorkflowError('CAPTAIN_TOOL_POLICY_UNSUPPORTED', 'current_session cannot execute a task-level member tool policy.');
    if (c['costBudget'] !== undefined)
        throw new WorkflowError('COST_BUDGET_UNSUPPORTED', 'Reliable billed prices are unavailable.');
    c.limits = Object.assign({ maxRounds: 8, maxRepairs: 2, maxReplans: 2, transientRetries: 1 }, c.limits);
    for (const k of ['maxRounds', 'maxRepairs', 'maxReplans', 'transientRetries', 'deadlineMs'])
        if (!Number.isSafeInteger(c.limits[k]) || c.limits[k] < 0 || c.limits[k] > (k === 'deadlineMs' ? Number.MAX_SAFE_INTEGER : 100))
            throw new WorkflowError('INVALID_BUDGET', `Invalid ${k}.`);
    if (c.limits.deadlineMs <= Date.now())
        throw new WorkflowError('INVALID_BUDGET', 'deadlineMs must be an absolute future epoch time.');
    if (c.limits.tokenBudget !== undefined && (!Number.isSafeInteger(c.limits.tokenBudget) || c.limits.tokenBudget <= 0))
        throw new WorkflowError('INVALID_BUDGET', 'tokenBudget must be positive.');
    return structuredClone(c);
}
export function configureController(team, config) {
    if (team.phase !== 'staged')
        throw new WorkflowError('STAGED_REQUIRED', 'Configure only while staged.', 409);
    const c = validateControllerConfig(config, team);
    const r = { version: 1, runId: randomUUID(), authorization: { ...c, planDigest: hash({ config: c, tasks: team.tasks, members: team.members }) }, status: 'awaiting_approval', armed: false, revision: (team.controlledRun?.revision ?? 0) + 1, round: 0, replanCount: 0, repairCount: 0, retryCounts: {}, checkpoint: { phase: 'planning', decisionId: '', operationId: '', leaseEpoch: 0 }, coveredEvidence: [], coverage: { knownRequests: 0, observedRequests: 0 }, fingerprints: [], decisions: [] };
    team.controlledRun = r;
    return r;
}
export function approveController(team) { const r = team.controlledRun; if (!r)
    return; if (r.status !== 'awaiting_approval')
    throw new WorkflowError('CONTROLLER_APPROVAL_STATE', 'Controller plan changed.', 409); validateControllerConfig(r.authorization, team); r.authorization.approvedBy = 'user'; r.authorization.approvedAt = Date.now(); r.authorization.planDigest = hash({ config: r.authorization, tasks: team.tasks, members: team.members }); r.armed = true; r.status = 'planning'; r.revision++; r.checkpoint.leaseEpoch++; }
export function controllerBudgetReason(r, now = Date.now()) { if (now >= r.authorization.limits.deadlineMs)
    return 'deadline'; if (r.round >= r.authorization.limits.maxRounds)
    return 'rounds'; if (r.authorization.limits.tokenBudget !== undefined)
    return 'usage_unknown'; return undefined; }
export { validateControlledRun } from "./workflow-types.js";
export function parseControllerDecision(text, allowedRefs) {
    if (text.length > 8192)
        throw new WorkflowError('DECISION_TOO_LARGE', 'Decision exceeds 8192 characters.');
    let d;
    try {
        d = JSON.parse(text);
    }
    catch {
        throw new WorkflowError('INVALID_DECISION', 'Return strict JSON.');
    }
    if (d?.taskProposal) {
        const p = d.taskProposal;
        if (typeof p !== 'object' || Array.isArray(p) || Object.keys(p).some(k => !['subject', 'objective', 'inScope', 'acceptance', 'verify', 'dependencies'].includes(k)) || typeof p.subject !== 'string' || !p.subject.trim() || p.subject.length > 500 || typeof p.objective !== 'string' || !p.objective.trim() || p.objective.length > 4096 || ![p.inScope, p.acceptance, p.verify, p.dependencies].every(a => Array.isArray(a) && a.length <= 200 && a.every(v => typeof v === 'string' && v.trim() && v.length <= 4096)))
            throw new WorkflowError('INVALID_PROPOSAL', 'Proposal fields are invalid.');
    }
    if (!d || typeof d !== 'object' || Object.keys(d).some(k => !['action', 'taskProposal', 'evidenceRefs', 'reason'].includes(k)) || !['plan', 'continue', 'repair', 'replan', 'finish', 'block'].includes(d.action) || !Array.isArray(d.evidenceRefs) || d.evidenceRefs.some(r => typeof r !== 'string' || !allowedRefs.includes(r)) || typeof d.reason !== 'string' || d.reason.length > 2048)
        throw new WorkflowError('INVALID_DECISION', 'Decision shape or evidence reference is invalid.');
    return d;
}
async function requestDecision(env, r, team, signal) {
    const startedAt = Date.now();
    let usage;
    let failure;
    const refs = team.tasks.map(t => `${r.runId}/${t.id}/${t.attemptId ?? 'none'}/${t.updatedAt}/${hash(t.reviewedArtifacts ?? t.changedPaths ?? [])}`);
    const prompt = JSON.stringify({ goal: r.authorization.goal, scope: r.authorization.scope, nonGoals: r.authorization.nonGoals, tasks: team.tasks.map((t, i) => ({ id: t.id, status: t.status, kind: t.kind, verdict: t.verdict, evidenceRef: refs[i] })), instruction: 'Return strict JSON {action:plan|continue|repair|replan|finish|block, taskProposal?, evidenceRefs:[], reason:string}. taskProposal contains subject,objective,inScope,acceptance,verify,dependencies. No tools or shell. A finish is only a candidate independently audited by the plugin.' });
    if (prompt.length > 24000)
        throw new WorkflowError('CONTROLLER_INPUT_TOO_LARGE', 'Evidence input exceeds bound.');
    const abort = new AbortController(), combined = AbortSignal.any([signal, abort.signal]);
    let timedOut = false;
    let idle;
    const total = setTimeout(() => { timedOut = true; abort.abort(); }, Math.max(1, Math.min(60000, r.authorization.limits.deadlineMs - Date.now())));
    const reset = () => { if (idle)
        clearTimeout(idle); idle = setTimeout(() => { timedOut = true; abort.abort(); }, 20000); };
    reset();
    const stopped = new Promise((_, reject) => { const f = () => reject(new WorkflowError('CONTROLLER_TIMEOUT', 'Controller request stopped.', 409)); if (combined.aborted)
        f();
    else
        combined.addEventListener('abort', f, { once: true }); });
    const race = (p) => Promise.race([p, stopped]);
    let iterator;
    try {
        await race(resolveExactRoute(env.ctx, r.authorization.controllerRoute, combined));
        const stream = env.ctx.llm.stream({ ...r.authorization.controllerRoute, reasoningEffort: r.authorization.controllerRoute.reasoningEffort, maxTokens: 2048, signal: combined, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }] });
        iterator = stream[Symbol.asyncIterator]();
        let output = '', chars = 0, finished = false;
        for (;;) {
            const next = await race(iterator.next());
            if (next.done)
                break;
            reset();
            const c = next.value;
            if (c.type === 'usage')
                usage = normalizedUsage(c.usage) ?? usage;
            if (c.type === 'tool-call-delta' || c.type === 'block-start' && c.blockType === 'tool-call')
                throw new WorkflowError('UNEXPECTED_TOOL_CALL', 'Controller tools are disabled.');
            chars += c.text?.length ?? 0;
            if (chars > 8192)
                throw new WorkflowError('DECISION_TOO_LARGE', 'Controller output exceeded bound.');
            if (c.type === 'text-delta')
                output += c.text ?? '';
            if (c.type === 'finish') {
                if (c.reason?.kind !== 'stop')
                    throw Object.assign(new WorkflowError('CONTROLLER_REQUEST_FAILED', 'Controller request failed.'), c.reason?.failure ?? {});
                finished = true;
                break;
            }
        }
        if (!finished)
            throw new WorkflowError('MISSING_FINISH', 'Controller stream did not finish.');
        return { decision: parseControllerDecision(output, refs), usage, startedAt, endedAt: Date.now() };
    }
    catch (error) {
        failure = Object.assign(new Error('Controller request failed.'), { code: safeModelError(error).code, status: safeModelError(error).status, reportedUsage: usage, startedAt, originalCode: error instanceof WorkflowError ? error.code : undefined, cleanupConfirmed: timedOut && combined.aborted });
        throw failure;
    }
    finally {
        clearTimeout(total);
        if (idle)
            clearTimeout(idle);
        abort.abort();
        if (failure && !iterator)
            failure.cleanupConfirmed = !combined.aborted;
        if (iterator?.return) {
            let timer;
            const cleaned = await Promise.race([Promise.resolve().then(() => iterator.return()).then(() => true, () => false), new Promise(resolve => { timer = setTimeout(() => resolve(false), 250); })]);
            if (failure)
                failure.cleanupConfirmed = cleaned;
            if (timer)
                clearTimeout(timer);
        }
    }
}
function nativeModel(agent) { const model = agent.model; if (typeof model?.current !== 'function' || typeof model?.select !== 'function')
    throw new WorkflowError('CONTROLLER_UNSUPPORTED', 'Host Agent.model.current/select is unavailable.'); return model; }
export function installGoalController(env) {
    const active = new Map();
    let closed = false;
    const owned = new Map();
    const observed = new Map();
    const remember = (agent) => { observed.delete(agent.id); observed.set(agent.id, agent); if (observed.size > 64)
        observed.delete(observed.keys().next().value); };
    const executorOf = (id) => id === undefined ? undefined : env.ctx.agents.get(id) ?? observed.get(id);
    const root = (a) => stateRootOf(workspaceOf(a), env.config);
    const locked = async (a, id, f) => withTeamLock(teamLockKey(root(a), id), async () => { const team = await readTeam(root(a), id); if (!team || team.captainSessionId !== a.id || !team.controlledRun)
        throw new WorkflowError('CONTROLLER_NOT_FOUND', 'Controller not found.', 404); const result = await f(team, team.controlledRun); await writeTeam(root(a), team); return result; });
    const settle = async (a, id, status, reason) => locked(a, id, (_t, r) => { const previousStatus = r.status; if (status === 'paused')
        r.resumePhase = previousStatus; r.status = status; r.stopReason = reason; if (terminal.has(status))
        r.endedAt = Date.now(); if ((status === 'exhausted' || status === 'blocked') && previousStatus === 'executing') {
        const executor = r.checkpoint.executorSessionId === a.id ? a : env.ctx.agents.list().find(e => e.id === r.checkpoint.executorSessionId);
        executor?.cancel({ kind: 'user' }, { keepInbox: true });
    } r.armed = false; r.revision++; r.checkpoint.leaseEpoch++; const model = r.authorization.executorTarget === 'current_session' ? a.model : undefined; if (r.previousRoute && model && same(model.current(), r.authorization.executorRoute))
        model.select(r.previousRoute); });
    async function tick(captain, teamId) {
        const key = `${captain.id}/${teamId}`;
        if (closed || active.has(key))
            return;
        const abort = new AbortController();
        active.set(key, abort);
        const admit = async (operationId) => locked(captain, teamId, (fresh, x) => { abort.signal.throwIfAborted(); if (!x.armed || fresh.halted || fresh.escalated || fresh.findingLedgerError || x.checkpoint.operationId !== operationId || controllerBudgetReason(x))
            throw new WorkflowError('STALE_LEASE', 'Controller authorization, budget or lease changed.'); validateControllerConfig(x.authorization, fresh); });
        try {
            const team = await readTeam(root(captain), teamId);
            const r = team?.controlledRun;
            if (!team || !r || !r.armed || terminal.has(r.status) || r.status === 'paused' || r.status === 'awaiting_approval')
                return;
            if (team.halted) {
                await settle(captain, teamId, 'blocked', 'user_halt');
                return;
            }
            if (team.escalated || team.findingLedgerError) {
                await settle(captain, teamId, 'blocked', team.findingLedgerError ? 'ledger_integrity' : 'review_escalated');
                return;
            }
            const budget = controllerBudgetReason(r);
            if (budget) {
                await settle(captain, teamId, budget === 'usage_unknown' ? 'blocked' : 'exhausted', budget);
                return;
            }
            if (r.status === 'recovering' || r.status === 'dispatching') {
                const task = team.tasks.find(t => t.id === r.checkpoint.taskId), agent = r.checkpoint.executorSessionId === captain.id ? captain : executorOf(r.checkpoint.executorSessionId);
                const events = agent ? sessionOwnEvents(agent.session) : [];
                const seen = events.some(e => e.type === 'user/message' && e.data.id === r.checkpoint.dispatchMessageId);
                if (r.settledOperations?.includes(operationKey(r))) {
                    await locked(captain, teamId, (_t, x) => { x.status = 'planning'; x.revision++; });
                    return;
                }
                if (r.checkpoint.receipt === 'accepted' || seen) {
                    await locked(captain, teamId, (_t, x) => { x.status = 'executing'; x.revision++; });
                    return;
                }
                if (task && r.checkpoint.receipt === 'prepared') {
                    await settle(captain, teamId, 'blocked', 'delivery_unknown');
                    return;
                }
                await locked(captain, teamId, (_t, x) => { x.status = 'planning'; x.revision++; });
                return;
            }
            if (r.status === 'executing') {
                const task = team.tasks.find(t => t.id === r.checkpoint.taskId);
                if (!task || task.attemptId !== r.checkpoint.attemptId) {
                    await settle(captain, teamId, 'blocked', 'attempt_changed');
                    return;
                }
                const executor = r.authorization.executorTarget === 'current_session' ? captain : executorOf(r.checkpoint.executorSessionId);
                if (!executor) {
                    await settle(captain, teamId, 'blocked', 'executor_unavailable');
                    return;
                }
                if (r.authorization.executorTarget === 'current_session' && !same(nativeModel(captain).current(), r.authorization.executorRoute)) {
                    await settle(captain, teamId, 'paused', 'selection_conflict');
                    return;
                }
                const events = sessionOwnEvents(executor.session).filter(e => validSessionSequence(e.seq) && e.seq > (r.checkpoint.afterSeq ?? Number.MAX_SAFE_INTEGER));
                if (events.some(e => e.type === 'user/message' && e.data.id !== r.checkpoint.dispatchMessageId && e.data.source.kind === 'user')) {
                    await settle(captain, teamId, 'paused', 'manual_input');
                    return;
                }
                const lastActivity = Math.max(r.checkpoint.dispatchStartedAt ?? Date.now(), ...events.map(e => e.time));
                if (executor.status === 'running') {
                    if (Date.now() - lastActivity > (r.authorization.limits.stallMs ?? 60000))
                        await settle(captain, teamId, 'blocked', 'executor_stalled');
                    return;
                }
                if (task.status !== 'completed' && task.status !== 'failed' && task.status !== 'cancelled') {
                    await settle(captain, teamId, 'blocked', 'executor_incomplete');
                    return;
                }
                const fingerprint = hash(team.tasks.map(t => [t.id, t.status, t.verdict, t.reviewedArtifacts, t.acceptanceResults, t.commandsRun]));
                await env.metrics?.collect(captain, teamId);
                await locked(captain, teamId, (fresh, x) => {
                    if (x.checkpoint.operationId !== r.checkpoint.operationId || x.checkpoint.taskId !== task.id || x.checkpoint.attemptId !== task.attemptId || x.status !== 'executing' || x.settledOperations?.includes(operationKey(x)))
                        return;
                    let measured = validSessionSequence(executor.session.seq, Math.max(x.checkpoint.afterSeq ?? 0, x.checkpoint.lastObservedSeq ?? 0));
                    for (const cursor of fresh.metrics?.cursors ?? []) {
                        if (cursor.sessionId === executor.id && cursor.runId === x.runId && cursor.taskId === task.id && cursor.attemptId === task.attemptId)
                            measured = measured && closeMetricsCursor(fresh.metrics, cursor, executor.session.seq);
                    }
                    if (!measured) {
                        fresh.metrics ??= newMetricsState();
                        if (!fresh.metrics.gaps.includes('session_sequence_unavailable'))
                            fresh.metrics.gaps.push('session_sequence_unavailable');
                        return;
                    }
                    x.checkpoint.lastObservedSeq = executor.session.seq;
                    (x.settledOperations ??= []).push(operationKey(x));
                    delete x.checkpoint.receipt;
                    x.fingerprints.push(fingerprint);
                    x.checkpoint.progressFingerprint = fingerprint;
                    x.round++;
                    x.status = 'planning';
                    x.revision++;
                    if (x.fingerprints.length >= 2 && x.fingerprints.at(-1) === x.fingerprints.at(-2)) {
                        if (x.replanCount < Math.min(1, x.authorization.limits.maxReplans)) {
                            x.replanCount++;
                            x.status = 'replanning';
                        }
                        else {
                            x.status = 'blocked';
                            x.stopReason = 'no_progress';
                            x.armed = false;
                        }
                    }
                });
                return;
            }
            if (r.authorization.executorTarget === 'current_session') {
                const model = nativeModel(captain);
                if (r.previousRoute && !same(model.current(), r.authorization.executorRoute)) {
                    await settle(captain, teamId, 'paused', 'selection_conflict');
                    return;
                }
                if (captain.status === 'running')
                    return;
            }
            const startedAt = Date.now(), requestId = `${r.runId}/${r.round}/decision/${r.revision}`;
            const recordBase = { version: 1, id: requestId, source: 'live_stream', sourceRef: `controller:${requestId}`, requestId, teamId, runId: r.runId, phase: 'controller', route: r.authorization.controllerRoute, startedAt };
            const pendingRepairs = team.tasks.filter(t => t.kind === 'repair' && ['pending', 'claimed', 'in_progress'].includes(t.status));
            if (pendingRepairs.length) {
                if (team.tasks.filter(t => t.kind === 'repair').length > r.authorization.limits.maxRepairs) {
                    await settle(captain, teamId, 'blocked', 'review_repair_budget');
                    return;
                }
                if (r.authorization.executorTarget !== 'current_session') {
                    const repair = pendingRepairs.find(t => t.assignee === r.authorization.executorTarget && t.status === 'pending' && t.sourceTaskId === r.checkpoint.taskId && t.findingSourceTaskIds?.some(id => team.tasks.some(g => g.id === id && g.status === 'failed' && (g.kind === 'review' || g.kind === 'verification'))) && t.sourceFindingIds?.length);
                    if (repair) {
                        if (r.repairCount >= Math.min(r.authorization.limits.maxRepairs, team.reviewPolicy?.maxRepairAttempts ?? 2)) {
                            await settle(captain, teamId, 'blocked', 'review_repair_budget');
                            return;
                        }
                        const member = team.members.find(m => m.name === r.authorization.executorTarget), executor = executorOf(member?.id);
                        if (!executor || executor.status === 'running' || !validSessionSequence(executor.session.seq))
                            return;
                        const afterSeq = executor.session.seq, operationId = `${r.runId}/${r.round}/dispatch/${repair.id}`;
                        await locked(captain, teamId, (fresh, x) => { validateControllerConfig(x.authorization, fresh); if (!x.armed || x.revision !== r.revision || controllerBudgetReason(x))
                            throw new WorkflowError('STALE_LEASE', 'Repair authorization changed.'); x.repairCount++; x.status = 'dispatching'; x.checkpoint = { phase: 'repair', decisionId: 'native-repair', operationId, taskId: repair.id, executorSessionId: executor.id, afterSeq, dispatchStartedAt: Date.now(), leaseEpoch: x.checkpoint.leaseEpoch + 1, receipt: 'prepared' }; x.revision++; });
                        await admit(operationId);
                        await reassignTaskApplication(env, captain, { task_id: repair.id, assignee: r.authorization.executorTarget }, abort.signal);
                        await locked(captain, teamId, (fresh, x) => { const assigned = fresh.tasks.find(t => t.id === repair.id); if (x.armed && x.checkpoint.operationId === operationId && assigned?.attemptId) {
                            x.checkpoint.attemptId = assigned.attemptId;
                            x.checkpoint.receipt = 'accepted';
                            x.status = 'executing';
                            x.revision++;
                        } });
                        return;
                    }
                }
                await locked(captain, teamId, (_t, x) => { if (x.status !== 'repairing') {
                    x.status = 'repairing';
                    x.revision++;
                } });
                await env.scheduler.kickTeam(workspaceOf(captain), teamId, captain);
                return;
            }
            const followups = team.tasks.filter(t => ['verification', 'review'].includes(t.kind ?? '') && ['pending', 'claimed', 'in_progress'].includes(t.status) && (t.status !== 'pending' || (t.dependencies ?? []).every(id => team.tasks.find(d => d.id === id)?.status === 'completed')));
            if (followups.length) {
                await locked(captain, teamId, (_t, x) => { const phase = followups.some(t => t.kind === 'verification') ? 'verifying' : 'reviewing'; if (x.status !== phase) {
                    x.status = phase;
                    x.revision++;
                } });
                await env.scheduler.kickTeam(workspaceOf(captain), teamId, captain);
                return;
            }
            let response;
            const retryKey = `${r.runId}/${r.round}/decision`;
            for (;;) {
                const current = await readTeam(root(captain), teamId), fresh = current?.controlledRun;
                abort.signal.throwIfAborted();
                if (!current || !fresh?.armed || fresh.revision !== r.revision || controllerBudgetReason(fresh))
                    throw new WorkflowError('STALE_LEASE', 'Decision authorization changed.');
                const ordinal = fresh.retryCounts[retryKey] ?? 0;
                try {
                    response = await requestDecision(env, fresh, current, abort.signal);
                    break;
                }
                catch (error) {
                    const failure = error;
                    await env.metrics?.record(captain, teamId, { ...recordBase, id: `${requestId}/attempt/${ordinal}`, requestId: `${requestId}/attempt/${ordinal}`, endedAt: Date.now(), usage: failure.reportedUsage, coverage: 'partial', gaps: ['request_failed', ...failure.reportedUsage ? [] : ['usage_not_reported']] });
                    const safe = safeModelError(error), retryable = safe.status === 429 || ['RATE_LIMIT', 'RATE_LIMITED', 'NETWORK_ERROR', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(safe.code);
                    if (!retryable || failure.cleanupConfirmed !== true || abort.signal.aborted)
                        throw error;
                    const retry = await locked(captain, teamId, (t, x) => { if (!x.armed || x.revision !== r.revision || t.halted || t.escalated || t.findingLedgerError || controllerBudgetReason(x) || (x.retryCounts[retryKey] ?? 0) >= x.authorization.limits.transientRetries)
                        return false; x.retryCounts[retryKey] = (x.retryCounts[retryKey] ?? 0) + 1; return true; });
                    if (!retry)
                        throw error;
                }
            }
            const decision = response.decision;
            await env.metrics?.record(captain, teamId, { ...recordBase, endedAt: response.endedAt, usage: response.usage, coverage: response.usage ? 'available' : 'partial', gaps: response.usage ? [] : ['usage_not_reported'] });
            // An asynchronous model request cannot commit into a newer lease or revision.
            const valid = await locked(captain, teamId, (_t, x) => { if (!x.armed || x.revision !== r.revision || x.checkpoint.leaseEpoch !== r.checkpoint.leaseEpoch)
                return false; const sig = hash(decision); if (x.decisions.slice(-1)[0] === sig) {
                if (x.replanCount < Math.min(1, x.authorization.limits.maxReplans)) {
                    x.replanCount++;
                    x.status = 'replanning';
                    x.revision++;
                }
                else {
                    x.status = 'blocked';
                    x.stopReason = 'loop_detected';
                    x.armed = false;
                    x.revision++;
                }
                return false;
            } x.decisions.push(sig); return true; });
            if (!valid)
                return;
            if (decision.action === 'block') {
                await settle(captain, teamId, 'blocked', 'controller_block');
                return;
            }
            if (decision.action === 'finish') {
                const current = await readTeam(root(captain), teamId);
                if (!current || !current.controlledRun?.armed)
                    return;
                const audit = await env.auditor.audit(workspaceOf(captain), current, root(captain));
                const delivery = canDeclareDelivery(current, audit);
                await settle(captain, teamId, delivery.ok ? 'succeeded' : 'blocked', delivery.ok ? 'verified_delivery' : 'delivery_evidence_incomplete');
                return;
            }
            if (decision.action === 'replan') {
                if (r.replanCount >= r.authorization.limits.maxReplans) {
                    await settle(captain, teamId, 'exhausted', 'replans');
                    return;
                }
                await locked(captain, teamId, (_t, x) => { x.replanCount++; x.status = 'replanning'; x.revision++; });
            }
            if (decision.action === 'repair') {
                // Existing follow-up graph owns repairs and reviewer independence.
                const repairs = team.tasks.filter(t => t.kind === 'repair');
                if (repairs.length >= Math.min(r.authorization.limits.maxRepairs, team.reviewPolicy?.maxRepairAttempts ?? 2)) {
                    await settle(captain, teamId, 'blocked', 'review_repair_budget');
                    return;
                }
                if (!repairs.some(t => t.status === 'pending' || t.status === 'in_progress' || t.status === 'claimed')) {
                    await settle(captain, teamId, 'blocked', 'repair_followup_missing');
                    return;
                }
            }
            if (decision.taskProposal) {
                const p = decision.taskProposal;
                await locked(captain, teamId, (fresh, x) => {
                    if (!p || typeof p.subject !== 'string' || typeof p.objective !== 'string' || ![p.inScope, p.acceptance, p.verify, p.dependencies].every(Array.isArray) || p.inScope.some(path => !parseScopeEntry(path, 'exact-v1').valid || classifyScopePath(path, { scopeSyntax: 'exact-v1', inScope: x.authorization.scope }).classification !== 'in_scope') || p.verify.some(v => !x.authorization.verify.includes(v)))
                        throw new WorkflowError('NEEDS_AUTHORIZATION', 'Proposal exceeds approved scope/verification.');
                    const now = Date.now();
                    const task = { ...p, id: `t${fresh.taskSeq + 1}`, scopeSyntax: 'exact-v1', kind: 'implementation', status: 'pending', assignee: x.authorization.executorTarget === 'current_session' ? 'captain' : x.authorization.executorTarget, createdAt: now, updatedAt: now, attempt: 0 };
                    const validation = validateCreateTask(fresh, task);
                    if (!validation.ok)
                        throw new WorkflowError('INVALID_PROPOSAL', validation.error ?? 'Invalid proposal.');
                    fresh.tasks.push(task);
                    fresh.taskSeq++;
                    const verification = { id: `t${++fresh.taskSeq}`, subject: `Verify ${task.subject}`, kind: 'verification', status: 'pending', assignee: x.authorization.reviewer, dependencies: [task.id], objective: `Run the approved verification for ${task.id}`, acceptance: [...task.acceptance], verify: [...task.verify], scopeSyntax: 'exact-v1', createdAt: now, updatedAt: now, attempt: 0 };
                    const review = { id: `t${++fresh.taskSeq}`, subject: `Review ${task.subject}`, kind: 'review', status: 'pending', assignee: x.authorization.reviewer, dependencies: [task.id, verification.id], reviewedTaskId: task.id, objective: `Independently review ${task.id} against the approved acceptance`, acceptance: [...task.acceptance], scopeSyntax: 'exact-v1', createdAt: now, updatedAt: now, attempt: 0 };
                    fresh.tasks.push(verification, review);
                    x.revision++;
                });
            }
            const latest = await readTeam(root(captain), teamId);
            const run = latest?.controlledRun;
            if (!latest || !run || !run.armed)
                return;
            const assignee = run.authorization.executorTarget === 'current_session' ? 'captain' : run.authorization.executorTarget;
            const task = latest.tasks.find(t => t.status === 'pending' && t.assignee === assignee && pendingWriteDependencies(latest.tasks, t).length === 0);
            if (!task) {
                await env.scheduler.kickTeam(workspaceOf(captain), teamId, captain);
                return;
            }
            if (task.toolPolicy && assignee === 'captain')
                throw new WorkflowError('CAPTAIN_TOOL_POLICY_UNSUPPORTED', 'current_session tool policy unsupported.');
            const operationId = `${run.runId}/${run.round}/dispatch/${task.id}`, messageId = hash(operationId).slice(0, 32);
            await locked(captain, teamId, (_t, x) => { x.status = 'dispatching'; x.checkpoint = { phase: 'dispatch', decisionId: hash(decision), operationId, dispatchMessageId: messageId, taskId: task.id, leaseEpoch: x.checkpoint.leaseEpoch + 1, receipt: 'prepared' }; x.revision++; });
            if (assignee === 'captain') {
                await resolveExactRoute(env.ctx, run.authorization.executorRoute, abort.signal);
                const model = nativeModel(captain);
                await locked(captain, teamId, (_t, x) => { if (!x.armed || x.checkpoint.operationId !== operationId)
                    throw new WorkflowError('STALE_LEASE', 'Controller lease revoked.'); x.previousRoute ??= model.current(); model.select(x.authorization.executorRoute); });
                await admit(operationId);
                const afterSeq = captain.session.seq;
                if (!validSessionSequence(afterSeq)) {
                    await locked(captain, teamId, (fresh) => { fresh.metrics ??= newMetricsState(); if (!fresh.metrics.gaps.includes('session_sequence_unavailable'))
                        fresh.metrics.gaps.push('session_sequence_unavailable'); });
                    throw new WorkflowError('SESSION_SEQUENCE_UNAVAILABLE', 'A reliable session sequence is required before dispatch.');
                }
                await reassignTaskApplication(env, captain, { task_id: task.id, assignee: 'captain', reason: 'Approved controller execution' }, abort.signal);
                const current = await readTeam(root(captain), teamId);
                const attempt = current?.tasks.find(t => t.id === task.id)?.attemptId;
                await locked(captain, teamId, (_t, x) => { x.checkpoint.attemptId = attempt; x.checkpoint.executorSessionId = captain.id; x.checkpoint.afterSeq = afterSeq; x.checkpoint.dispatchStartedAt = Date.now(); x.revision++; });
                await env.metrics?.boundary(captain, teamId, { sessionId: captain.id, afterSeq, runId: run.runId, taskId: task.id, attemptId: attempt, phase: 'executor', route: run.authorization.executorRoute, startedAt: Date.now() });
                const message = createUserMessage({ content: [{ type: 'text', text: `Approved controller run ${run.runId}. Execute task ${task.id}, attempt_id ${attempt}. Follow the frozen task contract, report using agent_teams_update_task with that attempt ID. Do not expand scope, answer unrelated questions, or self-review. Controller checkpoint: ${operationId}` }], source: agentTeamsSource({ kind: 'agent-teams' }, observedSessionFormatVersion(captain)) });
                await admit(operationId);
                captain.followup({ ...message, id: messageId });
                await locked(captain, teamId, (_t, x) => { if (x.armed && x.checkpoint.operationId === operationId) {
                    x.checkpoint.receipt = 'accepted';
                    x.status = 'executing';
                    x.revision++;
                } });
            }
            else {
                await reassignTaskApplication(env, captain, { task_id: task.id, assignee }, abort.signal);
                const current = await readTeam(root(captain), teamId), assigned = current?.tasks.find(t => t.id === task.id), member = current?.members.find(m => m.name === assignee);
                await locked(captain, teamId, (_t, x) => { x.checkpoint.attemptId = assigned?.attemptId; x.checkpoint.executorSessionId = member?.id; x.checkpoint.receipt = 'accepted'; x.status = 'executing'; x.revision++; });
            }
        }
        catch (error) {
            try {
                const current = (await readTeam(root(captain), teamId))?.controlledRun;
                if (current?.armed && !abort.signal.aborted)
                    await settle(captain, teamId, error instanceof WorkflowError && error.code === 'NEEDS_AUTHORIZATION' ? 'paused' : 'blocked', error instanceof WorkflowError ? error.code : `infrastructure:${safeModelError(error).code}`);
            }
            catch { /* Ledger refusal remains visible on the existing team state; never rewrite it. */ }
        }
        finally {
            active.delete(key);
        }
    }
    const discover = async (captain) => { try {
        for (const entry of await readdir(root(captain), { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name === 'archive')
                continue;
            const team = await readTeam(root(captain), entry.name);
            if (team?.captainSessionId !== captain.id || !team.controlledRun)
                continue;
            owned.set(`${captain.id}/${team.id}`, { captain, teamId: team.id });
            if (team.controlledRun.armed && !terminal.has(team.controlledRun.status))
                await locked(captain, team.id, (_t, r) => { r.status = recoveryPhase(r); r.revision++; r.checkpoint.leaseEpoch++; });
        }
    }
    catch { /* Missing state directories require no recovery. */ } };
    if (typeof env.ctx.agents.list === 'function')
        for (const agent of env.ctx.agents.list())
            void discover(agent);
    onAgentReady(env.ctx, (agent) => { remember(agent); void discover(agent); });
    const timer = setInterval(() => { for (const o of owned.values())
        void tick(o.captain, o.teamId); }, 1000);
    timer.unref?.();
    env.ctx.effect(() => () => { closed = true; clearInterval(timer); for (const c of active.values())
        c.abort(); active.clear(); });
    env.ctx.on('agent/status', ({ agent, status }) => { if (status === 'running')
        return; for (const o of owned.values())
        if (o.captain.id === agent.id)
            void tick(o.captain, o.teamId); });
    return { async action(captain, teamId, input, human = false) {
            if (!/^[\w-]{1,128}$/u.test(input.requestId))
                throw new WorkflowError('INVALID_REQUEST_ID', 'requestId required.');
            if (input.action === 'configure') {
                await withTeamLock(teamLockKey(root(captain), teamId), async () => { const t = await readTeam(root(captain), teamId); if (!t || t.captainSessionId !== captain.id)
                    throw new WorkflowError('TEAM_NOT_FOUND', 'Team not found.', 404); configureController(t, input.config); await writeTeam(root(captain), t); });
            }
            else if (input.action === 'stop') {
                active.get(`${captain.id}/${teamId}`)?.abort();
                await locked(captain, teamId, (_t, r) => { r.armed = false; r.status = 'stopping'; r.stopReason = 'user_stop_draining'; r.revision++; r.checkpoint.leaseEpoch++; });
                void haltTeamWork({ ctx: env.ctx, stateRoot: root(captain), teamId, captain }).then(async () => { const t = await readTeam(root(captain), teamId); const writers = t?.members.filter(m => m.id && m.status !== 'removed').map(m => env.ctx.agents.get(m.id)); if (captain.status !== 'running' && writers?.every(a => a !== undefined && a.status !== 'running'))
                    await settle(captain, teamId, 'cancelled', 'user_stop');
                else
                    await locked(captain, teamId, (_t, r) => { r.stopReason = 'writer_quiescence_unknown'; r.revision++; }); }).catch(async () => { try {
                    await locked(captain, teamId, (_t, r) => { r.stopReason = 'stop_infrastructure_failure'; r.revision++; });
                }
                catch { } });
            }
            else if (input.action !== 'status')
                await locked(captain, teamId, (t, r) => { if (input.expectedRevision !== r.revision)
                    throw new WorkflowError('STALE_REVISION', 'Controller revision changed.', 409); if (input.action === 'pause') {
                    if (r.status !== 'paused')
                        r.resumePhase = r.status;
                    r.armed = false;
                    r.status = 'paused';
                    r.stopReason = 'user_pause';
                    active.get(`${captain.id}/${teamId}`)?.abort();
                }
                else {
                    if (!human)
                        throw new WorkflowError('HUMAN_APPROVAL_REQUIRED', 'A Web user action must start or resume this controller.', 403);
                    if (t.halted)
                        throw new WorkflowError('TEAM_HALTED', 'Resume the team first.', 409);
                    if (!r.authorization.approvedAt)
                        throw new WorkflowError('HUMAN_APPROVAL_REQUIRED', 'Approve the staged plan first.', 403);
                    r.armed = true;
                    r.status = recoveryPhase(r);
                    delete r.resumePhase;
                    delete r.stopReason;
                } r.revision++; r.checkpoint.leaseEpoch++; });
            owned.set(`${captain.id}/${teamId}`, { captain, teamId });
            return (await readTeam(root(captain), teamId))?.controlledRun;
        }, track(captain, teamId) { owned.set(`${captain.id}/${teamId}`, { captain, teamId }); }, tick };
}
