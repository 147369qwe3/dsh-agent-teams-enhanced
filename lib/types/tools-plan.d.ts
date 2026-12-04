/**
 * tools-plan: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */
import { type ToolsConfig } from './tools-types.ts';
import { type ConsultEnvelope, type TaskToolPolicyRejection, type TeamMember, type TeamState, type TeamTask } from './types.ts';
import { type Context } from '@deepseek-ai/cordis';
import { type Agent } from '@deepseek-ai/dsh-agent';
/**
 * Some model gateways materialize optional object parameters instead of
 * omitting them: a call that only passed `profile` arrives carrying
 * `plan: { members: [], tasks: [] }`, or one placeholder member whose every
 * field is blank (issue #234). Such a plan carries no roster, so it must count
 * as an omitted plan —the same invariant issue #99 established for a blank
 * `profile` string (a materialized blank equals "not provided").
 * @param plan - the materialized inline plan argument.
 * @returns whether the plan carries no member content and no task at all.
 */
export declare function isEmptyInlinePlan(plan: {
    readonly members?: unknown;
    readonly tasks?: unknown;
}): boolean;
/**
 * Resolve one member's selected tool policy into the persisted policy id and
 * the immutable effective filter (#59).
 *
 * An unknown id fails here —before the member is written and before any child
 * is created —so a typo can never persist a half-configured member or leave a
 * resumable orphan behind. A member without a policy resolves to `{}`: the
 * previous behavior and record shape stay untouched.
 * @param config - resolved plugin config (declared policies + depth cap).
 * @param captain - the live captain, whose registry view names the host tools.
 * @param policyId - the selected policy id, or undefined for no policy.
 * @returns the member fields to persist (`toolPolicy` + `toolFilter`), or `{}`.
 */
export declare function memberToolSelection(config: ToolsConfig, captain: Agent, policyId: string | undefined): Pick<TeamMember, 'toolPolicy' | 'toolFilter'>;
/**
 * Deny names the lenient spawn retry may drop for one member.
 *
 * A member without a policy keeps the built-in #163/#164 recovery path. A
 * policy member may only relax built-in entries the owner did not declare
 * itself (`memberSpawnRelaxableDeny`), and a selected policy id this
 * deployment no longer declares relaxes nothing: the member then fails loud
 * instead of spawning under a different filter.
 * @param config - resolved plugin config.
 * @param member - the member being spawned.
 * @returns the relaxable deny names, or undefined for the legacy default.
 */
export declare function memberRelaxableDeny(config: ToolsConfig, member: TeamMember): readonly string[] | undefined;
/** Validate references and cycles before a staged graph can be saved or run. */
export declare function validateStagedGraph(team: TeamState, requireRunnable: boolean): void;
export declare function memberOpenTask(team: TeamState, memberName: string, exceptTaskId?: string): TeamTask | undefined;
/**
 * Validate a task-level tool policy and make a refusal survive the throw.
 *
 * `validateTaskToolPolicy` cannot write anything itself — it runs before
 * `writeTeam`, and a refusal must leave `team.json` byte-for-byte unchanged.
 * It therefore collects refusals, and only this wrapper turns them into the
 * team's durable `tool-policy-rejections.jsonl` audit before rethrowing the
 * original error. A failed audit write is logged, not substituted for the
 * refusal: fail-closed stays fail-closed either way.
 * @param ctx - plugin context, for the audit-failure warning.
 * @param stateRoot - resolved absolute state root directory.
 * @param config - resolved plugin config (declared tool policies).
 * @param caller - the agent issuing the boundary operation.
 * @param team - the fresh team record.
 * @param task - the task being validated.
 * @param operation - which boundary is asking.
 * @param memberName - the assignee the task is narrowed against, when known.
 */
export declare function validateTaskToolPolicyDurably(ctx: Context, stateRoot: string, config: ToolsConfig, caller: Agent, team: TeamState, task: TeamTask, operation: TaskToolPolicyRejection['operation'], memberName: string | undefined): Promise<void>;
/**
 * Validate a task-level consult envelope before anything is persisted.
 *
 * The tool parameter stays a loose object: an envelope has nested structures the
 * host schema language cannot express without duplicating the validator. This
 * runs first, so an invalid envelope is refused before `writeTeam` and a bad
 * record can never reach `team.json`, where `isTeamTask` would later reject the
 * whole team on reload.
 * @param value - the raw `consult_envelope` argument.
 */
export declare function requireConsultEnvelope(value: unknown): ConsultEnvelope;
export declare function taskDetails(team: TeamState, task: TeamTask): string;
/** Captain work is immediate, not a durable scheduler lane: allow one unfinished takeover at a time. */
export declare function captainOpenTask(team: TeamState, exceptTaskId?: string): TeamTask | undefined;
/** Stop every currently-resident member activation for one halted team.
 *
 * Interrupt requests only cancel the member's current model turn and retain its
 * activation. Draining the selected direct children is the stronger lifecycle
 * boundary: it waits for the activation handles to release, so a child cannot
 * keep executing after the captain-chat Stop control has reported success.
 */
/**
 * The live Agent the host admits member operations from.
 *
 * Harness continuable delivery is authorized against the member's durable
 * direct parent (`subagents.authorizeLineage`), which is the session that
 * spawned it —the team's recorded captain. A captain acting from its own fork
 * therefore commands members *through* that session:
 *
 * - while the recorded captain is resident, its Agent is used directly;
 * - while it is cold, this resolves it through the public session controller
 *   (`workspaceRegistry.create` + `sessionController.create` with the existing
 *   session id —attach/resume only: no prompt, no model request, and the
 *   durable `captainSessionId` is never rewritten);
 * - when the composition exposes neither service, or the resume fails, the
 *   operation fails with an explicit bounded error instead of migrating team
 *   ownership to a session the host would reject at delivery time.
 *
 * @param ctx - the plugin context (injects `agents`).
 * @param team - current team state.
 * @param caller - the captain-side session performing the operation.
 * @returns the caller itself, or the live recorded captain session.
 */
