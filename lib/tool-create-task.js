/**
 * agent_teams_create_task 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { CAPTAIN_KEY, appendWriteLifecycle, assertWritableTeam, normalizeBlankOptionalTaskFields, resumeTeamState, sanitizeReviewAcceptance, sanitizeReviewObjective, taskKindOf, validateCreateTask, withTeamLock, writeTeam } from "./state.js";
import { requireToolPolicy } from "./tool-policies.js";
import { requireCaptain, requireCaptainTeam, requireFreshCaptainTeam, requireMember, stateRootOf, teamLockKey, workspaceOf } from "./tools-guards.js";
import { liveLeadAnchorAgent } from "./tools-lifecycle.js";
import { requireConsultEnvelope, validateTaskToolPolicyDurably } from "./tools-plan.js";
import { policyFitHint, qualityStepHint } from "./tools-quality.js";
import { directoryEntryWithoutSlash } from "./scope-preview.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
export function registerCreateTaskTool(env) {
    const { config, ctx, scheduler } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_create_task',
        description: 'Create a task in your team\'s task list. Use kind=work (default) for research, repository audits and general tasks. kind=review is only a quality gate for an existing implementation/repair task via reviewedTaskId. A host-attested pre-output environment failure can be continued with kind=repair and sourceTaskId, preserving its inScope, acceptance and verify; otherwise repairs still require findings or a failed gate. Every call must include a non-empty subject, including verification and review tasks. Tasks can depend on other tasks (dependencies): a task is only claimable once every dependency is completed. Optionally assign it to a member, who still claims it before working.',
        parameters: {
            subject: { type: 'string', required: true, description: 'Required non-empty title for this task. Never omit it, including for verification or review tasks.' },
            description: { type: 'string', description: 'What needs to be done, in detail.' },
            dependencies: {
                type: 'array',
                items: { type: 'string' },
                description: 'Task ids this task depends on (must be completed before this task can be claimed).',
            },
            assignee: { type: 'string', description: 'Member name when an owner is specified. Omission puts this task in the shared pool; roles, subjects and descriptions do not assign an owner.' },
            kind: {
                type: 'string',
                enum: ['work', 'requirements', 'implementation', 'verification', 'review', 'repair', 'integration'],
                description: 'Explicit task kind. Omission means work with no quality gates, even if the subject says implementation/review. Quality kinds require a contract. An implementation may be planned before requirements passes when its dependency chain includes that requirements task.',
            },
            round: { type: 'number', description: '1-based review / requirements / repair round.' },
            objective: { type: 'string', description: 'Required non-empty objective for quality kinds.' },
            inScope: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative POSIX paths this task may change. For read-only review/verification tasks this is the verdict\'s own declared scope; the judged paths inherited from the reviewed write chain are always included in what the verdict must bind.' },
            outOfScope: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative POSIX paths this task must not change (a write boundary). For read-only review/verification tasks it only bounds writes: it does not shrink the judged paths inherited from the reviewed write chain, which remain the verdict\'s binding scope and must still be readable/capturable. The task\'s own inScope must not overlap outOfScope, and an overlap tailored to the inherited paths is not required.' },
            acceptance: { type: 'array', items: { type: 'string' }, description: 'Acceptance criteria. Required for quality kinds.' },
            verify: { type: 'array', items: { type: 'string' }, description: 'Verification commands. Required for implementation/repair.' },
            verifyWrites: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative paths the verify chain is expected to write. Declared so a command may legitimately touch generated files; coherence-checked against inScope/outOfScope at creation.' },
            rerunCwd: { type: 'string', description: 'Workspace-relative directory the plugin re-runs this task\'s verification commands in (for example a monorepo package). Inherits the team rerun_cwd, then the workspace root. Absolute paths and `..` are rejected.' },
            strictBinding: { type: 'boolean', description: 'Review only: record every byte and require all of it to match, documentation and version metadata included. Use when the documentation itself is the deliverable; the default keeps a later docs/version bump from overturning a code verdict.' },
            deliverables: { type: 'array', items: { type: 'string' }, description: 'Expected deliverable paths or names.' },
            nonGoals: { type: 'array', items: { type: 'string' }, description: 'Explicit non-goals.' },
            reviewedTaskId: { type: 'string', description: 'Existing AgentTeams implementation/repair task id. Required for kind=review; an external repository audit is kind=work.' },
            sourceTaskId: { type: 'string', description: 'Source implementation/artifact. Required for kind=repair.' },
            sourceFindingIds: { type: 'array', items: { type: 'string' }, description: 'Finding ids this repair must close.' },
            sourceGateTaskId: { type: 'string', description: 'Failed verification/integration gate this repair takes over. Use instead of sourceFindingIds when the gate failed without publishing any finding; the gate must exist and be failed.' },
            supersedes: { type: 'array', items: { type: 'string' }, description: 'Cancelled or failed task ids this task replaces. Cancelling a started task and filing a fresh one is legitimate, but record the link here so the trail survives: only cancelled or failed tasks can be superseded.' },
            coverageOf: { type: 'array', items: { type: 'string' }, description: 'User-constraint / goal items this task covers.' },
            resume: { type: 'boolean', description: 'If true, clear halted in the same lock before creating the task.' },
            resumeReason: { type: 'string', description: 'Required non-empty reason when resume=true.' },
            tool_policy: { type: 'string', description: 'Optional owner-declared tool policy id this task narrows its owner to. The task may only select a subset of the member\'s own policy; a widening request is rejected at create/assign/reassign/claim time.' },
            consult_envelope: {
                type: 'object',
                additionalProperties: true,
                properties: {},
                description: 'Optional consult envelope (see docs/consult-envelope-contract.md): references (task ids, optionally "taskId:attempt") are the only evidence the assignee may use, outputSchema declares the result shape, budget.maxTurns bounds how many attempts may run, and optional cancel/trace fields record termination. Validated before anything is persisted; an invalid envelope is refused.',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    task_id: { type: 'string', required: true },
                    subject: { type: 'string', required: true },
                    status: { type: 'string', required: true },
                    kind: { type: 'string', required: true },
                    assignee: { type: 'string' },
                    quality_hint: { type: 'string' },
                    contract_warnings: { type: 'array', items: { type: 'string' } },
                    policy_check: { type: 'string' },
                },
            },
            render: (args, value) => [{
                    type: 'text',
                    text: `Task "${value.subject}" created as ${value.task_id} (status ${value.status}, kind ${value.kind}, ${value.assignee ? `assigned to ${value.assignee}` : 'unassigned shared pool'}).`
                        + (value.quality_hint === undefined ? '' : `\n${value.quality_hint}`)
                        + (value.contract_warnings === undefined ? '' : `\nContract warnings (the task was created; fix these before work starts or a worker will discover them the hard way): ${value.contract_warnings.join('; ')}`)
                        + (value.policy_check === undefined ? '' : `\n${value.policy_check}`),
                }],
        },
        async execute(args, exec) {
            const captain = requireCaptain(exec);
            const workspace = workspaceOf(captain);
            const stateRoot = stateRootOf(workspace, config);
            const team = await requireCaptainTeam(ctx, workspace, config, captain);
            // Some models materialize optional parameters as "" instead of omitting
            // them (issue #105). Normalize blank optional fields to omitted before
            // validation so a blank value can neither be rejected spuriously nor be
            // persisted into team.json, where it would brick the team on reload.
            const input = normalizeBlankOptionalTaskFields(args);
            // A consult envelope is the only way a bounded task can exist; refusing a
            // malformed one here keeps the durable record loadable.
            const consultEnvelope = input.consult_envelope === undefined
                ? undefined
                : requireConsultEnvelope(input.consult_envelope);
            const taskPolicyId = typeof input.tool_policy === 'string' && input.tool_policy.trim() !== ''
                ? input.tool_policy.trim()
                : undefined;
            // A task-level policy must be declared by the owner before any task is
            // persisted; an unknown id fails here so no half-configured row lands.
            if (taskPolicyId !== undefined) {
                requireToolPolicy(config.toolPolicies, taskPolicyId);
            }
            const created = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                const fresh = await requireFreshCaptainTeam(ctx, stateRoot, team.id, captain.id);
                const directoryEntry = directoryEntryWithoutSlash(workspace, input.inScope ?? []);
                if (directoryEntry !== undefined) {
                    throw new Error(`inScope entry "${directoryEntry}" names a directory; write it with a trailing slash ("${directoryEntry}/") so the write capability can be snapshotted before the member starts`);
                }
                const gate = validateCreateTask(fresh, {
                    subject: input.subject,
                    description: input.description,
                    dependencies: input.dependencies,
                    assignee: input.assignee,
                    kind: input.kind,
                    round: input.round,
                    objective: input.objective,
                    inScope: input.inScope,
                    outOfScope: input.outOfScope,
                    acceptance: input.acceptance,
                    verify: input.verify,
                    verifyWrites: input.verifyWrites,
                    rerunCwd: input.rerunCwd,
                    strictBinding: typeof input.strictBinding === 'boolean' ? input.strictBinding : undefined,
                    deliverables: input.deliverables,
                    nonGoals: input.nonGoals,
                    reviewedTaskId: input.reviewedTaskId,
                    sourceTaskId: input.sourceTaskId,
                    sourceFindingIds: input.sourceFindingIds,
                    sourceGateTaskId: input.sourceGateTaskId,
                    supersedes: input.supersedes,
                    coverageOf: input.coverageOf,
                    resume: input.resume,
                    resumeReason: input.resumeReason,
                });
                if (!gate.ok)
                    throw new Error(gate.error ?? 'create_task rejected by quality gates');
                const dependencies = args.dependencies ?? [];
                for (const dependency of dependencies) {
                    if (!fresh.tasks.some((task) => task.id === dependency)) {
                        throw new Error(`dependency "${dependency}" does not exist in team "${fresh.name}"`);
                    }
                }
                if (args.assignee !== undefined && args.assignee !== CAPTAIN_KEY)
                    requireMember(fresh, args.assignee);
                if (fresh.halted === true) {
                    const resumed = resumeTeamState(fresh, args.resumeReason ?? '');
                    if (resumed.status !== 'resumed' || resumed.team === undefined) {
                        throw new Error(resumed.error ?? 'team is halted; call agent_teams_resume or pass resume=true with resumeReason');
                    }
                    fresh.halted = false;
                    fresh.haltedAt = undefined;
                    appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, captain.session), 'agent-teams/team-resumed', {
                        teamId: fresh.id,
                        reason: args.resumeReason ?? '',
                    });
                }
                const kind = gate.kind ?? 'work';
                const objective = kind === 'review' || kind === 'requirements'
                    ? sanitizeReviewObjective(input.objective)
                    : input.objective;
                const acceptance = kind === 'review' || kind === 'requirements'
                    ? sanitizeReviewAcceptance(input.acceptance)
                    : input.acceptance;
                // validateCreateTask normalizes '.' (the explicit root marker); use its
                // value so create_task and amend_task persist the same representation.
                const rerunCwd = gate.task?.rerunCwd ?? input.rerunCwd;
                const task = {
                    scopeSyntax: 'exact-v1',
                    id: `t${fresh.taskSeq + 1}`,
                    subject: args.subject,
                    description: args.description,
                    status: 'pending',
                    assignee: args.assignee,
                    dependencies,
                    attempt: 0,
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                    kind,
                    ...args.round === undefined ? {} : { round: args.round },
                    ...objective === undefined ? {} : { objective },
                    ...input.inScope === undefined ? {} : { inScope: input.inScope },
                    ...input.outOfScope === undefined ? {} : { outOfScope: input.outOfScope },
                    ...acceptance === undefined ? {} : { acceptance },
                    ...input.verify === undefined ? {} : { verify: input.verify },
                    ...input.verifyWrites === undefined ? {} : { verifyWrites: input.verifyWrites },
                    ...rerunCwd === undefined ? {} : { rerunCwd },
                    ...input.strictBinding !== true ? {} : { strictBinding: true },
                    ...gate.warnings === undefined ? {} : { contractWarnings: gate.warnings },
                    ...input.deliverables === undefined ? {} : { deliverables: input.deliverables },
                    ...input.nonGoals === undefined ? {} : { nonGoals: input.nonGoals },
                    ...input.reviewedTaskId === undefined ? {} : { reviewedTaskId: input.reviewedTaskId },
                    ...input.sourceTaskId === undefined ? {} : { sourceTaskId: input.sourceTaskId },
                    ...input.sourceFindingIds === undefined ? {} : { sourceFindingIds: input.sourceFindingIds },
                    ...input.sourceGateTaskId === undefined ? {} : { sourceGateTaskId: input.sourceGateTaskId },
                    ...input.supersedes === undefined ? {} : { supersedes: input.supersedes },
                    ...input.coverageOf === undefined ? {} : { coverageOf: input.coverageOf },
                    ...taskPolicyId === undefined ? {} : { toolPolicy: taskPolicyId },
                    ...consultEnvelope === undefined ? {} : { consultEnvelope },
                };
                // Narrowing against the assigned member is a fresh static check.
                if (task.toolPolicy !== undefined && task.assignee !== undefined) {
                    await validateTaskToolPolicyDurably(ctx, stateRoot, config, captain, fresh, task, 'create', task.assignee);
                }
                fresh.taskSeq += 1;
                if (kind === 'implementation' || kind === 'repair')
                    appendWriteLifecycle(task, 'created', { attempt: 0, owner: task.assignee });
                fresh.tasks.push(task);
                // The durable reader is the primary guard, but persisting a record it
                // would reject takes down every tool for this team on the next read.
                // Validate before the write so a bad create leaves the workspace alone.
                assertWritableTeam(fresh);
                await writeTeam(stateRoot, fresh);
                appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, captain.session), 'agent-teams/task-created', {
                    teamId: fresh.id,
                    taskId: task.id,
                    subject: task.subject,
                    dependencies: task.dependencies,
                    ...task.assignee !== undefined ? { assignee: task.assignee } : {},
                    ...task.kind === undefined ? {} : { kind: task.kind },
                    ...task.round === undefined ? {} : { round: task.round },
                });
                const hint = qualityStepHint(kind, input.subject, input.description, input.reviewedTaskId);
                const assignedMember = task.assignee === undefined
                    ? undefined
                    : fresh.members.find((member) => member.name === task.assignee);
                const policyHint = policyFitHint(assignedMember, kind, input.verify);
                return {
                    task_id: task.id,
                    subject: task.subject,
                    status: task.status,
                    kind: taskKindOf(task),
                    ...task.assignee !== undefined ? { assignee: task.assignee } : {},
                    ...hint === undefined ? {} : { quality_hint: hint },
                    ...gate.warnings === undefined ? {} : { contract_warnings: gate.warnings },
                    ...policyHint === undefined ? {} : { policy_check: policyHint },
                };
            });
            // The task is already persisted; a wake-up failure must not turn a successful create into a tool error.
            try {
                await scheduler.kickTeam(workspace, team.id, await liveLeadAnchorAgent(ctx, team, captain));
            }
            catch (error) {
                ctx.logger.warn(`agent-teams: post-create-task kick failed for "${team.id}": ${String(error)}`);
            }
            return created;
        },
    }));
}
