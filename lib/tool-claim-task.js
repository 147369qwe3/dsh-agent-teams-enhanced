/**
 * agent_teams_claim_task 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { snapshotWorkspacePaths } from "./artifacts.js";
import { pendingWriteDependencies, reviewEligibilityError, taskKindOf } from "./quality-gates.js";
import { WRITE_KINDS } from "./qg-kinds.js";
import { CAPTAIN_KEY, beginTaskAttempt, setWriteBaseline, transitionError, withTeamLock, writeTeam } from "./state.js";
import { recordMemberDispatchFailure, requireCaptain, requireFreshParticipant, requireParticipantTeam, requireTask, startVerdictBinding, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { memberOpenTask, taskDetails, validateTaskToolPolicyDurably } from "./tools-plan.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
export function registerClaimTaskTool(env) {
    const { config, ctx } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_claim_task',
        description: 'Members claim their own ready task or read their existing attempt_id. Captains must use reassign_task to assign and wake a member; claim_task does not dispatch work. A member cannot own a second unfinished task. The returned attempt_id is required for updates and becomes stale after retry/reassignment.',
        parameters: {
            task_id: { type: 'string', required: true, description: 'The task id to claim.' },
            assignee: { type: 'string', description: 'Deprecated: claim_task only supports a member claiming its own task. Captains must use reassign_task.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    task_id: { type: 'string', required: true },
                    status: { type: 'string', required: true },
                    assignee: { type: 'string', required: true },
                    attempt: { type: 'number', required: true },
                    attempt_id: { type: 'string' },
                    task_details: { type: 'string', required: true },
                },
            },
            render: (args, value) => [{
                    type: 'text',
                    text: `Task ${value.task_id} claimed by ${value.assignee} (attempt ${value.attempt}${value.attempt_id ? `, attempt_id ${value.attempt_id}` : ''}, status ${value.status}).\n${value.task_details}`,
                }],
        },
        async execute(args, exec) {
            const caller = requireCaptain(exec);
            const workspace = workspaceOf(caller);
            const stateRoot = stateRootOf(workspace, config);
            const team = await requireParticipantTeam(ctx, workspace, config, caller);
            return withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                const { team: fresh, identity } = await requireFreshParticipant(ctx, stateRoot, team.id, caller.id);
                const task = requireTask(fresh, args.task_id);
                if (task.reassigning === true) {
                    throw new Error(`task ${task.id} is being reassigned; wait for the handoff to finish`);
                }
                // Gateways materialize this deprecated optional argument, and a model may
                // also restate its own member name. A blank or self-valued assignee is
                // harmless: it asks for exactly what a claim does anyway.
                const requestedAssignee = typeof args.assignee === 'string' && args.assignee.trim() !== ''
                    ? args.assignee.trim()
                    : undefined;
                let assignee = task.assignee;
                if (identity.kind === 'captain') {
                    // A captain may read the capability of its already-started takeover,
                    // but must never create a member claim without dispatching it (#125).
                    if (requestedAssignee !== undefined || task.assignee !== CAPTAIN_KEY
                        || (task.status !== 'claimed' && task.status !== 'in_progress')) {
                        throw new Error('claim_task is for members claiming their own task; captains must use agent_teams_reassign_task to assign and wake a member');
                    }
                }
                else {
                    if (requestedAssignee !== undefined && requestedAssignee !== identity.name) {
                        throw new Error('members cannot set assignee when claiming a task');
                    }
                    if (assignee !== undefined && assignee !== identity.name) {
                        throw new Error(`task ${task.id} is assigned to "${assignee}", not you`);
                    }
                    assignee = identity.name;
                }
                const reviewError = reviewEligibilityError(fresh, task, assignee, true);
                if (reviewError !== undefined)
                    throw new Error(reviewError);
                // Authorization must happen before the idempotent return: another
                // member must not receive a false success for somebody else's task.
                if (task.status === 'claimed' || task.status === 'in_progress') {
                    if (assignee === undefined || task.assignee !== assignee) {
                        throw new Error(`task ${task.id} is already claimed by "${task.assignee ?? 'nobody'}"`);
                    }
                    return {
                        task_details: taskDetails(fresh, task),
                        task_id: task.id,
                        status: task.status,
                        assignee,
                        attempt: task.attempt ?? 0,
                        ...task.attemptId === undefined ? {} : { attempt_id: task.attemptId },
                    };
                }
                // See `pendingWriteDependencies`: a failed write already replaced by a
                // completed repair cannot itself reach `completed`, so the raw
                // dependency test would block the review forever (F4/TOCTOU).
                const pending = pendingWriteDependencies(fresh.tasks, task);
                if (pending.length > 0) {
                    throw new Error(`task ${task.id} is blocked by unfinished dependencies: ${pending.join(', ')} —complete them first`);
                }
                // Re-validate narrowing at claim time (member was not known at create time for unassigned tasks).
                if (task.toolPolicy !== undefined) {
                    await validateTaskToolPolicyDurably(ctx, stateRoot, config, caller, fresh, task, 'claim', assignee);
                }
                const transition = transitionError(task.status, 'claimed');
                if (transition !== undefined)
                    throw new Error(transition);
                if (assignee === undefined) {
                    throw new Error('claiming an unassigned task needs an assignee (claim on behalf of a member)');
                }
                const busy = memberOpenTask(fresh, assignee, task.id);
                if (busy !== undefined) {
                    throw new Error(`member "${assignee}" is busy with ${busy.id}; finish or reassign it first`);
                }
                try {
                    if (WRITE_KINDS.includes(taskKindOf(task))) {
                        const scope = task.inScope ?? [];
                        if (scope.length === 0)
                            throw new Error(`task ${task.id} cannot receive a write capability without a declared scope`);
                        const snapshot = snapshotWorkspacePaths(workspaceOf(caller), scope, task.scopeSyntax);
                        if (snapshot.gaps?.length || snapshot.artifacts.some(item => item.unreadable || item.present && !item.sha256)) {
                            throw new Error(`task ${task.id} cannot receive a write capability because its pre-write scope is incomplete`);
                        }
                        setWriteBaseline(task, snapshot, scope, assignee, workspaceOf(caller));
                        await writeTeam(stateRoot, fresh);
                    }
                    startVerdictBinding(workspaceOf(caller), fresh, task);
                }
                catch (error) {
                    // A member's own claim can be refused exactly where a scheduler
                    // dispatch is: a write scope that cannot be snapshotted, or a verdict
                    // scope that cannot be bound. Record the refusal on the member row —
                    // the same durable place the scheduler writes one — before rethrowing,
                    // so the captain sees why the task stayed pending instead of an idle
                    // member beside an unexplained pending task.
                    recordMemberDispatchFailure(fresh, assignee, error);
                    await writeTeam(stateRoot, fresh);
                    throw error;
                }
                const attemptId = beginTaskAttempt(task, assignee);
                // A claim that now succeeds clears a refusal from an earlier attempt;
                // otherwise status keeps describing a failure that already healed.
                const claimingMember = fresh.members.find(candidate => candidate.name === assignee && candidate.status !== 'removed');
                if (claimingMember?.lastDispatchFailure !== undefined)
                    delete claimingMember.lastDispatchFailure;
                await writeTeam(stateRoot, fresh);
                appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, caller.session), 'agent-teams/task-updated', {
                    teamId: fresh.id,
                    taskId: task.id,
                    status: task.status,
                    assignee: task.assignee,
                });
                return {
                    task_details: taskDetails(fresh, task),
                    task_id: task.id,
                    status: task.status,
                    assignee: task.assignee ?? '',
                    attempt: task.attempt ?? 0,
                    attempt_id: attemptId,
                };
            });
        },
    }));
}
