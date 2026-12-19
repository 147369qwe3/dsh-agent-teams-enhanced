/**
 * Mount-time mutual exclusion, tested without a host.
 *
 * The guard is what keeps the enhanced fork from half-mounting beside the
 * upstream bundle: the host registry already owns `agent_teams_*`, so a second
 * definition is rejected — but only once registration starts, after this
 * plugin installed its scheduler, mailbox and prompt effects. These checks pin
 * the pre-check to every name the plugin claims and pin the message to the
 * facts an operator needs (which names, which likely owner, what to do next).
 *
 * The module under test is imported from `src/` because the guard must be
 * provable before a build exists: `lib/` is produced by tsdown, and a test that
 * needs it cannot run while the sources are being changed.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  assertNoTeamToolConflict,
  findOccupiedTeamTools,
  teamToolConflictError,
} from '../src/activation-guard.ts'
import { CAPTAIN_TOOL_NAMES, MEMBER_TOOL_NAMES, TEAM_TOOL_NAMES } from '../src/tool-names.ts'

/** Registry stand-in: `get` returns a definition for exactly the given names. */
function registryHolding(...names) {
  const held = new Set(names)
  return { get: name => (held.has(name) ? { name } : undefined) }
}

test('the guard covers every tool name the plugin registers, captain and member alike', () => {
  // If a future tool is added to TEAM_TOOL_NAMES but the guard was pinned to a
  // hand-written list, that tool would collide only at registration time.
  // Upstream operations plus fork-specific tools (expert lookup, preflight,
  // the stage-4 worktree land tool, and the read-only runtime doctor).
  // Pinned so a registry addition cannot ship without a guard update. The
  // structural checks below say *how* the list is wrong when the pin moves;
  // 18 was the pre-fork count; 23 includes the read-only land reconciler.
  assert.equal(TEAM_TOOL_NAMES.length, 23)
  assert.ok(CAPTAIN_TOOL_NAMES.includes('agent_teams_land_status'))
  assert.ok(!MEMBER_TOOL_NAMES.includes('agent_teams_land_status'))
  assert.equal(new Set(TEAM_TOOL_NAMES).size, TEAM_TOOL_NAMES.length, 'tool names must be unique')
  for (const name of MEMBER_TOOL_NAMES) assert.ok(TEAM_TOOL_NAMES.includes(name), `${name} must be a team tool`)
  assert.equal([...CAPTAIN_TOOL_NAMES, ...MEMBER_TOOL_NAMES].length, TEAM_TOOL_NAMES.length)
  assert.deepEqual(findOccupiedTeamTools(registryHolding(...TEAM_TOOL_NAMES)), [...TEAM_TOOL_NAMES])
  assert.deepEqual(findOccupiedTeamTools(registryHolding(...CAPTAIN_TOOL_NAMES)), [...CAPTAIN_TOOL_NAMES])
  assert.deepEqual(findOccupiedTeamTools(registryHolding(...MEMBER_TOOL_NAMES)), [...MEMBER_TOOL_NAMES])
})

test('an empty registry mounts, and unrelated tools never block the mount', () => {
  assert.deepEqual(findOccupiedTeamTools({ get: () => undefined }), [])
  assert.doesNotThrow(() => assertNoTeamToolConflict({ get: () => undefined }))
  const unrelated = registryHolding('read', 'bash', 'agent_teams_claim_task_legacy', 'subagent')
  assert.deepEqual(findOccupiedTeamTools(unrelated), [])
})

test('any single occupied name refuses the mount', () => {
  for (const name of TEAM_TOOL_NAMES) {
    const occupied = findOccupiedTeamTools(registryHolding(name))
    assert.deepEqual(occupied, [name], `${name} must block the mount on its own`)
    assert.throws(
      () => assertNoTeamToolConflict(registryHolding(name)),
      (error) => error instanceof Error && error.message.includes(name),
      `${name} must be named in the refusal`,
    )
  }
})

