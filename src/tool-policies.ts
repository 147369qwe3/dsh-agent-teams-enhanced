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

import { CAPTAIN_TOOL_NAMES, MEMBER_TOOL_NAMES } from './tool-names.ts'

/** Host tools denied when member delegation is switched off (`memberMaxDepth: 0`). */
const DEPTH_DENY_TOOLS = ['subagent', 'send_message'] as const

/** The PTC presentation transport is reserved and cannot be named by a filter. */
const RESERVED_TOOL_NAME = 'run_code'

/**
 * Runtime-owned mechanics that must remain callable even under an allow-list.
 *
 * `run_code` is the reserved PTC presentation transport (its inner calls are
 * each checked by this guard); `structured_output` is the subagent protocol's
 * completion tool, registered on the child's own tool layer.
 */
const POLICY_INFRASTRUCTURE_TOOLS: readonly string[] = [RESERVED_TOOL_NAME, 'structured_output']

/**
 * Deny names the lenient spawn retry may drop when the host reports them
 * unknown: exactly the built-in captain-only and depth entries (#163/#164).
 * Names an owner policy declares are never relaxed — a policy that the host
 * cannot apply must fail loud instead of silently applying a different one.
 */
export const BUILTIN_DENY_TOOLS: readonly string[] = [...CAPTAIN_TOOL_NAMES, ...DEPTH_DENY_TOOLS]

/** One owner-declared reusable member tool policy. */
export interface MemberToolPolicy {
  /** Global tool names that stay visible; coordination tools are added automatically. */
  allow?: string[]
  /** Global tool names removed from visibility; captain-only tools are added automatically. */
  deny?: string[]
}

/** The immutable effective filter of one member. */
export interface MemberToolFilter {
  /** Visible global tools; absent means "no allow-list" (everything not denied stays). */
  allow?: string[]
  /** Removed global tools; never empty (the captain-only deny list is always included). */
  deny: string[]
}

/**
 * The host's general restriction shape. It is also the shape of historical
 * subagent descriptor filters, where `allow` and `deny` are readonly and may
 * each be absent.
 */
export interface GuardedToolFilter {
  readonly allow?: readonly string[]
  readonly deny?: readonly string[]
}

/** How the running host resolves the depth entries; both fields are optional. */
export interface ToolPolicyContext {
  /** Member delegation depth cap; `0` denies the host delegation tools when they exist. */
  maxDepth?: number
  /** Names the host's `tools.restrict()` would admit, or undefined without a registry view. */
  knownTools?: ReadonlySet<string>
}

/** Trim, drop blanks, and de-duplicate names, preserving first-seen order. */
export function dedupeToolNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    result.push(name)
  }
  return result
}

/**
 * Validate and normalize one declared policy. Empty policies and empty lists
 * are configuration mistakes: an `allow: []` policy would hide even the
 * coordination tools, and a policy with neither list restricts nothing.
 * Denying a required coordination tool is rejected for the same reason.
 * @param id - the policy id, used in error messages.
 * @param policy - the declared policy.
 * @returns the normalized policy (trimmed, de-duplicated, blanks dropped).
 */
export function normalizeToolPolicy(id: string, policy: MemberToolPolicy): MemberToolPolicy {
  const allow = policy.allow === undefined ? undefined : dedupeToolNames(policy.allow)
  const deny = policy.deny === undefined ? undefined : dedupeToolNames(policy.deny)
  if (allow === undefined && deny === undefined) {
    throw new Error(`tool policy "${id}" must declare "allow" and/or "deny"`)
  }
  if (allow !== undefined && allow.length === 0) {
    throw new Error(`tool policy "${id}" has an empty allow list`)
  }
  if (deny !== undefined && deny.length === 0) {
    throw new Error(`tool policy "${id}" has an empty deny list`)
  }
  const reserved = [...allow ?? [], ...deny ?? []].filter(name => name === RESERVED_TOOL_NAME)
  if (reserved.length > 0) {
    throw new Error(`tool policy "${id}" names the reserved presentation transport "${RESERVED_TOOL_NAME}"`)
  }
  const required = (deny ?? []).filter(name => MEMBER_TOOL_NAMES.includes(name))
  if (required.length > 0) {
    throw new Error(
      `tool policy "${id}" denies required member coordination tool${required.length > 1 ? 's' : ''} ${required.join(', ')}; those tools stay available to every member`,
    )
  }
  return {
    ...allow === undefined ? {} : { allow },
    ...deny === undefined ? {} : { deny },
  }
}

