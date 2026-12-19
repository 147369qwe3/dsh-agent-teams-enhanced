/**
 * agent_teams_land：worktree 隔离的落地工序（阶段四①）。
 * 把成员分支合回主工作区，并在主树重跑该成员已完成的 verification 证据；
 * 任何一步失败都不算落地：冲突中止合并，验收失败回滚合并，分支始终保留。
 */
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { resolveRerunCwd, rerunCommands } from "./rerun.js";
import { withTeamLock, writeTeam } from "./state.js";
import { requireCaptain, requireCaptainTeam, requireFreshCaptainTeam, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { gitHead, landMemberBranch, rollbackLand } from "./worktree.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
function verifiesMemberWork(task, tasks, memberName) {
    const byId = new Map(tasks.map(item => [item.id, item]));
    const seen = new Set();
    const visit = (id) => {
        if (seen.has(id))
            return false;
        seen.add(id);
        const item = byId.get(id);
        if (item === undefined)
            return false;
        if (item.assignee === memberName && (item.kind === 'implementation' || item.kind === 'repair'))
            return true;
        return [...item.dependencies, item.reviewedTaskId, item.sourceTaskId].some(next => next !== undefined && visit(next));
    };
    return [task.reviewedTaskId, task.sourceTaskId, ...task.dependencies].some(id => id !== undefined && visit(id));
}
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
                // Fail-closed before merging: landing merges the member's branch into the
                // main workspace and counts as landed only after that member's verification
                // commands re-run green there. If no delivered verification evidence exists
                // — no completed verification task, or one without recorded commandsRun —
                // there is nothing to re-run, so reject instead of merging unverified work
                // and writing a landed stamp on top of it.
                const verifications = fresh.tasks.filter(task => (task.assignee === member.name || verifiesMemberWork(task, fresh.tasks, member.name))
                    && task.kind === 'verification' && task.status === 'completed'
                    && (task.commandsRun?.length ?? 0) > 0);
                if (verifications.length === 0) {
                    throw new Error(`land refused for ${member.name}: no completed verification task with recorded commandsRun command evidence is associated with this member. There is nothing to re-run in the main workspace, so the merge was not attempted and no task was marked landed. Record the verification commands while completing the verification task, then land again.`);
                }
                const beforeHead = await gitHead(workspace);
                const merge = await landMemberBranch(workspace, stateRoot, fresh.id, member.name);
                if (!merge.ok || merge.commit === undefined) {
                    const conflicts = merge.conflicts !== undefined && merge.conflicts.length > 0 ? ` Conflicting files: ${merge.conflicts.join(', ')}.` : '';
                    throw new Error(`land failed for ${member.name}: ${merge.reason ?? 'unknown merge failure'}.${conflicts} Resolve on the branch or in the main workspace, then land again.`);
                }
                // Zero-trust landing: the member's completed verification claims must
                // hold in the MAIN workspace, not only in the copy they ran in.
                const rollbackOrThrow = async (reason) => {
                    try {
                        await rollbackLand(workspace, beforeHead, merge.commit);
                    }
                    catch (error) {
                        throw new Error(`land for ${member.name} failed: ${reason}. Rollback failed or is unconfirmed; main workspace may still be at ${merge.commit}. Stop landing and inspect Git and team state. ${error instanceof Error ? error.message : String(error)}`);
                    }
                    throw new Error(`land rolled back for ${member.name}: ${reason}. The main workspace was restored to ${beforeHead}; the branch is preserved.`);
                };
                for (const task of verifications) {
                    // The rerun happens in the main tree after the merge, so the cwd is
                    // resolved against the main workspace — `base` is 'workspace' here
                    // even for tasks that ran under the member's worktree copy.
                    const resolved = resolveRerunCwd(workspace, 'workspace', task.rerunCwd ?? fresh.rerunCwd);
                    if (!resolved.ok) {
                        return await rollbackOrThrow(`verification ${task.id} has an unusable rerun cwd (${resolved.reason})`);
                    }
                    let outcomes;
                    try {
                        outcomes = await rerunCommands(resolved.value.dir, task.commandsRun ?? [], fresh.rerunTimeoutMs);
                    }
                    catch (error) {
                        // An unconfirmed process cleanup may still be writing into the tree.
                        // Resetting it now would race that process, so leave Git for inspection.
                        throw new Error(`land for ${member.name} stopped during verification ${task.id}: ${error instanceof Error ? error.message : String(error)}. Main workspace may contain merge ${merge.commit}; stop landing and inspect Git and team state.`);
                    }
                    const bad = outcomes.filter(item => !item.ok);
                    if (bad.length > 0) {
                        return await rollbackOrThrow(`verification ${task.id} failed in the main workspace (${bad.map(item => `"${item.command}" exit=${item.exitCode ?? 'timeout/spawn-failure'}`).join('; ')})`);
                    }
                }
                const at = Date.now();
                let landedTasks = 0;
                for (const task of fresh.tasks) {
                    // Only completed work is landed. A failed or cancelled attempt never
                    // merged into the main line, so stamping landedAt/landedCommit on it
                    // would make downstream status, delivery ledgers and audits believe a
                    // dead attempt is on the mainline and would inflate landed_tasks.
                    if (task.assignee === member.name && task.status === 'completed') {
                        task.landedAt = at;
                        task.landedCommit = merge.commit;
                        landedTasks += 1;
                    }
                }
                try {
                    await writeTeam(stateRoot, fresh);
                }
                catch (error) {
                    // Git is already merged. A failed state write can be partially visible
                    // across a crash or platform-specific fallback, so do not guess that
                    // resetting Git would restore consistency.
                    throw new Error(`land for ${member.name} merged Git at ${merge.commit}, but team state could not be confirmed: ${error instanceof Error ? error.message : String(error)}. Stop landing and reconcile Git HEAD with team task landedCommit before retrying.`);
                }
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
