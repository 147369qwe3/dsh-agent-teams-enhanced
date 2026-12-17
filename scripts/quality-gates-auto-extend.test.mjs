#!/usr/bin/env node
/**
 * Regression tests for the soft review-round ceiling (planQualityFollowUp).
 *
 * Incident: a review chain reached the configured ceiling (codeMaxRounds=3)
 * after three honest needs_revision rounds. planQualityFollowUp escalated, the
 * team stopped dispatching, and the session sat idle with nothing to claim —
 * from the outside indistinguishable from a hang. The ceiling was doing its job
 * (surfacing a loop that was not converging) but the stop was total.
 *
 * Contract after the fix:
 *   1. the configured ceiling stays the *warning* line it always was;
 *   2. the loop may open `autoExtendRounds` extra rounds past it (default 3);
 *   3. every extended round carries that fact in its generated contract;
 *   4. only past the hard ceiling does the team escalate, with a reason that
 *      names both numbers; `autoExtendRounds: 0` restores the old hard stop.
 *
 * Run: node --test scripts/quality-gates-auto-extend.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_REVIEW_POLICY, planQualityFollowUp } from '../lib/quality-gates.js'

function finding(extra = {}) {
  return { id: 'F1', severity: 'medium', problem: 'problem', requiredFix: 'fix it', ...extra }
}

function member(name, role) {
  return { id: `member-${name}`, name, role, joinedAt: 0, status: 'idle' }
}

function teamWithSource(extra = {}, policy = undefined) {
  return {
    name: 't', id: 't', description: '', captainSessionId: 'captain',
    createdAt: 0, taskSeq: 1,
    ...policy === undefined ? {} : { reviewPolicy: policy },
    members: [member('implementer', 'implementer'), member('reviewer', 'reviewer')],
    tasks: [{
      id: 't1', subject: 'impl', status: 'completed', dependencies: [],
      createdAt: 0, updatedAt: 0, attempt: 1, kind: 'implementation',
      assignee: 'implementer',
      inScope: ['src/a.ts'], changedPaths: ['src/a.ts'],
      acceptance: ['done'], verify: ['pnpm test'],
      ...extra,
    }],
  }
}

function failedReview(round, extra = {}) {
  return {
    id: `t${round + 1}`, subject: `review-round-${round}`, status: 'failed', dependencies: ['t1'],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'review', round,
    assignee: 'reviewer', verdict: 'needs_revision', reviewedTaskId: 't1',
    objective: 'Review', acceptance: ['no blockers'],
    findings: [finding({ file: 'src/a.ts' })],
    ...extra,
  }
}

test('the default policy exposes an extension budget instead of a hard stop', () => {
  assert.equal(DEFAULT_REVIEW_POLICY.codeMaxRounds, 3)
  assert.equal(DEFAULT_REVIEW_POLICY.autoExtendRounds, 3)
})

test('a chain past the configured ceiling keeps going as an extended round', () => {
  const team = teamWithSource()
  const closed = failedReview(3)
  team.tasks.push(closed)
  const planned = planQualityFollowUp(team, closed)
  assert.notEqual(planned.escalated, true, `round 4 must not escalate: ${planned.reason}`)
  const repair = planned.created.find((task) => task.kind === 'repair')
  assert.ok(repair !== undefined, 'an extended ceiling must still open a repair')
  assert.match(repair.objective, /extends beyond the configured ceiling of 3/u)
  assert.deepEqual(repair.sourceFindingIds, ['F1'])
})

test('past the hard ceiling the team escalates and names both numbers', () => {
  const team = teamWithSource()
  const closed = failedReview(6)
  team.tasks.push(closed)
  const planned = planQualityFollowUp(team, closed)
  assert.equal(planned.escalated, true)
  assert.match(planned.reason, /round ceiling \(3, extended by 3\)/u)
  assert.match(planned.reason, /cannot open round 7/u)
})

test('autoExtendRounds: 0 restores the immediate hard stop', () => {
  const team = teamWithSource({}, { autoExtendRounds: 0 })
  const closed = failedReview(3)
  team.tasks.push(closed)
  const planned = planQualityFollowUp(team, closed)
  assert.equal(planned.escalated, true)
  assert.match(planned.reason, /round ceiling \(3, extended by 0\)/u)
})