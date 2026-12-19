/**
 * The audited Harness 0.1.2 / 0.1.5 / 0.1.7 subagent boundary. Keep version-specific shapes
 * here: API presence alone is not a promise of support for future versions.
 *
 * Alpha.2 owns followup/registerContinuableSetup; Alpha.5 and rc.1 own a
 * host-only FIFO queue; 0.1.5 uses a queue/steer deliverer. Both emit
 * synchronous agent/session-start with the explicit Agent. Their public
 * sendMessage instead steers a running Agent and must never carry team jobs.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent';
import type { ContentBlock, MessageId, MessageSource } from '@deepseek-ai/dsh-llm';
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session';
import { type MemberToolFilter } from './tool-policies.ts';
type Setup = (childCtx: Context, child: Agent) => () => void;
/** Version-independent creation contract; legacy-only options stay at this seam. */
export interface MemberStartSpec {
    provider: string;
    label: string;
    request: {
        parent: Agent;
        prompt: ContentBlock[];
        agentOptions?: AgentOptions;
        persona?: string;
        toolFilter?: MemberToolFilter;
        /** Optional child working directory (worktree isolation); omitted inherits the parent's. */
        cwd?: string;
    };
    signal: AbortSignal;
}
export declare function usesManagedActivations(runtime: Context['subagents']): boolean;
/** The member-creation fields a provider may expose, per host generation. */
export interface MemberProviderShape {
    continuable?: unknown;
    start?: unknown;
    prepareContinuable?: unknown;
    capabilities?: {
        persona?: unknown;
        toolFilter?: unknown;
    };
}
/** Which creation API this host actually offers; the capability contract keys off it. */
export type MemberCreationHostApi = 'startActivation' | 'startContinuable' | 'none';
export interface MemberProviderRejection {
    code: 'missing-creatable' | 'missing-persona' | 'missing-tool-filter';
    /** The exact field the provider must expose, not a paraphrase. */
    requirement: string;
    hostApi: MemberCreationHostApi;
}
export declare function hostMemberCreationApi(runtime: Context['subagents']): MemberCreationHostApi;
/**
 * One registered provider's member-creation capability on this host, worded for
 * an error listing (`spawn (continuable)`, `acp (start-only)`). Reads the host
 * shape first: the legacy seam is only meaningful on a legacy host.
 */
export declare function memberProviderCapability(runtime: Context['subagents'], provider: MemberProviderShape): string;
/** The provider capability a member start actually needs, per host shape.
 *
 * A modern host starts members through `startActivation` and routes a provider
 * to `manager.startLocal` by testing whether it exposes the legacy
 * `prepareContinuable` seam: `@deepseek-ai/dsh-subagent 0.2.1-rc.2` does
 * `provider.prepareContinuable === void 0 ? startExternal : startLocal`. The
 * `SubagentProvider` type has no `continuable` field, and the real spawn/fork
 * providers only expose `prepareContinuable()`. A newer `continuable === true`
 * is kept as forward compatibility. Requiring `continuable === true` alone
 * rejected every real provider — every member of an already-approved team failed
 * to spawn before any child session existed.
 *
 * A provider that only exposes `start` is not acceptable either: the host would
 * fall through to `startExternal`, making the member a one-shot external run
 * with no child session id, and the first `queueMemberPrompt` would fail.
 */
export declare function memberProviderRejection(runtime: Context['subagents'], provider: MemberProviderShape): MemberProviderRejection | undefined;
export declare function startMember(runtime: Context['subagents'], spec: MemberStartSpec): Promise<{
    childId: SessionId;
}>;
/** Wrap every available creation API, restoring only this plugin's own methods. */
export declare function guardSubagentCreation(ctx: Context, check: (parent: Agent) => void): void;
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'agent-teams': {
            readonly kind: 'agent-teams';
        };
    }
}
/**
 * Package identity this build writes into a pre-v3 plugin-wrapper source.
 *
 * Those hosts have no producer-owned source kind, so the wrapper's `plugin`
 * field is the only authorship record that survives the v3→v4 migration, where
 * an unmapped name becomes `plugin:<name>`. It must therefore name the package
 * that actually wrote the message: a fork that reported the upstream package
 * would misattribute its own messages and would be invisible to a reader that
 * recognizes the local identity.
 *
 * Every stored generation treats the value as free-form — the v0→v1 decoder
 * only requires a nonempty string, and the v2→v3 audit admits the `plugin`
 * kind without inspecting the name — so this stays a pure provenance field.
 */
export declare const AGENT_TEAMS_PLUGIN_NAME = "@local/dsh-agent-teams-enhanced";
/**
 * Upstream package identity, kept so sessions written by the released bundle
 * remain readable as AgentTeams history. This fork never writes it.
 */
