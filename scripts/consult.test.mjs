#!/usr/bin/env node
/**
 * Slice C: consult-envelope context filtering and budget/cancel/trace evaluation.
 *
 * Pure-function tests — no host, no LLM, no team mutation. Each case builds a
 * minimal TeamState in memory and asserts the filter / predicate / trace
 * behaviour the contract promises.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseConsultReference,
  consultReferencedTasks,
  filterConsultMessages,
  filterConsultToolCalls,
  evaluateConsultBudget,
  evaluateConsultCancel,
  buildConsultTrace,
  buildConsultResult,
  consultDispatchGate,
  consultReferenceIds,
  consultPromptBlock,
} from '../lib/consult.js'

const T0 = 1_700_000_000_000

function task(id, overrides = {}) {
  return {
    id,
    subject: `task ${id}`,
    status: 'in_progress',
    assignee: 'worker',
    dependencies: [],
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  }
}

function team(tasks) {
  return {
    name: 'Consult Team',
    id: 'consult-team',
    captainSessionId: 'captain',
    createdAt: T0,
    members: [],
    tasks,
    taskSeq: tasks.length,
  }
}

function envelope(overrides = {}) {
  return {
    version: '0.1.0',
    references: ['t1:0'],
    outputSchema: { summary: { type: 'string' } },
    budget: { maxTurns: 3 },
    trace: { reasonCode: 'normal' },
    ...overrides,
  }
}

function message(id, overrides = {}) {
  return {
    id,
    from: 'captain',
    to: 'worker',
    text: `message ${id}`,
    createdAt: T0,
    ...overrides,
  }
}

test('parseConsultReference splits taskId and attempt, tolerating a bare taskId', () => {
  assert.deepEqual(parseConsultReference('t3:0'), { taskId: 't3', attempt: 0 })
  assert.deepEqual(parseConsultReference('t3:12'), { taskId: 't3', attempt: 12 })
  assert.deepEqual(parseConsultReference('t3'), { taskId: 't3' })
  assert.equal(parseConsultReference(':3'), undefined, 'empty taskId must be rejected')
  assert.equal(parseConsultReference('t3:'), undefined, 'empty attempt must be rejected')
  assert.equal(parseConsultReference('t3:x'), undefined, 'non-numeric attempt must be rejected')
  assert.equal(parseConsultReference('t3:-1'), undefined, 'negative attempt must be rejected')
})

test('consultReferencedTasks resolves references in order and drops unknown/duplicate ids', () => {
  const t1 = task('t1')
  const t2 = task('t2')
  const state = team([t1, t2])
  const env = envelope({ references: ['t2:0', 't1:0', 't2:0', 'missing:0', 'bad'] })
  const resolved = consultReferencedTasks(state, env)
  assert.deepEqual(resolved.map(item => item.id), ['t2', 't1'], 'deduplicated, reference order kept')
})

test('filterConsultMessages keeps only mail about referenced tasks for the recipient', () => {
  const state = team([task('t1'), task('t2')])
  const env = envelope({ references: ['t1:0'] })
  const messages = [
    message('m1', { taskId: 't1' }),
    message('m2', { taskId: 't2' }),
    message('m3', { sourceTaskId: 't1' }),
    message('m4', { sourceTaskId: 't2' }),
    message('m5', {}),
    message('m6', { taskId: 't1', to: 'someone-else' }),
    message('m7', { taskId: 't1', discardedAt: T0 + 1 }),
  ]
  const kept = filterConsultMessages(state, env, 'worker', messages)
  assert.deepEqual(kept.map(item => item.id), ['m1', 'm3'], 'only t1 mail addressed to the recipient survives')
})

test('filterConsultToolCalls keeps allowed names and reports the dropped ones', () => {
  const calls = [
    { name: 'agent_teams_status', allowed: true },
    { name: 'pwsh', allowed: false },
    { name: 'read', allowed: true },
  ]
  const { kept, dropped } = filterConsultToolCalls(calls, ['agent_teams_status', 'read'])
  assert.deepEqual(kept.map(call => call.name), ['agent_teams_status', 'read'])
  assert.deepEqual(dropped, ['pwsh'])
})

test('evaluateConsultBudget trips on turn count and never on an absent dimension', () => {
  const budget = { maxTurns: 3, tokenBudget: 1000, costBudget: 0.5 }
  assert.deepEqual(evaluateConsultBudget(budget, { turns: 1 }), { exhausted: false })
  assert.deepEqual(evaluateConsultBudget(budget, { turns: 3 }), { exhausted: true, reason: 'turnCount >= maxTurns' })
  assert.deepEqual(evaluateConsultBudget(budget, { turns: 1, tokens: 1001 }), { exhausted: true, reason: 'tokenCount > tokenBudget' })
  assert.deepEqual(evaluateConsultBudget(budget, { turns: 1, cost: 0.75 }), { exhausted: true, reason: 'cost > costBudget' })

  const turnsOnly = { maxTurns: 1 }
  assert.deepEqual(evaluateConsultBudget(turnsOnly, { turns: 0, tokens: 999999, cost: 999 }), { exhausted: false },
    'a budget with no token/cost limit never trips on those dimensions')
})

test('evaluateConsultCancel fires the declared predicate and the implicit unrecoverable default; budget dimensions are owned by evaluateConsultBudget', () => {
  const consumed = { turns: 2, tokens: 10, cost: 0.01 }
  assert.equal(evaluateConsultCancel({ reason: 'r', predicate: 'turnCount >= maxTurns' }, consumed, {}), false,
    'turn/token/cost predicates are handled by the budget function, not here')
  assert.equal(evaluateConsultCancel({ reason: 'r', predicate: 'unrecoverableError' }, consumed, { unrecoverableError: true }), true)
  assert.equal(evaluateConsultCancel({ reason: 'r', predicate: 'requestedUnhandledTool' }, consumed, { requestedUnhandledTool: true }), true)
  assert.equal(evaluateConsultCancel({ reason: 'r', predicate: 'driftDetected' }, consumed, { driftDetected: true }), true)
  assert.equal(evaluateConsultCancel({ reason: 'r', predicate: 'authorUnknown' }, consumed, { authorUnknown: true }), true)
  assert.equal(evaluateConsultCancel(undefined, consumed, { unrecoverableError: true }), true,
    'with no declared predicate an unrecoverable error still ends the consult')
  assert.equal(evaluateConsultCancel(undefined, consumed, {}), false)
})

test('buildConsultTrace overrides the envelope defaults and always carries a reason code', () => {
  const env = envelope({ trace: { parentSession: 's0', childAttempt: 'a0', profileDigest: 'deadbeef', toolDigest: 'cafebabe', reasonCode: 'normal' } })
  const trace = buildConsultTrace(env, 'policyWidening', { childAttempt: 'a1', toolDigest: 'dropped:pwsh' })
  assert.equal(trace.reasonCode, 'policyWidening', 'the close reason wins over the envelope default')
  assert.equal(trace.parentSession, 's0', 'unspecified fields fall back to the envelope')
  assert.equal(trace.childAttempt, 'a1', 'override applied')
  assert.equal(trace.profileDigest, 'deadbeef')
  assert.equal(trace.toolDigest, 'dropped:pwsh')
})

test('buildConsultResult reports consumption and a trace even on failure', () => {
  const env = envelope()
  const failed = buildConsultResult(env, { turns: 2 }, { success: false, error: 'unrecoverable', reasonCode: 'unrecoverable' })
  assert.equal(failed.success, false)
  assert.equal(failed.error, 'unrecoverable')
  assert.equal(failed.turnsConsumed, 2)
  assert.equal(failed.trace.reasonCode, 'unrecoverable')

  const ok = buildConsultResult(env, { turns: 1, tokens: 200, cost: 0.02 }, { success: true, output: { summary: 'done' } })
  assert.equal(ok.success, true)
  assert.deepEqual(ok.output, { summary: 'done' })
  assert.equal(ok.tokensConsumed, 200)
  assert.equal(ok.costConsumed, 0.02)
  assert.equal(ok.trace.reasonCode, 'normal')
})

test('consultDispatchGate refuses an out-of-turns, expired or malformed envelope and lets a live one start', () => {
  const live = { maxTurns: 2 }
  const at = turns => ({ turns })
  assert.deepEqual(consultDispatchGate(undefined, at(0)), { ok: true, reasonCode: 'normal' }, 'no envelope is unbounded')
  assert.deepEqual(consultDispatchGate(envelope(), at(0)), { ok: true, reasonCode: 'normal' })
  assert.equal(consultDispatchGate(envelope(), at(0)).reasonCode, 'normal')

  const turns = envelope({ budget: live })
  assert.deepEqual(consultDispatchGate(turns, at(1)), { ok: true, reasonCode: 'normal' }, 'a budget of 2 permits turns 0 and 1')
  assert.equal(consultDispatchGate(turns, at(2)).reasonCode, 'turnExceeded', 'turn 2 exceeds a budget of 2')
  assert.match(String(consultDispatchGate(turns, at(2)).detail), /turnCount 2 >= maxTurns 2/u)

  const deadline = envelope({ budget: { maxTurns: 5, deadline: '2030-01-01T00:00:00Z' } })
  assert.equal(consultDispatchGate(deadline, at(0), Date.parse('2029-01-01T00:00:00Z')).ok, true)
  assert.equal(consultDispatchGate(deadline, at(0), Date.parse('2031-01-01T00:00:00Z')).reasonCode, 'deadlineExceeded')
  assert.equal(consultDispatchGate(envelope({ budget: { maxTurns: 5, deadline: 'soon' } }), at(0)).reasonCode, 'invalidEnvelope',
    'an unparseable deadline must be refused rather than silently ignored')
  assert.equal(consultDispatchGate(envelope({ version: '2.0.0' }), at(0)).reasonCode, 'invalidEnvelope')
  assert.equal(consultDispatchGate(envelope(), at(-1)).reasonCode, 'invalidEnvelope', 'a negative consumed count is not a turn count')
  assert.equal(consultDispatchGate(envelope(), at(1.5)).reasonCode, 'invalidEnvelope')
  assert.equal(consultDispatchGate(envelope({ budget: { maxTurns: 5, tokenBudget: 100 } }), { turns: 0, tokens: -1 }).reasonCode,
    'invalidEnvelope', 'a negative measured token count is not a measurement')
})

test('consultReferenceIds keeps declaration order and drops duplicates or unparseable ids', () => {
  assert.deepEqual(consultReferenceIds(envelope({ references: ['t2:0', 't1', 't2:3', ':4', 't1:9'] })), ['t2', 't1'])
  assert.deepEqual(consultReferenceIds(envelope({ references: [] })), [])
})

test('consultPromptBlock states references, budget, cancel and output schema', () => {
  const env = envelope({
    references: ['t1', 't2:0'],
    budget: { maxTurns: 2, deadline: '2030-01-01T00:00:00Z', tokenBudget: 5000, costBudget: 0.25 },
    cancel: { reason: 'member crashed', predicate: 'unrecoverableError' },
  })
  const block = consultPromptBlock(env, ['t2'])
  assert.match(block, /version 0\.1\.0/u)
  assert.match(block, /t1, t2/u)
  assert.match(block, /turns <= 2; deadline 2030-01-01T00:00:00Z; tokens <= 5000; cost <= 0\.25/u)
  assert.match(block, /Cancel when: unrecoverableError \(member crashed\)/u)
  assert.match(block, /Not available yet \(do not invent content for them\): t2/u)
  assert.match(block, /\{"summary":\{"type":"string"\}\}/u)

  const bare = consultPromptBlock(envelope({ budget: { maxTurns: 1 } }))
  assert.ok(!bare.includes('Not available yet'), 'an empty unavailable list produced a warning line')
  assert.ok(!bare.includes('deadline'), 'an absent deadline was rendered')
})