/**
 * Owner-declared, reusable per-member tool policies (#59).
 *
 * A deployment owner declares reusable policies under `toolPolicies`; a member
 * *selects* one by id (`tool_policy` on `agent_teams_add_member`, an inline
 * plan member, or a profile member row). The Captain model can therefore only
 * choose an existing policy — it can never submit raw allow/deny lists or
 * invent one at runtime.
 *
 * One pure resolver turns the selection into the immutable effective filter
 * that is persisted on the member (`toolPolicy` + `toolFilter`). The host's
 * `tools.restrict()` seam hides the named global tools from the child's
 * schemas; an additional scoped `tools.guard()` enforces the same filter for
 * tools registered on the member's own layer, which the host deliberately
 * leaves outside `tools.restrict()`. This is a tool visibility / invocation
 * policy for model tools, not an OS sandbox.
 *
 * Invariants (issue #59):
 * 1. the captain-only deny list always applies and cannot be undone by a
 *    policy — the host intersects `allow` and `deny`, so a denied name never
 *    becomes visible again;
 * 2. the four member coordination tools stay available, and a policy may not
 *    deny them;
 * 3. an allow-list policy explicitly includes those coordination tools;
 * 4. the effective deny list is the union of the policy deny list and the
 *    captain-only deny list.
 * @module dsh-agent-teams/tool-policies
 */
/**
 * Deny names the lenient spawn retry may drop when the host reports them
 * unknown: exactly the built-in captain-only and depth entries (#163/#164).
 * Names an owner policy declares are never relaxed — a policy that the host
 * cannot apply must fail loud instead of silently applying a different one.
 */
export declare const BUILTIN_DENY_TOOLS: readonly string[];
/** One owner-declared reusable member tool policy. */
export interface MemberToolPolicy {
    /** Global tool names that stay visible; coordination tools are added automatically. */
    allow?: string[];
    /** Global tool names removed from visibility; captain-only tools are added automatically. */
    deny?: string[];
}
/** The immutable effective filter of one member. */
export interface MemberToolFilter {
    /** Visible global tools; absent means "no allow-list" (everything not denied stays). */
    allow?: string[];
    /** Removed global tools; never empty (the captain-only deny list is always included). */
    deny: string[];
}
/**
 * The host's general restriction shape. It is also the shape of historical
 * subagent descriptor filters, where `allow` and `deny` are readonly and may
 * each be absent.
 */
export interface GuardedToolFilter {
    readonly allow?: readonly string[];
    readonly deny?: readonly string[];
}
/** How the running host resolves the depth entries; both fields are optional. */
export interface ToolPolicyContext {
    /** Member delegation depth cap; `0` denies the host delegation tools when they exist. */
    maxDepth?: number;
    /** Names the host's `tools.restrict()` would admit, or undefined without a registry view. */
    knownTools?: ReadonlySet<string>;
}
/** Trim, drop blanks, and de-duplicate names, preserving first-seen order. */
export declare function dedupeToolNames(names: readonly string[]): string[];
/**
 * Validate and normalize one declared policy. Empty policies and empty lists
 * are configuration mistakes: an `allow: []` policy would hide even the
 * coordination tools, and a policy with neither list restricts nothing.
 * Denying a required coordination tool is rejected for the same reason.
 * @param id - the policy id, used in error messages.
 * @param policy - the declared policy.
 * @returns the normalized policy (trimmed, de-duplicated, blanks dropped).
 */
export declare function normalizeToolPolicy(id: string, policy: MemberToolPolicy): MemberToolPolicy;
/**
 * Validate every configured policy once, at plugin mount, so a malformed
 * deployment config fails loud instead of at the first member creation.
 * @param raw - the configured `toolPolicies` map.
 * @returns normalized policies keyed by trimmed id.
 */
export declare function parseToolPolicies(raw: Record<string, MemberToolPolicy> | undefined | null): Record<string, MemberToolPolicy>;
/**
 * The policy behind one selected id, or `undefined` when this deployment no
 * longer declares it (a config change after the member was created). Used on
 * paths that must not fail a durable record merely because the owner edited
 * configuration; selection itself uses {@link requireToolPolicy}.
 * @param policies - normalized configured policies.
 * @param id - the selected policy id.
 * @returns the declared policy, or undefined.
 */