export declare const UPSTREAM_AGENT_TEAMS_PLUGIN_NAME = "@nanmicoder/dsh-agent-teams";
/**
 * Plugin-wrapper identities that mean "an AgentTeams build wrote this".
 * The local identity comes first: it is what this build mints.
 */
export declare const AGENT_TEAMS_WRAPPER_NAMES: readonly string[];
/**
 * First stored format generation whose migration edges admit producer-owned
 * source kinds. The released v2→v3 payload audit validates every message source
 * against a closed list of released kinds, so a stored format older than this
 * must carry a released source or the whole session becomes unreadable once a
 * newer host opens it (#160).
 */
export declare const RELEASED_SOURCE_VOCABULARY_VERSION = 3;
/** Source kinds this plugin mints on a host whose stored format admits them. */
export type AgentTeamsSource = {
    readonly kind: 'agent-teams';
} | {
    readonly kind: 'agent-teams-command';
    readonly goal?: string;
    readonly profile?: string;
};
/** Anything that exposes the stored format generation on its live session header. */
export interface SessionFormatBearer {
    readonly session?: {
        readonly header?: {
            readonly version?: unknown;
        };
    } | undefined;
}
/**
 * Stored format generation observed on a live session, when the host exposes it.
 *
 * The module constant is only a fallback: a plugin can resolve a *nested*
 * `@deepseek-ai/dsh-session` copy that belongs to a different host generation
 * than the process loading it (a profile whose lockfile pins the DSH package
 * line, a Desktop shell with an embedded core, a duplicated store). That copy
 * then reports the wrong generation — 0 on a v4 host — which selects the
 * retired `plugin` wrapper and makes every durable AgentTeams message fail the
 * host's own admission check (#236). The live session header belongs to the
 * host that persists the message, so it outranks the resolved module.
 */
export declare function observedSessionFormatVersion(subject?: SessionFormatBearer): number | undefined;
/**
 * Stored session format generation of the running host; 0 when neither the live
 * session nor the resolved module exposes one.
 * @param observed - a live session observation; preferred over the module constant.
 */
export declare function hostSessionFormatVersion(observed?: number): number;
/**
 * Source for one AgentTeams-authored message on the running host.
 *
 * Current hosts mint producer-owned kinds: the Harness documents message
 * sources as a merge-extensible vocabulary without a catch-all, so this plugin
 * declares its own. Hosts that still store a pre-v3 generation are a different
 * contract — their released v2→v3 migration rejects any source outside the
 * released vocabulary, which is exactly how a plugin kind written on an older
 * supported host poisons its session log for every later host. On those hosts
 * the released plugin wrapper is used instead; the goal and profile already
 * travel in the message text.
 * @param modern - the producer-owned source to use where the host admits it.
 * @param observed - the live session's stored format generation, when callers
 * have the owning agent at hand. Never trust the resolved module alone: on a
 * host whose profile pins another DSH line it reports a retired generation and
 * the v4 writer rejects the wrapper (#236).
 * @returns a source accepted by the running host and by its migration chain.
 */
export declare function agentTeamsSource(modern: AgentTeamsSource, observed?: number): MessageSource;
/**
 * Whether one stored message source belongs to an AgentTeams build.
 *
 * Three shapes qualify, and nothing else does: the producer-owned kinds this
 * build mints, and a pre-v3 plugin wrapper naming either this fork or the
 * upstream bundle it was forked from. The wrapper branch must stay a name
 * check rather than `kind === 'plugin'`: on those hosts every plugin writes the
 * same wrapper kind, so accepting the kind alone would attribute an unrelated
 * plugin's message to AgentTeams.
 * @param source - a stored message source of unknown shape.
 * @returns true only for a source this build (or the bundle it derives from) wrote.
 */
export declare function isAgentTeamsSource(source: unknown): boolean;
/**
 * 0.1.6 moved startup admission to serial agent/created. Older created events
 * have no source and precede session-start; ignore those until the old hook.
 * Keep the removed event's type confined to this audited compatibility seam.
 */
export declare function onAgentReady(ctx: Context, listener: (agent: Agent, vetoable: boolean) => void): () => void;
/** Read child-owned history, excluding any descriptor inherited from a parent. */
export declare function sessionOwnEvents(session: Session): readonly SessionEvent[];
/** Legacy hosts log each chunk separately; current hosts embed the committed stream. */
export declare function outputLimitTurn(event: SessionEvent): number | undefined;
/**
 * Tokens and turns recorded by assistant steps at or after `from`.
 *
 * Each `assistant/message` carries the step's `usage` when the adapter reported
 * accounting, so summing the events after a watermark measures exactly one
 * attempt. `totalTokens` is preferred because adapters publish it only when it
 * is authoritative; otherwise input+output is the fallback. A step without
 * usage contributes nothing rather than a guess. The turn count is the number
 * of distinct `turn` values, which is what a budget means by "turns".
 * @param events - the member's own session log.
 * @param from - index where the measurement starts (0 when unknown).
 */
