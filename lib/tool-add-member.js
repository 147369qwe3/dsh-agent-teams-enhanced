/**
 * agent_teams_add_member 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { createMemberCapabilitySnapshot } from "./capability-snapshot.js";
import { appendTeamEvent, captainSessionOf } from "./events.js";
import { resolveExpert } from "./experts.js";
import { resolveMemberLlmSelection, validateMemberLlmSelections } from "./members.js";
import { CAPTAIN_KEY, readTeam, sanitizeKey, withTeamLock, writeTeam } from "./state.js";
import { requireCaptain, requireCaptainTeam, requireFreshCaptainTeam, stateRootOf, teamLockKey, trimmedOptional, workspaceOf } from "./tools-guards.js";
import { liveLeadAnchorAgent } from "./tools-lifecycle.js";
import { memberToolSelection } from "./tools-plan.js";
import { sanitizeMemberName } from "./worktree.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
export function registerAddMemberTool(env) {
    const { config, ctx, scheduler } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_add_member',
        description: 'Add a member to the team roster. Adding a name a removed member used revives that record (same row and history, fields taken from this call) instead of creating a duplicate. Planning and idle roster rows do not call a model. After approval, the member session starts with its first ready task or explicit message and remains durable for later work.',
        parameters: {
            name: { type: 'string', required: true, description: 'Unique member name inside the team. A name that only a removed member used revives that member instead of being refused.' },
            role: { type: 'string', description: 'Role of the member (e.g. researcher, engineer, reviewer).' },
            provider: { type: 'string', description: 'Optional LLM provider route. Use only when the user explicitly requests a different provider; requires model. Omit to use the configured member route (memberLlmProvider/memberModel) or the captain\'s current route.' },
            model: { type: 'string', description: 'Optional model override (used verbatim, including any "/" in the id). Omit for the configured memberModel default (paired with memberLlmProvider when set) or the captain\'s current model.' },
            reasoning_effort: { type: 'string', description: 'Optional reasoning effort override: one of the target model\'s supported effort ids, or "default" to force its default. When omitted, the captain\'s effort is inherited only for the same provider/model; a changed route uses the target default.' },
            executionPrompt: { type: 'string', description: 'Optional member-specific execution prompt. It remains editable while staged.' },
            tool_policy: { type: 'string', description: 'Optional id of a tool policy declared by the deployment owner (config toolPolicies). It restricts which global tools this member sees and may invoke: a policy allow-list also keeps the four coordination tools, and captain-only tools can never be reopened. Omit for the unchanged default tool set.' },
            worktree: { type: 'boolean', description: 'Worktree-isolation teams only: set false to keep this member in the team\'s shared main workspace instead of creating a private git copy — use it for read-only or shared-state work. Omit to inherit the team (a private copy per member). A team without isolation:"worktree" rejects the flag.' },
            expert: { type: 'string', description: 'Optional Agency expert slug (search with agent_teams_find_expert). Its identity and core mission are folded into this member\'s persona when it runs. An unknown slug is rejected instead of silently ignored.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    member_name: { type: 'string', required: true },
                    member_id: { type: 'string', required: true },
                    provider: { type: 'string', required: true },
                    model: { type: 'string', required: true },
                    reasoning_effort: { type: 'string' },
                    tool_policy: { type: 'string' },
                    expert: { type: 'string' },
                    worktree: { type: 'boolean' },
                    status: { type: 'string', required: true },
                    phase: { type: 'string', required: true },
                },
            },
            render: (args, value) => [{
                    type: 'text',
                    text: (value.phase === 'staged'
                        ? `Member "${value.member_name}" added to the staged roster (${value.provider}/${value.model}); no child was spawned.`
                        : `Member "${value.member_name}" added (session ${value.member_id || 'starts with first ready task'}, ${value.provider}/${value.model}${value.reasoning_effort === undefined ? '' : `, reasoning ${value.reasoning_effort}`}, status ${value.status}).`)
                        + (value.tool_policy === undefined ? '' : ` Tool policy "${value.tool_policy}" applies to this member.`)
                        + (value.worktree === false ? ' This member runs in the shared main workspace (no private copy).' : ''),
                }],
        },
        async execute(args, exec) {
            const captain = requireCaptain(exec);
            const workspace = workspaceOf(captain);
            const stateRoot = stateRootOf(workspace, config);
            const team = await requireCaptainTeam(ctx, workspace, config, captain);
            const created = await withTeamLock(teamLockKey(stateRoot, team.id), async () => {
                const fresh = await requireFreshCaptainTeam(ctx, stateRoot, team.id, captain.id);
                const memberName = sanitizeMemberName(args.name);
                const memberKey = sanitizeKey(memberName);
                if (memberKey === CAPTAIN_KEY) {
                    throw new Error(`member name "${args.name}" is reserved for the captain`);
                }
                // A retired row keeps its name. Adding that same name again revives the
                // record instead of minting an unreadable `<name>-v2` for the same role:
                // the team ledger then still reads as the story of one member. An active
                // duplicate is still refused — two live members must never share a name.
                const previous = fresh.members.find((candidate) => sanitizeKey(candidate.name) === memberKey);
                if (previous?.stopping === true) {
                    throw new Error(`member "${args.name}" is still stopping; retry remove_member to confirm its old activation drained before reviving the name`);
                }
                if (previous !== undefined && previous.status !== 'removed') {
                    throw new Error(`member name "${args.name}" has already been used in team "${fresh.name}"`);
                }
                if (fresh.members.filter((candidate) => candidate.status !== 'removed').length >= config.maxMembers) {
                    throw new Error(`team "${fresh.name}" is at its member cap (${config.maxMembers})`);
                }
                // The flag only has meaning where copies exist; reject it instead of
                // storing a value dispatch would silently ignore.
                if (args.worktree !== undefined && fresh.isolation !== 'worktree') {
                    throw new Error(args.worktree === false
                        ? 'worktree:false is only available on a worktree-isolation team; without isolation every member already runs in the shared main workspace'
                        : 'worktree:true requires a team created with isolation:"worktree"; this team has no member copies');
                }
                const selection = await resolveMemberLlmSelection(ctx, captain, {
                    provider: trimmedOptional(args.provider),
                    model: trimmedOptional(args.model),
                    defaultModel: config.memberModel,
                    defaultProvider: config.memberLlmProvider,
                    reasoningEffort: trimmedOptional(args.reasoning_effort),
                    fallback: config.fallback,
                }, exec.signal);
                const toolSelection = memberToolSelection(config, captain, trimmedOptional(args.tool_policy));
                const expert = trimmedOptional(args.expert);
                // Fail closed before the roster write: a slug that does not resolve
                // would otherwise produce a member that only looks specialized.
                if (expert !== undefined)
                    resolveExpert(expert);
                const member = {
                    id: '',
                    name: memberName,
                    role: args.role,
                    ...args.worktree === undefined ? {} : { worktree: args.worktree },
                    provider: selection.provider,
                    model: selection.model,
                    reasoningEffort: selection.reasoningEffort,
                    ...selection.fallback === undefined ? {} : { fallback: selection.fallback },
                    executionPrompt: trimmedOptional(args.executionPrompt),
                    ...toolSelection,
                    ...expert === undefined ? {} : { expert },
                    joinedAt: Date.now(),
                    status: 'idle',
                };
                // Creation-time evidence only: later spawn/fallback activity never rewrites it.
                member.capabilitySnapshot = createMemberCapabilitySnapshot(member);
                await validateMemberLlmSelections(ctx, [selection], exec.signal);
                // Reviving replaces the retired row in place: same name, same join
                // history, every editable field taken from this call, so the stored row
                // is exactly what a fresh add would have produced. The durable child id
                // stays empty — the retired session must never be resumed (it is on the
                // deny list) and the next dispatch starts a new one.
                const stored = previous === undefined
                    ? member
                    : { ...member, name: previous.name, joinedAt: previous.joinedAt, revivedAt: Date.now() };
                if (previous === undefined)
                    fresh.members.push(stored);
                else
                    fresh.members[fresh.members.indexOf(previous)] = stored;
                await writeTeam(stateRoot, fresh);
                appendTeamEvent(ctx, captainSessionOf(ctx, fresh.captainSessionId, captain.session), 'agent-teams/member-added', {
                    teamId: fresh.id,
                    memberId: stored.id,
                    name: stored.name,
                    ...stored.role !== undefined ? { role: stored.role } : {},
                });
                return {
                    member_name: stored.name,
                    member_id: stored.id,
                    provider: selection.provider,
                    model: selection.model,
                    ...selection.reasoningEffort === undefined
                        ? {}
                        : { reasoning_effort: selection.reasoningEffort },
                    ...stored.toolPolicy === undefined ? {} : { tool_policy: stored.toolPolicy },
                    ...stored.expert === undefined ? {} : { expert: stored.expert },
                    ...stored.worktree === undefined ? {} : { worktree: stored.worktree },
                    status: stored.status,
                    phase: fresh.phase ?? 'running',
                };
            });
            // The member is already persisted; a wake-up failure must not turn a successful add into a tool error.
            try {
                await scheduler.kickMember(workspace, team.id, created.member_name, await liveLeadAnchorAgent(ctx, team, captain));
            }
            catch (error) {
                ctx.logger.warn(`agent-teams: post-add-member kick failed for "${team.id}": ${String(error)}`);
            }
            const latest = (await readTeam(stateRoot, team.id))?.members.find(member => member.name === created.member_name);
            return latest === undefined ? created : { ...created, member_id: latest.id, status: latest.status };
        },
    }));
}
