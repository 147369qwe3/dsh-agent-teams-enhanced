import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  hostMemberCreationApi,
  memberProviderCapability,
  memberProviderRejection,
  usesManagedActivations,
} from '../lib/harness-compat.js'
import { spawnMember } from '../lib/members.js'
import { installTeamScheduler } from '../lib/scheduler.js'
import { readTeam, writeTeam } from '../lib/state.js'

/**
 * A desktop DSH build resolved `memberProvider: spawn`, approved a team, and then
 * failed every member with:
 *
 *   agent-teams: provider "spawn" does not support continuable members
 *
 * The host was modern (`startActivation`, `@deepseek-ai/dsh-subagent 0.3.0-rc.1`),
 * so the legacy `prepareContinuable` seam the old guard demanded is never
 * consulted by that host at all. Every fake host in the older suites supplied
 * `prepareContinuable`, which is exactly why the regression stayed invisible.
 *
 * Scope of the evidence here: the modern cases mirror the real host's creation
 * API (`startActivation`) and the real provider shape (`prepareContinuable`),
 * because 0.2.1-rc.2 routes `startActivation` to `startLocal` exactly when
 * `provider.prepareContinuable` is present. The `continuable === true` field is
 * also accepted as forward compatibility. The legacy cases are fake hosts only —
 * this build has no `startContinuable` anywhere in its asar, so the legacy
 * branch is pinned by shape, not by a real end-to-end run.
 */

const STATE_DIR = '.agent-teams'
const TEAM_ID = 'team'
const MEMBER_NAME = 'worker'
const CAPTAIN = { id: 'captain' }

// `MemberToolFilter.deny` is never empty in a real team (the captain-only deny
// list is always folded in, src/state.ts:1405-1411 rejects `[]`), so the mocks
// use the same non-empty shape a persisted member really carries.
const CAPTAIN_ONLY_FILTER = { deny: ['tools.write'] }

const fullyCapableLegacyProvider = { prepareContinuable() {}, capabilities: { persona: true, toolFilter: true } }

// The real 0.2.1-rc.2 spawn/fork provider shape: no `continuable` field, only
// `prepareContinuable()`, plus the capability flags the host reads.
const realSpawnProvider = { prepareContinuable() {}, capabilities: { persona: true, toolFilter: true }, inheritsParentContext: false }

/** A modern host: only `startActivation`, and it records every activation. */
function modernRuntime(providers) {
  const activations = []
  const runtime = {
    list: () => Object.keys(providers),
    getProvider: name => providers[name],
    startActivation: async spec => {
      activations.push(spec)
      return { childId: `child-${activations.length}`, result: Promise.resolve({}) }
    },
  }
  return { runtime, activations }
}

/** A legacy host: only `startContinuable`, no modern creation API. */
function legacyRuntime(providers) {
  const starts = []
  const runtime = {
    list: () => Object.keys(providers),
    getProvider: name => providers[name],
    startContinuable: async spec => {
      starts.push(spec)
      return { childId: `legacy-${starts.length}` }
    },
  }
  return { runtime, starts }
}

function fixtures() {
  const team = {
    id: TEAM_ID,
    name: 'Fixture team',
    captainSessionId: CAPTAIN.id,
    phase: 'running',
    approvedAt: 1,
    createdAt: 1,
    taskSeq: 1,
    members: [{ id: '', name: MEMBER_NAME, role: 'engineer', joinedAt: 1, status: 'idle' }],
    tasks: [{ id: 't1', subject: 'do the work', status: 'pending', dependencies: [], createdAt: 1, updatedAt: 1, kind: 'work' }],
  }
  const member = team.members[0]
  const selections = { withPending: (_parent, _label, _llm, run) => run() }
  const config = { provider: 'spawn', maxDepth: 0 }
  const llmSelection = { provider: 'fake', model: 'fake' }
  return { team, member, selections, config, llmSelection }
}

async function spawnInto(runtime, config = fixtures().config) {
  const { team, member, selections, llmSelection } = fixtures()
  const ctx = { subagents: runtime, logger: { warn() {}, info() {}, debug() {} } }
  await spawnMember(ctx, config, selections, llmSelection, CAPTAIN, team, member, STATE_DIR, new AbortController().signal, undefined, CAPTAIN_ONLY_FILTER)
  return { member, team }
}