export declare function sumAssistantUsage(events: readonly SessionEvent[], from: number): {
    tokens: number;
    turns: number;
};
/** rc.2 summaries use tree names; the new structured reason owns the outcome. */
export declare function successfulSubagentSettlement(source: MessageSource | undefined): source is Extract<MessageSource, {
    kind: 'subagent-settled';
}>;
/** Install before the first request, including cold resume, with HMR cleanup. */
export declare function installContinuableMemberSetup(ctx: Context, setup: Setup): void;
/** Queue a distinct host-authored turn; never substitute model-message steer. */
export declare function queueMemberPrompt(runtime: Context['subagents'], parent: Agent, childId: SessionId, content: ContentBlock[], signal: AbortSignal): Promise<MessageId>;
/** Coordination joins the nearest step, including waking an idle/cold child. */
export declare function steerMemberPrompt(runtime: Context['subagents'], parent: Agent, childId: SessionId, content: ContentBlock[], signal: AbortSignal, live?: Agent): Promise<MessageId>;
/** Guard all resumable delivery paths, preserving the native service receiver. */
export declare function guardSubagentDelivery(ctx: Context, isRetired: (sender: Agent, targetId: SessionId) => Promise<boolean>): void;
/**
 * Names the host's `tools.restrict()` would admit for this agent's layer
 * chain, or undefined when the host does not expose its registry view.
 * restrict() rejects unknown names with a hard error, so the spawn path must
 * check entries against this view before forwarding them. Source:
 * dsh-tools view()/restrict() in 0.1.5-rc.1; older Harness generations lack
 * the surface and keep the verbatim list.
 */
export declare function restrictableToolNames(agent: Agent): ReadonlySet<string> | undefined;
/**
 * Member `toolFilter` for one spawn. Captain-only names are registered by
 * this plugin itself and always resolvable; the depth-related entries name
 * HOST tools and are only known under some compositions, so they must be
 * resolved against the running host's registry: the delegation tool name is
 * host configuration (dsh-tool-subagent `toolName`, default `subagent`,
 * renamed per composition, e.g. `subagent_fork` in web-style profiles), and
 * forwarding a name the host dropped aborts every member spawn (#163, #164).
 * Depth enforcement itself does not depend on these names —
 * installMemberDelegationGuard bounds descendant creation by parent chain.
 *
 * This is the legacy filter of a member without a configured tool policy; a
 * selected policy resolves through `resolveMemberToolFilter` instead (#59).
 */
export declare function memberToolFilter(maxDepth: number | undefined, knownTools: ReadonlySet<string> | undefined): MemberToolFilter;
/**
 * Start one member, dropping only the built-in filter names the host reports
 * as unknown and retrying.
 *
 * Resolving the filter against the registry view ({@link memberToolFilter})
 * only covers hosts that expose one. A rejected filter still leaves the member
 * without a session for the lifetime of the team, so the start must survive the
 * cases that resolution cannot see — no registry view, a name that is known but
 * not restrictable, a composition that mounted differently than expected. The
 * host names the offenders in its rejection, so the relaxable ones are removed
 * and the start retried.
 *
 * Only `relaxableDeny` names may be dropped, and only from `deny`. The default
 * is exactly the built-in captain-only and depth entries (#163/#164); a name an
 * owner-declared tool policy contributed is never removed, because silently
 * spawning a member with a different filter than the owner declared is contract
 * drift, not recovery. Dropping a denied name the host does not register
 * changes nothing; dropping an allowed name would loosen the policy, so `allow`
 * is never relaxed and the four required coordination tools can never be
 * removed.
 * @param start - performs one start attempt for the given `toolFilter`.
 * @param filter - the filter to attempt first.
 * @param relaxableDeny - built-in deny names the retry may drop.
 * @returns the started member.
 */
export declare function startMemberWithLenientFilter<T>(start: (filter: MemberToolFilter) => Promise<T>, filter: MemberToolFilter, relaxableDeny?: readonly string[]): Promise<T>;
/** Targeted recursive cancellation renamed with the unified activation manager. */
export declare function drainMemberChildren(runtime: Context['subagents'], parent: Agent, ids: readonly SessionId[]): Promise<void>;
export {};
