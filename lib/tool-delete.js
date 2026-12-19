/**
 * agent_teams_delete 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { archiveSummaryMarkdown } from "./archive-summary.js";
import { cleanupTeamWorktrees, removeWorktreeTeamDir } from "./worktree.js";
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { archiveTeamDir, discardMailboxMessages, invalidateTaskAttempt, readUnreadMailbox, recordRetiredMemberIds, withTeamLock, writeArchivedSummary, writeTeam } from "./state.js";
import { requireCaptain, requireCaptainTeam, requireFreshCaptainTeam, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { memberOperationParent, stopTeamMemberActivations } from "./tools-lifecycle.js";
import { TERMINAL_TASK_STATUSES } from "./types.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
import { relative, join, sep } from 'node:path';
export function registerDeleteTool(env) {
    const { config, ctx } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_delete',
        description: 'End and archive your team: interrupts members and moves the current tasks and mailboxes out of active state for later inspection. Use when the work is done or explicitly abandoned. Previous archive generations are retained; no automatic history cleanup.',
        parameters: {},
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    deleted: { type: 'boolean', required: true },
                    team_name: { type: 'string', required: true },
                    archive_generation: { type: 'string' },
                    archive_warning: { type: 'string' },
                    summary_path: { type: 'string' },
                    kept_branches: { type: 'array', items: { type: 'string' } },
                    worktree_cleanup: { type: 'string', enum: ['deleted', 'skipped', 'failed'] },
                    worktree_cleanup_path: { type: 'string' },
                    worktree_cleanup_reason: { type: 'string' },
                },
            },
            render: (args, value) => [{
                    type: 'text',
                    text: `Team "${value.team_name}" ended and archived.${value.archive_warning === undefined ? '' : `\nArchive warning: ${value.archive_warning}`}${value.summary_path === undefined ? '' : `\nArchive summary: ${value.summary_path}`}${value.kept_branches === undefined ? '' : `\nUnmerged worktree branches preserved: ${value.kept_branches.join(', ')}`}${value.worktree_cleanup === undefined ? '' : `\nWorktree copies: ${value.worktree_cleanup} (${value.worktree_cleanup_path ?? 'unknown path'})${value.worktree_cleanup_reason === undefined ? '' : ` — ${value.worktree_cleanup_reason}`}`}`,
                }],
        },
        async execute(_args, exec) {
            const captain = requireCaptain(exec);
            const workspace = workspaceOf(captain);
            const stateRoot = stateRootOf(workspace, config);
            const team = await requireCaptainTeam(ctx, workspace, config, captain);
            const members = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                const fresh = await requireFreshCaptainTeam(ctx, stateRoot, team.id, captain.id);
                // Include previously removed members so deleting a pre-fix team also
                // retires durable catalog entries left behind by remove_member.
                const roster = fresh.members.map(member => ({ ...member }));
                for (const member of fresh.members) {
                    await discardMailboxMessages(stateRoot, fresh.id, member.name, (await readUnreadMailbox(stateRoot, fresh.id, member.name)).map(message => message.id));
                    if (member.status === 'removed')
                        continue;
                    member.status = 'removed';
                    for (const task of fresh.tasks) {
                        if (task.assignee === member.name && !TERMINAL_TASK_STATUSES.includes(task.status))
                            invalidateTaskAttempt(task);
                    }
                }
                await writeTeam(stateRoot, fresh);
                return roster;
            });
            await recordRetiredMemberIds(stateRoot, members.map(member => member.id));
            await stopTeamMemberActivations(ctx, await memberOperationParent(ctx, team, captain), members, exec.signal);
            // Worktree cleanup before the directory moves: merged copies are removed,
            // unmerged branches are never deleted — the human decides their fate.
            let keptBranches = [];
            if (team.isolation === 'worktree') {
                const cleanup = await cleanupTeamWorktrees(workspace, stateRoot, team.id).catch(() => ({ removed: [], kept: [] }));
                keptBranches = cleanup.kept;
            }
            const archived = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                const fresh = await requireFreshCaptainTeam(ctx, stateRoot, team.id, captain.id);
                appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, captain.session), 'agent-teams/team-deleted', {
                    teamId: fresh.id,
                });
                // Archive, not delete: tasks (with their dependency graph) and the
                // mailboxes stay on disk for later review and dependency rebuilds.
                const location = await archiveTeamDir(stateRoot, fresh.id);
                return { team: fresh, location };
            });
            // The digest is a convenience: an archive that already moved must not be
            // reported as failed because its summary could not be written.
            const archivePath = relative(stateRoot, join(archived.location.stateRoot, archived.team.id)).split(sep).join('/');
            const summaryBody = archiveSummaryMarkdown(archived.team, new Date(), { path: archivePath, generation: archived.location.generation })
                + (keptBranches.length === 0 ? '' : `\n\n## Preserved worktree branches\n\n${keptBranches.map(branch => `- ${branch}`).join('\n')}\n\nThese branches were NOT removed. Some may already be merged but retain locked, modified or unproven copies. Inspect each branch and its copy before deciding whether to merge or delete anything.\n`);
            const summaryPath = await writeArchivedSummary(stateRoot, archived.team.id, summaryBody, archived.location.generation)
                .catch(() => undefined);
            // The archive has already moved the team. A worktree copy that survived
            // cleanup is reported, never allowed to turn a successful delete into a
            // failure — the copy is the leftover, not the team record.
            //
            // Deletion runs inside the team lock even though the record is archived:
            // a mutation that was already queued when the archive committed (a
            // claim, a completion) must finish before anything recursively removes
            // the copies it may be writing into. The key is free afterwards, so
            // holding it across a slow remove costs nothing.
            const worktreeCleanup = team.isolation === 'worktree'
                ? await withTeamLock(teamLockKey(stateRoot, team.id), () => removeWorktreeTeamDir(workspace, stateRoot, team.id))
                : undefined;
            return {
                deleted: true,
                team_name: team.name,
                archive_generation: archived.location.generation,
                ...archived.location.commitMarkerWarning === undefined ? {} : { archive_warning: archived.location.commitMarkerWarning },
                ...summaryPath === undefined ? {} : { summary_path: summaryPath },
                ...keptBranches.length === 0 ? {} : { kept_branches: keptBranches },
                ...worktreeCleanup === undefined ? {} : {
                    worktree_cleanup: worktreeCleanup.status,
                    worktree_cleanup_path: worktreeCleanup.path,
                },
                ...worktreeCleanup?.reason === undefined ? {} : { worktree_cleanup_reason: worktreeCleanup.reason },
            };
        },
    }));
}
