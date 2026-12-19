/**
 * agent_teams_status 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { hasEnvironmentRecovery } from "./environment-recovery.js";
import { compareMemberCapabilitySnapshot } from "./capability-snapshot.js";
import { readBuildIdentity } from "./build-identity.js";
import { consultEnvelopeForMember, consultReferenceIds, filterConsultMessages } from "./consult.js";
import { sessionLeadsTeamAsync } from "./lineage.js";
import { mailboxContent, readCurrentMailboxLocked } from "./mailbox.js";
import { memberActivity } from "./members.js";
import { memberUsesWorktree } from "./worktree.js";
import { qualityGateSummary, verdictAuditNotes } from "./quality-gates.js";
import { CAPTAIN_KEY, acknowledgeMailbox, buildCoverageMatrix, canDeclareDelivery, describeQualityLoop, readTaskToolPolicyRejections, readTeam, taskKindOf, withTeamLock } from "./state.js";
import { participantIdentityOf, requireCaptain, requireFreshParticipant, requireParticipantTeam, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { memberOperationParent } from "./tools-lifecycle.js";
import { renderStatus } from "./tools-profile.js";
import { describeStalls } from "./stall-report.js";
import { findingRecords } from "./qg-findings.js";
import { deliveryReport, reviewCoverageIssue } from "./qg-delivery.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
export function registerStatusTool(env) {
    const { auditor, config, ctx, scheduler } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_status',
        description: 'Team snapshot: members with live activity and tasks with status/assignee/dependencies/output. Captains also see every team mailbox; members see only their own inbox. Use after mailbox progress deliveries or for an explicit status request. After dispatch, end your turn while members work; do not repeatedly poll.',
        parameters: {
            findings_cursor: { type: 'number', description: 'Start index of the immutable finding-history page (0-based; returned as next_cursor). Omit for the first page.' },
            findings_limit: { type: 'number', description: 'Page size for finding history (1-100, default 20).' },
        },
        output: {
            schema: { type: 'object', additionalProperties: true, properties: {} },
            render: (_args, value) => [{ type: 'text', text: renderStatus(value) }],
        },
        async execute(args, exec) {
            const caller = requireCaptain(exec);
            const workspace = workspaceOf(caller);
            const stateRoot = stateRootOf(workspace, config);
            const located = await requireParticipantTeam(ctx, workspace, config, caller);
            if (await sessionLeadsTeamAsync(ctx, located, caller.id)) {
                // The wake-up is auxiliary to reading the snapshot; its failure must not block a read-only status call.
                try {
                    await scheduler.kickTeam(workspace, located.id, await memberOperationParent(ctx, located, caller));
                }
                catch (error) {
                    ctx.logger.warn(`agent-teams: status kick failed for "${located.id}": ${String(error)}`);
                }
            }
            const { team, identity, captainInbox, ownInbox, memberInboxes, mailboxWarnings, mailboxWarningCount, policyRejections, } = await withTeamLock(teamLockKey(stateRoot, located.id), async () => {
                // Authorize and read mail under the same lock. A team name can be
                // reused while the worker audits the previously captured state.
                const { team, identity } = await requireFreshParticipant(ctx, stateRoot, located.id, caller.id);
                const mailboxWarnings = [];
                let mailboxWarningCount = 0;
                const reportMalformed = (agentKey) => (lineNumber) => {
                    mailboxWarningCount += 1;
                    if (mailboxWarnings.length < 10)
                        mailboxWarnings.push(`${agentKey} mailbox line ${lineNumber}`);
                };
                const captainInbox = identity.kind === 'captain'
                    ? (await readCurrentMailboxLocked(stateRoot, team, CAPTAIN_KEY, reportMalformed(CAPTAIN_KEY))).slice(0, 10)
                    : [];
                let ownInbox = [];
                const memberInboxes = {};
                for (const member of team.members) {
                    if (member.status === 'removed' || (identity.kind === 'member' && member.name !== identity.name))
                        continue;
                    const messages = await readCurrentMailboxLocked(stateRoot, team, member.name, reportMalformed(member.name));
                    // Report what this member can actually read: a consult envelope narrows
                    // the queue before delivery, so a raw message count would promise mail
                    // that is held back at admission time.
                    const consult = consultEnvelopeForMember(team, member.name);
                    const visible = consult === undefined ? messages : filterConsultMessages(team, consult.envelope, member.name, messages);
                    const heldBack = messages.length - visible.length;
                    if (identity.kind === 'member')
                        ownInbox = visible.slice(0, 10);
                    if (visible.length > 0 || heldBack > 0) {
                        memberInboxes[member.name] = {
                            count: visible.length,
                            latest: visible[visible.length - 1]?.content.slice(0, 200) ?? '',
                            ...heldBack > 0 ? { held_back: heldBack } : {},
                        };
                    }
                }
                return { team, identity, captainInbox, ownInbox, memberInboxes, mailboxWarnings, mailboxWarningCount, policyRejections: await readTaskToolPolicyRejections(stateRoot, team.id) };
            });
            const activity = memberActivity(ctx, team.members.map((member) => member.id));
            const audit = await auditor.audit(workspace, team, stateRoot);
            // Advisory drift never blocks delivery; it still has to be visible, or a
            // release bump looks like an unchanged workspace.
            const advisoryDrift = audit.artifacts === undefined
                ? []
                : verdictAuditNotes(team, audit)
                    .filter((note) => note.level === 'warning' && (note.message.startsWith('advisory drift:') || note.message.startsWith('predates content-bound verdicts')))
                    .map((note) => note.message);
            const members = team.members
                .filter((member) => member.status !== 'removed')
                .map((member) => ({
                name: member.name,
                role: member.role ?? '',
                provider: member.provider ?? '',
                model: member.model ?? '',
                reasoning_effort: member.reasoningEffort ?? '',
                tool_policy: member.toolPolicy ?? '',
                capability: compareMemberCapabilitySnapshot(member),
                status: member.status,
                activity: member.id !== '' ? (activity.get(member.id) ?? 'unknown') : 'unspawned',
                ...team.isolation !== 'worktree' ? {} : { worktree: memberUsesWorktree(team, member) ? 'copy' : 'main' },
                ...member.spawnError === undefined ? {} : { spawn_error: member.spawnError },
                ...member.lastDispatchFailure === undefined
                    ? {}
                    : { dispatch_failure: { at: member.lastDispatchFailure.at, reason: member.lastDispatchFailure.reason } },
            }));
            // A refusal never reaches team.json, so the last one per task comes from
            // the durable audit file. Newest wins: later attempts describe the task
            // as it is now.
            const lastRejectionByTask = new Map();
            for (const rejection of policyRejections)
                lastRejectionByTask.set(rejection.taskId, rejection);
            const tasks = team.tasks.map((task) => {
                const lastRejection = lastRejectionByTask.get(task.id);
                return {
                    id: task.id,
                    subject: task.subject,
                    status: task.status,
                    assignee: task.assignee ?? '',
                    dependencies: task.dependencies,
                    attempt: task.attempt ?? 0,
                    attempt_id: task.attemptId ?? '',
                    ...(hasEnvironmentRecovery(task) ? { environment_recovery: `Host attested first-turn failure before assistant output or tool calls; create kind=repair with sourceTaskId=${task.id}, preserving inScope, acceptance and verify. Keep this failed record; require fresh verification and independent review.` } : {}),
                    reassigning: task.reassigning === true,
                    kind: taskKindOf(task),
                    ...task.round === undefined ? {} : { round: task.round },
                    ...task.verdict === undefined ? {} : { verdict: task.verdict },
                    ...task.supplementalEvidence === undefined ? {} : { supplemental_evidence: JSON.stringify(task.supplementalEvidence) },
                    ...task.findingSourceTaskIds === undefined ? {} : { fixes: task.findingSourceTaskIds.join(',') },
                    ...task.supersedes === undefined ? {} : { supersedes: task.supersedes },
                    ...task.handoff === undefined ? {} : { handoff: {
                            ...task.handoff.done === undefined ? {} : { done: task.handoff.done },
                            ...task.handoff.remaining === undefined ? {} : { remaining: task.handoff.remaining },
                            ...task.handoff.pitfalls === undefined ? {} : { pitfalls: task.handoff.pitfalls },
                            ...task.handoff.from === undefined ? {} : { from: task.handoff.from },
                            ...task.handoff.at === undefined ? {} : { at: task.handoff.at },
                        } },
                    ...progressNoteFields(task),
                    ...task.rerun === undefined ? {} : { rerun: {
                            at: task.rerun.at,
                            ...task.rerun.cwd === undefined ? {} : { cwd: task.rerun.cwd },
                            ...task.rerun.base === undefined ? {} : { base: task.rerun.base },
                            results: task.rerun.results.map(item => ({ command: item.command, exitCode: item.exitCode, ok: item.ok })),
                        } },
                    ...task.reviewedTaskId === undefined ? {} : { binding: {
                            target: task.reviewedTaskId,
                            attempt: task.reviewedAttempt ?? 0,
                            artifacts: task.reviewedArtifacts?.length ?? 0,
                            semantic: task.reviewedSemanticArtifacts?.length ?? 0,
                        } },
                    ...task.contractWarnings === undefined ? {} : { contract_warnings: task.contractWarnings },
                    ...task.scopeBasis === undefined ? {} : { scope_basis: task.scopeBasis },
                    ...task.verifyWrites === undefined ? {} : { verify_writes: task.verifyWrites },
                    ...task.strictBinding === undefined ? {} : { strict_binding: task.strictBinding },
                    ...advisoryDrift.length === 0
                        ? {}
                        : { advisory_drift: advisoryDrift.filter((message) => message.includes(`${task.id} (`)) },
                    ...task.landedAt === undefined ? {} : { landed_at: task.landedAt },
                    ...task.landedCommit === undefined ? {} : { landed_commit: task.landedCommit },
                    findings_open: findingRecords(team, (_source, review) => reviewCoverageIssue(team, review, audit) === undefined).filter(record => record.taskId === task.id).length,
                    findings: findingRecords(team, (_source, review) => reviewCoverageIssue(team, review, audit) === undefined).filter(record => record.taskId === task.id).map(record => ({
                        attempt: record.attempt ?? null, revision: record.revision,
                        id: record.finding.id, severity: record.finding.severity, file: record.finding.file ?? null,
                        line: record.finding.line ?? null, problem: record.finding.problem, requiredFix: record.finding.requiredFix,
                        disposition_state: record.finding.disposition ?? 'unnoted', disposition_reason: record.finding.dispositionReason ?? null,
                        resolution_state: 'unresolved-blocking',
                    })),
                    ...(task.cancelledWriteAudit === undefined ? {} : { cancelled_write_audit: {
                            state: task.cancelledWriteAudit.state, scope: task.cancelledWriteAudit.scope ?? [],
                            affected_paths: task.cancelledWriteAudit.affectedPaths ?? [], reason: task.cancelledWriteAudit.reason ?? null,
                            baseline: task.cancelledWriteAudit.baseline === undefined ? null : JSON.parse(JSON.stringify(task.cancelledWriteAudit.baseline)),
                            final: task.cancelledWriteAudit.final === undefined ? null : JSON.parse(JSON.stringify(task.cancelledWriteAudit.final)),
                        } }),
                    ...(task.writeLifecycle === undefined ? {} : { write_lifecycle: task.writeLifecycle.map(event => ({
                            seq: event.seq, event: event.event, at: event.at, attempt: event.attempt ?? null,
                            attempt_id: event.attemptId ?? null, owner: event.owner ?? null, scope: event.scope ?? [], snapshot: event.snapshot === undefined ? null : JSON.parse(JSON.stringify(event.snapshot)),
                        })) }),
                    ...task.profileSeedId === undefined ? {} : { seed_id: task.profileSeedId },
                    ...task.output !== undefined ? { output: task.output } : {},
                    // A bounded task whose budget is invisible will be re-dispatched until
                    // the gate kills it; show what it may read and how much is spent.
                    ...task.consultEnvelope === undefined ? {} : {
                        consult: {
                            references: consultReferenceIds(task.consultEnvelope),
                            max_turns: task.consultEnvelope.budget.maxTurns,
                            turns: task.attempt ?? 0,
                            ...task.tokensConsumed === undefined ? {} : { tokens: task.tokensConsumed },
                            ...task.consultEnvelope.budget.tokenBudget === undefined
                                ? {}
                                : { token_budget: task.consultEnvelope.budget.tokenBudget },
                            ...task.consultEnvelope.budget.deadline === undefined
                                ? {}
                                : { deadline: task.consultEnvelope.budget.deadline },
                            ...task.consultEnvelope.allowedTools === undefined
                                ? {}
                                : { allowed_tools: task.consultEnvelope.allowedTools },
                        },
                    },
                    ...lastRejection === undefined ? {} : {
                        policy_rejection: {
                            reasonCode: lastRejection.reasonCode,
                            operation: lastRejection.operation,
                            at: lastRejection.at,
                            member: lastRejection.member,
                        },
                    },
                };
            });
            const coverage = buildCoverageMatrix([...new Set(team.tasks.flatMap((item) => item.coverageOf ?? []))], team.tasks).map((row) => ({
                goal_item: row.goal_item,
                task_ids: [...row.task_ids],
                status: row.status,
                ...row.evidence === undefined ? {} : { evidence: row.evidence },
            }));
            const deliveryCheck = canDeclareDelivery(team, audit);
            const delivery = {
                ok: deliveryCheck.ok,
                blockers: [...deliveryCheck.blockers],
                warnings: [...deliveryCheck.warnings],
            };
            // Immutable finding history is the one place a resolved, withdrawn or
            // superseded revision survives. Order it by the committed ledger sequence
            // (falling back to task/seq for a not-yet-reconciled fixture) so the
            // cursor is stable while events are only ever appended.
            const historyRows = team.tasks.flatMap((task) => (task.findingHistory ?? []).map((event, index) => ({ task, event, index })))
                .sort((left, right) => (left.event.ledgerSeq ?? Number.MAX_SAFE_INTEGER) - (right.event.ledgerSeq ?? Number.MAX_SAFE_INTEGER)
                || left.task.id.localeCompare(right.task.id)
                || left.event.seq - right.event.seq
                || left.index - right.index);
            const historyTotal = historyRows.length;
            const requestedCursor = typeof args.findings_cursor === 'number' && Number.isSafeInteger(args.findings_cursor) && args.findings_cursor > 0 ? args.findings_cursor : 0;
            const cursor = Math.min(requestedCursor, historyTotal);
            const limit = typeof args.findings_limit === 'number' && Number.isSafeInteger(args.findings_limit) ? Math.min(Math.max(args.findings_limit, 1), 100) : 20;
            const historyPage = historyRows.slice(cursor, cursor + limit);
            const nextCursor = cursor + historyPage.length < historyTotal ? cursor + historyPage.length : null;
            const findingHistory = {
                cursor, limit, total: historyTotal, shown: historyPage.length,
                resolved: historyRows.filter(row => row.event.action === 'resolved').length,
                withdrawn: historyRows.filter(row => row.event.action === 'withdrawn').length,
                superseded: historyRows.filter(row => row.event.action === 'superseded').length,
                next_cursor: nextCursor, has_more: nextCursor !== null,
                events: historyPage.map(({ task, event }) => ({
                    task_id: task.id,
                    attempt: event.attempt ?? null,
                    event_id: event.eventId,
                    ledger_seq: event.ledgerSeq ?? null,
                    seq: event.seq,
                    action: event.action,
                    at: event.at,
                    actor: event.actor,
                    revision: event.revision,
                    finding: {
                        id: event.finding.id,
                        severity: event.finding.severity,
                        file: event.finding.file ?? null,
                        line: event.finding.line ?? null,
                        problem: event.finding.problem,
                        requiredFix: event.finding.requiredFix,
                        disposition_state: event.finding.disposition ?? 'unnoted',
                        disposition_reason: event.finding.dispositionReason ?? null,
                        resolved: event.finding.resolved === true,
                    },
                    resolving_review: event.resolvingReviewTaskId === undefined
                        ? null
                        : { task_id: event.resolvingReviewTaskId, attempt: event.resolvingReviewAttempt ?? null },
                    supersedes_event_id: event.supersedesEventId ?? null,
                })),
            };
            // Whether the quality gate is in play at all is a fact about the team the
            // captain cannot read off a list of subjects: eleven teams in two days ran
            // 75 tasks, all kind=work, and every one of them looked finished. Report
            // the gate state, and say plainly that a delivery over ungated work was
            // never evidence-checked, so "Delivery: ok" cannot be read as "verified".
            const quality = { ...qualityGateSummary(team) };
            // A team can report phase=running while nothing runs: a disposed member
            // session, a captain-owned task nobody can claim, or a ready task that was
            // simply never dispatched. Three incidents in two days produced the same
            // panel and three different causes, so the reasons are computed here and
            // printed, not left to be inferred from pending rows.
            const stall = describeStalls(team, CAPTAIN_KEY);
            // The stall report is its own field and its own rendered block: copying
            // each stalled task into `delivery.warnings` printed the same sentence
            // twice, the second time under a heading about stale verdicts. Delivery
            // warnings stay about delivery; the stall block stays about stalling.
            if (team.tasks.length > 0 && quality.gated_tasks === 0) {
                delivery.warnings.push('no gated task: every task is kind=work, so nothing bound evidence and this delivery was not evidence-checked');
            }
            const loop = describeQualityLoop(team, audit);
            // A team whose tasks are all terminal still reports phase=running, and
            // real teams sat in that state for days: nothing was declared, nothing
            // archived, and a later reader could not tell finished work from
            // abandoned work. Say it plainly instead of leaving the captain to infer
            // it from a column of terminal statuses.
            const allTerminal = team.tasks.length > 0 && team.tasks.every((task) => (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled'));
            // 四段式交付（结论 / 依据 / 未决点 / 待用户决定）。全部从现有 state
            // 现算：不落盘、不新增 team.json 字段，所以手改 team.json 也伪造不出
            // 「本次无未决项」那组计数。
            const report = deliveryReport(team, deliveryCheck, audit);
            const closing = allTerminal
                ? delivery.ok
                    ? 'every task is terminal and the delivery is declarable: report the result to the user, then agent_teams_delete to archive the team unless they want to continue; the four-part summary (结论 / 依据 / 未决点 / 待用户决定) is in delivery_report'
                    : `every task is terminal but the delivery is blocked (${delivery.blockers.length === 0 ? 'see delivery.blockers' : delivery.blockers.join('; ')}): fix or explain those, or resume the team only on an explicit user request; the four-part summary (结论 / 依据 / 未决点 / 待用户决定) is in delivery_report`
                : undefined;
            const result = {
                team_id: team.id,
                team_name: team.name,
                description: team.description ?? '',
                phase: team.phase ?? 'running',
                halted: loop.halted,
                escalated: loop.escalated,
                ...team.isolation === undefined ? {} : { isolation: team.isolation },
                ...team.isolationInclude === undefined ? {} : { worktree_include: team.isolationInclude },
                ...team.rerunChecks === true ? { rerun_checks: true } : {},
                ...team.rerunCwd === undefined ? {} : { rerun_cwd: team.rerunCwd },
                ...team.rerunTimeoutMs === undefined ? {} : { rerun_timeout_ms: team.rerunTimeoutMs },
                loop_state: loop.state,
                loop_summary: loop.summary,
                deliverable: loop.deliverable,
                quality,
                // Typed interface → JsonValue needs an explicit structural copy, same as
                // delivery_report and the cancelled-write audit above.
                stall: JSON.parse(JSON.stringify(stall)),
                // Which build is answering this call. Read from the stamp next to the
                // compiled module, so a profile that runs a stale copy says so here
                // instead of looking identical to the workspace.
                build: { ...readBuildIdentity() },
                coverage,
                delivery,
                // Typed interface → JsonValue needs an explicit structural copy (same
                // pattern as the cancelledWriteAudit baseline): a type alias does not
                // carry an implicit index signature.
                delivery_report: JSON.parse(JSON.stringify(report)),
                finding_history: findingHistory,
                ...closing === undefined ? {} : { closing },
                ...team.profile === undefined ? {} : {
                    profile: {
                        name: team.profile.name,
                        ...team.profile.protocol === undefined
                            ? {}
                            : { protocol: team.profile.protocol.slice(0, 240) },
                        ...team.profile.taskPlanning === undefined ? {} : { task_planning: team.profile.taskPlanning },
                    },
                },
                viewer: identity.name,
                members,
                tasks,
                captain_inbox: captainInbox.map((message) => ({
                    from: message.from,
                    content: mailboxContent(message),
                    ts: message.ts,
                })),
                member_inbox: ownInbox.map(message => ({ from: message.from, content: mailboxContent(message), ts: message.ts })),
                member_inboxes: memberInboxes,
                mailbox_warnings: mailboxWarnings,
                mailbox_warning_count: mailboxWarningCount,
            };
            const acknowledged = identity.kind === 'captain'
                ? captainInbox.map(message => message.id)
                : ownInbox.map(message => message.id);
            if (acknowledged.length > 0) {
                await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                    // Keep acknowledgement after the audit, and never write through
                    // the captured identity if the live team or recipient changed.
                    const current = await readTeam(stateRoot, team.id).catch(() => undefined);
                    if (current === undefined || current.captainSessionId !== team.captainSessionId || current.createdAt !== team.createdAt)
                        return;
                    const recipient = await participantIdentityOf(ctx, current, caller.id);
                    if (recipient?.kind !== identity.kind || recipient.name !== identity.name)
                        return;
                    await acknowledgeMailbox(stateRoot, team.id, recipient.name, acknowledged);
                });
            }
            return result;
        },
    }));
}
/**
 * Project a task's newest progress note onto the status task row.
 *
 * Only the latest note is shown, and it always names its author, time and
 * attempt: a reader must be able to tell a note written under this attempt
 * from one inherited from an earlier owner.
 * @param task - task being projected.
 * @returns the fields to spread, or nothing when no note was recorded.
 */
function progressNoteFields(task) {
    const notes = task.progressNotes;
    if (notes === undefined || notes.length === 0)
        return {};
    const latest = notes[notes.length - 1];
    if (latest === undefined)
        return {};
    return {
        progress_notes: notes.length,
        latest_progress_note: {
            note: latest.note,
            author: latest.author,
            at: latest.at,
            attempt: latest.attempt ?? 0,
            ...latest.attemptId === undefined ? {} : { attempt_id: latest.attemptId },
        },
    };
}
