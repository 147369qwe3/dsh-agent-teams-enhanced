/**
 * Event-driven shared task scheduler.
 *
 * Claude Code teammates keep polling the shared task list after a turn. DSH
 * continuable agents instead expose explicit idle/running edges, so this
 * scheduler closes the same loop without keeping a polling turn alive: every
 * idle edge and every task-graph mutation attempts one atomic claim and wakes
 * the selected durable member. A resident member that becomes idle while it
 * still owns an open attempt is parked: only an explicit captain reassignment
 * may rotate that capability. Automatic retry is reserved for cold recovery,
 * when this process has not observed the durable owner settle its open attempt.
 * @module dsh-agent-teams/scheduler
 */
import { join } from 'node:path';
import { deliverToMember, steerCaptainReport } from "./members.js";
import { isCurrentMail, mailboxPrompt } from "./mailbox.js";
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { nearestLiveLead } from "./lineage.js";
import { appendConsultTrace, appendMailbox, createMessage, readMailbox, markMailboxDelivered, discardMailboxMessages, beginTaskAttempt, CAPTAIN_KEY, claimMailboxDelivery, findTeamByParticipant, invalidateTaskAttempt, latestProgressNote, readTeam, readPendingMailbox, releaseMailboxDelivery, withTeamLock, writeTeam, setWriteBaseline, } from "./state.js";
import { consultAllowedTools, consultConsumptionOf, consultDispatchGate, consultEnvelopeForMember, consultPromptBlock, consultReferenceIds, filterConsultMessages } from "./consult.js";
import { clearConsultToolLimit, setConsultToolLimit, consultUsageBaseline, setConsultUsageBaseline, clearConsultUsageBaseline } from "./consult-runtime.js";
import { sumAssistantUsage, sessionOwnEvents } from "./harness-compat.js";
import { MEMBER_TOOL_NAMES } from "./tool-names.js";
import { contractStaleness, pendingWriteDependencies, reviewBlocker, taskKindOf, reviewEligibilityError } from "./quality-gates.js";
import { recordMemberDispatchFailure, startVerdictBinding } from "./tools-guards.js";
import { WRITE_KINDS } from "./qg-kinds.js";
import { digestWorkspacePaths, snapshotWorkspacePaths } from "./artifacts.js";
import { selectNextReadyTask, selectOwnedOpenTask } from "./scheduler-selection.js";
/** Per-dependency output cap in the assignment prompt. */
export const DEPENDENCY_OUTPUT_MAX_CHARS = 2_000;
/** Combined dependency-output budget in the assignment prompt. */
export const DEPENDENCY_OUTPUTS_TOTAL_MAX_CHARS = 12_000;
function taskProfileSeedId(task) {
    const seed = task.profileSeedId?.trim();
    return seed === undefined || seed === '' ? undefined : seed;
}
function teamProfileProtocol(team) {
    return team.profile?.protocol;
}
/**
 * Recursively collect `status=completed` ancestors of `taskId` in topological
 * order (dependencies before dependents). Cycles stop that branch only.
 */
export function collectCompletedDependencyOutputs(tasks, taskId, warn) {
    const byId = new Map(tasks.map(task => [task.id, task]));
    const visiting = new Set();
    const visited = new Set();
    const ordered = [];
    const walk = (id) => {
        if (visiting.has(id)) {
            warn?.(`agent-teams: dependency cycle involving "${id}" while collecting outputs; stopping this branch`);
            return;
        }
        if (visited.has(id))
            return;
        visiting.add(id);
        const task = byId.get(id);
        if (task !== undefined) {
            for (const dependency of task.dependencies)
                walk(dependency);
            if (id !== taskId)
                ordered.push(task);
        }
        visiting.delete(id);
        visited.add(id);
    };
    walk(taskId);
    return ordered
        .filter(task => task.status === 'completed')
        .map((task) => {
        const profileSeedId = taskProfileSeedId(task);
        return {
            id: task.id,
            subject: task.subject,
            ...profileSeedId === undefined ? {} : { profileSeedId },
            ...task.output === undefined ? {} : { output: task.output },
        };
    });
}
/** Format completed-dependency outputs with per-item and total truncation. */
export function formatDependencyOutputs(items) {
    if (items.length === 0)
        return '(none)';
    const formatted = items.map((item) => {
        const seed = item.profileSeedId === undefined ? '' : ` [${item.profileSeedId}]`;
        const raw = item.output === undefined || item.output === ''
            ? '(no output recorded)'
            : item.output;
        const truncated = raw.length > DEPENDENCY_OUTPUT_MAX_CHARS;
        const body = truncated ? `${raw.slice(0, DEPENDENCY_OUTPUT_MAX_CHARS)} [truncated; full output: team task ${item.id}]` : raw;
        return `- ${item.id}${seed} ${item.subject}:\n  ${body}`;
    });
    let selected = formatted;
    const notice = (count) => count === 0 ? '' : `[${count} older dependency output(s) omitted; full records remain on their team tasks. Do not infer missing constraints.]\n`;
    while (selected.length > 1 && notice(formatted.length - selected.length).length + selected.join('\n').length > DEPENDENCY_OUTPUTS_TOTAL_MAX_CHARS) {
        selected = selected.slice(1);
    }
    const omitted = formatted.length - selected.length;
    const last = selected[0];
    if (selected.length === 1 && last !== undefined && notice(omitted).length + last.length > DEPENDENCY_OUTPUTS_TOTAL_MAX_CHARS) {
        const suffix = ` [truncated; full output: team task ${items.at(-1)?.id}]`;
        selected = [`${last.slice(0, DEPENDENCY_OUTPUTS_TOTAL_MAX_CHARS - notice(omitted).length - suffix.length)}${suffix}`];
    }
    return `${notice(omitted)}${selected.join('\n')}`;
}
function stateRootOf(workspace, config) {
    return join(workspace, config.stateDir);
}
function teamLockKey(stateRoot, teamId) {
    return `team:${stateRoot}:${teamId}`;
}
function liveCaptain(ctx, captainSessionId, supplied) {
    if (supplied !== undefined && supplied.id === captainSessionId)
        return supplied;
    return ctx.agents.get(captainSessionId);
}
function liveMember(ctx, member) {
    return ctx.agents.get(member.id);
}
function isMemberAvailable(ctx, member) {
    if (member.stopping === true)
        return false;
    const live = liveMember(ctx, member);
    return live === undefined || live.status === 'idle';
}
/**
 * Why this member has nothing to run, naming the task that is stuck.
 *
 * Returning silently left a running team with no exit and no explanation: a
 * review whose ancestor failed is unclaimable, `edit_plan` refuses once the team
 * runs, `remove_task` is staged only and `reassign_task` hits the same
 * dependency, while `agent_teams_status` showed only "A is not completed". The
 * caller logs this line so the operator learns which task to fix and how (F2).
 */
