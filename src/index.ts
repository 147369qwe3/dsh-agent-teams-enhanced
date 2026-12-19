/**
 * AgentTeams for DeepSeek Harness.
 *
 * A host-plane plugin that registers the `agent_teams_*` tools and one usage
 * agent-scoped usage section. Each session keeps a stable tool set and core
 * instructions. Existing business tools cover the complete team lifecycle.
 * After installation any session can
 * run multi-agent teamwork through natural language (e.g. "use AgentTeams to research X"):
 * the model creates a team (it becomes the captain), spawns members as
 * durable continuable subagents, breaks the goal into tasks with
 * dependencies, wakes members with messages, relays reports, and collects
 * results.
 *
 * This build is the enhanced fork `@local/dsh-agent-teams-enhanced`, installed
 * from a local tgz and never published to a public registry. It keeps the
 * upstream `agent_teams_*` vocabulary, the `/agent-teams` command and the
 * `/plugins/dsh-agent-teams/*` routes so stored teams, profile templates and
 * the panel keep working, but it mounts as its own host row
 * (`agent-teams-enhanced`) and keeps team state in `.agent-teams-enhanced`.
 * Those shared tool names mean it cannot run beside the upstream plugin; see
 * `activation-guard.ts`.
 *
 * Installation (bundle): `dsh plugin --profile <name> add <path-to-tgz>`.
 * The bundle patch mounts this plugin row into the host composition; the tools
 * register into the shared `tools` registry and the usage section into the
 * global system prompt, so the plugin needs no realm.
 *
 * @module dsh-agent-teams-enhanced
 */

import { previewTaskScope } from './scope-preview.ts'
import { probeModel, cancelModelProbe } from './model-probe.ts'
import { WorkflowError } from './workflow-types.ts'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
// Declaration merges make ctx.subagents and ctx.systemPrompt visible.
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-client-connection'
import {
  haltTeamWork,
  stagedPlanApprovedContext,
  registerAgentTeamsTools,
  type StagedPlanMutation,
  type ToolsConfig,
} from './tools.ts'
import { installAgentTeamsGestureBoundary, registerAgentTeamsCommand } from './command.ts'
import { registerEscalationResolutionCommand } from './escalation-resolution.ts'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectArchivedTeamsActivity, collectTeamsActivity } from './snapshot.ts'
import { findTeamByCaptain, readTeamSync } from './state.ts'
import { provideAgentTeamsService } from './service.ts'
import { leadIdentityOfAsync } from './lineage.ts'
import { formatProfilesForPrompt, type TeamProfileConfig } from './profiles.ts'
import { parseToolPolicies, type MemberToolPolicy } from './tool-policies.ts'
import { installTeamCapabilities } from './capabilities.ts'
import { agentTeamsSource, observedSessionFormatVersion } from './harness-compat.ts'
import { TEAM_TOOL_NAMES } from './tool-names.ts'
import { assertNoTeamToolConflict } from './activation-guard.ts'

import { authenticatedWebRoutes, readJsonRequest, RequestBodyError, writeJsonWithEtag, type BrowserRequestGate, type WebRouteHost } from './web-routes.ts'

/** Web-server service key candidates, newest first. */
const WEB_SERVER_KEYS = ['webServer', 'httpServer'] as const
/** Workspace registry service key candidates, newest first. */
const WORKSPACE_KEYS = ['workspaceRegistry', 'workspace'] as const

/** Host row / plugin identity of the enhanced fork. */
export const name = 'agent-teams-enhanced'
export const inject = ['tools', 'llm', 'subagents', 'systemPrompt', 'agents']

