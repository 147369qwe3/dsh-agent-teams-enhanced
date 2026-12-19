import { assertStateWriter } from './state-writer.ts'
/**
 * tools-guards: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */

import { readArtifactScope } from './artifacts.ts'
import { classifyScopePath, parseScopeEntry } from './qg-paths.ts'
import { forkLineageNote, leadIdentityOfAsync, sessionLeadsTeamAsync } from './lineage.ts'
import { artifactDrift, bindReviewToRevision, isDocumentationPath, isGeneratedPath, isSemanticPath, isVersionMetadataPath, reviewChainDead, verdictScopePatterns } from './quality-gates.ts'
import { CAPTAIN_KEY, findTeamByCaptain, findTeamByParticipant, readTeam, taskKindOf } from './state.ts'
import { type ToolsConfig } from './tools-types.ts'
import { type TeamMember, type TeamState, type TeamTask } from './types.ts'
import { type Context } from '@deepseek-ai/cordis'
import { type Agent } from '@deepseek-ai/dsh-agent'
import { type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { join } from 'node:path'

export function requireCaptain(exec: ToolRunContext): Agent {
  if (!exec.agent) {
    throw new Error('agent_teams tools require a calling agent (exec.agent was undefined)')
  }
  return exec.agent
}

/** The captain's workspace directory (team state root parent). */

export function workspaceOf(agent: Agent): string {
  return agent.session.header.cwd ?? process.cwd()
}

/** Resolved absolute state root. */

export function stateRootOf(workspace: string, config: ToolsConfig): string {
  return join(workspace, config.stateDir)
}

/** State root for preflight tools; the calling agent may be absent in tests. */

export function preflightStateRootOf(exec: ToolRunContext, config: ToolsConfig): string {
  return stateRootOf(exec.agent === undefined ? process.cwd() : workspaceOf(exec.agent), config)
}

/** Process-local lock key scoped by workspace state root and team id. */

export function teamLockKey(stateRoot: string, teamId: string): string {
  return `team:${stateRoot}:${teamId}`
}

/**
 * Record a refused dispatch/claim on the member row.
 *
 * The scheduler path and a member's own claim both fail in the same places — a
 * write scope that cannot be snapshotted, or a verdict whose scope cannot be
 * bound — and both must leave the same durable trace, or `agent_teams_status`
 * shows an idle member beside a pending task with no reason. One helper keeps
 * the shape and the truncation identical across both callers.
 *
 * @param team - fresh team state, mutated in place (caller persists it).
 * @param memberName - the member whose dispatch/claim was refused.
 * @param error - the thrown refusal.
 * @returns the stored reason, or `undefined` when no active member matched.
 */
export function recordMemberDispatchFailure(team: TeamState, memberName: string, error: unknown): string | undefined {
  const reason = error instanceof Error ? error.message : String(error)
  const truncated = reason.length > 600 ? `${reason.slice(0, 600)}…` : reason
  const member = team.members.find(candidate => candidate.name === memberName && candidate.status !== 'removed')
  if (member === undefined) return undefined
  member.lastDispatchFailure = { at: Date.now(), reason: truncated }
  return truncated
}

/**
 * Bind a closing verdict to the revision it judged, using the snapshot taken
 * when its attempt started (if any) to notice that the workspace changed while
 * the gate was being formed. A verdict that ran over a moving workspace binds
 * the drift explicitly instead of claiming the current bytes.
 */

export function startVerdictBinding(workspace: string, team: TeamState, task: TeamTask): void {
  if (!['review', 'requirements', 'verification'].includes(taskKindOf(task))) return
  const scope = verdictScopePatterns(team, task)
  if (task.scopeSyntax === 'exact-v1' || task.strictBinding === true) {
    // Inherited judged paths are already the verdict's subject: the task's own
    // outOfScope is a write-style boundary and must not veto them (a
    // verification told not to write there still has to read and judge there).
    for (const entry of scope) {
      const parsed = parseScopeEntry(entry, task.scopeSyntax ?? 'exact-v1')
      if (!parsed.valid || parsed.normalized === undefined) throw new Error(`verdict scope invalid: ${entry}`)
      const classified = classifyScopePath(parsed.normalized || '.', { inScope: scope, scopeSyntax: task.scopeSyntax })
      if (classified.classification !== 'in_scope' || classified.conflict) throw new Error(`verdict scope invalid: ${entry}`)
    }
    // The verdict's own declared inScope is still held to its own contract: an
    // overlap with its outOfScope is a real contradiction and stays rejected.
    for (const entry of task.inScope ?? []) {
      const parsed = parseScopeEntry(entry, task.scopeSyntax ?? 'exact-v1')
      if (!parsed.valid || parsed.normalized === undefined) throw new Error(`verdict scope invalid: ${entry}`)
      const classified = classifyScopePath(parsed.normalized || '.', { inScope: scope, outOfScope: task.outOfScope, scopeSyntax: task.scopeSyntax })
      if (classified.conflict) throw new Error(`verdict scope conflicting: ${entry}`)
      if (classified.classification !== 'in_scope') throw new Error(`verdict scope excluded: ${entry}`)
    }
  }
  const read = readArtifactScope(workspace, scope, task.scopeSyntax)
  if ((task.scopeSyntax === 'exact-v1' || task.strictBinding === true) && (read.gaps.length > 0 || read.artifacts.some(item => item.unreadable))) {
    // Name the pattern(s) that could not be captured when the audit knows them,
    // so the refusal is actionable instead of a bare "cannot be captured". The
    // message still opens with the stable phrase existing callers match on.
    const missing = [
      ...read.gaps.map(gap => gap.pattern),
      ...read.artifacts.filter(item => item.unreadable).map(item => item.path),
    ].filter(pattern => pattern !== '')
    const detail = missing.length === 0 ? '' : `: ${[...new Set(missing)].join(', ')}`
    throw new Error(`verdict scope cannot be completely captured before claim${detail}`)
  }
  task.verdictStartScope = [...scope]
  task.verdictStartSnapshot = { at: Date.now(), artifacts: read.artifacts, ...(read.gaps.length ? { gaps: read.gaps } : {}) }
}

export function bindClosingVerdict(workspace: string, team: TeamState, task: TeamTask): void {
  if (task.status !== 'completed') return
  const kind = taskKindOf(task)
  if (kind !== 'review' && kind !== 'requirements' && kind !== 'verification') return
  if ((kind === 'review' || kind === 'requirements') && task.verdict !== 'pass') return
  const currentScope = verdictScopePatterns(team, task)
  const scope = task.verdictStartScope ?? currentScope
  if (scope.length === 0) return
  if (task.verdictStartScope !== undefined && JSON.stringify([...currentScope].sort()) !== JSON.stringify([...scope].sort())) throw new Error('verdict scope changed during the attempt; start a fresh review')
  const read = readArtifactScope(workspace, scope, task.scopeSyntax ?? team.tasks.find(t => t.id === task.reviewedTaskId)?.scopeSyntax)
  const duringDrift = task.verdictStartSnapshot === undefined
    ? []
    : artifactDrift(task.verdictStartSnapshot.artifacts, read.artifacts)
  // Semantic binding (fix 4): a later documentation/version edit must not
  // overturn this verdict, while a source or test change still must. Nothing is
  // dropped from the record — the excluded subset stays in `reviewedArtifacts`
  // for audit. Degrading is refused (full strict binding wins) whenever a file
  // is missing or unreadable, or when the withheld group is not documentation,
  // version metadata or generated output: a deleted file must still block.
  const recordedCleanly = read.artifacts.every((artifact) => (
    artifact.present === true && artifact.unreadable !== true && artifact.sha256 !== undefined
  ))
  const semantic = read.artifacts.filter((artifact) => isSemanticPath(artifact.path))
  const withheld = read.artifacts.filter((artifact) => !isSemanticPath(artifact.path))
  const degradable = task.strictBinding !== true
    && recordedCleanly
    && semantic.length > 0
    && withheld.length > 0
    && withheld.every((artifact) => (
      isDocumentationPath(artifact.path) || isVersionMetadataPath(artifact.path) || isGeneratedPath(artifact.path)
    ))
  const bound = bindReviewToRevision(team, task, {
    artifacts: read.artifacts,
    ...degradable ? { semantic } : {},
    gaps: [...(task.verdictStartSnapshot?.gaps ?? []), ...read.gaps],
    scope,
    duringDrift,
  })
  task.reviewedTaskId = bound.reviewedTaskId
  task.reviewedAttempt = bound.reviewedAttempt
  task.reviewedArtifacts = bound.reviewedArtifacts
  task.reviewedSemanticArtifacts = bound.reviewedSemanticArtifacts
  task.reviewedGaps = bound.reviewedGaps
  task.reviewedScope = bound.reviewedScope
  task.reviewedDuringDrift = bound.reviewedDuringDrift
  task.verdictStartSnapshot = undefined
}

/** Process-local lock key enforcing one active team per captain session. */

export function captainLockKey(stateRoot: string, captainId: string): string {
  assertStateWriter(stateRoot)
  return `captain:${stateRoot}:${captainId}`
}

/** The team this captain currently leads, or a loud failure. */

export async function requireCaptainTeam(ctx: Context, workspace: string, config: ToolsConfig, captain: Agent): Promise<TeamState> {
  const team = await findTeamByCaptain(stateRootOf(workspace, config), captain.id, await leadIdentityOfAsync(ctx, captain.session))
  if (team === undefined) {
    throw new Error(`you are not leading any team yet —call agent_teams_create first${forkLineageNote(captain.session)}`)
  }
  return team
}

/** The team this captain or active member currently participates in. */

export async function requireParticipantTeam(ctx: Context, workspace: string, config: ToolsConfig, caller: Agent): Promise<TeamState> {
  const team = await findTeamByParticipant(stateRootOf(workspace, config), caller.id, await leadIdentityOfAsync(ctx, caller.session))
  if (team === undefined) {
    throw new Error(`you do not lead or belong to any active team yet${forkLineageNote(caller.session)}`)
  }
  return team
}

type ParticipantIdentity =
  | { kind: 'captain'; name: typeof CAPTAIN_KEY }
  | { kind: 'member'; name: string }

/** Re-derive a caller's role from fresh state while holding the team lock. */

export async function participantIdentityOf(ctx: Context, team: TeamState, agentId: string): Promise<ParticipantIdentity | undefined> {
  if (await sessionLeadsTeamAsync(ctx, team, agentId)) return { kind: 'captain', name: CAPTAIN_KEY }
  const member = team.members.find((candidate) => candidate.id === agentId && candidate.status !== 'removed')
  return member === undefined ? undefined : { kind: 'member', name: member.name }
}

/** Fresh state for a team that still exists; never falls back to stale lookup data. */

async function requireFreshTeam(stateRoot: string, teamId: string): Promise<TeamState> {
  const fresh = await readTeam(stateRoot, teamId)
  if (fresh === undefined) throw new Error(`team "${teamId}" is no longer active`)
  return fresh
}

/** Fresh state with captain authorization rechecked inside the lock. */

export async function requireFreshCaptainTeam(
  ctx: Context,
  stateRoot: string,
  teamId: string,
  captainId: string,
): Promise<TeamState> {
  const fresh = await requireFreshTeam(stateRoot, teamId)
  if (!(await sessionLeadsTeamAsync(ctx, fresh, captainId))) {
    throw new Error(`only the captain of team "${fresh.name}" (session ${fresh.captainSessionId}) or one of its fork descendants may perform this operation`)
  }
  return fresh
}

/** Fresh state and caller identity rechecked inside the lock. */

export async function requireFreshParticipant(
  ctx: Context,
  stateRoot: string,
  teamId: string,
  callerId: string,
): Promise<{ team: TeamState; identity: ParticipantIdentity }> {
  const fresh = await requireFreshTeam(stateRoot, teamId)
  const identity = await participantIdentityOf(ctx, fresh, callerId)
  if (identity === undefined) throw new Error(`you are no longer an active participant in team "${fresh.name}"`)
  return { team: fresh, identity }
}

/** Look up one live (non-removed) member by display name. */

export function requireMember(team: TeamState, name: string): TeamMember {
  const member = team.members.find((candidate) => candidate.name === name && candidate.status !== 'removed')
  if (member === undefined) {
    throw new Error(`no active member named "${name}" in team "${team.name}"`)
  }
  return member
}

/**
 * Whether the captain can cancel a task it does not own.
 *
 * Two cases, both about work that can never finish. A task that was never
 * started can simply be dropped. A review whose own causal chain is broken (an
 * ancestor failed, or the record was hand-written with a failed dependency) is
 * unclaimable by anyone, so refusing the captain would leave it pending forever
 * with no exit: `edit_plan` refuses once the team runs, `remove_task` is staged
 * only, and `reassign_task` hits the same unfinished dependency (F2). Roster
 * problems such as "no independent reviewer left" are deliberately not included:
 * those are fixed by adding or reassigning a member, not by cancelling.
 */

export function canCaptainAbandon(team: TeamState, task: TeamTask, neverStarted: boolean): boolean {
  if (task.reassigning === true) return false
  if (neverStarted) return task.status === 'pending'
  return taskKindOf(task) === 'review' && reviewChainDead(team, task)
}

/** Look up one task by id. */

export function requireTask(team: TeamState, taskId: string): TeamTask {
  const task = team.tasks.find((candidate) => candidate.id === taskId)
  if (task === undefined) {
    throw new Error(`no task "${taskId}" in team "${team.name}" —use agent_teams_status to list tasks`)
  }
  return task
}

export function requireStagedTeam(team: TeamState): void {
  if (team.phase !== 'staged') {
    throw new Error(`team "${team.name}" is already running; its plan can no longer be edited`)
  }
  if (team.halted === true) throw new Error(`team "${team.name}" is halted, not awaiting plan approval`)
}

export function trimmedOptional(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/** Whether one materialized plan member carries no roster content at all. */