function blockedReason(team, memberName) {
    for (const task of team.tasks) {
        if (task.status !== 'pending' || task.reassigning === true)
            continue;
        if (task.assignee !== undefined && task.assignee !== memberName)
            continue;
        const pending = pendingWriteDependencies(team.tasks, task);
        if (pending.length > 0) {
            return `task ${task.id} is waiting for ${pending.join(', ')}`;
        }
        const blocker = reviewBlocker(team, task);
        if (blocker !== undefined)
            return blocker;
        const eligibility = reviewEligibilityError(team, task, memberName, true);
        if (eligibility !== undefined)
            return `${task.id}: ${eligibility}`;
    }
    return undefined;
}
/**
 * Render an inherited progress note as one contract line.
 *
 * Dispatch always carries a note recorded under an *earlier* attempt: the
 * ready-task path opens the new attempt (`beginTaskAttempt`, which increments
 * `task.attempt`) before it reads the trail, so the note it hands over is by
 * construction older than the assignment. The line therefore says so
 * unconditionally; there is no reachable case where a dispatched note was
 * written under the attempt being started, so no such wording exists. If a
 * future path ever reads the trail before opening the attempt, this line and
 * {@link absentProgressNoteLine} must change together.
 * @param note - the note being carried.
 * @param currentAttempt - attempt the assignment is starting.
 * @returns the contract line.
 */
function progressNoteLine(note, currentAttempt) {
    const writtenUnder = note.attempt ?? 0;
    // The contract block is line-structured: a note that carries newlines could
    // fake extra contract lines for the successor, so flatten it to one line.
    const body = note.note.replace(/\s+/gu, ' ').trim();
    return `Latest progress note from ${note.author} (attempt ${writtenUnder}, written under an earlier attempt; no note exists for attempt ${currentAttempt} yet, so verify the state before relying on it): ${body}`;
}
/**
 * State the absence of an inherited note instead of leaving the successor to
 * guess whether dispatch simply omitted the line.
 * @param currentAttempt - attempt the assignment is starting.
 * @returns the contract line.
 */