/** Plugin configuration. */
export interface Config {
  /**
   * State directory name under the captain's workspace; team state lives at
   * `<workspace>/<stateDir>/<teamId>/` (default `.agent-teams-enhanced`).
   * The fork never reads the upstream `.agent-teams` directory, so teams
   * written by the original plugin stay untouched and invisible here.
   */
  stateDir?: string
  /** `ctx.subagents` provider used to spawn members; must support continuable children and personas (default `spawn`). */
  memberProvider?: string
  /**
   * Optional model override applied to every member. The id is used verbatim.
   * When the captain's provider does not advertise it, the provider that does
   * is resolved from the live catalogs (only if exactly one advertises it);
   * set `memberLlmProvider` to name the owner explicitly instead.
   */
  memberModel?: string
  /**
   * LLM provider route that owns `memberModel`. Set this when the member model
   * is served by a different provider than the captain's session; without it
   * the captain's provider is only used if it actually advertises the model,
   * and an ambiguous or unowned model fails with the provider catalogs instead
   * of being silently paired with the captain's route (issue #189).
   * Distinct from `memberProvider`, which is the subagent runtime backend.
   */
  memberLlmProvider?: string
  /** Prompt injected into member personas and automatic task assignments. */
  executionPrompt?: string
  /** Plugin-wide fallback route for unavailable member models. */
  fallback?: import('./profiles.ts').TeamModelFallbackConfig
  /** Member delegation depth cap (default `0`; `0` forbids delegation entirely). */
  memberMaxDepth?: number
  /** Team size cap in members (default `8`). */
  maxMembers?: number
  /** Named multi-role team profiles. */
  profiles?: Record<string, TeamProfileConfig>
  /**
   * Reusable per-member tool policies declared by the deployment owner (#59),
   * keyed by policy id. A member selects one by id (`tool_policy` on
   * `agent_teams_add_member`, a plan member, or a profile member row); the
   * Captain model can select an existing policy but never submit raw lists.
   * `allow` keeps only the named global tools (the four coordination tools are
   * always added); `deny` removes the named global tools. Captain-only tools
   * stay denied either way.
   */
  toolPolicies?: Record<string, MemberToolPolicy>
  /**
   * Wall-clock ceiling in milliseconds for one preflight planning model call
   * attempt (default `300000`); retries get their own attempt budget, so the
   * worst case is attempt count times this value. Planning models routinely
   * think for 40-60 s before the first token, so a 60 s ceiling failed most
   * discussions on a slow route. Never 0 or negative.
   */
  preflightTimeoutMs?: number
  /**
   * Idle budget in milliseconds for one preflight model call (default
   * `150000`): the call fails when no chunk arrives for this long, and the
   * budget restarts on every chunk. This is the stall detector; the wall-clock
   * ceiling above still bounds the total. Never 0 or negative.
   */
  preflightIdleMs?: number
  /**
   * Maximum characters retained from each preflight model response
   * (default `8000`). Extra streamed text is ignored so oversized drafts or a
   * runaway synthesis cannot blow up the approval payload. Never 0 or negative.
   */
  preflightMaxChars?: number
  /**
   * Output-token ceiling for each preflight model call (default `6000`).
   * Reasoning tokens count against it on most OpenAI-compatible endpoints, so a
   * ceiling derived from the character cap (2000 for 8000 chars) left
   * reasoning-heavy models with no room to write the plan. Never 0 or negative.
   */
  preflightMaxTokens?: number
  /**
   * Total attempts per preflight model call, initial attempt included
   * (default `2`). Retries use capped exponential backoff (500 ms, 1 s, 2 s …
   * up to 8 s) and never follow a caller cancellation. Set `1` to disable
   * retries. Never 0 or negative.
   */
  preflightAttempts?: number
  /**
   * Reasoning effort requested from a preflight planning model (default
   * `low`). Planning needs breadth, not long chains, and a high effort is the
   * main reason a single call can spend its whole budget thinking. The effort is
   * only sent when the model advertises it; an empty string leaves the model's
   * own default in place.
   */
  preflightReasoningEffort?: string
  /**
   * Default model routes for a preflight discussion, in priority order. When
   * the caller omits every provider/model argument, the first configured routes
   * that still pass exact route validation are used without asking the
   * user again (two routes for dual-model mode, the first one for
   * single-model mode). Explicitly passed routes still require `confirmed: true`.
   */
  preflightDefaultRoutes?: Array<{ provider: string; model: string }>
  /** Prompt-section order for the usage policy (default `117`, after delegation policy). */
  promptSectionOrder?: number
  /**
   * Register the deterministic `/agent-teams` activation surfaces (the
   * closed-namespace slash command and the plain-text gesture boundary).
   * Disable to keep the natural-language trigger as the only entry point.
   */
  slashCommand?: boolean
}

// `z.object()` has an implicit `{}` default in Schemastery.  Fallback routes
// are optional, so model absence explicitly; otherwise a missing route is
// validated as an empty object and fails on the required provider/model keys.
const fallbackRouteConfig = z.union([
  z.object({ provider: z.string().required(), model: z.string().required() }),
  z.const(undefined),
])

// Same Schemastery defaulting trap for a tool policy: an `allow`-only policy
// would materialize `deny: []` and fail a `.min(1)` on an absent list. Model
// each accepted combination explicitly, so a policy that declares only one
// side stays valid while an empty side is still rejected.
const toolPolicyConfig = z.union([
  z.object({ allow: z.array(z.string()).min(1).required(), deny: z.const(undefined) }),
  z.object({ allow: z.const(undefined), deny: z.array(z.string()).min(1).required() }),
  z.object({ allow: z.array(z.string()).min(1).required(), deny: z.array(z.string()).min(1).required() }),
])

export const Config: z<Config> = z.object({
  stateDir: z.string().default('.agent-teams-enhanced'),
  memberProvider: z.string().default('spawn'),
  memberModel: z.string(),
  memberLlmProvider: z.string(),
  executionPrompt: z.string(),
  fallback: fallbackRouteConfig,
  profiles: z.dict(z.object({
    description: z.string(),
    protocol: z.string(),
    executionPrompt: z.string(),
    fallback: fallbackRouteConfig,
    members: z.array(z.object({
      name: z.string().required(),
      role: z.string(),
      provider: z.string(),
      model: z.string(),
      reasoning_effort: z.string(),
      executionPrompt: z.string(),
      fallback: fallbackRouteConfig,
      // Owner-declared tool-policy id this profile member selects (#59).
      tool_policy: z.string(),
    })).min(1).required(),
    taskPlanning: z.union([z.const('captain'), z.const('seed')]),
    reviewPolicy: z.object({
      requirementsMinRounds: z.natural().min(1),
      requirementsMaxRounds: z.natural().min(1),
      codeMaxRounds: z.natural().min(1),
      autoExtendRounds: z.natural().min(0),
      maxRepairAttempts: z.natural().min(1),
      requiredReviewers: z.array(z.string()),
    }),
    tasks: z.array(z.object({
      id: z.string().required(),
      subject: z.string().required(),
      description: z.string(),
      assignee: z.string(),
      dependencies: z.array(z.string()),
    })),
  })).default({}),
  toolPolicies: z.dict(toolPolicyConfig).default({}),
  memberMaxDepth: z.natural().default(0),
  maxMembers: z.natural().min(1).default(8),
  preflightTimeoutMs: z.natural().min(1).default(300000),
  preflightIdleMs: z.natural().min(1).default(150000),
  preflightMaxChars: z.natural().min(1).default(8000),
  preflightMaxTokens: z.natural().min(1).default(6000),
  preflightAttempts: z.natural().min(1).default(2),
  preflightReasoningEffort: z.string().default('low'),
  preflightDefaultRoutes: z.array(z.object({ provider: z.string().required(), model: z.string().required() })).default([]),
  promptSectionOrder: z.natural().default(117),
  slashCommand: z.boolean().default(true),
})

