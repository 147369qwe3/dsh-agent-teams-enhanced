/**
 * The enhanced fork's read-only board service, published under a private
 * Cordis key so it can coexist with DSH's native `agentTeams` service.
 * Host plugins that consume this private surface use `ctx.get('agentTeamsEnhanced')`.
 *
 * goal-loop is the first consumer: it reads the board through
 * `tryMembership` / `listTasks` / `listMembers` and used to degrade to advice
 * whenever this deployment had no such service. Those three are synchronous
 * pure reads over the durable team records, which is exactly what goal-loop's
 * dispatcher and snapshot code expect (it calls them without awaiting).
 *
 * `createTask` and `updateTask` are deliberately absent. Our create and
 * reassign paths carry invariants a foreign caller must not shortcut: the
 * quality contract validation, the tool-policy narrowing, and attempt
 * revocation on reassignment. goal-loop already treats a missing
 * `createTask` as "not mounted" and falls back to suggestions, so a read-only
 * service buys the collection half without opening a write backdoor.
 * Opening writes is a separate decision with its own review; see HANDOFF.md.
 *
 * @module dsh-agent-teams-enhanced/service
 */

import type { Context } from '@deepseek-ai/cordis'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readTeamSync } from './state.ts'
import type { TeamMember, TeamState, TeamTask } from './types.ts'

/** Private Cordis service key; deliberately distinct from DSH's native `agentTeams`. */
export const AGENT_TEAMS_SERVICE_KEY = 'agentTeamsEnhanced'

/** What the service needs from the plugin configuration. */
export interface AgentTeamsServiceConfig {
  /** State directory name relative to the workspace (`.agent-teams-enhanced`). */
  stateDir: string
}

/** Publish this fork's read-only board on its private service key. */
export function provideAgentTeamsService(ctx: Context, config: AgentTeamsServiceConfig): () => void {
  return ctx.provide(AGENT_TEAMS_SERVICE_KEY, createAgentTeamsService(config))
}

/** `team_task_*`-shaped view of one task, for foreign readers. */
export interface ServiceTaskView {
  readonly id: string
  readonly subject: string
  readonly status: TeamTask['status']
  readonly assignee?: string
  readonly blockedBy?: readonly string[]
}

/** `team_task_list`-shaped view of one member. */
export interface ServiceMemberView {
  readonly name: string
  readonly status: TeamMember['status']
  readonly role?: string
}

/** Membership answer; goal-loop reads `role === 'lead'`. */
export interface ServiceMembership {
  readonly role: 'lead' | 'member'
  readonly teamId: string
  readonly name: string
}

/** The provided service surface. */
export interface AgentTeamsService {
  tryMembership(agent: unknown): ServiceMembership | undefined
  listTasks(agent: unknown): readonly ServiceTaskView[]
  listMembers(agent: unknown): readonly ServiceMemberView[]
}

/**
 * The calling agent's session id and workspace.
 *
 * DSH hands tool handlers an `Agent` whose `id` is the session id and whose
 * `session.header.cwd` is the workspace the plugin's own guards already read
 * synchronously (`tools-guards.ts`). A bare session id is accepted for tests
 * and for callers that only hold an id; it cannot resolve a workspace, so
 * such a caller is treated as not a member rather than guessed at.
 */
function callerOf(agent: unknown): { sessionId: string; workspace?: string } | undefined {
  if (typeof agent === 'string' && agent.length > 0) return { sessionId: agent }
  if (typeof agent !== 'object' || agent === null) return undefined
  const record = agent as { id?: unknown; session?: { header?: { cwd?: unknown } } }
  if (typeof record.id !== 'string' || record.id.length === 0) return undefined
  const cwd = record.session?.header?.cwd
  return { sessionId: record.id, ...(typeof cwd === 'string' && cwd.length > 0 ? { workspace: cwd } : {}) }
}

/** Team directories inside one state root; `archive` is history, not a live board. */
function liveTeamIds(stateRoot: string): string[] {
  try {
    return readdirSync(stateRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== 'archive')
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

/** Durable teams under one state root, newest first; corrupt records are skipped. */
function loadTeams(stateRoot: string): TeamState[] {
  const teams: TeamState[] = []
  for (const id of liveTeamIds(stateRoot)) {
    try {
      const team = readTeamSync(stateRoot, id)
      if (team !== undefined) teams.push(team)
    } catch {
      // A corrupt team.json must not make the whole service throw: a foreign
      // caller reads the board, it does not repair it.
    }
  }
  return teams.sort((a, b) => b.createdAt - a.createdAt)
}

/** Staged plans are not a running board; legacy records without `phase` are running. */
function isRunning(team: TeamState): boolean {
  return team.phase === undefined || team.phase === 'running'
}

function membershipOf(team: TeamState, sessionId: string): ServiceMembership | undefined {
  // A staged plan has not started: its captain and members see no board yet,
  // and reporting them as members would let a foreign caller dispatch into a
  // team whose tasks are deliberately unclaimable.
  if (!isRunning(team)) return undefined
  if (team.captainSessionId === sessionId) return { role: 'lead', teamId: team.id, name: team.name }
  const member = team.members.find((candidate) => candidate.id === sessionId && candidate.status !== 'removed')
  if (member !== undefined) return { role: 'member', teamId: team.id, name: member.name }
  return undefined
}

function resolve(agent: unknown, config: AgentTeamsServiceConfig): { team: TeamState; membership: ServiceMembership } | undefined {
  const caller = callerOf(agent)
  if (caller === undefined || caller.workspace === undefined) return undefined
  const stateRoot = join(caller.workspace, config.stateDir)
  let loose: { team: TeamState; membership: ServiceMembership } | undefined
  for (const team of loadTeams(stateRoot)) {
    const membership = membershipOf(team, caller.sessionId)
    if (membership === undefined) continue
    if (membership.role === 'lead') return { team, membership }
    loose ??= { team, membership }
  }
  return loose
}

function taskView(task: TeamTask): ServiceTaskView {
  return {
    id: task.id,
    subject: task.subject,
    status: task.status,
    ...(task.assignee === undefined ? {} : { assignee: task.assignee }),
    ...(task.dependencies.length === 0 ? {} : { blockedBy: task.dependencies }),
  }
}

function memberView(member: TeamMember): ServiceMemberView {
  return {
    name: member.name,
    status: member.status,
    ...(member.role === undefined ? {} : { role: member.role }),
  }
}

/**
 * Build the read-only service for one mount.
 *
 * Every method answers empty rather than throwing when the caller is not in a
 * running team: goal-loop probes membership on every gate call, and a throw
 * there would look like a broken gate instead of "no team".
 */
export function createAgentTeamsService(config: AgentTeamsServiceConfig): AgentTeamsService {
  return {
    tryMembership(agent: unknown): ServiceMembership | undefined {
      try {
        return resolve(agent, config)?.membership
      } catch {
        return undefined
      }
    },
    listTasks(agent: unknown): readonly ServiceTaskView[] {
      try {
        const found = resolve(agent, config)
        return found === undefined ? [] : found.team.tasks.map(taskView)
      } catch {
        return []
      }
    },
    listMembers(agent: unknown): readonly ServiceMemberView[] {
      try {
        const found = resolve(agent, config)
        if (found === undefined) return []
        return found.team.members.filter((member) => member.status !== 'removed').map(memberView)
      } catch {
        return []
      }
    },
  }
}