export declare function optionalToolPolicy(policies: Record<string, MemberToolPolicy>, id: string): MemberToolPolicy | undefined;
/**
 * The deny names one spawn may relax for a member that selected a policy.
 *
 * The built-in captain/depth entries keep the #163/#164 recovery path, but a
 * name the owner explicitly declared in the policy's own `deny` list is never
 * relaxable — even when it is also a built-in entry (`send_message` and
 * `subagent` are depth entries, and every captain-only name is a built-in
 * deny). Dropping such a name would spawn the member under a different policy
 * than the owner declared, which is contract drift rather than recovery.
 * @param policy - the member's selected policy, or undefined when the member
 *   selected none (or the id is no longer configured).
 * @param policySelected - whether the member selected a policy at all. A
 *   selected id whose policy is no longer configured relaxes nothing, so the
 *   member fails loud instead of spawning under an unknown filter.
 * @returns the deny names the lenient retry may drop.
 */
export declare function memberSpawnRelaxableDeny(policy: MemberToolPolicy | undefined, policySelected?: boolean): readonly string[];
/**
 * The policy behind one selected id. A model-facing selection may only name a
 * policy the deployment owner declared, so an unknown id is an error raised
 * before any member is persisted.
 * @param policies - normalized configured policies.
 * @param id - the selected policy id.
 * @returns the declared policy.
 */
export declare function requireToolPolicy(policies: Record<string, MemberToolPolicy>, id: string): MemberToolPolicy;
/**
 * Resolve one policy into the concrete set of tools it allows, over the host's
 * restrictable universe. A deny-only policy allows everything in that universe
 * except its deny list; an allow-list policy allows exactly its allow list
 * (plus the four coordination tools, which the host always grants).
 */
export declare function policyAllowedTools(policy: MemberToolPolicy | undefined, universe: readonly string[]): Set<string>;
/**
 * Compare a task policy against a member policy and return the effective
 * tool set, or a readable widening error. This is static and read-only: it
 * never touches the member's spawn filter, the host filter, or team.json.
 * @param memberPolicy - the member's declared policy, or undefined.
 * @param taskPolicy - the task's declared policy, or undefined.
 * @param universe - the host's restrictable tool names.
 * @returns either `{ ok: true, effective }` or `{ ok: false, reasonCode, message, extraTools }`.
 */
export declare function resolveTaskToolPolicy(memberPolicy: MemberToolPolicy | undefined, taskPolicy: MemberToolPolicy | undefined, universe: readonly string[]): {
    ok: true;
    effective: MemberToolFilter;
} | {
    ok: false;
    reasonCode: 'TASK_TOOL_POLICY_WIDENING' | 'TASK_TOOL_POLICY_RESOLUTION_FAILED';
    message: string;
    extraTools: string[];
};
/**
 * Turn a selected policy (or no policy) into the immutable effective filter.
 *
 * Without `knownTools` the host's delegation names are forwarded verbatim, as
 * before #163: the spawn retry drops whatever the host reports unknown.
 * @param policy - the normalized policy, or undefined for the legacy behavior.
 * @param context - depth cap and the host's restrictable-name view.
 * @returns the effective filter handed to `startContinuable`.
 */
export declare function resolveMemberToolFilter(policy: MemberToolPolicy | undefined, context?: ToolPolicyContext): MemberToolFilter;
/**
 * Why the member execution guard must reject one tool call, or undefined when
 * it may proceed. An explicit deny wins; an allow-list denies anything outside
 * it except the runtime mechanics that keep PTC and subagent completion usable.
 */
export declare function memberToolPolicyGuardReason(filter: GuardedToolFilter, toolName: string): string | undefined;
/**
 * Install the monotonic execution guard for one member scope.
 *
 * `tools.restrict()` only filters inherited/global tools and intentionally
 * leaves scoped registrations (for example `cua_run_code`) callable. The host
 * runs model calls through every guard on the agent's layer chain, so this
 * check closes that gap for fresh activations and cold resumes. Returns
 * undefined when the running host has no scoped guard capability; callers
 * with an allow-list must fail closed instead of assuming visibility was
 * enforcement.
 */
export declare function installMemberToolPolicyGuard(agent: {
    readonly ctx: unknown;
}, filter: GuardedToolFilter): (() => void) | undefined;
