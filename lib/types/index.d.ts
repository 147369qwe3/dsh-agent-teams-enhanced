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
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { type TeamProfileConfig } from './profiles.ts';
import { type MemberToolPolicy } from './tool-policies.ts';
/** Host row / plugin identity of the enhanced fork. */
export declare const name = "agent-teams-enhanced";
export declare const inject: string[];
/** Plugin configuration. */
export interface Config {
    /**
     * State directory name under the captain's workspace; team state lives at
     * `<workspace>/<stateDir>/<teamId>/` (default `.agent-teams-enhanced`).
     * The fork never reads the upstream `.agent-teams` directory, so teams
     * written by the original plugin stay untouched and invisible here.
     */
    stateDir?: string;
    /** `ctx.subagents` provider used to spawn members; must support continuable children and personas (default `spawn`). */
    memberProvider?: string;
    /**
     * Optional model override applied to every member. The id is used verbatim.
     * When the captain's provider does not advertise it, the provider that does
     * is resolved from the live catalogs (only if exactly one advertises it);
     * set `memberLlmProvider` to name the owner explicitly instead.
     */
    memberModel?: string;
    /**
     * LLM provider route that owns `memberModel`. Set this when the member model
     * is served by a different provider than the captain's session; without it
     * the captain's provider is only used if it actually advertises the model,
     * and an ambiguous or unowned model fails with the provider catalogs instead
     * of being silently paired with the captain's route (issue #189).
     * Distinct from `memberProvider`, which is the subagent runtime backend.
     */
    memberLlmProvider?: string;
    /** Prompt injected into member personas and automatic task assignments. */
    executionPrompt?: string;
    /** Plugin-wide fallback route for unavailable member models. */
    fallback?: import('./profiles.ts').TeamModelFallbackConfig;
    /** Member delegation depth cap (default `0`; `0` forbids delegation entirely). */
    memberMaxDepth?: number;
    /** Team size cap in members (default `8`). */
    maxMembers?: number;
    /** Named multi-role team profiles. */
    profiles?: Record<string, TeamProfileConfig>;
    /**
     * Reusable per-member tool policies declared by the deployment owner (#59),
     * keyed by policy id. A member selects one by id (`tool_policy` on
     * `agent_teams_add_member`, a plan member, or a profile member row); the
     * Captain model can select an existing policy but never submit raw lists.
     * `allow` keeps only the named global tools (the four coordination tools are
     * always added); `deny` removes the named global tools. Captain-only tools
     * stay denied either way.
     */
    toolPolicies?: Record<string, MemberToolPolicy>;
    /**
     * Wall-clock ceiling in milliseconds for one preflight planning model call
     * attempt (default `300000`); retries get their own attempt budget, so the
     * worst case is attempt count times this value. Planning models routinely
     * think for 40-60 s before the first token, so a 60 s ceiling failed most
     * discussions on a slow route. Never 0 or negative.
     */
    preflightTimeoutMs?: number;
    /**
     * Idle budget in milliseconds for one preflight model call (default
     * `150000`): the call fails when no chunk arrives for this long, and the
     * budget restarts on every chunk. This is the stall detector; the wall-clock
     * ceiling above still bounds the total. Never 0 or negative.
     */
    preflightIdleMs?: number;
    /**
     * Maximum characters retained from each preflight model response
     * (default `8000`). Extra streamed text is ignored so oversized drafts or a
     * runaway synthesis cannot blow up the approval payload. Never 0 or negative.
     */
    preflightMaxChars?: number;
    /**
     * Output-token ceiling for each preflight model call (default `6000`).
     * Reasoning tokens count against it on most OpenAI-compatible endpoints, so a
     * ceiling derived from the character cap (2000 for 8000 chars) left
     * reasoning-heavy models with no room to write the plan. Never 0 or negative.
     */
    preflightMaxTokens?: number;
    /**
     * Total attempts per preflight model call, initial attempt included
     * (default `2`). Retries use capped exponential backoff (500 ms, 1 s, 2 s …
     * up to 8 s) and never follow a caller cancellation. Set `1` to disable
     * retries. Never 0 or negative.
     */
    preflightAttempts?: number;
    /**
     * Reasoning effort requested from a preflight planning model (default
     * `low`). Planning needs breadth, not long chains, and a high effort is the
     * main reason a single call can spend its whole budget thinking. The effort is
     * only sent when the model advertises it; an empty string leaves the model's
     * own default in place.
     */
    preflightReasoningEffort?: string;
    /**
     * Default model routes for a preflight discussion, in priority order. When
     * the caller omits every provider/model argument, the first configured routes
     * that still exist in the live model directory are used without asking the
     * user again (two routes for dual-model mode, the first one for
     * single-model mode). Explicitly passed routes still require `confirmed: true`.
     */
    preflightDefaultRoutes?: Array<{
        provider: string;
        model: string;
    }>;
    /** Prompt-section order for the usage policy (default `117`, after delegation policy). */
    promptSectionOrder?: number;
    /**
     * Register the deterministic `/agent-teams` activation surfaces (the
     * closed-namespace slash command and the plain-text gesture boundary).
     * Disable to keep the natural-language trigger as the only entry point.
     */
    slashCommand?: boolean;
}
export declare const Config: z<Config>;
/** The model-facing usage policy: when and how to drive AgentTeams. */
export declare function usageSectionText(toolNames: string, profilesText?: string): string;
export declare function apply(ctx: Context, config: Config): void;
