/**
 * agent_teams_land：worktree 隔离的落地工序（阶段四①）。
 * 把成员分支合回主工作区，并在主树重跑该成员已完成的 verification 证据；
 * 任何一步失败都不算落地：冲突中止合并，验收失败回滚合并，分支始终保留。
 */
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { resolveRerunCwd, rerunCommands } from "./rerun.js";
import { withTeamLock, writeTeam } from "./state.js";
import { requireCaptain, requireCaptainTeam, requireFreshCaptainTeam, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { TERMINAL_TASK_STATUSES } from "./types.js";
import { landMemberBranch, rollbackLand } from "./worktree.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
export function registerLandTool(env) {
    const { config, ctx } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_land',
        description: 'Worktree-isolation teams only: merge one member\'s branch into the main workspace, then re-run that member\'s completed verification commands in the main tree. Only a merge that passes verification counts as landed (tasks get landedAt/landedCommit). Conflicts abort the merge; failed verification rolls it back; the member branch is always preserved. Land dependencies before their dependents, and tell downstream members to refresh their copies afterwards.',
        parameters: {
            member: { type: 'string', required: true, description: 'Member name whose worktree branch should land.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    member: { type: 'string', required: true },
                    commit: { type: 'string', required: true },
                    verified_tasks: { type: 'number', required: true },
                    landed_tasks: { type: 'number', required: true },
                },
            },
            render: (_args, value) => [{
                    type: 'text',
                    text: `Landed ${value.member} at ${value.commit}. Verification re-runs passed: ${value.verified_tasks}. Tasks marked landed: ${value.landed_tasks}. Downstream copies must merge the main branch before continuing.`,
                }],
        },
        async execute(args, exec) {
            const captain = requireCaptain(exec);
            const workspace = workspaceOf(captain);
            const stateRoot = stateRootOf(workspace, config);
            const team = await requireCaptainTeam(ctx, workspace, config, captain);
            const memberName = args.member.trim();
            if (memberName === '')
                throw new Error('member must not be empty');
            return await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                const fresh = await requireFreshCaptainTeam(ctx, stateRoot, team.id, captain.id);
                if (fresh.isolation !== 'worktree')
                    throw new Error('this team does not use worktree isolation; there is nothing to land');
                const member = fresh.members.find(item => item.name === memberName && item.status !== 'removed');
                if (member === undefined)
                    throw new Error(`no active member "${memberName}" in this team`);
                // A member that opted out of isolation edits the main workspace directly:
                // there is no branch to merge, and running the landing re-runs would
                // misreport already-visible work as freshly landed.
                if (member.worktree === false) {
                    throw new Error(`member "${member.name}" runs in the shared main workspace; land is not applicable`);
                }
                const merge = await landMemberBranch(workspace, stateRoot, fresh.id, member.name);
                if (!merge.ok || merge.commit === undefined) {
                    const conflicts = merge.conflicts !== undefined && merge.conflicts.length > 0 ? ` Conflicting files: ${merge.conflicts.join(', ')}.` : '';
                    throw new Error(`land failed for ${member.name}: ${merge.reason ?? 'unknown merge failure'}.${conflicts} Resolve on the branch or in the main workspace, then land again.`);
                }
                // Zero-trust landing: the member's completed verification claims must
                // hold in the MAIN workspace, not only in the copy they ran in.
                const verifications = fresh.tasks.filter(task => task.assignee === member.name
                    && task.kind === 'verification' && task.status === 'completed'
                    && (task.commandsRun?.length ?? 0) > 0);
                for (const task of verifications) {
                    // The rerun happens in the main tree after the merge, so the cwd is
                    // resolved against the main workspace — `base` is 'workspace' here
                    // even for tasks that ran under the member's worktree copy.
                    const resolved = resolveRerunCwd(workspace, 'workspace', task.rerunCwd ?? fresh.rerunCwd);
                    if (!resolved.ok) {
                        await rollbackLand(workspace).catch(() => undefined);
                        throw new Error(`land rolled back for ${member.name}: verification ${task.id} has an unusable rerun cwd (${resolved.reason}). The merge was undone, the branch is preserved; fix rerun_cwd and land again.`);
                    }
                    const outcomes = await rerunCommands(resolved.value.dir, task.commandsRun ?? [], fresh.rerunTimeoutMs);
                    const bad = outcomes.filter(item => !item.ok);
                    if (bad.length > 0) {
                        await rollbackLand(workspace).catch(() => undefined);
                        throw new Error(`land rolled back for ${member.name}: verification ${task.id} failed in the main workspace (${bad.map(item => `"${item.command}" exit=${item.exitCode ?? 'timeout/spawn-failure'}`).join('; ')}). The merge was undone, the branch is preserved; fix the work and land again.`);
                    }
                }
                const at = Date.now();
                let landedTasks = 0;
                for (const task of fresh.tasks) {
                    if (task.assignee === member.name && TERMINAL_TASK_STATUSES.includes(task.status)) {
                        task.landedAt = at;
                        task.landedCommit = merge.commit;
                        landedTasks += 1;
                    }
                }
                await writeTeam(stateRoot, fresh);
                appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, captain.session), 'agent-teams/member-landed', {
                    teamId: fresh.id,
                    member: member.name,
                    commit: merge.commit,
                    verifiedTasks: verifications.length,
                    landedTasks,
                });
                return { member: member.name, commit: merge.commit, verified_tasks: verifications.length, landed_tasks: landedTasks };
            });
        },
    }));
}
