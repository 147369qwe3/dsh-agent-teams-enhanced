/**
 * Mount-time mutual exclusion for the renamed AgentTeams fork.
 *
 * The fork keeps the upstream `agent_teams_*` tool names because the whole
 * captain protocol, the profile templates and stored team state speak that
 * vocabulary. The host tool registry is global and rejects a second definition
 * of the same name, so the fork cannot run beside the original plugin — but a
 * bare rename would only fail later, inside the first registration, after this
 * plugin already installed its scheduler, mailbox and prompt effects.
 *
 * This module answers one question *before* any of those effects exist: does
 * the global tool registry already expose any name this plugin is about to
 * claim? It is pure (a lookup in, a list out) so the rule can be tested without
 * a host, and `apply()` calls it as its first statement.
 *
 * @module dsh-agent-teams-enhanced/activation-guard
 */
/** The only part of the host tool registry this guard needs. */
export interface TeamToolLookup {
    /** Global definition of `name`, or `undefined` when nobody registered it. */
    get(name: string): unknown;
}
/**
 * Names from {@link TEAM_TOOL_NAMES} that another registration already owns.
 * @param lookup - global tool registry view (`ctx.tools`).
 * @param names - tool names this plugin is about to register.
 * @returns occupied names in declaration order; empty when the mount is safe.
 */
export declare function findOccupiedTeamTools(lookup: TeamToolLookup, names?: readonly string[]): string[];
/**
 * Operator-facing explanation of a refused mount. It must name the conflict,
 * the likely other implementation, the two supported resolutions, and state
 * that nothing was mounted — guessing a fix from a stack trace is not enough.
 * @param occupied - the conflicting tool names.
 */
export declare function teamToolConflictError(occupied: readonly string[]): string;
/**
 * Throw when any tool name this plugin is about to claim is already registered.
 * Called first in `apply()`; a throw here means no side effect ran yet.
 * @param lookup - global tool registry view.
 * @param names - tool names this plugin is about to register.
 */
export declare function assertNoTeamToolConflict(lookup: TeamToolLookup, names?: readonly string[]): void;