// ---------------------------------------------------------------- host shape

test('the host shape is read from the creation API, not from a provider field', async t => {
  await t.test('startActivation alone is a modern host', () => {
    assert.equal(usesManagedActivations({ startActivation() {} }), true)
    assert.equal(hostMemberCreationApi({ startActivation() {} }), 'startActivation')
  })

  await t.test('startContinuable alone is a legacy host', () => {
    assert.equal(usesManagedActivations({ startContinuable() {} }), false)
    assert.equal(hostMemberCreationApi({ startContinuable() {} }), 'startContinuable')
  })

  await t.test('neither API is reported as none', () => {
    assert.equal(hostMemberCreationApi({}), 'none')
  })
})

// ------------------------------------------------------- modern host verdicts

test('a modern host accepts a prepareContinuable provider and refuses the rest', async t => {
  const runtime = { startActivation() {} }

  await t.test('the real spawn provider shape (prepareContinuable, no continuable) is accepted', () => {
    // 0.2.1-rc.2 routes startActivation to manager.startLocal when
    // provider.prepareContinuable is present; this is the real host shape.
    assert.equal(memberProviderRejection(runtime, realSpawnProvider), undefined)
    assert.equal(memberProviderCapability(runtime, realSpawnProvider), 'continuable')
  })

  await t.test('a forward-compatible continuable provider is still accepted', () => {
    assert.equal(memberProviderRejection(runtime, { continuable: true }), undefined)
    assert.equal(memberProviderRejection(runtime, { continuable: true, capabilities: { persona: true, toolFilter: true } }), undefined)
    assert.equal(memberProviderCapability(runtime, { continuable: true }), 'continuable')
  })

  await t.test('a start-only provider is refused instead of falling through to startExternal', () => {
    // startExternal yields a one-shot child with no session id; the first
    // queueMemberPrompt on it would fail. Refuse, do not degrade the member.
    assert.deepEqual(memberProviderRejection(runtime, { start() {} }), {
      code: 'missing-creatable',
      requirement: 'provider.prepareContinuable',
      hostApi: 'startActivation',
    })
    assert.equal(memberProviderCapability(runtime, { start() {} }), 'start-only')
  })

  await t.test('an empty provider object is refused, not accepted', () => {
    assert.equal(memberProviderRejection(runtime, {}).requirement, 'provider.prepareContinuable')
    assert.equal(memberProviderCapability(runtime, {}), 'not continuable')
  })
})

// ------------------------------------------------------- legacy host verdicts

test('a legacy host still demands the legacy capabilities', async t => {
  const runtime = { startContinuable() {} }

  await t.test('a provider without prepareContinuable is refused', () => {
    assert.deepEqual(memberProviderRejection(runtime, { capabilities: { persona: true, toolFilter: true } }), {
      code: 'missing-creatable',
      requirement: 'provider.prepareContinuable',
      hostApi: 'startContinuable',
    })
  })

  await t.test('a provider without a persona capability is refused', () => {
    assert.equal(memberProviderRejection(runtime, { prepareContinuable() {}, capabilities: {} }).code, 'missing-persona')
    assert.equal(memberProviderRejection(runtime, { prepareContinuable() {}, capabilities: { toolFilter: true } }).requirement, 'provider.capabilities.persona')
  })

  await t.test('a provider without a toolFilter capability is refused', () => {
    assert.equal(memberProviderRejection(runtime, { prepareContinuable() {}, capabilities: { persona: true } }).code, 'missing-tool-filter')
  })

  await t.test('a null seam is refused by the next requirement, not crashed on', () => {
    assert.equal(memberProviderRejection(runtime, { prepareContinuable: null }).requirement, 'provider.capabilities.persona')
  })

  await t.test('a fully capable legacy provider is accepted', () => {
    assert.equal(memberProviderRejection(runtime, fullyCapableLegacyProvider), undefined)
    assert.equal(memberProviderCapability(runtime, fullyCapableLegacyProvider), 'continuable')
  })

  await t.test('a legacy host does not accept a modern-only provider', () => {
    assert.equal(memberProviderRejection(runtime, { continuable: true }).requirement, 'provider.prepareContinuable')
  })
})

