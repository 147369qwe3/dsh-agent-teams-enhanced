import test from 'node:test'
import assert from 'node:assert/strict'
import { describeStalls } from '../lib/stall-report.js'

/**
 * "Team shows running, nothing happens" had three different causes in two days
 * and produced the same panel each time. These cases pin the reasons the status
 * surface now prints, and — just as important — pin what is *not* a stall: a
 * dependency that has not finished, and a member that has never been spawned and
 * will be created by the next dispatch.
 */
const task = (id, patch = {}) => ({ id, subject: id, status: 'pending', dependencies: [], attempt: 0, ...patch })
const member = (name, patch = {}) => ({ name, status: 'idle', joinedAt: 1, ...patch })

test('a dependency that has not finished is waiting, not a stall', () => {
  const report = describeStalls({
    tasks: [task('t1', { status: 'in_progress', assignee: 'w' }), task('t2', { dependencies: ['t1'], assignee: 'w' })],
    members: [member('w')],
  })
  assert.equal(report.stalled, false)
  assert.deepEqual(report.diagnostics, [])
})

test('a ready task with no assignee is reported instead of sitting silently', () => {
  const report = describeStalls({ tasks: [task('t1')], members: [] })
  assert.equal(report.stalled, true)
  assert.match(report.diagnostics[0].reason, /no assignee/u)
  assert.match(report.hint, /t1/u)
})

test('a captain-owned ready task names the claim requirement', () => {
  const report = describeStalls({ tasks: [task('t1', { assignee: 'captain' })], members: [] })
  assert.equal(report.stalled, true)
  assert.match(report.diagnostics[0].reason, /captain/u)
})

test('a member whose session refused a turn shows the refusal, not a pending row', () => {
  const report = describeStalls({
    tasks: [task('t1', { assignee: 'w' })],
    members: [member('w', { id: 's1', lastDispatchFailure: { at: 1, reason: 'subagent "s1" cannot be resumed' } })],
  })
  assert.equal(report.stalled, true)
  assert.match(report.diagnostics[0].reason, /could not be woken: subagent "s1" cannot be resumed/u)
})

test('a member that never had a session is waiting for the spawn, not stalled', () => {
  const report = describeStalls({ tasks: [task('t1', { assignee: 'w' })], members: [member('w')] })
  assert.equal(report.stalled, false)
  assert.equal(report.diagnostics[0].kind, 'waiting')
})

test('an assignee that is not an active member is a stall', () => {
  const report = describeStalls({ tasks: [task('t1', { assignee: 'gone' })], members: [member('gone', { status: 'removed' })] })
  assert.equal(report.stalled, true)
  assert.match(report.diagnostics[0].reason, /not an active member/u)
})

test('a healed member clears the stall once its dispatch succeeds', () => {
  const report = describeStalls({
    tasks: [task('t1', { assignee: 'w' })],
    members: [member('w', { id: 's2' })],
  })
  assert.equal(report.stalled, false)
  assert.equal(report.diagnostics[0].kind, 'waiting')
})