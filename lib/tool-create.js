/**
 * agent_teams_create 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { appendTeamEvent } from "./events.js";
import { leadIdentityOfAsync, sessionLeadsTeamAsync } from "./lineage.js";
import { createTeamDir, findTeamByParticipant, readTeam, sanitizeKey, withPreflightLedger, withTeamLock, writeTeam } from "./state.js";
import { normalizeRerunDir } from "./quality-gates.js";
import { RERUN_TIMEOUT_MAX_MS, RERUN_TIMEOUT_MIN_MS, resolveRerunTimeout } from "./rerun.js";
import { captainLockKey, requireCaptain, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { liveLeadAnchorAgent } from "./tools-lifecycle.js";
import { isEmptyInlinePlan } from "./tools-plan.js";
import { extractCleanPlan, loadPreflightApproval, loadPreflightDraft } from "./tools-preflight.js";
import { initializeProfileTeam } from "./tools-profile.js";
import { assertGitReady, normalizeWorktreeInclude, readWorktreeInclude } from "./worktree.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
import { join } from 'node:path';
export function registerCreateTool(env) {
    const { config, ctx, scheduler } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_create',
        description: 'Create a team. Use approval=required for a two-phase plan: members and tasks remain unspawned/unclaimed until the user reviews the Web plan and explicitly approves it. Optional profiles expand their configured roster; seed profiles also expand template tasks, while captain profiles leave the graph for the Captain to design. approval=automatic preserves the legacy immediate-execution path.',
        parameters: {
            name: { type: 'string', required: true, description: 'Name for the new team (used as its stable id).' },
            description: { type: 'string', description: 'Team purpose / the goal the team will work on.' },
            profile: { type: 'string', description: 'Optional configured profile name.' },
            plan: {
                type: 'object', additionalProperties: false,
                description: 'Optional complete ordinary-work roster and DAG in one atomic call, instead of separate add_member/create_task rounds. Mutually exclusive with profile. For quality gates use create_task with the explicit quality contract.',
                properties: {
                    members: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                name: { type: 'string', required: true }, role: { type: 'string' },
                                provider: { type: 'string' }, model: { type: 'string' }, reasoning_effort: { type: 'string' },
                                tool_policy: { type: 'string', description: 'Optional owner-declared tool-policy id for this member.' },
                                worktree: { type: 'boolean', description: 'Worktree-isolation teams only: set false to keep this member in the shared main workspace (read-only or shared-state work) instead of giving it a private git copy. Omit to inherit the team. Rejected when the team does not use isolation:"worktree".' },
                                expert: { type: 'string', description: 'Optional Agency expert slug (see agent_teams_find_expert). Its identity and core mission are folded into this member\'s persona. An unknown slug is rejected before the team directory exists.' },
                            } } },
                    tasks: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                id: { type: 'string', required: true, description: 'Local reference used by dependencies in this plan; the result maps it to a durable task id.' },
                                subject: { type: 'string', required: true }, description: { type: 'string' }, assignee: { type: 'string' },
                                dependencies: { type: 'array', items: { type: 'string' } },
                            } } },
                },
            },
            approval: {
                type: 'string',
                enum: ['required', 'automatic'],
                description: 'required stages the plan for explicit user review; automatic starts immediately. Defaults to automatic for API compatibility.',
            },
            rerun_checks: {
                type: 'boolean',
                description: 'Opt-in zero-trust verification: when true, completing a verification task re-runs its commandsRun in the workspace and rejects claims that do not match the actual results. Defaults to off.',
            },
            rerun_cwd: {
                type: 'string',
                description: 'Workspace-relative directory that reruns execute in (for example a monorepo package such as "agent-teams-plugin"). Defaults to the team workspace root. Absolute paths and `..` are rejected; a missing directory fails the completion closed. Per-task overrides use create_task/amend_task rerunCwd.',
            },
            rerun_timeout_ms: {
                type: 'number',
                description: 'Per-command budget in milliseconds for rerun_checks (5000–900000). Defaults to 120000. Raise it for slow but honest checks such as a full `node --test` instead of deleting them from verify, which would shrink what the gate actually re-checks.',
            },
            isolation: {
                type: 'string',
                enum: ['worktree'],
                description: 'Opt-in worktree isolation: members work in independent git copies; results land through agent_teams_land with verification re-run in the main workspace. A member may set worktree:false (inline plan or later add_member) to stay in the shared main workspace for read-only or shared-state work. Requires a git repository with a clean tree. Defaults to off.',
            },
            worktree_include: {
                type: 'array',
                items: { type: 'string' },
                description: 'Workspace-relative gitignored files or directories (for example .env or local generated assets) to copy into every new member copy. Requires isolation:"worktree". Entries from a committed .worktreeinclude file are added too. Entries are copied literally: a directory is cloned recursively, so anything inside it — including secrets — travels with the copy. List only what a member needs to run the work (typically local .env values), never a directory that holds production keys. Large trees such as node_modules are expensive to copy per member.',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    team_id: { type: 'string', required: true },
                    team_name: { type: 'string', required: true },
                    captain_session_id: { type: 'string', required: true },
                    state_dir: { type: 'string', required: true },
                    phase: { type: 'string', required: true },
                    rerun_checks: { type: 'boolean' },
                    rerun_cwd: { type: 'string' },
                    rerun_timeout_ms: { type: 'number' },
                    isolation: { type: 'string' },
                    worktree_include: { type: 'array', items: { type: 'string' } },
                    profile: { type: 'string' },
                    task_planning: { type: 'string' },
                    quality_gates: { type: 'string' },
                    members: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { member_name: { type: 'string', required: true }, member_id: { type: 'string', required: true }, member_role: { type: 'string' }, provider: { type: 'string', required: true }, model: { type: 'string', required: true }, reasoning_effort: { type: 'string' }, tool_policy: { type: 'string' }, expert: { type: 'string' }, status: { type: 'string', required: true } } } },
                    tasks: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { task_id: { type: 'string', required: true }, seed_id: { type: 'string', required: true }, subject: { type: 'string', required: true }, status: { type: 'string', required: true }, kind: { type: 'string' }, assignee: { type: 'string' }, dependencies: { type: 'array', items: { type: 'string' }, required: true } } } },
                },
            },
            render: (args, value) => [{
                    type: 'text',
                    text: (value.phase === 'staged'
                        ? `Team "${value.team_name}" plan created under ${value.state_dir}. It is staged: finish the roster and DAG, then wait for the user to edit and approve it. Do not start or approve it yourself.`
                        : `Team "${value.team_name}" created (id ${value.team_id}) under ${value.state_dir}. You are the captain.`)
                        + (value.rerun_checks === true ? '\nVerification rerun: on — the plugin re-runs verification commands itself; self-reported results are not trusted.' : '')
                        + (value.rerun_cwd === undefined ? '' : `\nVerification rerun cwd: ${value.rerun_cwd === '' ? '.' : value.rerun_cwd} (relative to the team workspace).`)
                        + (value.isolation === 'worktree' ? '\nWorktree isolation: on — members work in independent git copies; land results with agent_teams_land.' : '')
                        + (value.worktree_include === undefined ? '' : `\nWorktree include: ${value.worktree_include.join(', ')} — copied into every new member copy.`)
                        + (value.quality_gates === undefined ? '' : `\nQuality gates: ${value.quality_gates}`)
                        + (value.tasks === undefined ? '' : '\n' + value.tasks.map(task => `${task.task_id} [${task.seed_id}]: ${task.subject}; assignee=${task.assignee ?? 'unassigned'}; dependencies=${task.dependencies.join(',')}`).join('\n')),
                }],
            // The conversation card folds this durable result, and the card cannot
            // reproduce the host's key cleaning for every name (issue #203). Publish
            // the canonical identity instead of letting a client re-derive it.
            presentationMeta: (_args, value) => ({
                team_id: value.team_id,
                team_name: value.team_name,
                captain_session_id: value.captain_session_id,
                phase: value.phase,
                ...value.members === undefined ? {} : {
                    members: value.members.map(member => ({
                        id: member.member_id,
                        name: member.member_name,
                        role: member.member_role ?? '',
                        status: member.status,
                    })),
                },
            }),
        },
        async execute(args, exec) {
            const captain = requireCaptain(exec);
            const workspace = workspaceOf(captain);
            const stateRoot = stateRootOf(workspace, config);
            const teamName = args.name.trim();
            if (teamName === '')
                throw new Error('team name must not be empty');
            const teamId = sanitizeKey(teamName);
            // Isolation is a physical precondition, checked before anything is written.
            if (args.isolation === 'worktree')
                await assertGitReady(workspace);
            if (args.worktree_include !== undefined && args.isolation !== 'worktree')
                throw new Error('worktree_include is only available with isolation:"worktree"');
            const worktreeInclude = args.isolation === 'worktree'
                ? normalizeWorktreeInclude(workspace, stateRoot, [
                    ...await readWorktreeInclude(workspace),
                    ...args.worktree_include ?? [],
                ])
                : [];
            const staged = args.approval === 'required';
            const approved = await loadPreflightApproval(stateRoot, captain.id);
            const outstandingDraft = await loadPreflightDraft(stateRoot, captain.id);
            if (approved !== undefined && (!staged || extractCleanPlan(args.description) !== approved.plan || args.plan !== undefined || args.profile !== undefined))
                throw new Error('create payload does not exactly match the user-approved preflight plan; use approval=required, preserve the exact clean plan text as description, and omit unreviewed profile/inline-plan payloads');
            if (outstandingDraft !== undefined && approved === undefined)
                throw new Error('preflight plan requires explicit user approval via agent_teams_preflight_discuss before any team create; automatic create is not a fallback');
            // Some models materialize optional parameters as "" instead of omitting
            // them (issue #99). The profile is optional, so treat a blank value
            // exactly like an omitted one instead of failing every create call.
            const profileName = args.profile !== undefined && args.profile.trim() !== ''
                ? args.profile.trim()
                : undefined;
            // Gateways materialize the optional `plan` object the same way (issue
            // #234): an empty shell carries no roster, so it is an omitted plan and
            // the profile / inline-plan exclusion below stays untouched.
            const inlinePlan = args.plan !== undefined && !isEmptyInlinePlan(args.plan) ? args.plan : undefined;
            if (profileName !== undefined && inlinePlan !== undefined)
                throw new Error('choose either a configured profile or an inline plan');
            // Validate the rerun directory BEFORE anything is written: a rejected
            // create must not leave a team directory (or an empty state) behind
            // (WORK-ORDER F7). An explicit empty value is refused instead of being
            // read as the root (T1.4): "no directory" and "the workspace root" are
            // easy to confuse, and once persisted the difference is invisible.
            let rerunCwdPatch;
            if (args.rerun_cwd !== undefined) {
                if (args.rerun_cwd.trim() === '') {
                    throw new Error('rerun_cwd is invalid: pass "." (or omit it) to use the team workspace root; an empty string is not a directory');
                }
                const resolved = normalizeRerunDir(args.rerun_cwd);
                if (!resolved.ok)
                    throw new Error(`rerun_cwd is invalid: ${resolved.reason}`);
                // '.' is the explicit root marker; persisting it keeps "asked for the
                // root" distinguishable from "never asked" on the durable record.
                rerunCwdPatch = resolved.relative === '' ? '.' : resolved.relative;
            }
            // Validate the rerun_timeout budget BEFORE anything is written. A rejected
            // create must not leave a team directory (or an empty state) behind.
            const rerunTimeoutMs = args.rerun_timeout_ms !== undefined
                ? resolveRerunTimeout(args.rerun_timeout_ms)
                : undefined;
            if (args.rerun_timeout_ms !== undefined && rerunTimeoutMs !== args.rerun_timeout_ms) {
                throw new Error(`rerun_timeout_ms is out of range: ${String(args.rerun_timeout_ms)} (accepted ${RERUN_TIMEOUT_MIN_MS}–${RERUN_TIMEOUT_MAX_MS} ms)`);
            }
            const created = await withTeamLock(captainLockKey(stateRoot, captain.id), async () => {
                const current = await findTeamByParticipant(stateRoot, captain.id, await leadIdentityOfAsync(ctx, captain.session));
                if (current !== undefined) {
                    const leads = await sessionLeadsTeamAsync(ctx, current, captain.id);
                    const relationship = leads ? 'lead' : 'belong to';
                    const guidance = leads
                        ? 'Use agent_teams_status and continue the existing team. Do not delete and recreate it merely to continue work. End it only when the user explicitly wants a separate new team.'
                        : 'Continue your assigned member work and report to your captain; do not create a separate team.';
                    throw new Error(`you already ${relationship} team "${current.name}" (id ${current.id}). ${guidance}`);
                }
                return withTeamLock(teamLockKey(stateRoot, teamId), async () => {
                    const existing = await readTeam(stateRoot, teamId);
                    if (existing !== undefined) {
                        throw new Error(`team id "${teamId}" is taken by another captain —pick a different team name`);
                    }
                    let created;
                    if (profileName === undefined && inlinePlan === undefined) {
                        const state = {
                            name: teamName,
                            id: teamId,
                            description: args.description,
                            captainSessionId: captain.id,
                            createdAt: Date.now(),
                            members: [],
                            tasks: [],
                            taskSeq: 0,
                            ...staged ? { phase: 'staged', planReviewState: 'awaiting_review' } : {},
                        };
                        await createTeamDir(stateRoot, state);
                        created = { committed: true, state };
                    }
                    else {
                        created = await initializeProfileTeam({
                            ctx,
                            config,
                            memberSelections: env.memberSelections,
                            captain,
                            exec,
                            stateRoot,
                            teamName,
                            teamId,
                            profileName: profileName ?? 'inline-plan',
                            inlinePlan,
                            isolation: args.isolation,
                            description: args.description,
                            staged,
                        });
                    }
                    // Opt-in flags apply to both creation paths (bare and profile/inline).
                    // Apply them inside the team queue so a concurrent creator/editor
                    // cannot be overwritten by a stale post-create object. The first kick
                    // happens only after this callback returns, so no member can act yet.
                    let flagsChanged = false;
                    if (args.rerun_checks === true && created.state.rerunChecks !== true) {
                        created.state.rerunChecks = true;
                        flagsChanged = true;
                    }
                    if (args.isolation === 'worktree' && created.state.isolation !== 'worktree') {
                        created.state.isolation = 'worktree';
                        flagsChanged = true;
                    }
                    if (args.rerun_timeout_ms !== undefined) {
                        if (created.state.rerunTimeoutMs !== rerunTimeoutMs) {
                            created.state.rerunTimeoutMs = rerunTimeoutMs;
                            flagsChanged = true;
                        }
                    }
                    if (rerunCwdPatch !== undefined) {
                        if (created.state.rerunCwd !== rerunCwdPatch) {
                            created.state.rerunCwd = rerunCwdPatch;
                            flagsChanged = true;
                        }
                    }
                    if (worktreeInclude.length > 0 && created.state.isolationInclude === undefined) {
                        created.state.isolationInclude = worktreeInclude;
                        flagsChanged = true;
                    }
                    if (flagsChanged)
                        await writeTeam(stateRoot, created.state);
                    return created;
                });
            });
            if (created.committed) {
                try {
                    await scheduler.kickTeam(workspace, created.state.id, await liveLeadAnchorAgent(ctx, created.state, captain));
                }
                catch (error) {
                    ctx.logger.warn(`agent-teams: post-create kick failed for "${created.state.id}": ${String(error)}`);
                }
                try {
                    appendTeamEvent(ctx, captain.session, 'agent-teams/team-created', {
                        teamId: created.state.id,
                        captainSessionId: captain.id,
                        name: created.state.name,
                        ...created.state.description !== undefined ? { description: created.state.description } : {},
                        ...created.state.profile?.name === undefined ? {} : { profile: created.state.profile.name },
                    });
                    for (const member of created.state.members) {
                        appendTeamEvent(ctx, captain.session, 'agent-teams/member-added', {
                            teamId: created.state.id,
                            memberId: member.id,
                            name: member.name,
                            ...member.role === undefined ? {} : { role: member.role },
                        });
                    }
                    for (const task of created.state.tasks) {
                        appendTeamEvent(ctx, captain.session, 'agent-teams/task-created', {
                            teamId: created.state.id,
                            taskId: task.id,
                            subject: task.subject,
                            dependencies: task.dependencies,
                            ...task.assignee === undefined ? {} : { assignee: task.assignee },
                        });
                    }
                }
                catch (error) {
                    ctx.logger.warn(`agent-teams: post-create events failed for "${created.state.id}": ${String(error)}`);
                }
            }
            const persisted = await readTeam(stateRoot, created.state.id).catch(() => undefined);
            const snapshot = persisted ?? created.state;
            if (staged && approved !== undefined) {
                await withPreflightLedger(stateRoot, captain.id, ledger => {
                    delete ledger.approvals[captain.id];
                    delete ledger.drafts[captain.id];
                });
            }
            if (snapshot.profile === undefined && inlinePlan === undefined) {
                return {
                    team_id: snapshot.id,
                    team_name: snapshot.name,
                    captain_session_id: snapshot.captainSessionId,
                    state_dir: join(stateRoot, snapshot.id),
                    phase: snapshot.phase ?? 'running',
                    ...snapshot.rerunChecks === true ? { rerun_checks: true } : {},
                    ...snapshot.rerunCwd === undefined ? {} : { rerun_cwd: snapshot.rerunCwd },
                    ...snapshot.rerunTimeoutMs === undefined ? {} : { rerun_timeout_ms: snapshot.rerunTimeoutMs },
                    ...snapshot.isolation === undefined ? {} : { isolation: snapshot.isolation },
                    ...snapshot.isolationInclude === undefined ? {} : { worktree_include: snapshot.isolationInclude },
                    // A bare team carries no profile: no protocol excerpt reaches its
                    // members, and every task it creates defaults to kind=work. Say it
                    // once, at creation, instead of letting 17 ungated tasks later read
                    // as finished work — that is what the last two days of usage did.
                    quality_gates: 'off: this team has no profile, so every task defaults to kind=work and nothing binds evidence. Pass kind=requirements/implementation/verification/review/repair/integration on agent_teams_create_task when the work changes files.',
                };
            }
            return {
                team_id: snapshot.id,
                team_name: snapshot.name,
                captain_session_id: snapshot.captainSessionId,
                state_dir: join(stateRoot, snapshot.id),
                phase: snapshot.phase ?? 'running',
                ...snapshot.rerunChecks === true ? { rerun_checks: true } : {},
                ...snapshot.rerunTimeoutMs === undefined ? {} : { rerun_timeout_ms: snapshot.rerunTimeoutMs },
                ...snapshot.isolation === undefined ? {} : { isolation: snapshot.isolation },
                ...snapshot.isolationInclude === undefined ? {} : { worktree_include: snapshot.isolationInclude },
                ...snapshot.profile === undefined ? {} : { profile: snapshot.profile.name },
                task_planning: snapshot.profile?.taskPlanning ?? 'seed',
                members: snapshot.members.map((member) => ({
                    member_name: member.name,
                    member_id: member.id,
                    ...member.role === undefined ? {} : { member_role: member.role },
                    provider: member.provider ?? '',
                    model: member.model ?? '',
                    ...member.reasoningEffort === undefined ? {} : { reasoning_effort: member.reasoningEffort },
                    ...member.toolPolicy === undefined ? {} : { tool_policy: member.toolPolicy },
                    ...member.expert === undefined ? {} : { expert: member.expert },
                    status: member.status,
                })),
                tasks: snapshot.tasks.map((task) => ({
                    task_id: task.id,
                    seed_id: task.profileSeedId ?? '',
                    subject: task.subject,
                    status: task.status,
                    ...task.kind === undefined ? {} : { kind: task.kind },
                    ...task.assignee === undefined ? {} : { assignee: task.assignee },
                    dependencies: task.dependencies,
                })),
            };
        },
    }));
}