test('a host with no creation API refuses every provider', () => {
  assert.deepEqual(memberProviderRejection({}, { continuable: true }), {
    code: 'missing-creatable',
    requirement: 'a host member creation API (startActivation or startContinuable)',
    hostApi: 'none',
  })
  assert.equal(memberProviderCapability({}, { continuable: true }), 'no member creation API')
})

// --------------------------------------------- spawnMember: modern start path

test('a modern host really starts a continuable member and annotates the rest', async t => {
  await t.test('spawnMember creates exactly one child and records the id', async () => {
    const { runtime, activations } = modernRuntime({ spawn: realSpawnProvider })
    const { member } = await spawnInto(runtime)

    assert.equal(activations.length, 1)
    assert.equal(activations[0].delivery, 'parent')
    assert.equal(activations[0].provider, 'spawn')
    // The host owns persona/filter delivery on the modern path; the request must
    // not carry the legacy fields.
    assert.equal('persona' in activations[0].request, false)
    assert.equal('toolFilter' in activations[0].request, false)
    assert.equal(member.id, 'child-1')
    assert.ok(member.runtimeSetup.persona.includes(MEMBER_NAME))
  })

  await t.test('an unregistered provider fails before any session exists', async () => {
    const { runtime, activations } = modernRuntime({})
    await assert.rejects(
      spawnInto(runtime, { provider: 'spawn', maxDepth: 0 }),
      (error) => {
        assert.match(error.message, /provider "spawn" is not registered on this host \(startActivation, modern\)/)
        assert.match(error.message, /missing: a registered subagent provider named "spawn"/)
        assert.match(error.message, /registered: none/)
        assert.match(error.message, /fix: /)
        return true
      },
    )
    assert.equal(activations.length, 0)
  })
})

// ------------------------------------- spawnMember: modern refusal + five facts

test('a modern host refuses a non-continuable provider with an actionable error', async t => {
  const { runtime, activations } = modernRuntime({ spawn: { start() {} } })

  await t.test('the error carries all five facts', async () => {
    await assert.rejects(spawnInto(runtime), (error) => {
      const text = error.message
      // 1 configured value, 2 host API, 3 missing field, 4 annotated registry, 5 way out
      assert.match(text, /provider "spawn" cannot start members on this host \(startActivation, modern\)/)
      // The modern capability the host actually reads is prepareContinuable.
      assert.match(text, /missing: provider\.prepareContinuable/)
      assert.match(text, /registered: spawn \(start-only\)/)
      // No registered provider can start members here, so the way out is to
      // mount a capable one rather than to point at an incapable sibling.
      assert.match(text, /fix: no registered provider can start members on this host \(startActivation\); mount one that supports startActivation/)
      // the member never becomes a one-shot external run
      assert.equal(activations.length, 0)
      return true
    })
  })

  await t.test('a sibling provider is offered as the way out', async () => {
    const { runtime: mixed } = modernRuntime({ acp: { start() {} }, spawn: realSpawnProvider })
    await assert.rejects(
      spawnInto(mixed, { provider: 'acp', maxDepth: 0 }),
      (error) => {
        assert.match(error.message, /provider "acp" cannot start members on this host/)
        assert.match(error.message, /registered: acp \(start-only\), spawn \(continuable\)/)
        assert.match(error.message, /fix: set memberProvider to "spawn"/)
        return true
      },
    )
  })
})

// --------------------------------------------- spawnMember: legacy start path

test('a legacy host starts through startContinuable and applies persona + filter', async t => {
  const { runtime, starts } = legacyRuntime({ spawn: fullyCapableLegacyProvider })
  const { member } = await spawnInto(runtime)

  assert.equal(starts.length, 1)
  assert.equal(starts[0].provider, 'spawn')
  assert.ok(starts[0].request.persona.includes(MEMBER_NAME))
  assert.deepEqual(starts[0].request.toolFilter, CAPTAIN_ONLY_FILTER)
  assert.equal(member.id, 'legacy-1')
  // The durable setup snapshot is a modern-host concern only.
  assert.equal(member.runtimeSetup, undefined)
})

test('a legacy host refuses an incapable provider before creating anything', async t => {
  const { runtime, starts } = legacyRuntime({ spawn: { prepareContinuable() {}, capabilities: { persona: true } } })
  await assert.rejects(spawnInto(runtime), (error) => {
    assert.match(error.message, /provider "spawn" cannot start members on this host \(startContinuable, legacy\)/)
    assert.match(error.message, /missing: provider\.capabilities\.toolFilter/)
    assert.match(error.message, /registered: spawn \(missing provider\.capabilities\.toolFilter\)/)
    return true
  })
  assert.equal(starts.length, 0)
})