/** The model-facing usage policy: when and how to drive AgentTeams. */
export function usageSectionText(toolNames: string, profilesText = ''): string {
  return `AgentTeams captain protocol:
1. Inspect current team state when needed, using agent_teams_status. Continue existing work without duplicating its roster/tasks. Create only when no current team exists. For high-intensity work (3+ files, implementation plus independent review, repository audit, externally sourced research, or 15+ steps), recommend preflight discussion and explicitly offer the user a choice; do not start it automatically without their opt-in. A user may also request preflight explicitly. When chosen, run agent_teams_preflight_discuss and obtain explicit approval of the exact returned clean plan before creating with approval="required"; do not silently change that plan. For other tasks, create with the user's goal and approval="required"; automatic approval requires an explicit request to run immediately. Staged plans never spawn or schedule work.
2. Add each needed role once; members inherit your model route unless another is requested/needed. A requested profile goes to create({profile}); it supplies its roster. Seed profiles also supply tasks; captain-planning profiles require your DAG. Do not duplicate either. A member may also select one owner-declared tool policy by id (tool_policy on add_member, a plan member, or a profile member): it is the only way to change which global tools that member sees and may invoke, and you can never pass raw allow/deny lists. When the user names a member model by a display label, resolve it through the Teams host directory (agent_teams_list_models) and state the provider plus the exact model id before creating or reassigning the member: two providers can expose the same model id, and a label shown in a picker is not an id. Catalog visibility, exact capability resolution and real requests are separate evidence. Native list_subagent_models Session authorization only applies to that native tool; never interpret its refusal as a missing Teams provider or change a route to bypass it.
3. Build the complete smallest useful DAG while staged. For an ordinary research/audit plan, pass the roster and dependency graph together in create({plan:{members,tasks}}) to avoid repeated setup rounds. Every task needs a subject; pass kind and assignee explicitly when the plan specifies them. Titles, descriptions and member roles do not set these fields. Dependencies represent prerequisites. Structure the DAG in phases (setup → blocking foundations → independently testable slices → polish); parallel tasks must touch disjoint files; every task names exact paths; verify the first slice alone before stacking more. Give every required contributor a task or explicit message. Present the plan and end your turn for review; never approve in that planning turn. Approve only after a later explicit user approval or the Web action.
4. Respect Web approve/return/discard control messages. On return, ask what to change before editing; after the answer, use one atomic agent_teams_edit_plan batch (edit downstream references before removals), summarize and await review again. Never inspect or edit .agent-teams-enhanced state files or plugin source code to revise plans. Discard does not authorize a replacement.
5. The scheduler dispatches ready tasks after approval. Delegate; do not duplicate slow work or send messages merely to start a stage. Handle reports/user work, then yield when waiting is all that remains: reports wake you automatically. Use status after a delivery or user request, never busy-poll or wait for unassigned members. On worktree-isolation teams, members work in independent git copies: land each member's branch with agent_teams_land (dependencies before dependents); only a merge whose verification re-runs pass in the main workspace counts as landed, and downstream members must refresh their copies after each land. A member created with worktree:false stays in the shared main workspace instead (read-only or shared-state work): land does not apply to it, and status reports worktree:"main".
6. Tasks carry attempt_id capabilities. Use the current attempt_id; stale means ownership changed. Pause members only on explicit request; later guidance via send_message continues that same attempt. Retry, transfer or take over through reassign_task first; it revokes the old attempt and waits for quiescence. When the previous owner made progress, pass a structured handoff brief (done/remaining/pitfalls) so the successor starts from the real state instead of rediscovering it. Prefer a member. Captain implementation/review takeover requires a user request. Every takeover is one ready task at a time, finished in this turn; never yield with captain-owned work open.
7. In a running team, correct never-started pending tasks with edit_plan update_task; preserve dependency and ownership contracts instead of cancelling and recreating the graph. A captain can cancel a never-started pending task directly. Active attempts still require reassign_task. A cancelled implementation/repair that may have written keeps delivery blocked until a completed implementation/repair/integration task lists its id in supersedes, declares every path the cancelled record declared as concrete files (a superset is fine; a directory or glob is not), and records all of them in changedPaths. Quality kinds (requirements, implementation, verification, review, repair, integration) require objective + acceptance; implementation/repair also require inScope + verify. Derive paths/commands from the workspace/profile, never assume src/ or pnpm test. Review/requirements complete only with verdict=pass; needs_revision/reject fail with findings. Never pass verdict on a kind=work task: a verdict is the review gate's judgement, and the plugin refuses one on any kind that binds no evidence. Never approve your own implementation or ask for a deliberate failure. When a quality contract itself is wrong (a verify command that cannot pass, an inScope that forbids the file the objective requires), fix it with agent_teams_amend_task — captain-only, non-terminal tasks only, frozen after a passing review, and every amendment is recorded in the task's revisions ledger — instead of letting the worker dead-lock or game the gate.
8. Quality kinds are the default for work that changes files: when the team's output is code, config or documents someone will rely on, plan requirements → implementation → verification → review → integration. Reserve kind=work for reading, analysis, coordination and prose no gate can bind; skip quality kinds only when the user asked for a quick, unverified result. A task that judges another task is kind=review with reviewedTaskId; a task that re-checks the change is kind=verification. A team whose tasks are all kind=work is never evidence-checked, and agent_teams_status says so — do not report such a team as verified. Plan the entire DAG while staged, including implementation before requirements finishes and integration depending on review round 1. Failed review automatically adds repair + next review and rewires pending downstream gates. Do not recreate this loop, omit integration or depend on a failed task. Review acceptance judges the latest implementation. Do not put smoke-test scripts into task instructions.
9. Halted means the user stopped work (including the captain turn). Resume only on a later explicit user request with a reason, via agent_teams_resume or create_task({resume:true,resumeReason}); creating tasks alone never resumes. Escalated means the review loop exhausted its hard ceiling (or found no honest repair contract), not a halt; it parks the scheduler, so report the exact blocker and the recovery action (raise reviewPolicy.autoExtendRounds/codeMaxRounds then resume explicitly, or repair the gate by hand) instead of leaving the team silently idle. Deployment requires explicit user confirmation.
10. Wait for all required tasks to be terminal and members idle/ready, present results, then delete/archive unless the user wants to continue. Never discard unfinished work without authorization. When agent_teams_status reports a Closing line, that is the archive reminder: report and archive in that same turn instead of leaving a finished team open. If the plan changes mid-flight, cancel a never-started task with edit_plan and record what the replacement supersedes (supersedes on create_task); a bare cancel-then-recreate loses the trail.
11. Before creating a team for any user request or your own intensity judgment, analyze who will use the result, what observable outcome means done, hard constraints, and what remains uncertain. If nothing is uncertain and done is observable, create with that understanding in the description and say you will stop if it is wrong. Interview only if you cannot identify the audience, success is only “make it better,” an unknown constraint could invalidate the result, or the request has two reasonable readings with different outcomes. Ask one question at a time with 2–4 choices and your guess. Set no fixed question budget; stop when you can predict the answer, the answer cannot change your action, or the user says enough. If three consecutive answers change nothing, stop and record remaining guesses in the contract. Write a 5–8-line description under four fields: who uses it; observable done; hard constraints; remaining guesses and the cost of a wrong guess. If the user says “no questions, just do it,” restate assumptions about audience, done, and constraints and seek one confirmation; this confirms requirements only, never substitutes for approval of the exact staged plan.
12. In task descriptions, include compact checklist guidance inline for the matching kind: review—check correctness, readability, architecture, security, and performance; cite concrete locations, consequences, and required fixes, and stay read-only. Verification—run declared checks and record commands, exit codes, observed results, coverage, and limits; never imply skipped checks passed. Integration—synthesize dependency, verification, and review evidence; report branch/change scope and provenance limits, distinguish static paths from runtime-loaded bytes, and list actions not performed. Do not inject an unrelated checklist for other kinds; never rely on a separate brief path.
13. Open the captain’s final message with 3–5 actionable lines: where the result is, what should be seen, what would be wrong and when to return, and what this round did not do. Summarize member reports instead of pasting them. Put details below; do not lead with code or test output or say “done/optimized/improved” without a concrete result.
14. If the user says the result is wrong, first attribute the failure to requirements, implementation, or verification and state the evidence; choose only the slice to rerun, not the whole team, and add the missing clause to the contract before rerunning. Record the attribution and rerun boundary in the team description or a message.
Tools: ${toolNames}${profilesText === '' ? '' : `\n\n${profilesText}`}`
}