/**
 * Validate every configured policy once, at plugin mount, so a malformed
 * deployment config fails loud instead of at the first member creation.
 * @param raw - the configured `toolPolicies` map.
 * @returns normalized policies keyed by trimmed id.
 */
export function parseToolPolicies(raw: Record<string, MemberToolPolicy> | undefined | null): Record<string, MemberToolPolicy> {
  // Null-prototype: a policy id is data, so `constructor`, `toString`, or
  // `__proto__` must never resolve through the object prototype.
  const policies: Record<string, MemberToolPolicy> = Object.create(null) as Record<string, MemberToolPolicy>
  for (const [rawId, policy] of Object.entries(raw ?? {})) {
    const id = rawId.trim()
    if (id === '') throw new Error('configured toolPolicies include an empty policy id')
    if (Object.hasOwn(policies, id)) throw new Error(`configured toolPolicies include duplicate policy id "${id}"`)
    policies[id] = normalizeToolPolicy(id, policy)
  }
  return policies
}

/**
 * The policy behind one selected id, or `undefined` when this deployment no
 * longer declares it (a config change after the member was created). Used on
 * paths that must not fail a durable record merely because the owner edited
 * configuration; selection itself uses {@link requireToolPolicy}.
 * @param policies - normalized configured policies.
 * @param id - the selected policy id.
 * @returns the declared policy, or undefined.
 */
export function optionalToolPolicy(policies: Record<string, MemberToolPolicy>, id: string): MemberToolPolicy | undefined {
  return Object.hasOwn(policies, id) ? policies[id] : undefined
}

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
export function memberSpawnRelaxableDeny(policy: MemberToolPolicy | undefined, policySelected = policy !== undefined): readonly string[] {
  if (!policySelected) return BUILTIN_DENY_TOOLS
  if (policy === undefined) return []
  const ownerDeny = new Set(policy.deny ?? [])
  return BUILTIN_DENY_TOOLS.filter(name => !ownerDeny.has(name))
}

/**
 * The policy behind one selected id. A model-facing selection may only name a
 * policy the deployment owner declared, so an unknown id is an error raised
 * before any member is persisted.
 * @param policies - normalized configured policies.
 * @param id - the selected policy id.
 * @returns the declared policy.
 */
export function requireToolPolicy(policies: Record<string, MemberToolPolicy>, id: string): MemberToolPolicy {
  // Own-property lookup only: `constructor`, `toString`, and `__proto__` are
  // unknown ids, not accidentally inherited functions.
  const policy = Object.hasOwn(policies, id) ? policies[id] : undefined
  if (policy === undefined) {
    const available = Object.keys(policies).sort()
    throw new Error(
      `unknown tool policy "${id}"${available.length === 0
        ? ' (no toolPolicies are configured in this deployment)'
        : ` (configured: ${available.join(', ')})`}`,
    )
  }
  return policy
}

/**
 * Resolve one policy into the concrete set of tools it allows, over the host's
 * restrictable universe. A deny-only policy allows everything in that universe
 * except its deny list; an allow-list policy allows exactly its allow list
 * (plus the four coordination tools, which the host always grants).
 */
export function policyAllowedTools(
  policy: MemberToolPolicy | undefined,
  universe: readonly string[],
): Set<string> {
  const allowed = new Set<string>()
  if (policy?.allow === undefined) {
    for (const name of universe) allowed.add(name)
    for (const name of MEMBER_TOOL_NAMES) allowed.add(name)
    for (const name of policy?.deny ?? []) allowed.delete(name)
  } else {
    for (const name of policy.allow) allowed.add(name)
    for (const name of MEMBER_TOOL_NAMES) allowed.add(name)
    for (const name of policy?.deny ?? []) allowed.delete(name)
  }
  return allowed
}

/**
 * Compare a task policy against a member policy and return the effective
 * tool set, or a readable widening error. This is static and read-only: it
 * never touches the member's spawn filter, the host filter, or team.json.
 * @param memberPolicy - the member's declared policy, or undefined.
 * @param taskPolicy - the task's declared policy, or undefined.
 * @param universe - the host's restrictable tool names.
 * @returns either `{ ok: true, effective }` or `{ ok: false, reasonCode, message, extraTools }`.
 */