// ------------------------------------------------------- idempotent recovery

/**
 * The single recovery action for an approved, running team is one
 * `agent_teams_status`, which kicks every member (`tool-status.ts` →
 * `scheduler.kickTeam` → `kickMember`). Repeated status calls must not create a
 * second member session: the scheduler serializes per member, and the dispatch
 * refuses to respawn a member that already has a child id.
 */
test('repeated kicks never start a second member session', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'agent-teams-idem-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const stateRoot = join(workspace, STATE_DIR)
  await mkdir(join(stateRoot, TEAM_ID), { recursive: true })

  const { team } = fixtures()
  await writeTeam(stateRoot, team)
  assert.notEqual(await readTeam(stateRoot, TEAM_ID), undefined, 'the fixture team must round-trip through the state validator')

  const { runtime, activations } = modernRuntime({ spawn: { continuable: true } })
  const agents = new Map()
  const ctx = {
    subagents: runtime,
    agents: { get: id => agents.get(id) },
    on: () => () => {},
    logger: { warn() {}, info() {}, debug() {} },
  }
  const dispatches = []
  const deliveries = []
  const scheduler = installTeamScheduler(ctx, {
    stateDir: STATE_DIR,
    // Mirrors tools.dispatchMember: read the member, spawn only when it has no
    // child id yet, then persist the id the way a real dispatch does.
    dispatch: async (_captain, teamId, memberName) => {
      dispatches.push(memberName)
      const fresh = await readTeam(stateRoot, teamId)
      const member = fresh.members.find(candidate => candidate.name === memberName)
      // The real dispatch delivers to an existing child instead of respawning.
      if (member.id !== '') { deliveries.push(memberName); return true }
      const { selections, llmSelection } = fixtures()
  await spawnMember(ctx, { provider: 'spawn', maxDepth: 0 }, selections, llmSelection, CAPTAIN, fresh, member, STATE_DIR, new AbortController().signal, undefined, CAPTAIN_ONLY_FILTER)
      agents.set(member.id, { id: member.id, status: 'working' })
      await writeTeam(stateRoot, fresh)
      return true
    },
  })

  t.after(() => rm(join(workspace, STATE_DIR), { recursive: true, force: true }))

  await t.test('concurrent kicks spawn once', async () => {
    await Promise.all([
      scheduler.kickMember(workspace, TEAM_ID, MEMBER_NAME, CAPTAIN),
      scheduler.kickMember(workspace, TEAM_ID, MEMBER_NAME, CAPTAIN),
    ])
    assert.equal(dispatches.length, 1)
    assert.equal(activations.length, 1)
  })

  await t.test('a kick while the child is still working never reaches dispatch', async () => {
    await scheduler.kickMember(workspace, TEAM_ID, MEMBER_NAME, CAPTAIN)
    assert.equal(dispatches.length, 1)
    assert.equal(activations.length, 1)
    const stored = await readTeam(stateRoot, TEAM_ID)
    assert.equal(stored.members[0].id, 'child-1')
  })

  await t.test('a kick after the child goes idle dispatches but delivers, never respawns', async () => {
    // The realistic repeat: the child finished its turn, so the scheduler sees
    // an idle member that still carries an id. Dispatch must take the deliver
    // branch (tools.ts: `member.id !== ''`), not start a second session.
    agents.set('child-1', { id: 'child-1', status: 'idle' })
    await scheduler.kickMember(workspace, TEAM_ID, MEMBER_NAME, CAPTAIN)
    assert.equal(dispatches.length, 2, 'the idle child must reach dispatch')
    assert.equal(deliveries.length, 1, 'the second dispatch delivers, it does not spawn')
    assert.equal(activations.length, 1, 'no second member session is created')
    const stored = await readTeam(stateRoot, TEAM_ID)
    assert.equal(stored.members[0].id, 'child-1')
  })

  await t.test('kickTeam over the whole team does not double-start either', async () => {
    await scheduler.kickTeam(workspace, TEAM_ID, CAPTAIN)
    assert.equal(activations.length, 1)
  })
})
