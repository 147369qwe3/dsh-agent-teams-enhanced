import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendMailbox, createMessage, createTeamDir, markMailboxDelivered, readMailbox, readTeam, writeTeam } from '../lib/state.js'
import { installMailboxAdmission, mailboxPrompt } from '../lib/mailbox.js'
import { consultAllowedTools, consultEnvelopeForMember } from '../lib/consult.js'
import { clearConsultToolLimit, consultToolGuardReason, consultToolLimitOf, installConsultToolGuard, setConsultToolLimit } from '../lib/consult-runtime.js'
import { readConsultTrace } from '../lib/state.js'

const MEMBER_TOOLS = ['agent_teams_claim_task', 'agent_teams_update_task', 'agent_teams_send_message', 'agent_teams_status']

function envelope(overrides = {}) {
  return {
    version: '0.1.0',
    references: ['t0'],
    outputSchema: { type: 'object' },
    budget: { maxTurns: 3 },
    trace: { reasonCode: 'normal' },
    ...overrides,
  }
}

function team(extra = {}) {
  return {
    id: 'team', name: 'Team', captainSessionId: 'captain', createdAt: 1, taskSeq: 3,
    members: [{ id: 'worker', name: 'worker', joinedAt: 1, status: 'working' }],
    tasks: [
      { id: 't0', subject: 'Evidence', assignee: 'captain', status: 'completed', dependencies: [], createdAt: 1, updatedAt: 1, output: 'evidence body' },
      { id: 't2', subject: 'Other', assignee: 'captain', status: 'completed', dependencies: [], createdAt: 1, updatedAt: 1, output: 'unrelated body' },
      { id: 't1', subject: 'Consult', assignee: 'worker', status: 'in_progress', attempt: 1, attemptId: 'a1', dependencies: [], createdAt: 1, updatedAt: 1 },
    ],
    ...extra,
  }
}

function fakeAgent(id, captured) {
  return {
    id,
    ctx: {
      tools: { guard(guard) { captured.guard = guard; return () => { captured.disposed = true } } },
      logger: { warn() {} },
    },
  }
}

async function fixture(t, taskOverrides = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'teams-consult-runtime-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const root = join(workspace, '.agent-teams'), state = team()
  Object.assign(state.tasks[2], taskOverrides)
  await createTeamDir(root, state)
  await writeTeam(root, state)
  const handlers = new Map()
  const ctx = { on(name, fn) { handlers.set(name, fn); return () => handlers.delete(name) }, effect(fn) { return fn() }, logger: { warn() {} } }
  return { root, workspace, state, ctx, handlers }
}

await test('allowedTools merges protocol tools and rejects an envelope without a valid list', () => {
  assert.equal(consultAllowedTools(envelope()), undefined)
  assert.deepEqual(consultAllowedTools(envelope({ allowedTools: [' read_file ', 'read_file', '', 'bash'] }), MEMBER_TOOLS),
    [...MEMBER_TOOLS, 'read_file', 'bash'])
})

await test('the guard passes allowed calls and names the boundary on a denied one', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'teams-consult-guard-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const captured = {}
  setConsultToolLimit('worker', { stateRoot: workspace, teamId: 'team', taskId: 't1', attempt: 1, allowed: new Set([...MEMBER_TOOLS, 'read_file']) })
  const release = installConsultToolGuard(fakeAgent('worker', captured))
  assert.equal(captured.guard({ agent: { id: 'worker' }, name: 'read_file' }), undefined)
  assert.equal(captured.guard({ agent: { id: 'worker' }, name: 'agent_teams_status' }), undefined)
  const denied = captured.guard({ agent: { id: 'worker' }, name: 'write_file' })
  assert.match(denied, /does not allow tool "write_file"/)
  assert.match(denied, /agent_teams_status/)
  assert.equal(captured.guard({ agent: { id: 'bystander' }, name: 'write_file' }), undefined, 'another agent is not bounded')
  await new Promise(resolve => setTimeout(resolve, 50))
  const trace = await readConsultTrace(workspace, 'team')
  assert.equal(trace.length, 1)
  assert.equal(trace[0].reasonCode, 'toolDenied')
  assert.equal(trace[0].taskId, 't1')
  assert.match(trace[0].detail, /write_file/)
  release()
  assert.equal(captured.disposed, true)
  clearConsultToolLimit('worker')
  assert.equal(consultToolGuardReason('worker', 'write_file'), undefined)
})