export function resolveTaskToolPolicy(
  memberPolicy: MemberToolPolicy | undefined,
  taskPolicy: MemberToolPolicy | undefined,
  universe: readonly string[],
): { ok: true; effective: MemberToolFilter } | {
  ok: false
  reasonCode: 'TASK_TOOL_POLICY_WIDENING' | 'TASK_TOOL_POLICY_RESOLUTION_FAILED'
  message: string
  extraTools: string[]
} {
  try {
    const memberAllowed = policyAllowedTools(memberPolicy, universe)
    const taskAllowed = policyAllowedTools(taskPolicy, universe)
    // The effective set is the intersection; a non-empty widening request is a
    // subset violation, not a task that can silently proceed.
    const intersection = new Set<string>()
    for (const name of taskAllowed) if (memberAllowed.has(name)) intersection.add(name)
    if (intersection.size === 0) {
      return {
        ok: false,
        reasonCode: 'TASK_TOOL_POLICY_WIDENING',
        message: 'task policy has no tools in common with the member policy (effective set is empty)',
        extraTools: [],
      }
    }
    // Reject any widening request: a tool the task policy allows but the member
    // does not. The effective set must equal the intersection, so a task that
    // tries to re-admit a denied name fails here.
    const extraTools = [...taskAllowed].filter(name => !memberAllowed.has(name))
    if (extraTools.length > 0) {
      return {
        ok: false,
        reasonCode: 'TASK_TOOL_POLICY_WIDENING',
        message: `task policy requests tools the member cannot use: ${extraTools.join(', ')}`,
        extraTools,
      }
    }
    const deny = dedupeToolNames([...(memberPolicy?.deny ?? []), ...CAPTAIN_TOOL_NAMES])
    return { ok: true, effective: { allow: [...intersection], deny } }
  } catch (error: unknown) {
    return {
      ok: false,
      reasonCode: 'TASK_TOOL_POLICY_RESOLUTION_FAILED',
      message: `could not resolve task tool policy: ${String(error)}`,
      extraTools: [],
    }
  }
}

/**
 * Turn a selected policy (or no policy) into the immutable effective filter.
 *
 * Without `knownTools` the host's delegation names are forwarded verbatim, as
 * before #163: the spawn retry drops whatever the host reports unknown.
 * @param policy - the normalized policy, or undefined for the legacy behavior.
 * @param context - depth cap and the host's restrictable-name view.
 * @returns the effective filter handed to `startContinuable`.
 */
export function resolveMemberToolFilter(policy: MemberToolPolicy | undefined, context: ToolPolicyContext = {}): MemberToolFilter {
  if (policy !== undefined && policy.allow === undefined && policy.deny === undefined) {
    throw new Error('a tool policy must declare "allow" and/or "deny"')
  }
  const depthDeny = context.maxDepth === 0
    ? DEPTH_DENY_TOOLS.filter(name => context.knownTools === undefined || context.knownTools.has(name))
    : []
  const deny = dedupeToolNames([...(policy?.deny ?? []), ...CAPTAIN_TOOL_NAMES, ...depthDeny])
  if (policy?.allow === undefined) return { deny }
  // A denied name can never be re-admitted: allow and deny intersect in the
  // host, and the snapshot must say the same thing the host will enforce.
  const allow = dedupeToolNames([...policy.allow, ...MEMBER_TOOL_NAMES]).filter(name => !deny.includes(name))
  if (allow.length === 0) throw new Error('a tool policy allow list cannot be empty once captain-only tools are removed')
  return { allow, deny }
}

/**
 * Why the member execution guard must reject one tool call, or undefined when
 * it may proceed. An explicit deny wins; an allow-list denies anything outside
 * it except the runtime mechanics that keep PTC and subagent completion usable.
 */
export function memberToolPolicyGuardReason(filter: GuardedToolFilter, toolName: string): string | undefined {
  if (filter.deny?.includes(toolName) === true) {
    return `agent-teams: member tool policy denies tool "${toolName}"`
  }
  if (filter.allow === undefined || filter.allow.includes(toolName)) return undefined
  if (POLICY_INFRASTRUCTURE_TOOLS.includes(toolName)) return undefined
  return `agent-teams: member tool policy does not allow tool "${toolName}" (allowed: ${filter.allow.join(', ')})`
}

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
export function installMemberToolPolicyGuard(
  agent: { readonly ctx: unknown },
  filter: GuardedToolFilter,
): (() => void) | undefined {
  const tools = (agent.ctx as {
    tools?: {
      guard?: (guard: (execution: { name: string }) => string | undefined) => () => void
    }
  }).tools
  if (typeof tools?.guard !== 'function') return undefined
  const snapshot: GuardedToolFilter = {
    ...(filter.allow === undefined ? {} : { allow: [...filter.allow] }),
    ...(filter.deny === undefined ? {} : { deny: [...filter.deny] }),
  }
  return tools.guard.call(tools, execution => memberToolPolicyGuardReason(snapshot, execution.name))
}
