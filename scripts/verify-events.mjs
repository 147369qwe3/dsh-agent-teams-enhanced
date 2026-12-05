#!/usr/bin/env node
/**
 * Event write-protection regression for the AgentTeams event vocabulary (#140).
 *
 * `lib/events.js` only forwards an event to `session.append` when the running
 * harness declares that type in `KNOWN_SESSION_EVENT_TYPES`. A harness built
 * without this fork therefore drops the whole `agent-teams/*` vocabulary —
 * silently, at debug level. That is the behaviour worth pinning, because a
 * future refactor could either lose the guard (unknown types crash the captain
 * session) or lose the fallback (events stop reaching the journal while the
 * plugin still reports success).
 *
 * The installed `@deepseek-ai/dsh-session` is not a stable fixture: it depends
 * on which harness version is linked. `scripts/mock-dsh-session-loader.mjs`
 * substitutes a stub that declares only the three harness event types, which
 * is exactly the "unknown vocabulary" scenario, and the registration below
 * must run before `../lib/events.js` is imported.
 *
 * Counts: the fork's `src/event-types.ts` declares 12 `agent-teams/*` types.
 * The 11-type list upstream aligned against is `LOCAL_EVENT_TYPES` minus
 * `agent-teams/member-landed` (a fork-only worktree-landing event). V7 guards
 * the union against source drift, V8 guards the 11/12 relationship.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { register } from 'node:module'

register('./mock-dsh-session-loader.mjs', import.meta.url)

const LOCAL_EVENT_TYPES = [
  'agent-teams/team-created',
  'agent-teams/member-added',
  'agent-teams/member-removed',
  'agent-teams/task-created',
  'agent-teams/task-updated',
  'agent-teams/task-amended',
  'agent-teams/message-sent',
  'agent-teams/team-halted',
  'agent-teams/team-resumed',
  'agent-teams/team-deleted',
  'agent-teams/plan-discarded',
  'agent-teams/member-landed',
]

const UPSTREAM_ELEVEN = LOCAL_EVENT_TYPES.filter((type) => type !== 'agent-teams/member-landed')

const STUB_EVENT_TYPES = ['agent/created', 'tool-workflow/run-started', 'tool-workflow/run-completed']

const dshSession = await import('@deepseek-ai/dsh-session')
const { appendTeamEvent, captainSessionOf } = await import('../lib/events.js')
const eventTypesSource = await readFile(new URL('../src/event-types.ts', import.meta.url), 'utf8')

let passed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok: ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL: ${name}`)
    console.log(`      ${error instanceof Error ? error.message : String(error)}`)
  }
}

function fakeSession(append = () => {}) {
  const calls = []
  return {
    calls,
    append(type, data) {
      calls.push({ type, data })
      return append(type, data)
    },
  }
}

function fakeCtx(agents = new Map()) {
  const warnings = []
  return {
    agents: { get: (id) => agents.get(id) ?? undefined },
    logger: { debug: () => {}, info: () => {}, warn: (message) => warnings.push(message) },
    warnings,
  }
}

check('V0 mock loader is active: the stub declares only the three harness event types', () => {
  const known = dshSession.KNOWN_SESSION_EVENT_TYPES
  assert.ok(known instanceof Set, 'KNOWN_SESSION_EVENT_TYPES is missing or not a Set')
  assert.deepEqual([...known].sort(), [...STUB_EVENT_TYPES].sort())
})

check('V1 stub mode: every local agent-teams/* type is skipped, not appended', () => {
  const session = fakeSession()
  const ctx = fakeCtx()
  for (const type of LOCAL_EVENT_TYPES) appendTeamEvent(ctx, session, type, { probe: type })
  assert.equal(session.calls.length, 0, 'foreign event types must not reach session.append')
  assert.equal(ctx.warnings.length, 0, 'skips are debug-level, not warnings')
})

check('V2 stub mode: an unregistered custom type is skipped too', () => {
  const session = fakeSession()
  const ctx = fakeCtx()
  appendTeamEvent(ctx, session, 'agent-teams/not-a-real-event', { probe: true })
  assert.equal(session.calls.length, 0)
})

check('V3 stub mode: a harness-known type is appended unchanged', () => {
  const session = fakeSession()
  const ctx = fakeCtx()
  appendTeamEvent(ctx, session, 'tool-workflow/run-started', { step: 'probe' })
  assert.equal(session.calls.length, 1)
  assert.deepEqual(session.calls[0], { type: 'tool-workflow/run-started', data: { step: 'probe' } })
})

check('V4 a throwing session.append is contained and logged once', () => {
  const ctx = fakeCtx()
  const session = fakeSession(() => {
    throw new Error('disk full')
  })
  assert.doesNotThrow(() => appendTeamEvent(ctx, session, 'tool-workflow/run-started', { step: 'probe' }))
  assert.deepEqual(ctx.warnings, [
    'agent-teams: session record failed after tool-workflow/run-started: Error: disk full',
  ])
})

check('V5 captainSessionOf returns the live captain session', () => {
  const captainSession = fakeSession()
  const fallback = fakeSession()
  const ctx = fakeCtx(new Map([['captain-1', { session: captainSession }]]))
  assert.equal(captainSessionOf(ctx, 'captain-1', fallback), captainSession)
})

check('V6 captainSessionOf falls back when the captain session was disposed', () => {
  const fallback = fakeSession()
  const ctx = fakeCtx()
  assert.equal(captainSessionOf(ctx, 'captain-1', fallback), fallback)
})

check('V7 source drift guard: the AgentTeamsEventType union matches LOCAL_EVENT_TYPES', () => {
  const anchor = 'export type AgentTeamsEventType ='
  const index = eventTypesSource.indexOf(anchor)
  assert.notEqual(index, -1, `src/event-types.ts has no "${anchor}" declaration`)
  const declared = [
    ...new Set(
      Array.from(eventTypesSource.slice(index).matchAll(/'(agent-teams\/[a-z0-9-]+)'/g), (match) => match[1]),
    ),
  ].sort()
  assert.deepEqual(declared, [...LOCAL_EVENT_TYPES].sort())
})

check('V8 upstream alignment: STUB_EVENT_TYPES excludes the 11 upstream types; member-landed is the 12th', () => {
  assert.equal(UPSTREAM_ELEVEN.length, 11, 'the upstream alignment list must stay at 11 types')
  for (const type of UPSTREAM_ELEVEN) {
    assert.equal(STUB_EVENT_TYPES.includes(type), false, `${type} must stay outside the stub vocabulary`)
  }
  assert.deepEqual(
    LOCAL_EVENT_TYPES.filter((type) => !UPSTREAM_ELEVEN.includes(type)),
    ['agent-teams/member-landed'],
  )
})

console.log('')
console.log(`local event types: ${LOCAL_EVENT_TYPES.length} (upstream alignment: ${UPSTREAM_ELEVEN.length})`)
console.log(`verify-events: ${passed}/${passed + failures.length} passed`)
if (failures.length > 0) {
  process.exitCode = 1
}