await test('a late cleanup cannot withdraw a newer attempt boundary', () => {
  setConsultToolLimit('worker-b', { stateRoot: 'x', teamId: 'team', taskId: 't2', attempt: 1, allowed: new Set(['read_file']) })
  clearConsultToolLimit('worker-b', 't1')
  assert.ok(consultToolLimitOf('worker-b') !== undefined)
  clearConsultToolLimit('worker-b', 't2')
  assert.equal(consultToolLimitOf('worker-b'), undefined)
})

await test('a host without guard support keeps the guard install inert', () => {
  const agent = { id: 'worker-c', ctx: { logger: { warn() {} } } }
  const release = installConsultToolGuard(agent)
  assert.equal(typeof release, 'function')
  release()
})

await test('a bounded member reads only mail about referenced tasks; the rest stays unread', async t => {
  const h = await fixture(t, { consultEnvelope: envelope() })
  installMailboxAdmission(h.ctx, '.agent-teams')
  const inside = { ...createMessage('captain', 'worker', 'INSIDE-EVIDENCE'), taskId: 't0' }
  const outside = { ...createMessage('captain', 'worker', 'OUTSIDE-NOISE'), taskId: 't2' }
  for (const message of [inside, outside]) await appendMailbox(h.root, 'team', 'worker', message)
  await markMailboxDelivered(h.root, 'team', 'worker', [inside.id, outside.id])
  const input = { id: 'host-message', content: [{ type: 'text', text: mailboxPrompt('team', 'worker', [inside, outside]) }] }
  const payload = { agent: { id: 'worker', session: { header: { cwd: h.workspace }, ownEvents: () => [] } } }
  const decision = await h.handlers.get('agent/pre-step')(payload, async () => ({ kind: 'enter', messages: [input] }))
  assert.equal(decision.kind, 'enter', 'held-back mail must not turn the assigned turn into a rejection')
  const text = decision.messages[0].content[0].text
  assert.match(text, /INSIDE-EVIDENCE/)
  assert.doesNotMatch(text, /OUTSIDE-NOISE/)
  const rows = await readMailbox(h.root, 'team', 'worker')
  assert.ok(rows.find(row => row.content === 'INSIDE-EVIDENCE').readAt, 'admitted mail is acknowledged')
  assert.equal(rows.find(row => row.content === 'OUTSIDE-NOISE').readAt, undefined, 'held-back mail is neither read nor discarded')
  const trace = await readConsultTrace(h.root, 'team')
  assert.equal(trace.length, 1)
  assert.equal(trace[0].reasonCode, 'contextFiltered')
  assert.match(trace[0].detail, /held back 1 mail message/)
})

await test('without an envelope the member reads all of its mail', async t => {
  const h = await fixture(t)
  assert.equal(consultEnvelopeForMember(await readTeam(h.root, 'team'), 'worker'), undefined)
  installMailboxAdmission(h.ctx, '.agent-teams')
  const outside = { ...createMessage('captain', 'worker', 'UNBOUNDED-NOISE'), taskId: 't2' }
  await appendMailbox(h.root, 'team', 'worker', outside)
  await markMailboxDelivered(h.root, 'team', 'worker', [outside.id])
  const input = { id: 'host-message', content: [{ type: 'text', text: mailboxPrompt('team', 'worker', [outside]) }] }
  const decision = await h.handlers.get('agent/pre-step')({ agent: { id: 'worker', session: { header: { cwd: h.workspace }, ownEvents: () => [] } } }, async () => ({ kind: 'enter', messages: [input] }))
  assert.match(decision.messages[0].content[0].text, /UNBOUNDED-NOISE/)
  assert.equal((await readConsultTrace(h.root, 'team')).length, 0)
})