test('the refusal is an Error that names the count, the names and both resolutions', () => {
  const occupied = ['agent_teams_create', 'agent_teams_status']
  let error
  try {
    assertNoTeamToolConflict(registryHolding(...occupied))
  } catch (caught) {
    error = caught
  }
  assert.ok(error instanceof Error)
  const message = error.message
  assert.match(message, /cannot mount/u)
  assert.match(message, /2 tool name\(s\) already registered \(agent_teams_create, agent_teams_status\)/u)
  // Which other implementation to suspect, so the operator checks the right plugin.
  assert.match(message, /@nanmicoder\/dsh-agent-teams/u)
  assert.match(message, /second copy of this fork/u)
  // Nothing was mounted: this is the whole point of checking first.
  assert.match(message, /before registering tools/u)
  assert.match(message, /writing any state/u)
  // Both remedies, in order, including the full restart that releases rows.
  assert.match(message, /disable the other AgentTeams bundle/u)
  assert.match(message, /fully restart the host/u)
  assert.match(message, /enable only this one/u)
})

test('the message lists occupied names in declaration order, not registry order', () => {
  const reversed = [...TEAM_TOOL_NAMES].reverse()
  const message = teamToolConflictError(findOccupiedTeamTools(registryHolding(...reversed)))
  const listed = message.match(/already registered \(([^)]*)\)/u)?.[1].split(', ')
  assert.deepEqual(listed, [...TEAM_TOOL_NAMES])
})

test('a caller can pass its own subset without losing the default coverage', () => {
  // `apply()` relies on the default; the parameter exists so a test or a future
  // partial registration can reuse the same rule.
  const lookup = registryHolding('agent_teams_create', 'agent_teams_status')
  assert.deepEqual(findOccupiedTeamTools(lookup, ['agent_teams_status']), ['agent_teams_status'])
  assert.deepEqual(findOccupiedTeamTools(lookup, []), [])
  assert.doesNotThrow(() => assertNoTeamToolConflict(lookup, ['agent_teams_status_none']))
})

test('apply() checks the guard before it installs anything', () => {
  // A behavioural check would need a live cordis host, so the ordering is
  // pinned at the source level: the call must be the first statement of
  // apply(), ahead of the resolved config and every install/registration.
  const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  const start = source.indexOf('export function apply(ctx: Context, config: Config): void {')
  assert.ok(start > 0, 'apply(ctx, config) must keep the signature the host calls')
  const body = source.slice(source.indexOf('{', start) + 1)
  const firstStatement = body
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('//'))
    .at(0)
  assert.match(firstStatement ?? '', /^assertNoTeamToolConflict\(ctx\.tools\)/u)
  const guardAt = body.indexOf('assertNoTeamToolConflict(ctx.tools)')
  assert.ok(
    guardAt < body.indexOf('registerAgentTeamsTools('),
    'the guard must run before tool registration',
  )
  assert.ok(
    guardAt < body.indexOf('installTeamCapabilities('),
    'the guard must run before capabilities are installed',
  )
  assert.ok(
    guardAt < body.indexOf('ctx.inject('),
    'the guard must run before lazily injected surfaces are wired',
  )
})

test('the fork publishes its optional board service under a private key', () => {
  const entry = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  const service = readFileSync(new URL('../src/service.ts', import.meta.url), 'utf8')
  assert.match(entry, /provideAgentTeamsService\(ctx, \{ stateDir: resolved\.stateDir \}\)/u)
  assert.match(service, /AGENT_TEAMS_SERVICE_KEY = 'agentTeamsEnhanced'/u)
  assert.match(service, /ctx\.provide\(AGENT_TEAMS_SERVICE_KEY, createAgentTeamsService\(config\)\)/u)
  assert.doesNotMatch(entry, /ctx\.get\('agentTeams'\)|ctx\.provide\('agentTeams'/u)
})
