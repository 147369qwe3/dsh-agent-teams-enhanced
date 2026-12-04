/**
 * agent_teams_remove_member 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { discardMailboxMessages, invalidateTaskAttempt, readUnreadMailbox, recordRetiredMemberIds, withTeamLock, writeTeam } from "./state.js";
import { requireCaptain, requireCaptainTeam, requireFreshCaptainTeam, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { liveLeadAnchorAgent, memberOperationParent, stopTeamMemberActivations } from "./tools-lifecycle.js";
import { TERMINAL_TASK_STATUSES } from "./types.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
export function registerRemoveMemberTool(env) {
    const { config, ctx, scheduler } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_remove_member',
        description: 'Remove a member safely: revoke its current attempts, return all unfinished owned tasks to the shared pending pool, interrupt its live turn, and mark it removed.',
        parameters: {
            name: { type: 'string', required: true, description: 'Name of the member to remove.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    member_name: { type: 'string', required: true },
                    status: { type: 'string', required: true },
                    requeued_tasks: { type: 'array', items: { type: 'string' }, required: true },
                },
            },
            render: (args, value) => [{
                    type: 'text',
                    text: `Member "${value.member_name}" removed (status ${value.status}); requeued tasks: ${value.requeued_tasks.join(', ') || 'none'}.`,
                }],
        },
        async execute(args, exec) {
            const captain = requireCaptain(exec);
            const workspace = workspaceOf(captain);
            const stateRoot = stateRootOf(workspace, config);
            const team = await requireCaptainTeam(ctx, workspace, config, captain);
            const revoked = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                const fresh = await requireFreshCaptainTeam(ctx, stateRoot, team.id, captain.id);
                const member = fresh.members.find(item => item.name === args.name);
                if (member === undefined)
                    throw new Error(`no member \"${args.name}\" in team \"${fresh.name}\"`);
                const requeued = [];
                for (const task of fresh.tasks) {
                    if (task.assignee !== member.name || TERMINAL_TASK_STATUSES.includes(task.status))
                        continue;
                    invalidateTaskAttempt(task);
                    task.reassigning = false;
                    requeued.push(task.id);
                }
                member.status = 'removed';
                await discardMailboxMessages(stateRoot, fresh.id, member.name, (await readUnreadMailbox(stateRoot, fresh.id, member.name)).map(message => message.id));
                await writeTeam(stateRoot, fresh);
                appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, captain.session), 'agent-teams/member-removed', {
                    teamId: fresh.id,
                    memberId: member.id,
                });
                return { member: { ...member }, requeued };
            });
            if (revoked.member.id !== '') {
                await recordRetiredMemberIds(stateRoot, [revoked.member.id]);
                await stopTeamMemberActivations(ctx, await memberOperationParent(ctx, team, captain), [revoked.member], exec.signal);
            }
            // Removal is already committed; a wake-up failure must not turn it into a tool error.
            try {
                await scheduler.kickTeam(workspace, team.id, await liveLeadAnchorAgent(ctx, team, captain));
            }
            catch (error) {
                ctx.logger.warn(`agent-teams: post-remove-member kick failed for "${team.id}": ${String(error)}`);
            }
            return {
                member_name: revoked.member.name,
                status: revoked.member.status,
                requeued_tasks: revoked.requeued,
            };
        },
    }));
}
