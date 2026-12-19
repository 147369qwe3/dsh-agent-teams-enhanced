/**
 * agent_teams_update_task 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { snapshotWorkspacePaths, workspacePathExists } from "./artifacts.js";
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { nearestLiveLead } from "./lineage.js";
import { mailboxPrompt } from "./mailbox.js";
import { resolveRerunCwd, rerunCommands } from "./rerun.js";
import { interruptMember, steerCaptainReport } from "./members.js";
import { appendTaskEvidence, cancelOrphanVerdictTasks, isQualityKind } from "./quality-gates.js";
import { CAPTAIN_KEY, appendMailbox, appendTaskProgressNote, assertWritableTeam, cancelUnfinishedTask, createMessage, evaluateQualityCompletion, markMailboxDelivered, normalizeBlankOptionalTaskFields, parseProgressNote, taskKindOf, transitionError, withTeamLock, writeTeam } from "./state.js";
import { bindClosingVerdict, canCaptainAbandon, requireCaptain, requireFreshParticipant, requireParticipantTeam, requireTask, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { liveLeadAnchorAgent } from "./tools-lifecycle.js";
import { memberUsesWorktree, worktreePath } from "./worktree.js";
import { applyQualityFollowUp, parseAcceptanceResults, parseCommandResults, parseFindings } from "./tools-quality.js";
import { TERMINAL_TASK_STATUSES } from "./types.js";
import { recordFindingHistory } from "./qg-findings.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
export function registerUpdateTaskTool(env) {
    const { config, ctx, scheduler } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_update_task',
        description: 'Update a task status/output. Members must supply the current attempt_id returned by claim_task; stale attempts are rejected after takeover/reassignment. Terminal results are immutable, but owners and the captain can append acceptanceResults/commandsRun/evidence_note as attributed supplemental evidence, without reclaiming or changing the verdict. A captain must use reassign_task(assignee="captain") before updating active member-owned work.',
        parameters: {
            task_id: { type: 'string', required: true, description: 'The task id to update.' },
            attempt_id: { type: 'string', description: 'Members must explicitly include the current attempt_id from their assignment/claim in EVERY update, including failed reviews with findings. If omitted, retry with the same current id; omission does not revoke the attempt.' },
            status: {
                type: 'string',
                enum: ['in_progress', 'completed', 'failed', 'cancelled'],
                description: 'New status (in_progress, completed, failed, cancelled).',
            },
            output: { type: 'string', description: 'Original result summary; immutable after completion/failure.' },
            evidence_note: { type: 'string', description: 'Append-only supplementary observation on a terminal task. Does not reopen work or change the original result.' },
            progress_note: { type: 'string', description: 'Optional progress note for whoever takes over (at most 2048 characters): where the work actually stands right now. Recorded on the task with author, time and attempt; the newest note appears in agent_teams_status and is carried into the successor assignment prompt on reassignment or captain takeover. Omit it when this update has no note — a blank string is rejected.' },
            verdict: {
                type: 'string',
                enum: ['pass', 'needs_revision', 'reject'],
                description: 'Required for completing requirements/review. needs_revision and reject must fail the task.',
            },
            findings: {
                type: 'array',
                items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                        id: { type: 'string', required: true },
                        severity: { type: 'string', enum: ['low', 'medium', 'high', 'blocker'], required: true },
                        problem: { type: 'string', required: true },
                        requiredFix: { type: 'string', required: true },
                        file: { type: 'string' },
                        line: { type: 'number' },
                        resolved: { type: 'boolean' },
                        disposition: { type: 'string', enum: ['defer', 'risk-acceptance'] },
                        dispositionReason: { type: 'string' },
                        resolves: { type: 'object', additionalProperties: false, properties: {
                                taskId: { type: 'string', required: true }, attempt: { type: 'number', required: true },
                                findingId: { type: 'string', required: true }, revision: { type: 'string', required: true },
                            } },
                        withdraws: { type: 'object', additionalProperties: false, properties: {
                                taskId: { type: 'string', required: true }, attempt: { type: 'number', required: true },
                                findingId: { type: 'string', required: true }, revision: { type: 'string', required: true },
                            } },
                        supersedes: { type: 'object', additionalProperties: false, properties: {
                                taskId: { type: 'string', required: true }, attempt: { type: 'number', required: true },
                                findingId: { type: 'string', required: true }, revision: { type: 'string', required: true },
                            } },
                    },
                },
                description: 'Structured review findings. Required when verdict is needs_revision or reject; each item needs id, severity, problem, and requiredFix.',
            },
            changedPaths: {
                type: 'array',
                items: { type: 'string' },
                description: 'Workspace-relative POSIX paths changed by this implementation/repair.',
            },
            acceptanceResults: {
                type: 'array',
                items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                        criterion: { type: 'string', required: true },
                        status: { type: 'string', enum: ['passed', 'failed'], required: true },
                        evidence: { type: 'string' },
                    },
                },
                description: 'Acceptance evidence in contract order: {criterion, status:"passed"|"failed", evidence?}. Supply one item per acceptance criterion.',
            },
            commandsRun: {
                type: 'array',
                items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                        command: { type: 'string', required: true },
                        status: { type: 'string', enum: ['passed', 'failed', 'not_run', 'blocked'], required: true },
                        exitCode: { type: 'number' },
                        evidence: { type: 'string' },
                    },
                },
                description: 'Verification evidence in contract order: {command, status:"passed"|"failed"|"not_run"|"blocked", exitCode?, evidence?}. Supply one item per verify command.',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    task_id: { type: 'string', required: true },
                    status: { type: 'string', required: true },
                    output: { type: 'string' },
                    attempt: { type: 'number', required: true },
                    attempt_id: { type: 'string' },
                    evidence_count: { type: 'number' },
                    progress_note_count: { type: 'number' },
                    follow_up: { type: 'string' },
                    auto_cancelled: { type: 'array', items: { type: 'string' } },
                    interrupt_warning: { type: 'string' },
                },
            },
            render: (args, value) => [{
                    type: 'text',
                    text: `Task ${value.task_id} attempt ${value.attempt} →${value.status}${value.output !== undefined ? `\nOutput: ${value.output}` : ''}${value.evidence_count === undefined ? '' : `\nSupplemental evidence records: ${value.evidence_count}. Original result unchanged.`}${value.progress_note_count === undefined ? '' : `\nProgress notes on record: ${value.progress_note_count}.`}${value.auto_cancelled?.length ? `\nAuto-cancelled never-started verdict tasks: ${value.auto_cancelled.join('; ')}` : ''}${value.interrupt_warning === undefined ? '' : `\n⚠ ${value.interrupt_warning}`}${value.follow_up ? `\n${value.follow_up}` : ''}`,
                }],
        },
        async execute(args, exec) {
            const caller = requireCaptain(exec);
            const workspace = workspaceOf(caller);
            const stateRoot = stateRootOf(workspace, config);
            const team = await requireParticipantTeam(ctx, workspace, config, caller);
            // Parsed before any state changes, so a blank or over-long note cannot
            // reach the record: the caller either sends a real note or omits the field.
            const progressNote = parseProgressNote(args.progress_note);
            let followUpMessage;
            let autoCancelMessage;
            // The member whose live turn must be interrupted when this update cancels
            // an active write. Captured inside the lock, fired after it is released:
            // state is durable first, and a member is never drained while the team
            // lock is held.
            let cancelledMemberId;
            let cancelledMemberName;
            const updated = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                const { team: fresh, identity } = await requireFreshParticipant(ctx, stateRoot, team.id, caller.id);
                const task = requireTask(fresh, args.task_id);
                if (identity.kind === 'captain'
                    && task.assignee !== undefined
                    && task.assignee !== CAPTAIN_KEY
                    && !TERMINAL_TASK_STATUSES.includes(task.status)
                    && !(args.status === 'cancelled' && canCaptainAbandon(fresh, task, (task.attempt ?? 0) === 0))) {
                    throw new Error(`task ${task.id} is owned by member "${task.assignee}"; call agent_teams_reassign_task with assignee="captain" before takeover`);
                }
                const controlled = fresh.controlledRun;
                if (identity.kind === 'captain' && controlled?.armed && controlled.authorization.executorTarget === 'current_session' && controlled.checkpoint.taskId === task.id && (controlled.checkpoint.attemptId !== task.attemptId || args.attempt_id !== task.attemptId)) {
                    throw new Error('stale controller attempt: the active lease requires the exact attempt_id');
                }
                if (identity.kind === 'member') {
                    if (task.assignee !== identity.name) {
                        throw new Error(`task ${task.id} is assigned to "${task.assignee ?? 'nobody'}", not you`);
                    }
                    if (task.attemptId !== undefined && (args.attempt_id === undefined || args.attempt_id.trim() === '')) {
                        throw new Error(`missing attempt_id for task ${task.id}. Retry this update with attempt_id="${task.attemptId}" from your current assignment. This is a missing parameter, not a revoked attempt; do not restart the work or request reassignment.`);
                    }
                    if (task.attemptId !== undefined && args.attempt_id !== task.attemptId) {
                        throw new Error(`stale attempt for task ${task.id}: expected the current attempt_id; stop work and request fresh assignment`);
                    }
                    if (task.status === 'cancelled' && task.attemptId === undefined && args.attempt_id !== undefined) {
                        throw new Error(`stale attempt for task ${task.id}: the attempt was revoked when the task was cancelled; the old report cannot land. Request a fresh assignment if the work must continue`);
                    }
                }
                if (TERMINAL_TASK_STATUSES.includes(task.status)) {
                    const appended = appendTaskEvidence(task, {
                        ...args, findings: parseFindings(args.findings), changedPaths: normalizeBlankOptionalTaskFields(args).changedPaths,
                        acceptanceResults: parseAcceptanceResults(args.acceptanceResults), commandsRun: parseCommandResults(args.commandsRun),
                    }, identity.name);
                    // A late note is still a durable record of where the work stood; it
                    // never reopens the verdict, exactly like supplemental evidence.
                    if (progressNote !== undefined)
                        appendTaskProgressNote(task, progressNote, identity.name);
                    if (appended || progressNote !== undefined) {
                        assertWritableTeam(fresh);
                        await writeTeam(stateRoot, fresh);
                    }
                    return {
                        evidence_count: task.supplementalEvidence?.length ?? 0,
                        ...task.progressNotes === undefined ? {} : { progress_note_count: task.progressNotes.length },
                        task_id: task.id,
                        status: task.status,
                        attempt: task.attempt ?? 0,
                        ...task.attemptId === undefined ? {} : { attempt_id: task.attemptId },
                        ...task.output !== undefined ? { output: task.output } : {},
                    };
                }
                if (args.evidence_note?.trim())
                    throw new Error('evidence_note is for terminal tasks; record active work with output and structured evidence');
                // Blank optional list entries (e.g. changedPaths:[""]) must not be
                // persisted: hasValidQualityTaskFields rejects them on reload and
                // would brick the whole team state (issue #105 class).
                const input = normalizeBlankOptionalTaskFields(args);
                const findings = parseFindings(args.findings);
                const acceptanceResults = parseAcceptanceResults(args.acceptanceResults);
                const commandsRun = parseCommandResults(args.commandsRun);
                const gate = evaluateQualityCompletion(task, {
                    status: args.status,
                    output: args.output,
                    verdict: args.verdict,
                    findings,
                    changedPaths: input.changedPaths,
                    acceptanceResults,
                    commandsRun,
                }, fresh);
                if (!gate.ok)
                    throw new Error(gate.error ?? 'update_task rejected by quality gates');
                // Zero-trust verification (opt-in per team): the plugin re-runs the
                // claimed commands itself; a self-reported exit code is not evidence.
                if (args.status === 'completed' && fresh.rerunChecks === true && taskKindOf(task) === 'verification' && (task.verify ?? []).some(item => item.trim() !== '')) {
                    const claims = commandsRun ?? task.commandsRun;
                    if (claims === undefined || claims.length === 0) {
                        throw new Error(`rerun_checks is enabled: verification task ${task.id} must report commandsRun before it can complete`);
                    }
                    // Rerun cwd (fix 1): the plugin no longer assumes the team workspace
                    // root. Task-level `rerunCwd` wins over the team-level default, and
                    // a worktree member is resolved under their own branch copy, which is
                    // where the commands actually run before `land`.
                    const ownerName = task.assignee ?? identity.name;
                    const owner = fresh.members.find((item) => item.name === ownerName);
                    const base = owner !== undefined && memberUsesWorktree(fresh, owner) ? 'worktree' : 'workspace';
                    const baseDir = base === 'worktree' ? worktreePath(stateRoot, fresh.id, ownerName) : workspace;
                    const resolvedCwd = resolveRerunCwd(baseDir, base, task.rerunCwd ?? fresh.rerunCwd);
                    if (!resolvedCwd.ok) {
                        throw new Error(`rerun cwd rejected for task ${task.id}: ${resolvedCwd.reason}`);
                    }
                    const rerunDir = resolvedCwd.value;
                    const outcomes = await rerunCommands(rerunDir.dir, claims, fresh.rerunTimeoutMs);
                    const mismatched = outcomes.filter(item => !item.ok);
                    if (mismatched.length > 0) {
                        throw new Error(`verification rerun rejected task ${task.id}: the plugin re-ran the commands${rerunDir.relative === '' ? '' : ` in ${rerunDir.relative} (${rerunDir.base})`} and the actual results do not match the claim (${mismatched.map(item => `"${item.command}" exit=${item.exitCode ?? 'timeout/spawn-failure'}`).join('; ')}). Fix the work or the evidence, then update again; self-reported results are not trusted on this team.`);
                    }
                    task.rerun = { at: Date.now(), results: outcomes, cwd: rerunDir.relative, base: rerunDir.base };
                }
                // A cancellation of an active implementation/repair task must go through
                // the same path as the halt: revoke the attempt capability, write the
                // lifecycle audit, and record the classification. A bare
                // `status = 'cancelled'` would leave an accepted attempt id behind and
                // produce a phantom "cancelled write audit is missing" gap.
                const cancellingActiveWrite = args.status === 'cancelled'
                    && (taskKindOf(task) === 'implementation' || taskKindOf(task) === 'repair')
                    && !TERMINAL_TASK_STATUSES.includes(task.status);
                if (cancellingActiveWrite) {
                    const member = fresh.members.find((item) => item.name === task.assignee && item.id !== '');
                    cancelledMemberId = member?.id;
                    cancelledMemberName = task.assignee;
                    cancelUnfinishedTask(task, args.output);
                }
                else if (args.status !== undefined) {
                    const transition = transitionError(task.status, args.status);
                    if (transition !== undefined)
                        throw new Error(transition);
                    task.status = args.status;
                }
                if (args.output !== undefined)
                    task.output = args.output;
                if (args.verdict !== undefined)
                    task.verdict = args.verdict;
                if (findings !== undefined) {
                    recordFindingHistory(task, findings, identity.name);
                    task.findings = findings;
                }
                if (input.changedPaths !== undefined)
                    task.changedPaths = input.changedPaths;
                if (acceptanceResults !== undefined)
                    task.acceptanceResults = acceptanceResults;
                if (commandsRun !== undefined)
                    task.commandsRun = commandsRun;
                // Recorded after the gate accepted the transition, so a rejected update
                // never leaves a note claiming progress that was refused.
                if (progressNote !== undefined)
                    appendTaskProgressNote(task, progressNote, identity.name);
                // A passing gate is evidence about a revision: record which one, so a
                // later edit cannot leave the team advertising an unreviewed revision.
                bindClosingVerdict(workspace, fresh, task);
                task.updatedAt = Date.now();
                const priorDependencies = new Map(fresh.tasks.map(item => [item.id, [...item.dependencies]]));
                const followUp = (task.status === 'failed' && isQualityKind(taskKindOf(task)))
                    ? applyQualityFollowUp(fresh, task, (paths) => snapshotWorkspacePaths(workspace, paths), (path) => workspacePathExists(workspace, path))
                    : undefined;
                let followUpSummary;
                if ((followUp?.created.length ?? 0) > 0) {
                    const rewired = fresh.tasks.filter(item => priorDependencies.has(item.id) && JSON.stringify(priorDependencies.get(item.id)) !== JSON.stringify(item.dependencies));
                    followUpSummary = `Automatic quality follow-up for ${task.id}: ${followUp.created.map(item => `${item.id} (${item.kind}, owner=${item.assignee ?? 'unassigned'}, deps=${item.dependencies.join(',') || 'none'})`).join('; ')}.${rewired.length ? ` Updated dependencies: ${rewired.map(item => `${item.id} -> ${item.dependencies.join(',')}`).join('; ')}.` : ''} Use these tasks; do not create duplicate repair/review work.${followUp.excludedFindings === undefined ? '' : ` Findings on default-excluded paths were not turned into a contract and stay with the user: ${followUp.excludedFindings.join(', ')}.`}`;
                    followUpMessage = createMessage(CAPTAIN_KEY, CAPTAIN_KEY, followUpSummary);
                }
                if (followUp?.escalated === true) {
                    await appendMailbox(stateRoot, fresh.id, CAPTAIN_KEY, createMessage(CAPTAIN_KEY, CAPTAIN_KEY, `Quality-gate loop escalated after ${task.id} (${task.kind ?? 'review'} verdict=${task.verdict}). Automatic repair/review stopped.${followUp.reason === undefined ? '' : ` Reason: ${followUp.reason}.`}${followUp.excludedFindings === undefined ? '' : ` Findings left for the user (default-excluded paths, not a member's to edit): ${followUp.excludedFindings.join(', ')}.`}`));
                }
                // A terminal result can strand verdict tasks that never started: the
                // chain they were waiting on is now dead and cannot become ready again.
                // Cancel exactly those after the follow-up graph is settled and before
                // it is persisted, so the durable record, the events and the captain's
                // notice agree. Running or attempted tasks and live upstreams are left
                // untouched, and no downstream dependency is rewritten here.
                const autoCancelled = TERMINAL_TASK_STATUSES.includes(task.status)
                    ? cancelOrphanVerdictTasks(fresh)
                    : [];
                if (autoCancelled.length > 0) {
                    autoCancelMessage = createMessage(CAPTAIN_KEY, CAPTAIN_KEY, orphanVerdictSummary(task, autoCancelled));
                }
                assertWritableTeam(fresh);
                await writeTeam(stateRoot, fresh);
                if (followUpMessage !== undefined)
                    await appendMailbox(stateRoot, fresh.id, CAPTAIN_KEY, followUpMessage);
                if (autoCancelMessage !== undefined) {
                    // The team record is already committed. A mailbox backend failure is
                    // a notification failure, not a reason to report the update itself as
                    // rejected or invite a duplicate terminal submission.
                    try {
                        await appendMailbox(stateRoot, fresh.id, CAPTAIN_KEY, autoCancelMessage);
                    }
                    catch (error) {
                        ctx.logger.warn(`agent-teams: auto-cancel notice mailbox append failed for "${fresh.id}": ${String(error)}`);
                    }
                }
                appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, caller.session), 'agent-teams/task-updated', {
                    teamId: fresh.id,
                    taskId: task.id,
                    status: task.status,
                    ...task.assignee !== undefined ? { assignee: task.assignee } : {},
                    ...task.output !== undefined ? { output: task.output } : {},
                    ...task.verdict === undefined ? {} : { verdict: task.verdict },
                    ...task.round === undefined ? {} : { round: task.round },
                });
                for (const created of followUp?.created ?? []) {
                    appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, caller.session), 'agent-teams/task-created', {
                        teamId: fresh.id,
                        taskId: created.id,
                        subject: created.subject,
                        dependencies: created.dependencies,
                        ...created.assignee === undefined ? {} : { assignee: created.assignee },
                        ...created.kind === undefined ? {} : { kind: created.kind },
                        ...created.round === undefined ? {} : { round: created.round },
                    });
                }
                for (const cancelled of autoCancelled) {
                    const record = fresh.tasks.find(item => item.id === cancelled.taskId);
                    appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, caller.session), 'agent-teams/task-updated', {
                        teamId: fresh.id,
                        taskId: cancelled.taskId,
                        status: 'cancelled',
                        ...record?.assignee === undefined ? {} : { assignee: record.assignee },
                        ...record?.output === undefined ? {} : { output: record.output },
                        ...record?.autoCancelReason === undefined ? {} : { autoCancelReason: record.autoCancelReason },
                    });
                }
                return {
                    ...followUpSummary === undefined ? {} : { follow_up: followUpSummary },
                    ...autoCancelled.length === 0 ? {} : { auto_cancelled: autoCancelled.map(item => `${item.taskId} (${item.kind}): ${item.reason.reason}`) },
                    ...task.progressNotes === undefined ? {} : { progress_note_count: task.progressNotes.length },
                    task_id: task.id,
                    status: task.status,
                    attempt: task.attempt ?? 0,
                    ...task.attemptId === undefined ? {} : { attempt_id: task.attemptId },
                    ...task.output !== undefined ? { output: task.output } : {},
                };
            });
            // The cancellation is committed. Interrupt the member's live turn now so
            // "cancelled" means the work actually stopped instead of the member
            // continuing to write evidence against a revoked attempt. A refused
            // interrupt is reported in the tool result: the task is cancelled on disk
            // either way, and the captain must not read a silent success as "the
            // member stopped".
            let interruptFailure;
            if (cancelledMemberId !== undefined) {
                const parent = await liveLeadAnchorAgent(ctx, team, caller);
                const failure = interruptMember(ctx, parent ?? caller, cancelledMemberId);
                if (failure !== undefined)
                    interruptFailure = `the task is cancelled and its attempt revoked, but member "${cancelledMemberName ?? cancelledMemberId}" could not be interrupted (${failure}); its running turn may still write until it notices`;
            }
            if (interruptFailure !== undefined)
                return { ...updated, interrupt_warning: interruptFailure };
            if (followUpMessage !== undefined) {
                const captain = nearestLiveLead(ctx, team);
                if (captain !== undefined && steerCaptainReport(captain, CAPTAIN_KEY, followUpMessage.content, mailboxPrompt(team.id, CAPTAIN_KEY, [followUpMessage]))) {
                    await withTeamLock(teamLockKey(stateRoot, team.id), () => markMailboxDelivered(stateRoot, team.id, CAPTAIN_KEY, [followUpMessage.id]));
                }
            }
            if (autoCancelMessage !== undefined) {
                const captain = nearestLiveLead(ctx, team);
                try {
                    if (captain !== undefined && steerCaptainReport(captain, CAPTAIN_KEY, autoCancelMessage.content, mailboxPrompt(team.id, CAPTAIN_KEY, [autoCancelMessage]))) {
                        await withTeamLock(teamLockKey(stateRoot, team.id), () => markMailboxDelivered(stateRoot, team.id, CAPTAIN_KEY, [autoCancelMessage.id]));
                    }
                }
                catch (error) {
                    ctx.logger.warn(`agent-teams: auto-cancel notice steer failed for "${team.id}": ${String(error)}`);
                }
            }
            // The update is already committed; a wake-up failure must not turn it into a tool error.
            try {
                await scheduler.kickTeam(workspace, team.id, await liveLeadAnchorAgent(ctx, team, caller));
            }
            catch (error) {
                ctx.logger.warn(`agent-teams: post-update-task kick failed for "${team.id}": ${String(error)}`);
            }
            return updated;
        },
    }));
}
/** Captain-facing notice for verdict tasks auto-cancelled after a terminal update. */
function orphanVerdictSummary(closed, cancelled) {
    return `Auto-cancelled ${cancelled.length} never-started verdict task${cancelled.length === 1 ? '' : 's'} after ${closed.id} became ${closed.status}: ${cancelled.map(item => `${item.taskId} (${item.kind}: ${item.reason.reason}; blocked by ${item.reason.blockedBy.join(',') || 'none'})`).join('; ')}. Each cancelled task keeps its autoCancelReason and an explicit cancellation output. Dependencies were not rewritten: use edit_plan to repoint pending downstream tasks that waited on them.`;
}
