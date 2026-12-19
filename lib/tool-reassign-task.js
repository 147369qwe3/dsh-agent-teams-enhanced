/**
 * agent_teams_reassign_task 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { appendTeamEvent } from "./events.js";
import { snapshotWorkspacePaths } from "./artifacts.js";
import { WRITE_KINDS, taskKindOf } from "./qg-kinds.js";
import { pendingWriteDependencies, reviewEligibilityError } from "./quality-gates.js";
import { CAPTAIN_KEY, beginTaskAttempt, discardMailboxMessages, invalidateTaskAttempt, latestProgressNote, readTeam, readUnreadMailbox, setWriteBaseline, withTeamLock, writeTeam } from "./state.js";
import { requireCaptain, requireCaptainTeam, requireFreshCaptainTeam, requireMember, requireTask, startVerdictBinding, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { liveLeadAnchorAgent, memberOperationParent, stopTeamMemberActivations } from "./tools-lifecycle.js";
import { captainOpenTask, memberOpenTask, validateTaskToolPolicyDurably } from "./tools-plan.js";
import { TERMINAL_TASK_STATUSES } from "./types.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
/** Upper bound for the whole handoff brief, so a successor assignment stays readable. */
const HANDOFF_BRIEF_MAX_CHARS = 2048;
export function registerReassignTaskTool(env) {
    const { config, ctx, scheduler } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_reassign_task',
        description: 'Atomically retry or reassign one open (pending/claimed/in_progress) task, or let the captain take over that task. Completed, failed and cancelled records are final and cannot be reassigned: open a new repair/review round for the work instead (a never-started review/verification whose judged chain is dead is cancelled automatically on the next terminal update, and an unclaimable attempt-0 review can be cancelled directly with update_task). The old attempt is revoked before its member is interrupted, so late updates cannot overwrite the new owner. Pass a handoff brief (done/remaining/pitfalls) to tell the successor where the previous owner stopped; the newest member progress note recorded through agent_teams_update_task is carried into the successor assignment prompt automatically, while a bare reassignment clears only the handoff brief, never the notes. Use assignee="captain" only when you will finish that task in this turn; a captain can own only one unfinished takeover at a time, and an unfinished takeover returns to the member pool when the captain becomes idle.',
        parameters: {
            task_id: { type: 'string', required: true, description: 'Task to retry/reassign.' },
            assignee: { type: 'string', required: true, description: 'Active member name, or "captain" for captain takeover.' },
            reason: { type: 'string', description: 'Why the task is being retried or reassigned.' },
            handoff: {
                type: 'object',
                additionalProperties: false,
                description: 'Optional structured handoff brief for the successor: what the previous owner finished, what remains, and known pitfalls. Persisted on the task and injected into the successor\'s assignment prompt. done/remaining/pitfalls combined must stay within 2048 characters. A later reassignment without a brief clears it.',
                properties: {
                    done: { type: 'string', description: 'What the previous owner already finished.' },
                    remaining: { type: 'string', description: 'What is still left to do.' },
                    pitfalls: { type: 'string', description: 'Known pitfalls or dead ends the successor should not repeat.' },
                },
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    task_id: { type: 'string', required: true },
                    previous_assignee: { type: 'string', required: true },
                    assignee: { type: 'string', required: true },
                    status: { type: 'string', required: true },
                    attempt: { type: 'number', required: true },
                    attempt_id: { type: 'string' },
                    progress_note: {
                        type: 'object',
                        additionalProperties: false,
                        description: 'Newest member progress note on the task, with the attempt it was written under. A member successor also receives it in the assignment prompt.',
                        properties: {
                            note: { type: 'string', required: true },
                            author: { type: 'string', required: true },
                            at: { type: 'number', required: true },
                            attempt: { type: 'number', required: true },
                            attempt_id: { type: 'string' },
                        },
                    },
                },
            },
            // The note can only predate the new attempt: reassignment always opens a
            // fresh attempt, so `note.attempt` is strictly below `value.attempt`. Word
            // it that way instead of branching on an equality that cannot happen, and
            // flatten newlines so a note cannot forge extra lines in this render.
            render: (_args, value) => [{
                    type: 'text',
                    text: `Task ${value.task_id} reassigned ${value.previous_assignee || 'unassigned'} →${value.assignee} (attempt ${value.attempt}, status ${value.status}${value.attempt_id ? `, attempt_id ${value.attempt_id}` : ''}).${value.progress_note === undefined ? '' : `\nLatest progress note (attempt ${value.progress_note.attempt}, by ${value.progress_note.author}, written before this attempt): ${value.progress_note.note.replace(/\s+/gu, ' ').trim()}`}`,
                }],
        },
        async execute(args, exec) {
            return reassignTaskApplication(env, requireCaptain(exec), args, exec.signal);
        },
    }));
}
export async function reassignTaskApplication(env, captain, args, signal) {
    const { config, ctx, scheduler } = env;
    const workspace = workspaceOf(captain);
    const stateRoot = stateRootOf(workspace, config);
    const team = await requireCaptainTeam(ctx, workspace, config, captain);
    const target = args.assignee.trim();
    if (target === '')
        throw new Error('reassignment assignee must not be empty');
    // Structured handoff brief (validated before any state changes): at least
    // one non-empty field; blank strings are rejected, not silently dropped.
    let handoffBrief;
    if (args.handoff !== undefined) {
        if (typeof args.handoff !== 'object' || args.handoff === null || Array.isArray(args.handoff)) {
            throw new Error('handoff must be an object with done/remaining/pitfalls');
        }
        const raw = args.handoff;
        for (const key of ['done', 'remaining', 'pitfalls']) {
            const value = raw[key];
            if (value === undefined)
                continue;
            if (typeof value !== 'string' || value.trim() === '')
                throw new Error(`handoff.${key} must be a non-empty string when present`);
            (handoffBrief ??= {})[key] = value.trim();
        }
        if (handoffBrief === undefined)
            throw new Error('handoff brief must carry at least one of done/remaining/pitfalls');
        const briefLength = (handoffBrief.done?.length ?? 0) + (handoffBrief.remaining?.length ?? 0) + (handoffBrief.pitfalls?.length ?? 0);
        if (briefLength > HANDOFF_BRIEF_MAX_CHARS) {
            throw new Error(`handoff brief is ${briefLength} characters; keep done/remaining/pitfalls combined within ${HANDOFF_BRIEF_MAX_CHARS}`);
        }
    }
    const revoked = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
        const fresh = await requireFreshCaptainTeam(ctx, stateRoot, team.id, captain.id);
        const task = requireTask(fresh, args.task_id);
        if (TERMINAL_TASK_STATUSES.includes(task.status)) {
            throw new Error(`${task.status} task ${task.id} is already finished and its record is immutable; reassign cannot retry it. Open a new repair/review round for the work instead. A never-started review/verification whose chain this closed task ended is cancelled automatically on the next terminal update, and an unclaimable attempt-0 review can be cancelled directly with update_task.`);
        }
        const reviewError = reviewEligibilityError(fresh, task, target);
        if (reviewError !== undefined)
            throw new Error(reviewError);
        const targetMember = target === CAPTAIN_KEY ? undefined : requireMember(fresh, target);
        if (target === CAPTAIN_KEY) {
            const busy = captainOpenTask(fresh, task.id);
            if (busy !== undefined) {
                throw new Error(`captain is busy with ${busy.id}; complete or reassign it before taking over ${task.id}`);
            }
            // A failed write that a completed repair already replaced is history:
            // the causal edge moved to `sourceTaskId`, so the dependency edge can
            // never turn green on its own (F4).
            const pending = pendingWriteDependencies(fresh.tasks, task);
            if (pending.length > 0) {
                throw new Error(`task ${task.id} is blocked by unfinished dependencies: ${pending.join(', ')} —complete them before captain takeover`);
            }
        }
        else if (targetMember !== undefined) {
            const busy = memberOpenTask(fresh, targetMember.name, task.id);
            if (busy !== undefined) {
                throw new Error(`member "${targetMember.name}" is busy with ${busy.id}; finish or reassign it first`);
            }
        }
        if (task.reassigning === true) {
            const previousMember = fresh.members.find(member => member.id === task.handoffFromMemberId && member.stopping === true);
            const journal = task.handoffPreparation;
            const noOldActivation = journal?.version === 1 && journal.handoffId === task.handoffId
                && journal.assignee === target && task.status === 'pending' && task.attemptId === undefined
                && (task.attempt ?? 0) === 0 && task.handoffFromMemberId === undefined;
            if (task.assignee !== target || (previousMember === undefined && !noOldActivation)) {
                throw new Error(`task ${task.id} is already being reassigned; its original activation or preparation journal must be confirmed before retry`);
            }
            if (task.toolPolicy !== undefined)
                await validateTaskToolPolicyDurably(ctx, stateRoot, config, captain, fresh, task, 'reassign', target);
            return { previousAssignee: previousMember?.name ?? '', previousMember: previousMember === undefined ? undefined : { ...previousMember }, handoffId: task.handoffId };
        }
        const neverStarted = task.status === 'pending' && task.attemptId === undefined && (task.attempt ?? 0) === 0;
        const previousAssignee = task.assignee ?? '';
        const previousMember = (task.status !== 'claimed' && task.status !== 'in_progress')
            || task.assignee === undefined || task.assignee === CAPTAIN_KEY
            ? undefined
            : fresh.members.find(member => member.name === task.assignee && member.status !== 'removed');
        // Re-check narrowing against the new assignee before any handoff.
        if (task.toolPolicy !== undefined) {
            await validateTaskToolPolicyDurably(ctx, stateRoot, config, captain, fresh, task, 'reassign', target);
        }
        invalidateTaskAttempt(task, target, true);
        if (neverStarted && previousMember === undefined && task.handoffId !== undefined) {
            task.handoffPreparation = { version: 1, handoffId: task.handoffId, assignee: target };
        }
        if (handoffBrief === undefined)
            delete task.handoff;
        else
            task.handoff = { ...handoffBrief, ...previousAssignee === '' ? {} : { from: previousAssignee }, at: Date.now() };
        if (previousMember !== undefined) {
            previousMember.stopping = true;
            task.handoffFromMemberId = previousMember.id;
            await discardMailboxMessages(stateRoot, fresh.id, previousMember.name, (await readUnreadMailbox(stateRoot, fresh.id, previousMember.name)).map(message => message.id));
        }
        await writeTeam(stateRoot, fresh);
        return {
            previousAssignee,
            previousMember: previousMember === undefined ? undefined : { ...previousMember },
            handoffId: task.handoffId,
        };
    });
    let quiescenceError;
    if (revoked.previousMember !== undefined) {
        try {
            await stopTeamMemberActivations(ctx, await memberOperationParent(ctx, team, captain), [revoked.previousMember], signal);
        }
        catch (error) {
            quiescenceError = error;
        }
    }
    await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
        const fresh = await requireFreshCaptainTeam(ctx, stateRoot, team.id, captain.id);
        const task = requireTask(fresh, args.task_id);
        if (task.handoffId !== revoked.handoffId || task.assignee !== target || task.reassigning !== true) {
            throw new Error(`task ${task.id} changed during reassignment; refusing to overwrite the newer state`);
        }
        task.reassigning = quiescenceError !== undefined;
        if (quiescenceError === undefined) {
            const previous = fresh.members.find(member => member.id === revoked.previousMember?.id);
            if (previous !== undefined)
                delete previous.stopping;
            delete task.handoffFromMemberId;
            delete task.handoffPreparation;
        }
        if (quiescenceError === undefined && target === CAPTAIN_KEY) {
            try {
                if (WRITE_KINDS.includes(taskKindOf(task))) {
                    const scope = task.inScope ?? [];
                    if (scope.length === 0)
                        throw new Error(`task ${task.id} cannot receive a write capability without a declared scope`);
                    const snapshot = snapshotWorkspacePaths(workspace, scope, task.scopeSyntax);
                    if (snapshot.gaps?.length || snapshot.artifacts.some(item => item.unreadable || item.present && !item.sha256)) {
                        throw new Error(`task ${task.id} cannot receive a write capability because its pre-write scope is incomplete`);
                    }
                    setWriteBaseline(task, snapshot, scope, CAPTAIN_KEY, workspace);
                    await writeTeam(stateRoot, fresh);
                }
                startVerdictBinding(workspace, fresh, task);
            }
            catch (preparationError) {
                // Old capabilities are revoked and any member drain is confirmed.
                // A failed snapshot must not leave a permanent handoff lease: save
                // the pending state, without granting a new capability, then fail.
                task.output = `Captain takeover preparation failed: ${preparationError instanceof Error ? preparationError.message : String(preparationError)}`;
                await writeTeam(stateRoot, fresh);
                throw preparationError;
            }
            beginTaskAttempt(task, CAPTAIN_KEY);
            // Bind the controller lease in the same commit as the new attempt,
            // before an unrelated idle event can observe a half-created dispatch.
            const run = fresh.controlledRun;
            if (run?.armed && run.status === 'dispatching'
                && run.authorization.executorTarget === 'current_session'
                && run.checkpoint.taskId === task.id
                && run.checkpoint.operationId === `${run.runId}/${run.round}/dispatch/${task.id}`
                && run.authorization.limits.deadlineMs > Date.now()) {
                run.checkpoint.attemptId = task.attemptId;
                run.checkpoint.executorSessionId = captain.id;
            }
            // The captain is already in the turn that requested takeover; there
            // is no later member claim handshake to move claimed -> in_progress.
            task.status = 'in_progress';
            task.updatedAt = Date.now();
        }
        await writeTeam(stateRoot, fresh);
        appendTeamEvent(ctx, captain.session, 'agent-teams/task-updated', {
            teamId: fresh.id,
            taskId: task.id,
            status: task.status,
            assignee: task.assignee,
            ...args.reason === undefined ? {} : { output: `Reassigned: ${args.reason}` },
        });
    });
    if (quiescenceError !== undefined)
        throw quiescenceError;
    // Reassignment is committed; a wake-up failure must not turn it into a tool error.
    if (target !== CAPTAIN_KEY) {
        try {
            await scheduler.kickMember(workspace, team.id, target, await liveLeadAnchorAgent(ctx, team, captain));
        }
        catch (error) {
            ctx.logger.warn(`agent-teams: post-reassign kick failed for "${team.id}": ${String(error)}`);
        }
    }
    const current = await readTeam(stateRoot, team.id);
    const task = current === undefined ? undefined : requireTask(current, args.task_id);
    if (task === undefined)
        throw new Error(`team "${team.name}" ended during reassignment`);
    const progressNote = latestProgressNote(task);
    return {
        task_id: task.id,
        previous_assignee: revoked.previousAssignee,
        assignee: task.assignee ?? '',
        status: task.status,
        attempt: task.attempt ?? 0,
        ...task.attemptId === undefined ? {} : { attempt_id: task.attemptId },
        ...progressNote === undefined ? {} : { progress_note: {
                note: progressNote.note,
                author: progressNote.author,
                at: progressNote.at,
                attempt: progressNote.attempt ?? 0,
                ...progressNote.attemptId === undefined ? {} : { attempt_id: progressNote.attemptId },
            } },
    };
}
