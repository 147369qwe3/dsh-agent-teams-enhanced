/**
 * agent_teams_land：worktree 隔离的落地工序（阶段四①）。
 * 把成员分支合回主工作区，并在主树重跑该成员已完成的 verification 证据；
 * 任何一步失败都不算落地：冲突中止合并，验收失败回滚合并，分支始终保留。
 */
import { taskEvidenceError } from "./qg-create-completion.js";
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { resolveRerunCwd, rerunCommands } from "./rerun.js";
import { withTeamLock, writeTeam } from "./state.js";
import { requireCaptain, requireCaptainTeam, requireFreshCaptainTeam, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { gitHead, inspectLandState, landMemberBranch, rollbackLand } from "./worktree.js";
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
function landInspectionReport(memberName, inspection) {
    const base = `member=${memberName} state=${inspection.state} HEAD=${inspection.head}`;
    switch (inspection.state) {
        case 'NO_MERGE':
            return `${base}. No land merge is on HEAD and no landedCommit is stamped: this member's work is not landed. Fix any outstanding branch work, then land normally.`;
        case 'LANDED_CONFIRMED':
            return `${base} landMerge=${inspection.landMerge ?? 'unknown'}. Already landed and stamped (${inspection.stamped.length} task(s)). Re-landing is refused; do not merge this branch again.`;
        case 'MERGED_UNSTAMPED':
        case 'MERGED_PARTIAL':
            return `${base} landMerge=${inspection.landMerge ?? 'unknown'}. Reconciliation required: a land merge is on HEAD but ${inspection.unstamped.length} completed task(s) have no landedCommit (${inspection.unstamped.join(', ') || 'none'}). Do not reset, re-merge, or stamp automatically. Inspect with 'git show ${inspection.landMerge ?? '<merge>'}' and 'git status --short', then decide manually.`;
        case 'HEAD_DIVERGED':
            return `${base} landMerge=${inspection.landMerge ?? 'unknown'}. Reconciliation required: ${inspection.detail}. Do not reset, stash, or check out; inspect 'git reflog' and the task ledger, then decide manually.`;
        default:
            return `${base}. ${inspection.detail}`;
    }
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
                // Read-only reconciliation gate, before any merge. HEAD alone proves
                // neither "landed" nor "not landed": a land merge may reach HEAD while
                // its ledger write is interrupted, and a stamp may point at a commit
                // HEAD no longer contains. Classify the ledger+Git pair first; only a
                // clean NO_MERGE proceeds to the normal land flow. Uncertain states must
                // never be auto-reset, auto-stamped, or re-merged.
                const inspection = await inspectLandState(workspace, fresh.id, member.name, fresh.tasks, fresh.landCohorts ?? []);
                if (inspection.state === 'LANDED_CONFIRMED') {
                    throw new Error(`land refused for ${member.name}: already landed at ${inspection.landMerge ?? inspection.stamped.join(', ')}. Git HEAD already contains this member's land merge and the ledger is stamped; re-landing would create a second merge and contradict the ledger. To add new work, make a new commit and land explicitly.`);
                }
                if (inspection.state === 'MERGED_UNSTAMPED' || inspection.state === 'MERGED_PARTIAL' || inspection.state === 'HEAD_DIVERGED') {
                    throw new Error(`land refused for ${member.name}: reconciliation required. ${inspection.detail}. Git and the task ledger disagree; do not reset, re-merge, or stamp automatically. Inspect Git and team state manually (git show / git status / git reflog) and reconcile before retrying.`);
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
                // Fail-closed before merging: a land merge is only meaningful when it
                // stamps at least one completed task of this member. Merging with nothing
                // to stamp would put code on the mainline that no ledger row records —
                // and an empty cohort, if persisted, is rejected by the durable reader
                // and makes the whole team unreadable.
                const stampable = fresh.tasks.filter(task => task.assignee === member.name && task.status === 'completed' && task.landedCommit === undefined);
                if (stampable.length === 0) {
                    throw new Error(`land refused for ${member.name}: no completed task is assigned to this member, so the merge would land code that no ledger row records as landed. Complete the implementing task first, then land.`);
                }
                for (const verification of verifications) {
                    // RerunOutcome.ok means "matches the claim", including expected
                    // failure. Landing requires positive evidence, not just agreement.
                    const error = taskEvidenceError(verification);
                    if (error !== undefined || verification.commandsRun?.some(command => command.status !== 'passed'
                        || command.exitCode !== undefined && command.exitCode !== 0)) {
                        throw new Error(`land refused for ${member.name}: invalid verification evidence on ${verification.id} (${error ?? 'every verification command must be passed with a zero exit code'}). No merge was attempted.`);
                    }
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
                    const bad = outcomes.filter(item => !item.ok || item.exitCode !== 0);
                    if (bad.length > 0) {
                        return await rollbackOrThrow(`verification ${task.id} failed in the main workspace (${bad.map(item => `"${item.command}" exit=${item.exitCode ?? 'timeout/spawn-failure'}`).join('; ')})`);
                    }
                }
                const at = Date.now();
                let landedTasks = 0;
                const landedIds = [];
                for (const task of fresh.tasks) {
                    // Preserve previous landed stamps; each cohort records only newly landed tasks.
                    // Only completed work is landed. A failed or cancelled attempt never
                    // merged into the main line, so stamping landedAt/landedCommit on it
                    // would make downstream status, delivery ledgers and audits believe a
                    // dead attempt is on the mainline and would inflate landed_tasks.
                    if (task.assignee === member.name && task.status === 'completed' && task.landedCommit === undefined) {
                        task.landedAt = at;
                        task.landedCommit = merge.commit;
                        landedIds.push(task.id);
                        landedTasks += 1;
                    }
                }
                // Persist the exact cohort this merge stamped, in the same durable write
                // as the ledger stamps. The reconciler reads this instead of guessing the
                // boundary from timestamps or task-id order. A stampable task is
                // guaranteed above, so the cohort is never empty.
                if (landedIds.length > 0) {
                    fresh.landCohorts = [...(fresh.landCohorts ?? []), { commit: merge.commit, taskIds: landedIds }];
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
    // Read-only companion to agent_teams_land. It classifies the ledger+Git pair
    // and renders operator guidance, but never merges, resets, or stamps. Its
    // whole point is to make an uncertain landing diagnosable without acting on
    // it, so it takes no team lock and writes nothing at all.
    ctx.tools.register(defineTool({
        name: 'agent_teams_land_status',
        description: 'Worktree-isolation teams only: read-only classification of whether a member\'s work is landed. Reports one of NO_MERGE, LANDED_CONFIRMED, MERGED_UNSTAMPED, MERGED_PARTIAL, HEAD_DIVERGED, LEDGER_UNREADABLE, plus the HEAD and land-merge commits, stamped/unstamped task counts, and manual-reconciliation guidance. Writes nothing and never merges, resets, or stamps.',
        parameters: {
            member: { type: 'string', required: true, description: 'Member name whose land state should be inspected.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    member: { type: 'string', required: true },
                    state: { type: 'string', required: true },
                    head: { type: 'string', required: true },
                    land_merge: { type: 'string', required: true },
                    stamped_tasks: { type: 'number', required: true },
                    unstamped_tasks: { type: 'number', required: true },
                    report: { type: 'string', required: true },
                },
            },
            render: (_args, value) => [{ type: 'text', text: value.report }],
        },
        async execute(args, exec) {
            const captain = requireCaptain(exec);
            const workspace = workspaceOf(captain);
            const stateRoot = stateRootOf(workspace, config);
            const memberName = args.member.trim();
            if (memberName === '')
                throw new Error('member must not be empty');
            let team;
            try {
                team = await requireCaptainTeam(ctx, workspace, config, captain);
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (/not leading any team/u.test(message))
                    throw error;
                return {
                    member: memberName,
                    state: 'LEDGER_UNREADABLE',
                    head: '',
                    land_merge: '',
                    stamped_tasks: 0,
                    unstamped_tasks: 0,
                    report: `member=${memberName} state=LEDGER_UNREADABLE. Team state could not be read, so land state cannot be classified: ${message}. Do not land or reconcile; fix the team state first.`,
                };
            }
            if (team.isolation !== 'worktree') {
                throw new Error('this team does not use worktree isolation; land state is not applicable');
            }
            let inspection;
            try {
                inspection = await inspectLandState(workspace, team.id, memberName, team.tasks, team.landCohorts ?? []);
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                return {
                    member: memberName,
                    state: 'LEDGER_UNREADABLE',
                    head: '',
                    land_merge: '',
                    stamped_tasks: 0,
                    unstamped_tasks: 0,
                    report: `member=${memberName} state=LEDGER_UNREADABLE. Land state could not be inspected: ${message}. Nothing was changed.`,
                };
            }
            return {
                member: memberName,
                state: inspection.state,
                head: inspection.head,
                land_merge: inspection.landMerge ?? '',
                stamped_tasks: inspection.stamped.length,
                unstamped_tasks: inspection.unstamped.length,
                report: landInspectionReport(memberName, inspection),
            };
        },
    }));
}