function absentProgressNoteLine(currentAttempt) {
    return `No progress note exists for attempt ${currentAttempt} yet: nothing was carried over from an earlier attempt, so verify the state before relying on it.`;
}
export function assignmentPrompt(ticket, stateDir, teamId, workOrderWarnings = []) {
    const description = ticket.description === undefined ? '' : `\n\n${ticket.description}`;
    const seed = ticket.profileSeedId === undefined ? '' : ` [${ticket.profileSeedId}]`;
    const goal = ticket.teamDescription?.trim() || '(not provided)';
    const protocol = ticket.profileProtocol?.trim() || '(none)';
    const executionPrompt = ticket.executionPrompt?.trim();
    const kind = ticket.kind?.trim() || 'work';
    const checklist = kind === 'review'
        ? 'Review checklist: inspect correctness, readability, architecture, security, and performance; cite concrete paths/lines, observable consequences, and required fixes; remain read-only.'
        : kind === 'verification'
            ? 'Verification checklist: run each declared check; record exact command, exit code, observed result, coverage, and limits; distinguish passed, failed, and skipped; do not claim skipped checks passed.'
            : kind === 'integration'
                ? 'Integration checklist: synthesize dependency, verification, and review evidence; report branch, changes, commands, and unresolved limits; distinguish static paths from bytes loaded by a running process; list actions not performed.'
                : '';
    const checklistSection = checklist === '' ? '' : `\nChecklist for ${kind}: ${checklist}\n`;
    const staleWorkOrder = workOrderWarnings.length === 0
        ? ''
        : `\nBefore you edit anything: this auto-generated work order was derived from a workspace that has since changed.\n${workOrderWarnings.map((warning) => `- ${warning}`).join('\n')}\nRe-read the cited files first, locate the code by content anchor rather than by any position, and report a blocker instead of editing a target that no longer exists.\n`;
    const contract = [
        `Kind: ${kind}${ticket.round === undefined ? '' : ` (round ${ticket.round})`}`,
        ticket.objective === undefined || ticket.objective === '' ? '' : `Objective: ${ticket.objective}`,
        ticket.inScope === undefined || ticket.inScope.length === 0 ? '' : `In scope: ${ticket.inScope.join(', ')}`,
        ticket.outOfScope === undefined || ticket.outOfScope.length === 0 ? '' : `Out of scope: ${ticket.outOfScope.join(', ')}`,
        ticket.acceptance === undefined || ticket.acceptance.length === 0 ? '' : `Acceptance: ${ticket.acceptance.join('; ')}`,
        ticket.verify === undefined || ticket.verify.length === 0 ? '' : `Verify: ${ticket.verify.join('; ')}`,
        ticket.reviewedTaskId === undefined ? '' : `Reviewed task: ${ticket.reviewedTaskId}`,
        ticket.findingSourceTaskIds === undefined || ticket.findingSourceTaskIds.length === 0 ? '' : `Fixes findings of: ${ticket.findingSourceTaskIds.join(', ')}`,
        ticket.handoff === undefined ? '' : `Handoff brief${ticket.handoff.from === undefined ? '' : ` from ${ticket.handoff.from}`}: ${[
            ticket.handoff.done === undefined ? '' : `Done: ${ticket.handoff.done}`,
            ticket.handoff.remaining === undefined ? '' : `Remaining: ${ticket.handoff.remaining}`,
            ticket.handoff.pitfalls === undefined ? '' : `Pitfalls: ${ticket.handoff.pitfalls}`,
        ].filter((line) => line !== '').join(' | ')}`,
        ticket.progressNote === undefined
            ? absentProgressNoteLine(ticket.attempt)
            : progressNoteLine(ticket.progressNote, ticket.attempt),
    ].filter((line) => line !== '').join('\n');
    const structuredCompletion = ['implementation', 'repair', 'verification', 'integration'].includes(kind)
        ? `
Structured completion payload (keep these arrays in contract order):
acceptanceResults: ${JSON.stringify((ticket.acceptance ?? []).map((criterion) => ({ criterion, status: 'passed', evidence: '<what proved it>' })))}
commandsRun: ${JSON.stringify((ticket.verify ?? []).map((command) => ({ command, status: 'passed', exitCode: 0, evidence: '<observed result>' })))}
${kind === 'implementation' || kind === 'repair' ? 'changedPaths: list the actual workspace-relative POSIX paths you changed.\n' : ''}`
        : '';
    // The envelope must be stated before the evidence it scopes: a member told
    // "references are your only evidence" after the fact has already read the rest.
    const envelope = ticket.consultEnvelope;
    const consult = envelope === undefined
        ? ''
        : `\nConsult envelope — this task is bounded; obey it:\n${consultPromptBlock(envelope, consultReferenceIds(envelope).filter((id) => !ticket.dependencyOutputs.some((output) => output.id === id)))}\n`;
    return `AgentTeams automatic task assignment from the shared task list.

You are executing as configured member "${ticket.memberName}".
Do not start a teammate's assigned task.

Team goal:
${goal}

Profile protocol:
${protocol}
${executionPrompt === undefined || executionPrompt === '' ? '' : `
Execution guidance:
${executionPrompt}
`}${consult}
Completed dependency results:
${formatDependencyOutputs(ticket.dependencyOutputs)}

Task: ${ticket.taskId}${seed} — ${ticket.subject}${description}
${checklistSection}${staleWorkOrder}${contract === '' ? '' : `\nContract:\n${contract}\n`}
${structuredCompletion}
Attempt: ${ticket.attempt}
Attempt id: ${ticket.attemptId}

Call agent_teams_claim_task for ${ticket.taskId}; it will return this same attempt_id. Include attempt_id=${ticket.attemptId} in every agent_teams_update_task call. If it is rejected as stale, stop work because the task was reassigned. claimed cannot jump to completed. Mark in_progress first, then completed or failed. Include attempt_id on every update. Then send_message to captain with source_task_id and source_attempt_id and become idle.
When finishing: use status=completed only when the task's success criteria are satisfied; use status=failed when blocking findings or validation failures mean downstream work must not proceed; include a concise output in either case. Quality kinds must submit structured fields: review/requirements need verdict=pass to complete (needs_revision/reject must fail with findings); implementation/repair/verification/integration need acceptanceResults and commandsRun, while implementation/repair also need in-scope changedPaths. Use status values "passed" or "failed" inside those arrays. After the work and verification finish, call agent_teams_update_task immediately; do not wait for captain confirmation and do not continue exploring. Do not approve your own implementation. Mail is not a formal next review. Completed work must not be repeated to attach late evidence: call update_task on the original task with its attempt_id and acceptanceResults/commandsRun/evidence_note; supplements are append-only and cannot change its verdict. Treat the dependency results above as source material. Do not ignore them. Work only this task and only its in-scope paths in this turn.

State policy: ${stateDir}/${teamId}/ is read-only diagnostics; mutate team state only through agent_teams_* tools.`;
}
/** Install one scheduler and its member activity observer. */
export function installTeamScheduler(ctx, config) {
    const memberQueues = new Map();
    // An idle edge in this process proves that the resident member ended its
    // turn while the current attempt was still open. Remember that capability
    // even after Harness disposes the continuable AgentHandle: later status or
    // graph kicks must keep it parked. A cold process starts with an empty map,
    // so durable open attempts are still recovered after restart.
    const parkedAttempts = new Map();
    const memberQueueKey = (stateRoot, teamId, memberName) => (`${stateRoot}\u0000${teamId}\u0000${memberName}`);
    const serializeMember = async (key, operation) => {
        const previous = memberQueues.get(key) ?? Promise.resolve();
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const tail = previous.then(() => gate);
        memberQueues.set(key, tail);
        await previous;
        try {
            return await operation();
        }
        finally {
            release();
            if (memberQueues.get(key) === tail)
                memberQueues.delete(key);
        }
    };
    const runtime = {
        async kickTeam(workspace, teamId, suppliedCaptain) {
            const stateRoot = stateRootOf(workspace, config);
            const team = await readTeam(stateRoot, teamId);
            if (team === undefined || team.halted === true || team.phase === 'staged')
                return;
            const captain = liveCaptain(ctx, team.captainSessionId, suppliedCaptain);
            if (captain === undefined)
                return;
            for (const member of team.members) {
                if (member.status === 'removed')
                    continue;
                await runtime.kickMember(workspace, teamId, member.name, captain);
            }
        },
        /**
         * Keep a failed dispatch in the durable record.
         *
         * The ticket builder can legitimately refuse a capability — most often
         * because a write task's inScope cannot be snapshot — but a throw there used
         * to escape into whatever called the kick (approve, status, a task update),
         * each of which logs one warning and drops it. The team then looked idle
         * forever with no reason recorded anywhere. The member row now carries the
         * reason and its timestamp, so status can report why nothing moved.
         */
        async recordDispatchFailure(stateRoot, teamId, memberName, error) {
            const reason = error instanceof Error ? error.message : String(error);
            const truncated = reason.length > 600 ? `${reason.slice(0, 600)}…` : reason;
            ctx.logger.warn(`agent-teams: dispatch to member "${memberName}" in team "${teamId}" failed: ${truncated}`);
            await withTeamLock(teamLockKey(stateRoot, teamId), async () => {
                const fresh = await readTeam(stateRoot, teamId);
                if (fresh === undefined)
                    return;
                // The same recorder a member's own refused claim uses, so the two paths
                // cannot drift in shape, truncation or wording.
                if (recordMemberDispatchFailure(fresh, memberName, error) === undefined)
                    return;
                await writeTeam(stateRoot, fresh);
            });
        },
        async kickMember(workspace, teamId, memberName, suppliedCaptain) {
            const stateRoot = stateRootOf(workspace, config);
            const queueKey = memberQueueKey(stateRoot, teamId, memberName);
            await serializeMember(queueKey, async () => {
                let team = await readTeam(stateRoot, teamId);
                if (team === undefined || team.halted === true || team.phase === 'staged')
                    return;
                const captain = liveCaptain(ctx, team.captainSessionId, suppliedCaptain);
                if (captain === undefined)
                    return;
                let member = team.members.find(candidate => candidate.name === memberName && candidate.status !== 'removed');
                if (member === undefined || !isMemberAvailable(ctx, member))
                    return;
                // A mailbox-only fallback is real pending work. Deliver it before a
                // fresh task and acknowledge only after Harness accepts the follow-up.
                const unread = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                    const fresh = await readTeam(stateRoot, team.id);
                    if (fresh === undefined)
                        return [];
                    const pending = await readPendingMailbox(stateRoot, fresh.id, member.name);
                    await discardMailboxMessages(stateRoot, fresh.id, member.name, pending.filter(message => !isCurrentMail(fresh, message)).map(message => message.id));
                    const current = pending.filter(message => isCurrentMail(fresh, message));
                    // The receipt-less fallback path must honour the same envelope
                    // boundary, otherwise a member could read all its mail here while
                    // the admission path holds it back. Filtered mail is left unread.
                    const consult = consultEnvelopeForMember(fresh, member.name);
                    const admitted = consult === undefined ? current : filterConsultMessages(fresh, consult.envelope, member.name, current);
                    await claimMailboxDelivery(stateRoot, fresh.id, member.name, admitted.map(message => message.id));
                    return admitted;
                });
                if (unread.length > 0) {
                    const prompt = mailboxPrompt(team.id, member.name, unread);
                    const signal = new AbortController().signal;
                    const accepted = config.dispatch === undefined
                        ? await deliverToMember(ctx, captain, member.id, prompt, signal, 'steer')
                        : await config.dispatch(captain, team.id, member.name, prompt, signal, 'steer');
                    if (accepted) {
                        await withTeamLock(teamLockKey(stateRoot, team.id), () => (markMailboxDelivered(stateRoot, team.id, member.name, unread.map(message => message.id))));
                    }
                    else {
                        await withTeamLock(teamLockKey(stateRoot, team.id), () => (releaseMailboxDelivery(stateRoot, team.id, member.name, unread.map(message => message.id))));
                    }
                    return;
                }
                try {
                    const ticket = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                        const fresh = await readTeam(stateRoot, team.id);
                        if (fresh === undefined || fresh.halted === true || fresh.phase === 'staged')
                            return undefined;
                        const currentMember = fresh.members.find(candidate => candidate.name === memberName && candidate.status !== 'removed');
                        if (currentMember === undefined || !isMemberAvailable(ctx, currentMember))
                            return undefined;
                        const owned = selectOwnedOpenTask(fresh.tasks, currentMember.name);
                        // An idle edge observed by this scheduler parks the exact open
                        // capability. Harness may dispose its AgentHandle after settlement,
                        // so registry absence is not evidence that the owner was lost. Keep
                        // the marker sticky across later kicks; only a durable attempt that
                        // this process has not observed is eligible for one cold recovery.
                        const parkedAttemptId = parkedAttempts.get(currentMember.id);
                        const recoverOwned = owned !== undefined
                            && (owned.attemptId === undefined || owned.attemptId !== parkedAttemptId);
                        const task = recoverOwned ? owned : owned === undefined
                            ? selectNextReadyTask(fresh, currentMember.name)
                            : undefined;
                        if (task === undefined) {
                            if (currentMember.status !== 'idle') {
                                currentMember.status = 'idle';
                                await writeTeam(stateRoot, fresh);
                            }
                            const reason = blockedReason(fresh, currentMember.name);
                            if (reason !== undefined)
                                ctx.logger.warn(`agent-teams: ${currentMember.name} has no runnable task — ${reason}`);
                            return undefined;
                        }
                        if (reviewEligibilityError(fresh, task, currentMember.name, true) !== undefined)
                            return undefined;
                        // A bounded consult may not start another turn, and a refusal must be a
                        // terminal state with a trace: skipping silently leaves the task pending
                        // forever and the operator with no reason (contract §4 exit conditions).
                        const envelope = task.consultEnvelope;
                        if (envelope !== undefined) {
                            const gate = consultDispatchGate(envelope, consultConsumptionOf(task));
                            if (!gate.ok) {
                                task.status = 'failed';
                                task.output = `consult envelope refused (${gate.reasonCode})${gate.detail === undefined ? '' : `: ${gate.detail}`}`;
                                task.attemptId = undefined;
                                task.updatedAt = Date.now();
                                currentMember.status = 'idle';
                                await writeTeam(stateRoot, fresh);
                                await appendConsultTrace(stateRoot, fresh.id, [{
                                        taskId: task.id,
                                        attempt: task.attempt ?? 0,
                                        reasonCode: gate.reasonCode,
                                        at: Date.now(),
                                    }]);
                                ctx.logger.warn(`agent-teams: consult envelope refused ${task.id} — ${gate.reasonCode}`);
                                return undefined;
                            }
                        }
                        const previousAssignee = task.assignee;
                        const previousStatus = recoverOwned ? task.status : undefined;
                        const previousAttempt = recoverOwned ? task.attempt : undefined;
                        const previousAttemptId = recoverOwned ? task.attemptId : undefined;
                        const previousResult = recoverOwned ? {
                            output: task.output, verdict: task.verdict, findings: task.findings,
                            changedPaths: task.changedPaths, acceptanceResults: task.acceptanceResults, commandsRun: task.commandsRun,
                        } : undefined;
                        if (WRITE_KINDS.includes(taskKindOf(task))) {
                            const scope = task.inScope ?? [];
                            if (scope.length === 0)
                                throw new Error(`task ${task.id} cannot receive a write capability without a declared scope`);
                            const snapshot = snapshotWorkspacePaths(workspace, scope, task.scopeSyntax);
                            if (snapshot.gaps?.length || snapshot.artifacts.some(item => item.unreadable || item.present && !item.sha256)) {
                                throw new Error(`task ${task.id} cannot receive a write capability because its pre-write scope is incomplete`);
                            }
                            setWriteBaseline(task, snapshot, scope, currentMember.name, workspace);
                            await writeTeam(stateRoot, fresh);
                        }
                        startVerdictBinding(workspace, fresh, task);
                        const attemptId = beginTaskAttempt(task, currentMember.name);
                        const run = fresh.controlledRun;
                        if (run?.armed && run.status === 'dispatching' && run.authorization.executorTarget === currentMember.name && run.checkpoint.taskId === task.id && run.checkpoint.operationId === `${run.runId}/${run.round}/dispatch/${task.id}`) {
                            run.checkpoint.attemptId = attemptId;
                            run.checkpoint.executorSessionId = currentMember.id;
                        }
                        // A recovered generation is parked before delivery. This makes each
                        // (member, attempt) recovery idempotent even if every status poll
                        // sees a disposed handle. Fresh pending work remains unparked so a
                        // genuinely lost first delivery can be recovered once.
                        if (recoverOwned)
                            parkedAttempts.set(currentMember.id, attemptId);
                        else
                            parkedAttempts.delete(currentMember.id);
                        currentMember.status = 'working';
                        await writeTeam(stateRoot, fresh);
                        const profileSeedId = taskProfileSeedId(task);
                        const protocol = teamProfileProtocol(fresh);
                        // Invariant the prompt relies on: this attempt was already opened a
                        // few lines above (beginTaskAttempt incremented task.attempt), so the
                        // newest note can only belong to an earlier attempt. Anything that
                        // reads the trail before opening the attempt breaks that guarantee and
                        // must be updated together with progressNoteLine.
                        const progressNote = latestProgressNote(task);
                        return {
                            taskId: task.id,
                            memberName: currentMember.name,
                            memberId: currentMember.id,
                            attempt: task.attempt ?? 1,
                            attemptId,
                            previousAssignee,
                            recoveredOwned: recoverOwned,
                            ...previousResult === undefined ? {} : { previousResult },
                            ...previousStatus === undefined ? {} : { previousStatus },
                            ...previousAttempt === undefined ? {} : { previousAttempt },
                            ...previousAttemptId === undefined ? {} : { previousAttemptId },
                            subject: task.subject,
                            description: task.description,
                            teamDescription: fresh.description,
                            ...protocol === undefined ? {} : { profileProtocol: protocol },
                            ...profileSeedId === undefined ? {} : { profileSeedId },
                            ...fresh.profile?.executionPrompt === undefined && config.executionPrompt === undefined
                                ? {}
                                : { executionPrompt: fresh.profile?.executionPrompt ?? config.executionPrompt },
                            kind: task.kind ?? 'work',
                            ...task.round === undefined ? {} : { round: task.round },
                            ...task.objective === undefined ? {} : { objective: task.objective },
                            ...task.inScope === undefined ? {} : { inScope: task.inScope },
                            ...task.outOfScope === undefined ? {} : { outOfScope: task.outOfScope },
                            ...task.acceptance === undefined ? {} : { acceptance: task.acceptance },
                            ...task.verify === undefined ? {} : { verify: task.verify },
                            ...task.reviewedTaskId === undefined ? {} : { reviewedTaskId: task.reviewedTaskId },
                            ...task.findingSourceTaskIds === undefined ? {} : { findingSourceTaskIds: task.findingSourceTaskIds },
                            ...envelope === undefined ? {} : { consultEnvelope: envelope },
                            ...task.handoff === undefined ? {} : { handoff: task.handoff },
                            ...progressNote === undefined ? {} : { progressNote },
                            // An envelope narrows the evidence: referenced ancestors only, so a
                            // consult cannot quietly read work it never declared.
                            dependencyOutputs: collectCompletedDependencyOutputs(fresh.tasks, task.id, (message) => ctx.logger.warn(message)).filter((output) => envelope === undefined || consultReferenceIds(envelope).includes(output.id)),
                        };
                    });
                    if (ticket === undefined)
                        return;
                    const taskForWarning = team.tasks.find((item) => item.id === ticket.taskId);
                    const workOrderStale = taskForWarning?.contractSnapshot === undefined
                        ? []
                        : contractStaleness(taskForWarning, digestWorkspacePaths(workspace, taskForWarning.contractSnapshot.artifacts.map((artifact) => artifact.path)));
                    const prompt = assignmentPrompt(ticket, config.stateDir, team.id, workOrderStale);
                    const signal = new AbortController().signal;
                    // Publish the envelope's tool boundary for this exact attempt before the
                    // member can take a first step: the guard reads process-local state and
                    // cannot consult team.json synchronously.
                    const envelopeAllowed = ticket.consultEnvelope === undefined
                        ? undefined
                        : consultAllowedTools(ticket.consultEnvelope, MEMBER_TOOL_NAMES);
                    if (envelopeAllowed === undefined)
                        clearConsultToolLimit(ticket.memberId);
                    else
                        setConsultToolLimit(ticket.memberId, {
                            stateRoot, teamId: team.id, taskId: ticket.taskId, attempt: ticket.attempt,
                            allowed: new Set(envelopeAllowed),
                        });
                    const accepted = config.dispatch === undefined
                        ? await deliverToMember(ctx, captain, ticket.memberId, prompt, signal)
                        : await config.dispatch(captain, team.id, ticket.memberName, prompt, signal, 'queue', ticket.attemptId);
                    if (accepted) {
                        // One trace line per delivered consult turn: the parent/child pair is
                        // what a later audit needs to reconstruct a consult chain.
                        if (ticket.consultEnvelope !== undefined) {
                            await appendConsultTrace(stateRoot, team.id, [{
                                    taskId: ticket.taskId,
                                    attempt: ticket.attempt,
                                    reasonCode: 'normal',
                                    at: Date.now(),
                                    parentSession: captain.id,
                                    childAttempt: ticket.attemptId,
                                }]);
                        }
                        return;
                    }
                    // Roll back only our exact failed dispatch. A concurrent captain
                    // handoff has already changed the capability and wins.
                    clearConsultToolLimit(ticket.memberId, ticket.taskId);
                    await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                        const fresh = await readTeam(stateRoot, team.id);
                        if (fresh === undefined)
                            return;
                        const task = fresh.tasks.find(candidate => candidate.id === ticket.taskId);
                        if (task?.attemptId !== ticket.attemptId)
                            return;
                        if (ticket.recoveredOwned && ticket.previousStatus !== undefined && ticket.previousAttemptId !== undefined) {
                            // Recovery delivery failed. Restore the durable generation instead
                            // of returning it to pending, then keep it parked so later status
                            // kicks cannot spend an unbounded sequence of fresh attempts.
                            task.status = ticket.previousStatus;
                            task.assignee = ticket.previousAssignee;
                            task.attempt = ticket.previousAttempt;
                            task.attemptId = ticket.previousAttemptId;
                            Object.assign(task, ticket.previousResult);
                            parkedAttempts.set(ticket.memberId, ticket.previousAttemptId);
                        }
                        else {
                            task.status = 'pending';
                            task.assignee = ticket.previousAssignee;
                            task.attemptId = undefined;
                            parkedAttempts.delete(ticket.memberId);
                        }
                        task.handoffId = undefined;
                        task.reassigning = false;
                        task.updatedAt = Date.now();
                        const currentMember = fresh.members.find(candidate => candidate.name === ticket.memberName);
                        if (currentMember !== undefined && currentMember.status !== 'removed')
                            currentMember.status = 'idle';
                        await writeTeam(stateRoot, fresh);
                    });
                }
                catch (error) {
                    // A branch that cannot hand over a capability must not vanish into a
                    // caller's catch block: approve and status used to log one warning
                    // and drop the error, so a team could sit approved into `running`
                    // with every member idle and nothing in the record explaining why.
                    await runtime.recordDispatchFailure(stateRoot, team.id, memberName, error);
                    return;
                }
            });
        },
    };
    /**
     * Tell the captain once per parked attempt that its member went idle with
     * unfinished work (upstream 0.1.31 #301).
     *
     * The notice lives in the durable mailbox, not in a process-local set: the
     * deterministic id is derived from (member, task, attempt), so repeated idle
     * edges, repeated kicks and a restarted process all dedupe against mailbox
     * history. The captain may still miss it (offline session), in which case the
     * message stays pending for the next turn instead of being dropped.
     */
    const notifyParkedAttempt = async (stateRoot, teamId, agent) => {
        const parked = await withTeamLock(teamLockKey(stateRoot, teamId), async () => {
            const fresh = await readTeam(stateRoot, teamId);
            if (fresh === undefined || fresh.halted === true || fresh.phase === 'staged')
                return undefined;
            const current = fresh.members.find(candidate => candidate.id === agent.id && candidate.status !== 'removed');
            if (current === undefined || current.status !== 'idle' || current.stopping === true)
                return undefined;
            const owned = selectOwnedOpenTask(fresh.tasks, current.name);
            if (owned?.attemptId === undefined)
                return undefined;
            // Only the attempt this process parked is worth a notice. A member that
            // was re-dispatched or reassigned has a different capability and must not
            // receive a "still parked" reminder.
            if (owned.attemptId !== parkedAttempts.get(agent.id) || owned.reassigning === true)
                return undefined;
            const id = `parked-attempt:${JSON.stringify([current.id, owned.id, owned.attemptId])}`;
            const existing = await readMailbox(stateRoot, teamId, CAPTAIN_KEY);
            if (existing.some(message => message.id === id))
                return undefined;
            const content = `Member "${current.name}" is idle with open task ${owned.id} (attempt ${owned.attempt ?? 1}, attempt_id ${owned.attemptId}). Scheduling is parked; use agent_teams_send_message to continue the same attempt, or agent_teams_reassign_task to restart it.`;
            const message = {
                ...createMessage(CAPTAIN_KEY, CAPTAIN_KEY, content),
                id,
                sourceTaskId: owned.id,
                sourceAttemptId: owned.attemptId,
                sourceTaskStatus: owned.status,
            };
            await appendMailbox(stateRoot, teamId, CAPTAIN_KEY, message);
            appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, agent.session), 'agent-teams/message-sent', { teamId: fresh.id, messageId: id, from: CAPTAIN_KEY, to: CAPTAIN_KEY, content, ts: message.ts });
            return { captainSessionId: fresh.captainSessionId, memberName: current.name, message };
        });
        if (parked === undefined)
            return;
        // Steering can synchronously start a captain turn, so it must run outside
        // the team lock (same ordering as upstream 0.1.31).
        const team = await readTeam(stateRoot, teamId);
        if (team === undefined)
            return;
        const captain = nearestLiveLead(ctx, team);
        if (captain === undefined)
            return;
        const receipt = mailboxPrompt(teamId, CAPTAIN_KEY, [parked.message]);
        const accepted = steerCaptainReport(captain, CAPTAIN_KEY, parked.message.content, receipt);
        if (accepted) {
            await withTeamLock(teamLockKey(stateRoot, teamId), () => (markMailboxDelivered(stateRoot, teamId, CAPTAIN_KEY, [parked.message.id])));
        }
        else {
            await withTeamLock(teamLockKey(stateRoot, teamId), () => (releaseMailboxDelivery(stateRoot, teamId, CAPTAIN_KEY, [parked.message.id])));
        }
    };
    const syncMemberStatus = async (agent, status) => {
        const workspace = agent.session.header.cwd ?? process.cwd();
        const stateRoot = stateRootOf(workspace, config);
        const located = await findTeamByParticipant(stateRoot, agent.id);
        if (located === undefined) {
            parkedAttempts.delete(agent.id);
            clearConsultUsageBaseline(agent.id);
            return;
        }
        if (located.captainSessionId === agent.id) {
            // Captain takeover is scoped to the captain's current turn. Unlike a
            // durable member, the captain has no scheduler lane that can resume an
            // abandoned attempt later. Returning unfinished captain-owned work to
            // the shared pool on the idle edge prevents it from becoming a
            // permanently parked `claimed` task after the captain answers, is
            // interrupted, or the user switches conversations.
            if (status === 'running')
                return;
            // Controller-owned attempts settle against their exact result before the next round.
            // Re-check the complete lease under the lock below; an earlier snapshot
            // may predate cancellation or a new attempt.
            let requeued = false;
            await withTeamLock(teamLockKey(stateRoot, located.id), async () => {
                const fresh = await readTeam(stateRoot, located.id);
                if (fresh === undefined || fresh.captainSessionId !== agent.id)
                    return;
                for (const task of fresh.tasks) {
                    if (task.assignee !== CAPTAIN_KEY
                        || (task.status !== 'claimed' && task.status !== 'in_progress'))
                        continue;
                    // Pending future controller work is not a turn-scoped takeover. Keep
                    // the exact live dispatch even if this idle event raced with the
                    // lease's pre-dispatch read; never hand its write lane to a reviewer.
                    const controlled = fresh.controlledRun;
                    if (controlled?.armed && controlled.authorization.executorTarget === 'current_session'
                        && ['dispatching', 'executing', 'recovering'].includes(controlled.status)
                        && controlled.authorization.limits.deadlineMs > Date.now()
                        && !fresh.halted && !fresh.escalated && !fresh.findingLedgerError
                        && controlled.checkpoint.operationId === `${controlled.runId}/${controlled.round}/dispatch/${task.id}`
                        && controlled.checkpoint.executorSessionId === agent.id
                        && controlled.checkpoint.taskId === task.id
                        && task.attemptId !== undefined && controlled.checkpoint.attemptId === task.attemptId)
                        continue;
                    invalidateTaskAttempt(task);
                    task.reassigning = false;
                    requeued = true;
                }
                if (requeued)
                    await writeTeam(stateRoot, fresh);
            });
            if (requeued)
                await runtime.kickTeam(workspace, located.id, agent);
            return;
        }
        const member = located.members.find(candidate => candidate.id === agent.id && candidate.status !== 'removed');
        if (member === undefined) {
            parkedAttempts.delete(agent.id);
            clearConsultUsageBaseline(agent.id);
            return;
        }
        await withTeamLock(teamLockKey(stateRoot, located.id), async () => {
            const fresh = await readTeam(stateRoot, located.id);
            const current = fresh?.members.find(candidate => candidate.id === agent.id && candidate.status !== 'removed');
            if (fresh === undefined || current === undefined)
                return;
            const next = status === 'running' ? 'working' : 'idle';
            let dirty = false;
            if (next === 'idle') {
                const owned = selectOwnedOpenTask(fresh.tasks, current.name);
                if (owned?.attemptId === undefined)
                    parkedAttempts.delete(agent.id);
                else
                    parkedAttempts.set(agent.id, owned.attemptId);
                // The boundary dies with the attempt that declared it: once no live
                // consult task remains for this member, later turns are unbounded again.
                if (consultEnvelopeForMember(fresh, current.name) === undefined)
                    clearConsultToolLimit(agent.id);
                // Bill the turn that just ended to the consult that bounded it. The
                // watermark is process-local, so a restart adopts the current length and
                // drops one sample instead of counting the member's whole history.
                const events = sessionOwnEvents(agent.session);
                const baseline = consultUsageBaseline(agent.id);
                if (baseline !== undefined && events.length > baseline) {
                    const sample = sumAssistantUsage(events, baseline);
                    const consult = consultEnvelopeForMember(fresh, current.name);
                    if (sample.tokens > 0 && consult !== undefined) {
                        consult.task.tokensConsumed = (consult.task.tokensConsumed ?? 0) + sample.tokens;
                        consult.task.updatedAt = Date.now();
                        dirty = true;
                    }
                }
                setConsultUsageBaseline(agent.id, events.length);
            }
            // Guidance can wake the member without replacing its parked attempt
            // (upstream 0.1.31 #345): keep the marker until the attempt is replaced.
            if (current.status === next && !dirty)
                return;
            current.status = next;
            await writeTeam(stateRoot, fresh);
        });
        if (status === 'idle') {
            try {
                await runtime.kickMember(workspace, located.id, member.name);
                await notifyParkedAttempt(stateRoot, located.id, agent);
            }
            catch (error) {
                ctx.logger.warn(`agent-teams: parked-attempt notification failed for ${agent.id}: ${String(error)}`);
            }
        }
    };
    ctx.on('agent/status', ({ agent, status }) => {
        void syncMemberStatus(agent, status).catch((error) => {
            ctx.logger.warn(`agent-teams: member status scheduling failed for ${agent.id}: ${String(error)}`);
        });
    });
    return runtime;
}