export function apply(ctx: Context, config: Config): void {
  // Mutual exclusion comes first, before this function creates any effect.
  // The fork claims the same `agent_teams_*` names as the upstream plugin and
  // the host registry refuses a duplicate, but that refusal happens deep inside
  // the first registration — after the scheduler, mailbox and prompt sections
  // are already installed. Checking the fourteen names here keeps a mixed mount
  // from leaving those half-installed. The registry's own duplicate check stays
  // the final word; this is the early, explained failure.
  assertNoTeamToolConflict(ctx.tools)

  // The host reloads a plugin by re-running this apply on the same Context:
  // cordis 4.x restarts the original fiber instead of building a new one. Every
  // WeakMap keyed by Context would then hand the next activation the service its
  // unload already disposed — `workspaceAuditor` among them, which would answer
  // "workspace audit service was disposed; retry after reload" and make every
  // quality gate read as an incomplete audit. Scoping this activation to a child
  // context gives each mount a fresh owner, while the effects stay on the same
  // fiber and are still released on unload. The guard above deliberately stays
  // the first statement: extending installs nothing, but the refusal must come
  // before any registration either way.
  ctx = ctx.extend()

  const resolved: ToolsConfig = {
    stateDir: config.stateDir ?? '.agent-teams-enhanced',
    memberProvider: config.memberProvider ?? 'spawn',
    memberModel: config.memberModel,
    memberLlmProvider: config.memberLlmProvider,
    executionPrompt: config.executionPrompt,
    fallback: config.fallback,
    memberMaxDepth: config.memberMaxDepth ?? 0,
    maxMembers: config.maxMembers ?? 8,
    preflightTimeoutMs: config.preflightTimeoutMs ?? 300000,
    preflightIdleMs: config.preflightIdleMs ?? 150000,
    preflightMaxChars: config.preflightMaxChars ?? 8000,
    preflightMaxTokens: config.preflightMaxTokens ?? 6000,
    preflightAttempts: config.preflightAttempts ?? 2,
    preflightReasoningEffort: config.preflightReasoningEffort ?? 'low',
    preflightDefaultRoutes: config.preflightDefaultRoutes ?? [],
    profiles: config.profiles ?? {},
    // Owner configuration is validated once, at mount: an empty or malformed
    // policy must never reach a member creation path.
    toolPolicies: parseToolPolicies(config.toolPolicies),
  }

  // Provider registration is a sibling plugin's effect (`subagent-spawn` /
  // `subagent-fork` rows), which can land after this mount under the Loader's
  // concurrent activation — so capability validation happens at the first
  // member spawn (`spawnMember`), the earliest point the provider list is
  // settled, rather than here.

  const agentTeamsRuntime = registerAgentTeamsTools(ctx, resolved)

  // Publish this fork's read-only board on a private key. The host owns the
  // native `agentTeams` service, whose API and lifecycle are independent of
  // this optional goal-loop surface; a unique key avoids order-dependent
  // Cordis registration conflicts. The service disposer belongs to this fiber.
  provideAgentTeamsService(ctx, { stateDir: resolved.stateDir })
  installTeamCapabilities(ctx, {
    stateDir: resolved.stateDir,
    isPendingMember: agentTeamsRuntime.isPendingMember,
    order: config.promptSectionOrder,
    // Keep the bounded profile directory available without extra tool calls.
    // installTeamCapabilities snapshots this once; no business state rewrites it.
    captainPrompt: () => usageSectionText(TEAM_TOOL_NAMES.join(', '), formatProfilesForPrompt(config.profiles)),
  })

  // Deterministic activation surfaces: the closed-namespace `/agent-teams`
  // host command (surfaces in the Web GUI slash menu via the Harness
  // ui-commands client) and the plain-text gesture boundary for surfaces
  // without command adjudication (headless CLI). Both default on; a profile
  // can disable them to keep the natural-language trigger exclusive.
  //
  // `commands` is registered lazily (not a required inject): it ships in the
  // base bundle of every standard profile, but a minimal composition that
  // omits the command registry keeps the plugin fully functional — the fiber
  // never pends on it and simply never gains the slash command.
  if (config.slashCommand ?? true) {
    ctx.inject(['commands'], (commandCtx) => {
      registerAgentTeamsCommand(commandCtx, () => config.profiles ?? {})
      registerEscalationResolutionCommand(commandCtx, resolved.stateDir)
    })
    installAgentTeamsGestureBoundary(ctx, () => config.profiles ?? {})
  }

  // The activity panel data/artwork routes need the Web server and the
  // workspace registry, which headless profiles do not mount; under
  // concurrent activation they may also bind after this plugin. Register the
  // routes lazily: try now, then on each service binding event. In a webless
  // profile the plugin stays tool-only and never blocks boot.
  let webRegistered = false
  let activityRpcRegistered = false
  const registerWebSurface = (): void => {
    const rawWebServer = (ctx.get(WEB_SERVER_KEYS[0]) ?? ctx.get(WEB_SERVER_KEYS[1])) as WebRouteHost | undefined
    const workspaceRegistry = (ctx.get(WORKSPACE_KEYS[0]) ?? ctx.get(WORKSPACE_KEYS[1])) as WorkspaceRegistry | undefined
    if (rawWebServer === undefined || workspaceRegistry === undefined) return
    const webServer = authenticatedWebRoutes(rawWebServer, () => ctx.get('connection') as BrowserRequestGate | undefined, msg => ctx.logger.warn(msg))

    // The desktop/browser activity surface uses the owner-authenticated
    // Connection RPC channel. Keep the legacy HTTP route below for older
    // clients, but do not make the current UI depend on an anonymous URL.
    const connection = ctx.get('connection') as HostConnectionHandle | undefined
    if (connection !== undefined && !activityRpcRegistered) {
      activityRpcRegistered = true
      ctx.effect(() => connection.rpc.handle('/agent-teams', async (endpoint, payload) => {
        const request = payload !== null && typeof payload === 'object' ? payload as Record<string, unknown> : {}
        if (endpoint === 'approve') {
          const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : ''
          const teamId = typeof request.teamId === 'string' ? request.teamId.trim() : ''
          if (sessionId === '' || teamId === '') {
            return { ok: false, error: { code: 'BAD_REQUEST', message: 'sessionId and teamId are required', details: {} } }
          }
          const captain = ctx.agents.get(sessionId as import('@deepseek-ai/dsh-session').SessionId)
          if (captain === undefined) {
            return { ok: false, error: { code: 'CONFLICT', message: 'captain session is not attached', details: {} } }
          }
          const workspace = captain.session.header.cwd ?? process.cwd()
          const stateRoot = join(workspace, resolved.stateDir)
          const team = await findTeamByCaptain(stateRoot, captain.id, await leadIdentityOfAsync(ctx, captain.session))
          if (team === undefined || team.id !== teamId) {
            return { ok: false, error: { code: 'NOT_FOUND', message: 'team not found for this captain', details: {} } }
          }
          try {
            const approved = await agentTeamsRuntime.approveStagedTeam(captain, teamId)
            try {
              captain.steer(createUserMessage({
                content: [{ type: 'text', text: stagedPlanApprovedContext(team.name) }],
                source: agentTeamsSource({ kind: 'agent-teams' }, observedSessionFormatVersion(captain)),
              }))
            } catch (error) {
              ctx.logger.warn(`agent-teams: approval notification failed for ${teamId}: ${String(error)}`)
            }
            return { ok: true, value: { ok: true, phase: 'running', ...approved } }
          } catch (error) {
            return { ok: false, error: { code: 'CONFLICT', message: error instanceof Error ? error.message : 'plan approval failed', details: {} } }
          }
        }
        if (endpoint !== 'activity') return { ok: false, error: { code: 'NOT_FOUND', message: 'Unknown activity endpoint.', details: {} } }
        const sessionId = typeof request.session === 'string' ? request.session.trim() : ''
        const captainSessionId = sessionId || undefined
        const roots = workspaceRegistry.list().map(workspace => ({
          workspace: workspace.title,
          workspacePath: workspace.path,
          stateRoot: join(workspace.path, resolved.stateDir),
        }))
        const snapshots = request.archived === true
          ? await collectArchivedTeamsActivity(ctx, roots, captainSessionId, typeof request.generation === 'string' ? request.generation : undefined)
          : await collectTeamsActivity(ctx, roots, captainSessionId, request.summary === true)
        const body = JSON.stringify({ teams: snapshots })
        const etag = `"${createHash('sha256').update(body).digest('base64url')}"`
        return request.ifNoneMatch === `W/${etag}` || request.ifNoneMatch === etag
          ? { ok: true, value: { teams: [], etag, notModified: true } }
          : { ok: true, value: { teams: snapshots, etag } }
      }), 'agent-teams: authenticated activity RPC')
    }
    if (webRegistered) return
    webRegistered = true

    ctx.effect(() => webServer.register({ kind: 'exact', path: '/plugins/dsh-agent-teams/scope-preview', handler: async (req, res) => {
      try {
        if (req.method !== 'POST') throw new WorkflowError('METHOD_NOT_ALLOWED', 'Use POST.', 405)
        const body = await readJsonRequest(req)
        const sessionId = typeof body['sessionId'] === 'string' ? body['sessionId'] : ''
        const captain = ctx.agents.get(sessionId as import('@deepseek-ai/dsh-session').SessionId)
        if (captain === undefined) throw new WorkflowError('OWNER_UNAVAILABLE', 'Captain session is not attached.', 409)
        const workspace = captain.session.header.cwd ?? process.cwd()
        const team = await findTeamByCaptain(join(workspace, resolved.stateDir), captain.id, await leadIdentityOfAsync(ctx, captain.session))
        if (team === undefined || team.id !== body['teamId']) throw new WorkflowError('TEAM_NOT_FOUND', 'Team not found for this captain.', 404)
        const task = team.tasks.find(t => t.id === body['taskId'])
        if (body['taskId'] !== undefined && task === undefined) throw new WorkflowError('TASK_NOT_FOUND', 'Task not found.', 404)
        if (body['expectedRevision'] !== undefined && body['expectedRevision'] !== task?.updatedAt) throw new WorkflowError('STALE_REVISION', 'Task changed; refresh preview.', 409)
        const list = (name: string): string[] => { const value = body[name]; if (value === undefined) return []; if (!Array.isArray(value) || value.length > 200 || value.some(v => typeof v !== 'string' || v.length > 2048)) throw new WorkflowError('INVALID_SCOPE', `${name} must be a bounded string array.`); return value as string[] }
        const result = await previewTaskScope(workspace, { scopeSyntax: task?.scopeSyntax ?? (task === undefined ? 'exact-v1' : undefined), inScope: list('inScope'), outOfScope: list('outOfScope'), verifyWrites: list('verifyWrites'), deliverables: list('deliverables'), changedPaths: list('changedPaths') })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(result))
      } catch (error) {
        const status = error instanceof WorkflowError ? error.status : error instanceof RequestBodyError ? error.status : 400
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(error instanceof WorkflowError ? error.toJSON() : { error: 'Invalid scope preview request.', code: 'INVALID_REQUEST' }))
      }
    } }), 'agent-teams: scope preview')

    ctx.effect(() => webServer.register({ kind: 'exact', path: '/plugins/dsh-agent-teams/metrics', handler: async (req, res) => {
      try {
        if (req.method !== 'GET') throw new WorkflowError('METHOD_NOT_ALLOWED', 'Use GET.', 405)
        const url = new URL(req.url ?? '/', 'http://localhost')
        const captain = ctx.agents.get((url.searchParams.get('session') ?? '') as import('@deepseek-ai/dsh-session').SessionId)
        if (!captain) throw new WorkflowError('OWNER_UNAVAILABLE', 'Captain session is not attached.', 409)
        const team = await findTeamByCaptain(join(captain.session.header.cwd ?? process.cwd(), resolved.stateDir), captain.id, await leadIdentityOfAsync(ctx, captain.session))
        if (!team || team.id !== url.searchParams.get('team')) throw new WorkflowError('TEAM_NOT_FOUND', 'Team not found.', 404)
        const result = await agentTeamsRuntime.metrics.snapshot(captain, team.id, url.searchParams.get('run') ?? undefined)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(result))
      } catch (error) { res.writeHead(error instanceof WorkflowError ? error.status : 400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(error instanceof WorkflowError ? error.toJSON() : { code: 'METRICS_UNAVAILABLE', error: 'Metrics could not be read.' })) }
    } }), 'agent-teams: metrics')

    ctx.effect(() => webServer.register({ kind: 'exact', path: '/plugins/dsh-agent-teams/controller', handler: async (req, res) => {
      try {
        if (req.method !== 'POST') throw new WorkflowError('METHOD_NOT_ALLOWED', 'Use POST.', 405)
        const body = await readJsonRequest(req)
        const sessionId = typeof body['sessionId'] === 'string' ? body['sessionId'] : ''
        const captain = ctx.agents.get(sessionId as import('@deepseek-ai/dsh-session').SessionId)
        if (!captain) throw new WorkflowError('OWNER_UNAVAILABLE', 'Captain session is not attached.', 409)
        const team = await findTeamByCaptain(join(captain.session.header.cwd ?? process.cwd(), resolved.stateDir), captain.id, await leadIdentityOfAsync(ctx, captain.session))
        if (!team || team.id !== body['teamId']) throw new WorkflowError('TEAM_NOT_FOUND', 'Team not found.', 404)
        const action = body['action']
        if (!['configure','start','pause','resume','stop','status'].includes(String(action))) throw new WorkflowError('INVALID_ACTION', 'Invalid controller action.')
        const result = await agentTeamsRuntime.controller.action(captain, team.id, { action: action as import('./goal-controller.ts').ControllerAction['action'], requestId: String(body['requestId'] ?? ''), expectedRevision: body['expectedRevision'] as number, config: body['config'] }, true)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(result))
      } catch (error) { res.writeHead(error instanceof WorkflowError ? error.status : 400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(error instanceof WorkflowError ? error.toJSON() : { code: 'CONTROLLER_REQUEST_FAILED', error: 'Controller request could not be applied.' })) }
    } }), 'agent-teams: controller')

    ctx.effect(() => webServer.register({ kind: 'exact', path: '/plugins/dsh-agent-teams/model-probe', handler: async (req, res) => {
      try {
        if (req.method !== 'POST') throw new WorkflowError('METHOD_NOT_ALLOWED', 'Use POST.', 405)
        const body = await readJsonRequest(req)
        const sessionId = typeof body['sessionId'] === 'string' ? body['sessionId'] : ''
        if (!ctx.agents.get(sessionId as import('@deepseek-ai/dsh-session').SessionId)) throw new WorkflowError('OWNER_UNAVAILABLE', 'Owner session is not attached.', 409)
        const requestId = typeof body['requestId'] === 'string' ? body['requestId'] : ''
        const result = body['action'] === 'cancel' ? cancelModelProbe(ctx, { sessionId }, requestId) : await probeModel(ctx, { sessionId }, { requestId, provider: typeof body['provider'] === 'string' ? body['provider'] : '', model: typeof body['model'] === 'string' ? body['model'] : '', ...(typeof body['reasoningEffort'] === 'string' && body['reasoningEffort'] !== '' ? { reasoningEffort: body['reasoningEffort'] } : {}), confirmed: body['confirmed'] as true })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(result))
      } catch (error) { res.writeHead(error instanceof WorkflowError ? error.status : 400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(error instanceof WorkflowError ? error.toJSON() : { code: 'INVALID_REQUEST', error: 'Invalid model probe request.' })) }
    } }), 'agent-teams: model probe')

    // Activity panel data route: the browser floater polls this for team
    // snapshots (disk truth + live subagent activity). Mirrors the Claude
    // Code desktop watcher's server-side snapshot pattern.
    ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/plugins/dsh-agent-teams/state',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://x')
      const captainSessionId = url.searchParams.get('session')?.trim() || undefined
      const roots = workspaceRegistry.list().map((workspace) => ({
        workspace: workspace.title,
        // The panel audits the same current bytes as agent_teams_status, so it
        // cannot advertise a passing gate over a changed revision (#161).
        workspacePath: workspace.path,
        stateRoot: join(workspace.path, resolved.stateDir),
      }))
      // ?archived=1 serves teams moved to archive/ (post-delete review).
      const snapshots = url.searchParams.get('archived') === '1'
        ? await collectArchivedTeamsActivity(ctx, roots, captainSessionId, url.searchParams.get('generation') ?? undefined)
        : await collectTeamsActivity(ctx, roots, captainSessionId, url.searchParams.get('summary') === '1')
      writeJsonWithEtag(req, res, JSON.stringify({ teams: snapshots }))
    },
  }), 'agent-teams: activity route')

    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: '/plugins/dsh-agent-teams/halt',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST', 'cache-control': 'no-store' })
          res.end()
          return
        }
        let payload: Record<string, unknown>
        try {
          payload = await readJsonRequest(req)
        } catch (error: unknown) {
          res.writeHead(error instanceof RequestBodyError ? error.status : 400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : 'invalid request body' }))
          return
        }
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
        const teamId = typeof payload.teamId === 'string' ? payload.teamId.trim() : ''
        if (sessionId === '' || teamId === '') {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: 'sessionId and teamId are required' }))
          return
        }
        const captain = ctx.agents.get(sessionId as import('@deepseek-ai/dsh-session').SessionId)
        if (captain === undefined) {
          res.writeHead(409, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: 'captain session is not attached' }))
          return
        }
        const workspace = captain.session.header.cwd ?? process.cwd()
        const stateRoot = join(workspace, resolved.stateDir)
        const team = await findTeamByCaptain(stateRoot, captain.id, await leadIdentityOfAsync(ctx, captain.session))
        if (team === undefined || team.id !== teamId) {
          res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: 'team not found for this captain' }))
          return
        }
        try {
          const result = await haltTeamWork({
            ctx,
            stateRoot,
            teamId,
            captain,
          })
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(result))
        } catch (error: unknown) {
          ctx.logger.warn(`agent-teams: halt failed for ${teamId}: ${String(error)}`)
          res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: 'failed to stop the team' }))
        }
      },
    }), 'agent-teams: halt route')

    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: '/plugins/dsh-agent-teams/plan',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST', 'cache-control': 'no-store' })
          res.end()
          return
        }
        let payload: Record<string, unknown>
        try {
          payload = await readJsonRequest(req)
        } catch (error: unknown) {
          res.writeHead(error instanceof RequestBodyError ? error.status : 400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : 'invalid request body' }))
          return
        }
        const sessionId = typeof payload['sessionId'] === 'string' ? payload['sessionId'].trim() : ''
        const teamId = typeof payload['teamId'] === 'string' ? payload['teamId'].trim() : ''
        const action = typeof payload['action'] === 'string' ? payload['action'] : ''
        if (sessionId === '' || teamId === '' || action === '') {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: 'sessionId, teamId, and action are required' }))
          return
        }
        const captain = ctx.agents.get(sessionId as import('@deepseek-ai/dsh-session').SessionId)
        if (captain === undefined) {
          res.writeHead(409, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: 'captain session is not attached' }))
          return
        }
        const workspace = captain.session.header.cwd ?? process.cwd()
        const stateRoot = join(workspace, resolved.stateDir)
        const team = await findTeamByCaptain(stateRoot, captain.id, await leadIdentityOfAsync(ctx, captain.session))
        if (team === undefined || team.id !== teamId) {
          res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: 'team not found for this captain' }))
          return
        }
        try {
          if (action === 'approve') {
            const approved = await agentTeamsRuntime.approveStagedTeam(captain, teamId)
            // The browser receives the HTTP result, so the model needs its own
            // control message. steer wakes an idle captain or joins its next
            // step; the tool approve path already returns to the model itself.
            try {
              captain.steer(createUserMessage({
                content: [{ type: 'text', text: stagedPlanApprovedContext(team.name) }],
                source: agentTeamsSource({ kind: 'agent-teams' }, observedSessionFormatVersion(captain)),
              }))
            } catch (error) {
              // Approval is already committed. Do not report a failed approval
              // and invite a retry that could duplicate the user's action.
              ctx.logger.warn(`agent-teams: approval notification failed for ${teamId}: ${String(error)}`)
            }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ ok: true, phase: 'running', ...approved }))
            return
          }
          if (action === 'continue') {
            const continued = await agentTeamsRuntime.continueStagedPlanning(captain, teamId)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ ok: true, phase: 'staged', review: 'awaiting_feedback', ...continued }))
            return
          }
          if (action === 'discard') {
            const discarded = await agentTeamsRuntime.discardStagedTeam(captain, teamId)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ ok: true, phase: 'archived', ...discarded }))
            return
          }
          const dependencies = Array.isArray(payload['dependencies'])
            ? payload['dependencies'].filter((item): item is string => typeof item === 'string')
            : []
          let mutation: StagedPlanMutation
          if (action === 'update_member') {
            if (typeof payload['memberName'] !== 'string'
              || typeof payload['provider'] !== 'string'
              || typeof payload['model'] !== 'string') throw new Error('memberName, provider, and model are required')
            mutation = {
              action,
              memberName: payload['memberName'],
              provider: payload['provider'],
              model: payload['model'],
              ...typeof payload['role'] === 'string' || payload['role'] === null ? { role: payload['role'] as string | null } : {},
              ...typeof payload['reasoningEffort'] === 'string' || payload['reasoningEffort'] === null
                ? { reasoningEffort: payload['reasoningEffort'] as string | null }
                : {},
              ...typeof payload['executionPrompt'] === 'string' || payload['executionPrompt'] === null
                ? { executionPrompt: payload['executionPrompt'] as string | null }
                : {},
              ...typeof payload['tool_policy'] === 'string' ? { toolPolicy: payload['tool_policy'] } : {},
            }
          } else if (action === 'update_task') {
            if (typeof payload['taskId'] !== 'string' || typeof payload['subject'] !== 'string') {
              throw new Error('taskId and subject are required')
            }
            mutation = {
              action,
              taskId: payload['taskId'],
              ...typeof payload['expectedRevision'] === 'number' ? { expectedRevision: payload['expectedRevision'] } : {},
              ...typeof payload['contract'] === 'object' && payload['contract'] !== null ? { contract: payload['contract'] as import('./qg-contract.ts').ContractAmendmentInput } : {},
              subject: payload['subject'],
              dependencies,
              ...typeof payload['description'] === 'string' || payload['description'] === null
                ? { description: payload['description'] as string | null }
                : {},
              ...typeof payload['assignee'] === 'string' || payload['assignee'] === null
                ? { assignee: payload['assignee'] as string | null }
                : {},
            }
          } else if (action === 'add_task') {
            if (typeof payload['subject'] !== 'string') throw new Error('subject is required')
            mutation = {
              action,
              subject: payload['subject'],
              dependencies,
              ...typeof payload['description'] === 'string' || payload['description'] === null
                ? { description: payload['description'] as string | null }
                : {},
              ...typeof payload['assignee'] === 'string' || payload['assignee'] === null
                ? { assignee: payload['assignee'] as string | null }
                : {},
            }
          } else if (action === 'remove_task') {
            if (typeof payload['taskId'] !== 'string') throw new Error('taskId is required')
            mutation = { action, taskId: payload['taskId'] }
          } else if (action === 'remove_member') {
            if (typeof payload['memberName'] !== 'string') throw new Error('memberName is required')
            mutation = { action, memberName: payload['memberName'] }
          } else {
            throw new Error(`unknown plan action "${action}"`)
          }
          const updated = await agentTeamsRuntime.updateStagedPlan(captain, teamId, mutation)
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, phase: updated.phase, members: updated.members.length, tasks: updated.tasks.length }))
        } catch (error: unknown) {
          res.writeHead(409, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : 'plan operation failed' }))
        }
      },
    }), 'agent-teams: plan route')

  // Whale mascot artwork: serve the packaged V2 role/action images to the
  // activity panel. An explicit allowlist guards the route (no path
  // traversal); the images ship with the bundle (files: assets/).
  const artDir = fileURLToPath(new URL('../assets/agent-teams/', import.meta.url))
  const ART_ALLOWLIST = new Set([
    'team-lead-v2.png',
    'member-researcher-v2.png', 'member-engineer-v2.png',
    'member-qa-v2.png', 'member-designer-v2.png',
    'member-security-v2.png', 'member-docs-v2.png',
    'member-data-v2.png', 'member-operator-v2.png',
    'action-working-v2.png', 'action-thinking-v2.png',
    'action-reporting-v2.png', 'action-celebrating-v2.png',
    'action-sleeping-v2.png', 'action-sending-v2.png',
  ])
    // Static image elements cannot attach the Connection token. Register only
    // this allowlisted, non-sensitive asset route on the raw server; all
    // workspace data and mutation routes remain behind authenticatedWebRoutes.
    ctx.effect(() => rawWebServer.register({
      kind: 'prefix',
      path: '/plugins/dsh-agent-teams/assets',
    handler: async (req, res) => {
      let name: string
      try {
        name = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname.split('/').pop() ?? '')
      } catch {
        // Malformed percent-encoding: treat as an unknown asset, not a 400.
        res.writeHead(404)
        res.end()
        return
      }
      if (!ART_ALLOWLIST.has(name)) {
        res.writeHead(404)
        res.end()
        return
      }
      try {
        const data = await readFile(join(artDir, name))
        res.writeHead(200, {
          'content-type': 'image/png',
          'cache-control': 'public, max-age=86400',
        })
        res.end(data)
      } catch (error: unknown) {
        ctx.logger.warn(`agent-teams: artwork read failed for ${name}: ${String(error)}`)
        res.writeHead(404)
        res.end()
      }
      },
    }), 'agent-teams: artwork route')
  }

  registerWebSurface()
  ctx.on('internal/service', (name) => {
    if (WEB_SERVER_KEYS.includes(name as (typeof WEB_SERVER_KEYS)[number])
      || WORKSPACE_KEYS.includes(name as (typeof WORKSPACE_KEYS)[number])
      || name === 'connection') {
      registerWebSurface()
    }
  })
}
