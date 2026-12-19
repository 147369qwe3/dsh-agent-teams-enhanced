/**
 * The `agent_teams_*` model-facing tools.
 *
 * The captain (the agent that created the team) orchestrates: members are
 * continuable subagents it spawns and wakes. Members share the same tools and
 * drive their own task state, mirroring the Claude Code AgentTeams flow:
 * create team 鈫抋dd members 鈫抍reate tasks with dependencies 鈫抍laim/assign 鈫?* work 鈫抮eport 鈫抯tatus 鈫抎elete.
 * @module dsh-agent-teams/tools
 */
import { amendTaskContract } from "./qg-contract.js";
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { agentTeamsSource, observedSessionFormatVersion } from "./harness-compat.js";
import { sessionLeadsTeamAsync } from "./lineage.js";
import { installMailboxAdmission } from "./mailbox.js";
import { deliverMemberGuidance, deliverMemberWakeDetailed, installMemberDelegationGuard, installMemberSelectionRuntime, installRetiredMemberGuard, resolveMemberLlmSelection, spawnMember, validateMemberLlmSelections } from "./members.js";
import { installTeamScheduler } from "./scheduler.js";
import { CAPTAIN_KEY, archiveTeamDir, readTeam, recordRetiredMemberIds, validateCreateTask, withTeamLock, writeTeam } from "./state.js";
import { requireFreshCaptainTeam, requireMember, requireStagedTeam, requireTask, stateRootOf, teamLockKey, trimmedOptional, workspaceOf } from "./tools-guards.js";
import { liveLeadAnchorAgent, stagedPlanDiscardContext, stagedPlanFeedbackContext, stopTeamMemberActivations } from "./tools-lifecycle.js";
import { memberRelaxableDeny, memberToolSelection, requireConsultEnvelope, validateStagedGraph } from "./tools-plan.js";
import { memberRuntime } from "./tools-profile.js";
import { workspaceAuditor } from "./workspace-audit-service.js";
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { registerListModelsTool } from "./tool-list-models.js";
import { registerModelDiagnostics } from "./model-diagnostics.js";
import { registerDoctorTool } from "./doctor.js";
import { approveController, installGoalController } from "./goal-controller.js";
import { registerControllerTool } from "./command-execution.js";
import { installRunMetrics } from "./run-metrics-runtime.js";
import { newMetricsState } from "./run-metrics.js";
import { validSessionSequence } from "./workflow-types.js";
import { registerRunMetricsTool } from "./tool-run-metrics.js";
import { registerPreflightDiscussTool } from "./tool-preflight-discuss.js";
import { registerCreateTool } from "./tool-create.js";
import { registerEditPlanTool } from "./tool-edit-plan.js";
import { registerApproveTool } from "./tool-approve.js";
import { registerAddMemberTool } from "./tool-add-member.js";
import { registerFindExpertTool } from "./tool-find-expert.js";
import { registerRemoveMemberTool } from "./tool-remove-member.js";
import { registerCreateTaskTool } from "./tool-create-task.js";
import { registerReassignTaskTool } from "./tool-reassign-task.js";
import { registerClaimTaskTool } from "./tool-claim-task.js";
import { registerUpdateTaskTool } from "./tool-update-task.js";
import { registerAmendTaskTool } from "./tool-amend-task.js";
import { registerSendMessageTool } from "./tool-send-message.js";
import { registerStatusTool } from "./tool-status.js";
import { registerResumeTool } from "./tool-resume.js";
import { registerDeleteTool } from "./tool-delete.js";
import { registerLandTool } from "./tool-land.js";
import { ensureWorktree, memberUsesWorktree, worktreeBranch, worktreePath } from "./worktree.js";
export { steerCaptainReport } from "./members.js";
export { haltTeamWork, stagedPlanApprovedContext, stagedPlanDiscardContext, stagedPlanFeedbackContext } from "./tools-lifecycle.js";
export { applyQualityFollowUp } from "./tools-quality.js";
export function registerAgentTeamsTools(ctx, config) {
    // Own the lazy worker before any asynchronous tool/route callback can race
    // with unload. Late callbacks retain a closed service and fail safely.
    const auditor = workspaceAuditor(ctx);
    installRetiredMemberGuard(ctx, config.stateDir);
    installMemberDelegationGuard(ctx, config.stateDir, config.memberMaxDepth ?? 0);
    installMailboxAdmission(ctx, config.stateDir);
    const scheduler = installTeamScheduler(ctx, { stateDir: config.stateDir, executionPrompt: config.executionPrompt, dispatch: dispatchMember });
    async function dispatchMember(captain, teamId, memberName, text, signal, mode, attemptId, style = 'dispatch') {
        const root = stateRootOf(workspaceOf(captain), config);
        // Record why a member never started. The scheduler treats a failed dispatch as
        // "not now" and retries, so without this the captain only ever sees an
        // unexplained `unspawned` member and no diagnostic reaches any surface.
        const recordSpawnError = async (reason) => {
            try {
                await withTeamLock(teamLockKey(root, teamId), async () => {
                    const fresh = await requireFreshCaptainTeam(ctx, root, teamId, captain.id);
                    const failed = fresh.members.find(item => item.name === memberName && item.status !== 'removed');
                    if (failed === undefined)
                        return;
                    // Two different failures, two different fields: a member that never
                    // got a session reports who never started it, while a member that has
                    // one reports why its dispatch was refused. Collapsing both into
                    // `spawnError` (skipping it whenever an id existed) is what hid every
                    // disposed-session refusal.
                    if (failed.id === '')
                        failed.spawnError = reason;
                    else
                        failed.lastDispatchFailure = { at: Date.now(), reason };
                    await writeTeam(root, fresh);
                });
            }
            catch (error) {
                ctx.logger.warn(`agent-teams: could not record the member start failure for ${memberName}: ${String(error)}`);
            }
        };
        let orphan;
        try {
            return await withTeamLock(teamLockKey(root, teamId), async () => {
                const team = await readTeam(root, teamId);
                if (team === undefined || !(await sessionLeadsTeamAsync(ctx, team, captain.id)) || team.halted === true || team.phase === 'staged')
                    return false;
                const member = team.members.find(item => item.name === memberName && item.status !== 'removed');
                if (member === undefined) {
                    ctx.logger.warn(`agent-teams: refusing to wake "${memberName}" 鈥?it is not an active member of team "${teamId}"`);
                    return false;
                }
                if (member.stopping === true || team.tasks.some(task => task.reassigning === true && task.assignee === memberName)) {
                    ctx.logger.warn(`agent-teams: refusing to wake "${memberName}" 鈥?its current activity is being retired`);
                    return false;
                }
                if (attemptId !== undefined && !team.tasks.some(task => task.attemptId === attemptId && task.assignee === memberName && (task.status === 'claimed' || task.status === 'in_progress'))) {
                    // The capability moved on (a newer attempt was opened, or the task was
                    // revoked). Silent refusal here looked exactly like a dead session, so
                    // name the superseded attempt instead of leaving the caller guessing.
                    ctx.logger.warn(`agent-teams: refusing to wake "${memberName}" for attempt ${attemptId} 鈥?it is no longer that member's open attempt`);
                    return false;
                }
                if (member.id !== '') {
                    if (attemptId) {
                        const agent = ctx.agents.get(member.id);
                        if (agent) {
                            team.metrics ??= newMetricsState();
                            const seq = agent.session.seq;
                            if (!validSessionSequence(seq)) {
                                if (!team.metrics.gaps.includes('session_sequence_unavailable'))
                                    team.metrics.gaps.push('session_sequence_unavailable');
                            }
                            else if (!team.metrics.cursors.some(c => c.sessionId === member.id && c.attemptId === attemptId)) {
                                const task = team.tasks.find(t => t.attemptId === attemptId);
                                team.metrics.cursors.push({ sessionId: member.id, afterSeq: seq, lastSeq: seq, runId: team.controlledRun?.runId, taskId: task?.id, attemptId, phase: ['review', 'verification'].includes(task?.kind ?? '') ? 'reviewer' : 'executor', route: { provider: member.provider ?? '', model: member.model ?? '', reasoningEffort: member.reasoningEffort }, startedAt: Date.now() });
                            }
                            await writeTeam(root, team);
                        }
                    }
                    // Guidance (a captain's message to an existing member) must never
                    // start a turn on its own: a settled or failed attempt has to stay
                    // untouched, and its mailbox record is the only copy. Only a task
                    // dispatch may convert itself into a fresh turn.
                    if (style === 'guidance') {
                        const guidance = await deliverMemberGuidance(ctx, captain, member.id, text, signal);
                        if (guidance.result === 'delivered') {
                            if (member.lastDispatchFailure !== undefined) {
                                delete member.lastDispatchFailure;
                                await writeTeam(root, team);
                            }
                            return true;
                        }
                        // A message that did not land must not look like a delivered one:
                        // the mailbox keeps it, and the member row says why the wake failed.
                        // Guidance never spawns a fresh session 鈥?starting one belongs to a
                        // dispatch, whose task carries the prompt that session exists for.
                        member.lastDispatchFailure = { at: Date.now(), reason: guidance.reason === '' ? 'the member session refused the message' : guidance.reason };
                        await writeTeam(root, team);
                        return false;
                    }
                    const wake = await deliverMemberWakeDetailed(ctx, captain, member.id, text, signal, mode);
                    if (wake.result === 'delivered') {
                        // A delivery that finally lands clears the stale refusal; otherwise
                        // status keeps describing a failure that already healed.
                        if (member.lastDispatchFailure !== undefined) {
                            delete member.lastDispatchFailure;
                            await writeTeam(root, team);
                        }
                        return true;
                    }
                    // A transient refusal (busy, rate limited, provider blip) is exactly the
                    // case the parked-capability recovery exists for: leave the attempt open
                    // and let a later kick retry it.
                    if (wake.result === 'retry') {
                        member.lastDispatchFailure = { at: Date.now(), reason: wake.reason === '' ? 'the member session refused a turn' : wake.reason };
                        await writeTeam(root, team);
                        return false;
                    }
                    // The durable child accepts no turn at all: it was retired, disposed
                    // by the host after its turn settled, or is not continuable. Retrying
                    // that session on every kick is what left a running team silently
                    // pending forever 鈥?the rejection only ever reached a log line, so the
                    // captain saw `unspawned` with no reason and the task never started.
                    // Retire the id and start a fresh session in the same locked step, so
                    // the member is wakeable again by the very dispatch that found it dead.
                    const staleSessionId = member.id;
                    member.id = '';
                    await recordRetiredMemberIds(root, [staleSessionId]);
                    await writeTeam(root, team);
                    ctx.logger.warn(`agent-teams: member "${memberName}" session ${staleSessionId} no longer accepts a turn; starting a fresh session`);
                }
                const selection = await resolveMemberLlmSelection(ctx, captain, {
                    provider: member.provider, model: member.model, reasoningEffort: member.reasoningEffort, fallback: member.fallback,
                }, signal);
                // Worktree isolation (opt-in): members with a private copy are spawned
                // into it. A member that opted out (worktree:false) stays in the shared
                // main workspace; the notice rides the first prompt only.
                let spawnCwd;
                let spawnText = text;
                const workspace = workspaceOf(captain);
                if (memberUsesWorktree(team, member)) {
                    try {
                        spawnCwd = await ensureWorktree(workspace, root, teamId, memberName, team.isolationInclude ?? []);
                    }
                    catch (error) {
                        throw new Error(`Could not prepare independent copy for member "${memberName}" under "${root}". ${error instanceof Error ? error.message : String(error)}. If this reports EACCES, EPERM, access denied or Win32 5, check access to both the copy directory and the main repository Git metadata. Stop and preserve the branch; do not grant broad permissions or change ACLs automatically.`);
                    }
                    spawnText = `${text}\n\n[Worktree isolation] You are working in an independent git copy at ${spawnCwd} (branch ${worktreeBranch(teamId, memberName)}). Report workspace-relative paths as usual against that copy root. Your branch lands in the main workspace only through agent_teams_land, after verification re-runs there. Before you report a task complete, commit your work on that branch (git add -A && git commit -m "..."): landing refuses a copy with uncommitted changes, and uncommitted work is never landed.`;
                }
                else if (team.isolation === 'worktree') {
                    spawnCwd = workspace;
                    spawnText = `${text}\n\n[Shared main workspace] You are working directly in the team's shared main workspace at ${spawnCwd}; no private git copy was created for you. Report workspace-relative paths as usual against this root. agent_teams_land does not apply to this member, so commit nothing: your edits are visible to the captain immediately, and copy-isolated members see them only after they refresh from the main branch.`;
                }
                await spawnMember(ctx, memberRuntime(config), memberSelections, selection, captain, team, member, config.stateDir, signal, spawnText, member.toolFilter, memberRelaxableDeny(config, member), spawnCwd);
                orphan = { ...member };
                if (attemptId) {
                    team.metrics ??= newMetricsState();
                    const task = team.tasks.find(t => t.attemptId === attemptId);
                    team.metrics.cursors.push({ sessionId: member.id, afterSeq: 0, lastSeq: 0, runId: team.controlledRun?.runId, taskId: task?.id, attemptId, phase: ['review', 'verification'].includes(task?.kind ?? '') ? 'reviewer' : 'executor', route: { provider: member.provider ?? '', model: member.model ?? '', reasoningEffort: member.reasoningEffort }, startedAt: Date.now() });
                }
                delete member.spawnError;
                delete member.lastDispatchFailure;
                await writeTeam(root, team);
                orphan = undefined;
                return true;
            });
        }
        catch (error) {
            if (orphan !== undefined) {
                await recordRetiredMemberIds(root, [orphan.id]);
                await stopTeamMemberActivations(ctx, captain, [orphan]);
            }
            // The stack carries the failing frame; the message alone rarely does.
            let reason = String(error);
            if (error instanceof Error && typeof error.stack === 'string' && error.stack !== '')
                reason = error.stack;
            ctx.logger.warn(`agent-teams: member dispatch failed for ${memberName}: ${String(error)}`);
            if (/SetNamedSecurityInfoW|EACCES|EPERM|access.denied|Win32 5/i.test(reason)) {
                reason += `\nPermission diagnosis: check the member copy under "${root}" and the main repository Git metadata. Preserve existing work and branches; do not change ACLs or grant broad permissions automatically. A readable Git tree does not prove it is writable or that member activation can start. Read-only report: node scripts/diagnose-worktree-access.mjs --workspace "${workspaceOf(captain)}" --copy "${worktreePath(root, teamId, memberName)}".`;
            }
            await recordSpawnError(reason);
            return false;
        }
    }
    const updatePlanBatch = async (captain, teamId, mutations, signal, allowPendingEdits = false) => {
        if (mutations.length === 0)
            throw new Error('at least one staged plan operation is required');
        const workspace = workspaceOf(captain);
        const stateRoot = stateRootOf(workspace, config);
        return withTeamLock(teamLockKey(stateRoot, teamId), async () => {
            const fresh = await requireFreshCaptainTeam(ctx, stateRoot, teamId, captain.id);
            const staged = fresh.phase === 'staged';
            if (!staged && !allowPendingEdits)
                requireStagedTeam(fresh);
            if (fresh.halted === true)
                throw new Error('team is halted; resume before editing tasks');
            if (!staged && mutations.some(mutation => mutation.action !== 'update_task')) {
                throw new Error('a running team only permits update_task edits to pending, never-started tasks; roster and removal edits require a staged plan');
            }
            for (const mutation of mutations) {
                if (mutation.action === 'update_member') {
                    const member = requireMember(fresh, mutation.memberName);
                    if (member.id !== '')
                        throw new Error(`staged member "${member.name}" was already spawned`);
                    const selection = await resolveMemberLlmSelection(ctx, captain, {
                        provider: mutation.provider,
                        model: mutation.model,
                        reasoningEffort: mutation.reasoningEffort == null
                            ? mutation.provider === member.provider && mutation.model === member.model
                                ? member.reasoningEffort ?? 'default'
                                : 'default'
                            : trimmedOptional(mutation.reasoningEffort),
                        fallback: member.fallback,
                    }, signal);
                    member.role = trimmedOptional(mutation.role);
                    member.provider = selection.provider;
                    member.model = selection.model;
                    member.reasoningEffort = selection.reasoningEffort;
                    member.executionPrompt = trimmedOptional(mutation.executionPrompt);
                    // The roster editor replaces route/prompt fields; the tool policy is
                    // only touched when the mutation names one, so a plan revision cannot
                    // silently widen a member's tool set.
                    if (mutation.toolPolicy !== undefined) {
                        const selected = memberToolSelection(config, captain, trimmedOptional(mutation.toolPolicy));
                        member.toolPolicy = selected.toolPolicy;
                        member.toolFilter = selected.toolFilter;
                    }
                }
                else if (mutation.action === 'update_task') {
                    const task = requireTask(fresh, mutation.taskId);
                    if (task.status !== 'pending' || (task.attempt ?? 0) !== 0 || task.reassigning === true) {
                        throw new Error(`task "${task.id}" has already started and cannot be edited`);
                    }
                    if (!staged && mutation.assignee === CAPTAIN_KEY)
                        throw new Error('use reassign_task for captain takeover');
                    if (mutation.expectedRevision !== undefined && mutation.expectedRevision !== task.updatedAt)
                        throw Object.assign(new Error('stale task revision'), { status: 409 });
                    if (mutation.contract !== undefined) {
                        const amended = amendTaskContract(fresh, task, mutation.contract, CAPTAIN_KEY, 'Explicit staged contract edit');
                        if (!amended.ok || amended.task === undefined)
                            throw new Error(amended.error ?? 'invalid contract');
                        Object.assign(task, amended.task);
                    }
                    const subject = mutation.subject.trim();
                    if (subject === '')
                        throw new Error('task subject must not be empty');
                    task.subject = subject;
                    task.description = trimmedOptional(mutation.description);
                    task.assignee = trimmedOptional(mutation.assignee);
                    task.dependencies = [...new Set(mutation.dependencies.map((item) => item.trim()).filter(Boolean))];
                    // The envelope is only editable while the task is still pending: once a
                    // consult has run, widening what it may read would retroactively change
                    // the evidence a finished turn was judged on.
                    if (mutation.consultEnvelope !== undefined) {
                        if (mutation.consultEnvelope === null) {
                            task.consultEnvelope = undefined;
                            task.tokensConsumed = undefined;
                            task.usageBaselineEvents = undefined;
                        }
                        else {
                            task.consultEnvelope = requireConsultEnvelope(mutation.consultEnvelope);
                        }
                    }
                    task.updatedAt = Date.now();
                }
                else if (mutation.action === 'add_task') {
                    const subject = mutation.subject.trim();
                    if (subject === '')
                        throw new Error('task subject must not be empty');
                    fresh.taskSeq += 1;
                    const now = Date.now();
                    fresh.tasks.push({
                        scopeSyntax: 'exact-v1',
                        id: `t${fresh.taskSeq}`,
                        subject,
                        description: trimmedOptional(mutation.description),
                        status: 'pending',
                        assignee: trimmedOptional(mutation.assignee),
                        dependencies: [...new Set(mutation.dependencies.map((item) => item.trim()).filter(Boolean))],
                        attempt: 0,
                        kind: 'work',
                        createdAt: now,
                        updatedAt: now,
                    });
                }
                else if (mutation.action === 'remove_task') {
                    const task = requireTask(fresh, mutation.taskId);
                    const dependent = fresh.tasks.find((candidate) => candidate.dependencies.includes(task.id));
                    if (dependent !== undefined) {
                        throw new Error(`task "${task.id}" is still required by "${dependent.id}"; update that dependency before removing the task`);
                    }
                    fresh.tasks = fresh.tasks.filter((candidate) => candidate.id !== task.id);
                }
                else {
                    const member = requireMember(fresh, mutation.memberName);
                    if (member.id !== '')
                        throw new Error(`staged member "${member.name}" was already spawned`);
                    const owned = fresh.tasks.filter((task) => task.assignee === member.name);
                    if (owned.length > 0) {
                        throw new Error(`member "${member.name}" still owns planned tasks: ${owned.map((task) => task.id).join(', ')}; update or remove those tasks first`);
                    }
                    fresh.members = fresh.members.filter((candidate) => candidate !== member);
                }
            }
            validateStagedGraph(fresh, false);
            if (!staged) {
                for (const mutation of mutations) {
                    if (mutation.action !== 'update_task')
                        continue;
                    const task = requireTask(fresh, mutation.taskId);
                    const validation = validateCreateTask({ ...fresh, tasks: fresh.tasks.filter(item => item.id !== task.id) }, task);
                    if (!validation.ok)
                        throw new Error(validation.error ?? 'edited task violates the quality contract');
                }
            }
            else
                fresh.planReviewState = 'awaiting_review';
            signal?.throwIfAborted();
            await writeTeam(stateRoot, fresh);
            return fresh;
        });
    };
    // Browser review controls retain their staged-only contract.
    const updateStagedPlanBatch = (captain, teamId, mutations, signal) => (updatePlanBatch(captain, teamId, mutations, signal));
    const updateStagedPlan = async (captain, teamId, mutation, signal) => (updateStagedPlanBatch(captain, teamId, [mutation], signal));
    const approveStagedTeam = async (captain, teamId, signal) => {
        const workspace = workspaceOf(captain);
        const stateRoot = stateRootOf(workspace, config);
        const runSignal = signal ?? new AbortController().signal;
        const approved = await withTeamLock(teamLockKey(stateRoot, teamId), async () => {
            const fresh = await requireFreshCaptainTeam(ctx, stateRoot, teamId, captain.id);
            requireStagedTeam(fresh);
            // A staged removal has no child session to retain in history. Drop those
            // placeholders before transitioning to the stricter running shape.
            fresh.members = fresh.members.filter((member) => member.status !== 'removed');
            validateStagedGraph(fresh, true);
            const selections = [];
            for (const member of fresh.members) {
                const selection = await resolveMemberLlmSelection(ctx, captain, {
                    provider: member.provider, model: member.model, reasoningEffort: member.reasoningEffort, fallback: member.fallback,
                }, runSignal);
                selections.push(selection);
                member.provider = selection.provider;
                member.model = selection.model;
                member.reasoningEffort = selection.reasoningEffort;
            }
            await validateMemberLlmSelections(ctx, selections, runSignal);
            approveController(fresh);
            fresh.phase = 'running';
            delete fresh.planReviewState;
            fresh.approvedAt = Date.now();
            await writeTeam(stateRoot, fresh);
            return { teamId: fresh.id, members: fresh.members.length, tasks: fresh.tasks.length };
        });
        try {
            await scheduler.kickTeam(workspace, teamId, await liveLeadAnchorAgent(ctx, { captainSessionId: captain.id, name: teamId }, captain));
        }
        catch (error) {
            // Approval is already durably committed. A transient wake-up failure is
            // recoverable by the next status/member lifecycle kick and must not make
            // the UI report that an already-running team failed to approve.
            ctx.logger.warn(`agent-teams: post-approval kick failed for "${teamId}": ${String(error)}`);
        }
        controller.track(captain, teamId);
        return approved;
    };
    const continueStagedPlanning = async (captain, teamId) => {
        const workspace = workspaceOf(captain);
        const stateRoot = stateRootOf(workspace, config);
        const prepared = await withTeamLock(teamLockKey(stateRoot, teamId), async () => {
            const fresh = await requireFreshCaptainTeam(ctx, stateRoot, teamId, captain.id);
            requireStagedTeam(fresh);
            if (fresh.planReviewState === 'awaiting_feedback') {
                return { teamName: fresh.name, alreadyWaiting: true };
            }
            fresh.planReviewState = 'awaiting_feedback';
            await writeTeam(stateRoot, fresh);
            return { teamName: fresh.name, alreadyWaiting: false };
        });
        if (prepared.alreadyWaiting)
            return { teamId, alreadyWaiting: true };
        // End any planning turn that is still producing tool calls. A plugin
        // follow-up submitted after cancellation is queued as the next turn by the
        // Harness Agent contract, so it cannot race ahead and recreate the team.
        captain.cancel({ kind: 'user' }, { keepInbox: true });
        try {
            captain.followup(createUserMessage({
                content: [{ type: 'text', text: stagedPlanFeedbackContext(prepared.teamName) }],
                source: agentTeamsSource({ kind: 'agent-teams' }, observedSessionFormatVersion(captain)),
            }));
        }
        catch (error) {
            // Do not leave the durable UI in a false waiting state when the live
            // Captain disappeared between lookup and delivery.
            await withTeamLock(teamLockKey(stateRoot, teamId), async () => {
                const fresh = await requireFreshCaptainTeam(ctx, stateRoot, teamId, captain.id);
                requireStagedTeam(fresh);
                if (fresh.planReviewState === 'awaiting_feedback') {
                    fresh.planReviewState = 'awaiting_review';
                    await writeTeam(stateRoot, fresh);
                }
            });
            throw error;
        }
        return { teamId, alreadyWaiting: false };
    };
    const discardStagedTeam = async (captain, teamId) => {
        const workspace = workspaceOf(captain);
        const stateRoot = stateRootOf(workspace, config);
        let archiveWarning;
        const discarded = await withTeamLock(teamLockKey(stateRoot, teamId), async () => {
            const fresh = await requireFreshCaptainTeam(ctx, stateRoot, teamId, captain.id);
            requireStagedTeam(fresh);
            appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, captain.session), 'agent-teams/plan-discarded', {
                teamId: fresh.id,
            });
            // A staged plan owns no child sessions. Archiving releases the captain
            // immediately while retaining the rejected graph for later inspection.
            const archived = await archiveTeamDir(stateRoot, fresh.id);
            archiveWarning = archived.commitMarkerWarning;
            return { teamId: fresh.id, teamName: fresh.name };
        });
        if (archiveWarning !== undefined)
            ctx.logger.warn(`agent-teams: ${archiveWarning}`);
        // Preserve this control fact for the next genuine user turn, then abort the
        // still-running Captain turn. Without both operations a late model step can
        // observe the missing active team and incorrectly create it again.
        try {
            captain.inject(createUserMessage({
                content: [{ type: 'text', text: stagedPlanDiscardContext(discarded.teamName, archiveWarning) }],
                source: agentTeamsSource({ kind: 'agent-teams' }, observedSessionFormatVersion(captain)),
            }));
        }
        catch (error) {
            // The archive is already authoritative. Cancellation still prevents a
            // late step from recreating work; failure to park extra context is only a
            // live-delivery warning and must not turn a successful discard into 409.
            ctx.logger.warn(`agent-teams: failed to inject discard context for "${discarded.teamId}": ${String(error)}`);
        }
        captain.cancel({ kind: 'user' }, { keepInbox: true });
        return { teamId: discarded.teamId, ...archiveWarning === undefined ? {} : { archive_warning: archiveWarning } };
    };
    const env = { ctx, config, auditor, scheduler, dispatchMember, updatePlanBatch, updateStagedPlanBatch, updateStagedPlan, approveStagedTeam, continueStagedPlanning, discardStagedTeam };
    const metrics = installRunMetrics(ctx, config);
    env.metrics = metrics;
    registerRunMetricsTool(env, metrics);
    const controller = installGoalController(env);
    registerControllerTool(env, controller);
    registerListModelsTool(env);
    registerModelDiagnostics(env);
    registerDoctorTool(env);
    registerPreflightDiscussTool(env);
    registerCreateTool(env);
    registerEditPlanTool(env);
    registerApproveTool(env);
    registerAddMemberTool(env);
    registerFindExpertTool(env);
    registerRemoveMemberTool(env);
    registerCreateTaskTool(env);
    registerReassignTaskTool(env);
    registerClaimTaskTool(env);
    registerUpdateTaskTool(env);
    registerAmendTaskTool(env);
    registerSendMessageTool(env);
    registerStatusTool(env);
    registerResumeTool(env);
    registerDeleteTool(env);
    registerLandTool(env);
    // Live-member hydration validates saved filters against registered tools.
    const memberSelections = installMemberSelectionRuntime(ctx, config.stateDir, (workspace, teamId, memberName) => (scheduler.kickMember(workspace, teamId, memberName)));
    env.memberSelections = memberSelections;
    const runtime = {
        controller,
        metrics,
        isPendingMember: memberSelections.isPendingMember,
        updateStagedPlan,
        updateStagedPlanBatch,
        approveStagedTeam,
        continueStagedPlanning,
        discardStagedTeam,
    };
    return runtime;
}
