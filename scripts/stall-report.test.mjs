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

// The dispatcher claims unassigned ready work itself (scheduler-selection
// falls back to `ready.find(t => t.assignee === undefined)`), so "nobody will
// dispatch it" was a false alarm that sent the captain looking for a fault.
test('a ready task with no assignee waits for the unassigned fallback, not a stall', () => {
  const report = describeStalls({ tasks: [task('t1')], members: [] })
  assert.equal(report.stalled, false)
  assert.equal(report.diagnostics[0].kind, 'waiting')
  assert.match(report.diagnostics[0].reason, /next dispatch claims it/u)
})

// Whether the captain is mid-turn cannot be read from the task list, so this is
// a wait with the action spelled out — not a broken member.
test('a captain-owned ready task is a wait naming the claim requirement', () => {
  const report = describeStalls({ tasks: [task('t1', { assignee: 'captain' })], members: [] })
  assert.equal(report.stalled, false)
  assert.equal(report.diagnostics[0].kind, 'waiting')
  assert.match(report.diagnostics[0].reason, /captain claims it/u)
})

// Readiness must use the dispatcher's rule: a failed prerequisite that no
// completed repair replaced is still owed, so the dependent task is not ready
// and must not be described as a ready-but-stuck task.
test('a dependency that failed without a repair keeps the dependent task waiting', () => {
  const report = describeStalls({
    tasks: [task('t1', { status: 'failed', assignee: 'w' }), task('t2', { dependencies: ['t1'], assignee: 'w' })],
    members: [member('w', { id: 's1' })],
  })
  assert.deepEqual(report.diagnostics, [])
  assert.equal(report.stalled, false)
})

test('a dependency replaced by a completed repair makes the dependent task ready', () => {
  const report = describeStalls({
    tasks: [
      // The repair is named in the dependent task's own dependency list: the
      // coverage rule only walks the lineage it can reach from this task, so a
      // repair nobody linked does not close the failed prerequisite.
      task('t1', { status: 'failed', kind: 'implementation', assignee: 'w' }),
      task('t2', { dependencies: ['t1', 'r1'], assignee: 'w' }),
      task('r1', { status: 'completed', kind: 'repair', sourceTaskId: 't1', assignee: 'w' }),
    ],
    members: [member('w', { id: 's1' })],
  })
  assert.equal(report.diagnostics.length, 1)
  assert.equal(report.diagnostics[0].task, 't2')
  assert.equal(report.diagnostics[0].kind, 'waiting')
})

test('a member whose session refused a turn shows the refusal, not a pending row', () => {
  const report = describeStalls({
    tasks: [task('t1', { assignee: 'w' })],
    members: [member('w', { id: 's1', lastDispatchFailure: { at: 1, reason: 'subagent "s1" cannot be resumed' } })],
  })
  assert.equal(report.stalled, true)
  assert.match(report.diagnostics[0].reason, /could not be dispatched: subagent "s1" cannot be resumed/u)
})

// D1: a refusal recorded on a member that never acquired a session. Before the
// fix the `id === ''` branch ran first and reported a healthy "the next dispatch
// spawns one" wait, so the real reason never reached the captain. A recorded
// failure must outrank the spawn-pending wait.
test('a never-spawned member with a recorded refusal is stalled, not a spawn wait', () => {
  const report = describeStalls({
    tasks: [{ id: 't', subject: 't', status: 'pending', dependencies: [], attempt: 0, assignee: 'w' }],
    members: [{
      name: 'w', status: 'idle', joinedAt: 1, id: '',
      lastDispatchFailure: { at: 1, reason: 'verdict scope cannot be completely captured before claim: scripts/git-artifacts.mjs' },
    }],
  })
  assert.equal(report.stalled, true)
  assert.equal(report.diagnostics[0].kind, 'stalled')
  assert.match(report.diagnostics[0].reason, /could not be dispatched/u)
  assert.match(report.diagnostics[0].reason, /git-artifacts\.mjs/u)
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
