import test from 'node:test'
import assert from 'node:assert/strict'
import { SubagentError } from '@deepseek-ai/dsh-subagent'
import { deliverMemberWake } from '../lib/members.js'

/**
 * A member whose durable session refuses a turn used to swallow the rejection:
 * `deliverToMember` logged a warning, every caller turned that `false` into
 * "delivered later via the mailbox", and the task stayed pending with no
 * surface explaining why. Two halves of the same hole are pinned here — a
 * `steer` that only ever lands on a running step (so an idle member rejected
 * every wake-up), and a session that accepts nothing at all (retired or
 * disposed, which the caller must fix by starting a fresh session). The third
 * case matters just as much: a transient refusal must stay parked rather than
 * replace the member's session.
 */
const deliverKey = Symbol.for('dsh.subagent.deliverPrompt')

/** Minimal host boundary: the symbol-keyed deliverer the compatibility layer looks for. */
function harness(handle) {
  const calls = []
  const warnings = []
  const subagents = {
    [deliverKey]: (_parent, _childId, _content, _source, _signal, delivery) => {
      calls.push(delivery)
      return handle(delivery)
    },
  }
  const ctx = {
    subagents,
    agents: { get: () => undefined },
    logger: { warn: message => warnings.push(message) },
  }
  return { ctx, calls, warnings }
}

const captain = { id: 'captain', session: { header: {} } }
const signal = new AbortController().signal

test('a wake that the running step accepts is delivered once', async () => {
  const { ctx, calls, warnings } = harness(() => 'message')
  assert.equal(await deliverMemberWake(ctx, captain, 'child', 'next turn', signal, 'steer'), 'delivered')
  assert.deepEqual(calls, ['steer'])
  assert.deepEqual(warnings, [])
})

test('a rejected steer falls back to a queued turn instead of reporting failure', async () => {
  const { ctx, calls, warnings } = harness(delivery => {
    if (delivery === 'steer') throw new Error('cannot steer an idle member')
    return 'message'
  })
  assert.equal(await deliverMemberWake(ctx, captain, 'child', 'next turn', signal, 'steer'), 'delivered')
  assert.deepEqual(calls, ['steer', 'queue'])
  // The failed steer is still reported as a warning: it explains the fallback,
  // it does not replace the delivery.
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /cannot steer an idle member/)
})

test('a retired session is reported as stale so the caller can start a fresh one', async () => {
  const { ctx, calls } = harness(() => {
    throw new SubagentError('AgentTeams member "child" was retired and cannot be resumed', 'NOT_RESUMABLE')
  })
  assert.equal(await deliverMemberWake(ctx, captain, 'child', 'next turn', signal, 'steer'), 'stale')
  // A stale session is not retried with the other delivery mode: it refuses both.
  assert.deepEqual(calls, ['steer'])
})

test('a session that is not continuable is stale even without the error code', async () => {
  const { ctx } = harness(() => {
    throw new Error('subagent "child" does not accept follow-up input')
  })
  assert.equal(await deliverMemberWake(ctx, captain, 'child', 'next turn', signal, 'queue'), 'stale')
})

test('a transient refusal stays recoverable instead of replacing the session', async () => {
  const { ctx, calls } = harness(() => {
    throw new Error('provider rate limited; try again later')
  })
  assert.equal(await deliverMemberWake(ctx, captain, 'child', 'next turn', signal, 'steer'), 'retry')
  assert.deepEqual(calls, ['steer', 'queue'])
})

test('a queued wake is not retried a second time', async () => {
  const { ctx, calls } = harness(() => {
    throw new Error('provider rate limited; try again later')
  })
  assert.equal(await deliverMemberWake(ctx, captain, 'child', 'next turn', signal, 'queue'), 'retry')
  assert.deepEqual(calls, ['queue'])
})