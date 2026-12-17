#!/usr/bin/env node
/**
 * Regression tests for issue #175: repair rounds are not wired to the
 * findings they fix.
 *
 * A · `planQualityFollowUp()` generated a `repair` that depended only on its
 * automatically-derived upstream (the implementation the review judged), never
 * on the failed gate task whose findings it fixes. The causal edge exists in
 * the transcript but not in the graph, so `canDeclareDelivery()` reported
 * `failed without a follow-up repair` for findings that were already fixed and
 * independently re-verified downstream.
 *
 * B · Auto-repair fired for a failed `review` but not for a failed
 * `verification`: both are quality gates with the same
 * findings → repair → re-check contract, yet only the review path self-healed.
 *
 * Run: node --test scripts/quality-gates-repair-wiring.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canDeclareDelivery,
  hasValidQualityTaskFields,
  normalizeBlankOptionalTaskFields,
  planQualityFollowUp,
  validateCreateTask,
} from '../lib/quality-gates.js'
import { unresolvedGates } from '../lib/qg-delivery.js'
import { unsatisfiedDependencies } from '../lib/state.js'

function member(name, role) {
  return { id: `member-${name}`, name, role, joinedAt: 0, status: 'idle' }
}

function baseTeam(tasks) {
  return {
    name: 't', id: 't', description: '', captainSessionId: 'captain',
    createdAt: 0, taskSeq: tasks.length,
    members: [member('implementer', 'implementer'), member('reviewer', 'reviewer'), member('verifier', 'verifier')],
    tasks,
  }
}

function implementation(extra = {}) {
  return {
    id: 't1', subject: 'impl', status: 'completed', dependencies: [],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'implementation',
    assignee: 'implementer', inScope: ['src/'], acceptance: ['done'], verify: ['node --test'],
    changedPaths: ['src/app.js'],
    acceptanceResults: [{ criterion: 'done', status: 'passed' }],
    commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }],
    ...extra,
  }
}

function failedReview(extra = {}) {
  return {
    id: 't2', subject: 'review-round-1', status: 'failed', dependencies: ['t1'],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'review', round: 1,
    assignee: 'reviewer', verdict: 'needs_revision', reviewedTaskId: 't1',
    objective: 'Review', acceptance: ['no blockers'],
    findings: [{ id: 'F1', severity: 'high', problem: 'p', requiredFix: 'fix src/app.js', file: 'src/app.js' }],
    ...extra,
  }
}

function failedVerification(extra = {}) {
  return {
    id: 't3', subject: 'verification', status: 'failed', dependencies: ['t1'],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'verification',
    assignee: 'verifier',
    acceptance: ['Declared verification commands pass'],
    verify: ['node --test'],
    acceptanceResults: [{ criterion: 'Declared verification commands pass', status: 'failed', evidence: 'EXIT=2' }],
    commandsRun: [{ command: 'node --test', status: 'failed', exitCode: 2, evidence: 'half-written symbols' }],
    output: 'two gates failed',
    ...extra,
  }
}

test('#175A: a generated repair records the failed gate whose findings it fixes', () => {
  const team = baseTeam([implementation(), failedReview()])
  const planned = planQualityFollowUp(team, team.tasks[1])
  const repair = planned.created.find((item) => item.kind === 'repair')
  assert.ok(repair, 'no repair generated')
  assert.deepEqual(
    repair.findingSourceTaskIds,
    ['t2'],
    `the causal edge to the failed gate t2 is missing: ${JSON.stringify(repair.findingSourceTaskIds)}`,
  )
  assert.ok(repair.dependencies.includes('t1'), 'repair lost its upstream dependency')
})

test('#175A: the generated repair takes its write scope from what the implementation changed', () => {
  // Before hardening, the repair scope was parsed out of the finding text, so a
  // finding that mentioned a doc file could hand the repair write access the
  // implementation never touched (or miss the file it did touch). The scope now
  // follows `source.changedPaths`; prose is no longer consulted.
  const team = baseTeam([
    implementation({ changedPaths: ['src/app.js', 'src/router.js'], inScope: ['src/'] }),
    failedReview({ findings: [{ id: 'F1', severity: 'high', problem: 'p', requiredFix: 'touch README.md and docs/guide.md', file: undefined }] }),
  ])
  const planned = planQualityFollowUp(team, team.tasks[1])
  const repair = planned.created.find((item) => item.kind === 'repair')
  assert.ok(repair, 'no repair generated')
  assert.deepEqual(repair.inScope, ['src/app.js', 'src/router.js', 'src/'])
  assert.equal(repair.scopeBasis, 'changedPaths')
  assert.deepEqual(repair.contractPaths, repair.inScope)
  assert.ok(!repair.inScope.some((path) => path.startsWith('docs/') || path === 'README.md'), 'finding prose leaked into the repair scope')
})

test('#175A: a failed gate cannot be a dependency edge, or the repair could never be claimed', () => {
  // Why the causal link is a dedicated field: `unsatisfiedDependencies` only
  // accepts dependencies whose status is `completed`, and a failed task never
  // reaches it. Putting t2 into `dependencies` would dead-lock every generated
  // repair, so the graph records the causality without that edge.
  const team = baseTeam([implementation(), failedReview()])
  const planned = planQualityFollowUp(team, team.tasks[1])
  const repair = planned.created.find((item) => item.kind === 'repair')
  const task = { ...repair, id: 't9', status: 'pending', createdAt: 0, updatedAt: 0, attempt: 0 }
  const withFailedEdge = { ...task, dependencies: [...task.dependencies, 't2'] }
  assert.deepEqual(
    unsatisfiedDependencies([...team.tasks, withFailedEdge], withFailedEdge.dependencies),
    ['t2'],
    'a failed dependency is not treated as satisfied',
  )
  assert.deepEqual(unsatisfiedDependencies([...team.tasks, task], task.dependencies), [])
})

test('#175A: delivery does not report a false "failed without a follow-up repair" for a fixed verification', () => {
  const repair = {
    id: 't4', subject: 'repair-round-1', status: 'completed', dependencies: ['t1'],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'repair', round: 1,
    assignee: 'implementer', inScope: ['src/'], acceptance: ['fix it'], verify: ['node --test'],
    sourceTaskId: 't1', sourceFindingIds: ['VF1'],
    changedPaths: ['src/app.js'],
    acceptanceResults: [{ criterion: 'fix it', status: 'passed' }],
    commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }],
  }
  const verification = failedVerification({
    findings: [{ id: 'VF1', severity: 'high', problem: 'p', requiredFix: 'fix src/app.js', file: 'src/app.js' }],
  })
  const review = {
    id: 't5', subject: 'review-round-1', status: 'completed', dependencies: ['t4'],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'review', round: 1,
    assignee: 'reviewer', verdict: 'pass', reviewedTaskId: 't4',
    objective: 'Review', acceptance: ['no blockers'],
    reviewedAttempt: 1,
  }
  const team = baseTeam([implementation(), verification, repair, review])
  const delivery = canDeclareDelivery(team)
  assert.ok(
    !delivery.blockers.some((item) => item.includes('t3 failed without a follow-up repair')),
    `false blocker still reported: ${JSON.stringify(delivery.blockers)}`,
  )
})

test('#175B: a failed verification produces a repair + re-check round automatically', () => {
  const team = baseTeam([implementation(), failedVerification()])
  const planned = planQualityFollowUp(team, team.tasks[1])
  const repair = planned.created.find((item) => item.kind === 'repair')
  assert.ok(repair, 'a failed verification produced no repair round')
  assert.deepEqual(
    repair.findingSourceTaskIds,
    ['t3'],
    `repair does not record the failed verification t3: ${JSON.stringify(repair.findingSourceTaskIds)}`,
  )
  assert.ok(repair.acceptance.length > 0, 'repair has no acceptance derived from the failure')
  assert.deepEqual(repair.verify, ['node --test'])
  const recheck = planned.created.find((item) => item.id !== repair.id)
  assert.ok(recheck, 'a failed verification produced no re-check round')
  assert.equal(recheck.kind, 'verification')
  assert.deepEqual(recheck.dependencies, [repair.id])
})

test('#175B: the verification re-check is not a review and carries the same verify commands', () => {
  const team = baseTeam([implementation(), failedVerification()])
  const planned = planQualityFollowUp(team, team.tasks[1])
  const recheck = planned.created.find((item) => item.kind === 'verification')
  assert.ok(recheck)
  assert.deepEqual(recheck.verify, ['node --test'])
  assert.equal(recheck.reviewedTaskId, undefined)
})

test('#175B: a failed verification still respects the repair ceiling', () => {
  const priorRepairs = [1, 2].map((round) => ({
    id: `t${10 + round}`, subject: `repair-round-${round}`, status: 'completed', dependencies: ['t1'],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'repair', round,
    assignee: 'implementer', inScope: ['src/'], acceptance: ['x'],
    sourceTaskId: 't1', sourceFindingIds: [],
  }))
  const team = baseTeam([implementation(), failedVerification(), ...priorRepairs])
  const planned = planQualityFollowUp(team, team.tasks[1])
  assert.equal(planned.created.length, 0)
  assert.equal(planned.escalated, true)
})

test('#175: a failed review whose findings were fixed stays closed in the delivery graph', () => {
  const repair = {
    id: 't4', subject: 'repair-round-2', status: 'completed', dependencies: ['t1'],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'repair', round: 2,
    assignee: 'implementer', inScope: ['src/'], acceptance: ['fix it'], verify: ['node --test'],
    sourceTaskId: 't1', sourceFindingIds: ['F1'],
    changedPaths: ['src/app.js'],
    acceptanceResults: [{ criterion: 'fix it', status: 'passed' }],
    commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }],
  }
  const team = baseTeam([implementation(), failedReview(), repair])
  const delivery = canDeclareDelivery(team)
  assert.ok(
    !delivery.blockers.some((item) => item.includes('t2 failed without a follow-up repair')),
    `false blocker for a closed review loop: ${JSON.stringify(delivery.blockers)}`,
  )
})

// ---------------------------------------------------------------------------
// bug A：failed verification 的承接通道（sourceGateTaskId）
//
// t19 形状：kind=verification、findings=0、verify 四条命令、status=failed。
// 它既不能走 repair（repair 必须带 finding，且来源只能是写入类任务），
// 派 implementation/verification 去依赖它也永远清不掉红灯。加一条显式的
// 承接边是唯一出路：不改任何判定的严格度，只补一条能走通的路。
// ---------------------------------------------------------------------------

function gateRepair(extra = {}) {
  return {
    id: 't4', subject: 'repair-round-1', status: 'completed', dependencies: ['t1'],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'repair', round: 1,
    assignee: 'implementer', inScope: ['src/'], acceptance: ['fix it'], verify: ['node --test'],
    sourceTaskId: 't1', sourceGateTaskId: 't3',
    changedPaths: ['src/app.js'],
    acceptanceResults: [{ criterion: 'fix it', status: 'passed' }],
    commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }],
    ...extra,
  }
}

function repairInput(extra = {}) {
  return {
    kind: 'repair',
    subject: 'repair-round-1',
    objective: 'Make the failed verification pass again',
    inScope: ['src/'],
    acceptance: ['the declared verify commands pass'],
    verify: ['node --test'],
    ...extra,
  }
}

test('bug A: a repair can take over a failed verification that published no finding', () => {
  const team = baseTeam([implementation(), failedVerification({ findings: [] })])
  const created = validateCreateTask(team, repairInput({ sourceTaskId: 't1', sourceGateTaskId: 't3' }))
  assert.equal(created.ok, true, `the take-over channel was refused: ${created.error}`)
  assert.equal(created.task.sourceGateTaskId, 't3')
  assert.equal(created.task.sourceTaskId, 't1')
  assert.equal(created.task.sourceFindingIds, undefined)
  // The field must also survive the durable read contract, or the created team
  // would brick on the next reload. Pin the recorded value, not the shape: a
  // structural `hasValidQualityTaskFields` check alone stays green when the
  // writer stops copying the gate id, because a missing field is legal.
  const persisted = {
    ...created.task, id: 't9', status: 'pending', dependencies: [], createdAt: 0, updatedAt: 0,
  }
  assert.equal(persisted.sourceGateTaskId, 't3', 'the persisted repair lost the gate it takes over')
  assert.equal(persisted.sourceTaskId, 't1')
  assert.equal(persisted.sourceFindingIds, undefined)
  // Negative half of the durable contract: this is qg-guards' non-empty-string
  // check on `sourceGateTaskId`. Delete that check and every record below loads
  // as valid, i.e. the field can name nothing at all.
  for (const blank of ['', '   ', 42]) {
    assert.equal(
      hasValidQualityTaskFields({ ...persisted, sourceGateTaskId: blank }),
      false,
      `durable read accepted sourceGateTaskId=${JSON.stringify(blank)}`,
    )
  }
  assert.equal(hasValidQualityTaskFields(persisted), true, `durable read rejects sourceGateTaskId: ${JSON.stringify(persisted)}`)
})

test('bug A: only a failed gate can be taken over — every other status is refused by name', () => {
  for (const status of ['completed', 'in_progress', 'claimed', 'pending', 'cancelled']) {
    const team = baseTeam([implementation(), failedVerification({ status })])
    const created = validateCreateTask(team, repairInput({ sourceTaskId: 't1', sourceGateTaskId: 't3' }))
    assert.equal(created.ok, false, `a ${status} gate was accepted as a repair source`)
    assert.match(String(created.error), /sourceGateTaskId/, created.error)
    // The refusal must point at the gate it refused (t3), not at the source task
    // (t1) and not only at the status: a wording that degrades to "must name a
    // failed gate" leaves the captain guessing which task to look at.
    assert.ok(String(created.error).includes('t3'), `the refusal must name the gate id t3: ${created.error}`)
    assert.ok(String(created.error).includes(status), `the refusal must name the gate status ${status}: ${created.error}`)
  }
})

test('bug A: sourceGateTaskId must name a verification/integration gate that exists', () => {
  const team = baseTeam([implementation(), failedReview(), failedVerification()])
  const wrongKind = validateCreateTask(team, repairInput({ sourceTaskId: 't1', sourceGateTaskId: 't2' }))
  assert.equal(wrongKind.ok, false)
  assert.match(String(wrongKind.error), /verification or integration/, wrongKind.error)
  assert.ok(String(wrongKind.error).includes('t2'), `the refusal must name the wrong-kind gate t2: ${wrongKind.error}`)
  assert.match(String(wrongKind.error), /review/, `the refusal must say what t2 actually is: ${wrongKind.error}`)

  const missing = validateCreateTask(team, repairInput({ sourceTaskId: 't1', sourceGateTaskId: 't404' }))
  assert.equal(missing.ok, false)
  assert.match(String(missing.error), /does not exist/, missing.error)
  assert.ok(String(missing.error).includes('t404'), `the refusal must name the missing gate t404: ${missing.error}`)
})

test('bug A: a team.json written before the field existed still loads (the field is optional)', () => {
  // Exactly the shape an older archive ships: a repair grounded in findings and
  // no sourceGateTaskId at all.
  const legacyRepair = {
    id: 't4', subject: 'repair-round-1', status: 'completed', dependencies: [],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'repair', round: 1,
    assignee: 'implementer', inScope: ['src/'], acceptance: ['fix it'], verify: ['node --test'],
    sourceTaskId: 't1', sourceFindingIds: ['F1'],
    changedPaths: ['src/app.js'],
    acceptanceResults: [{ criterion: 'fix it', status: 'passed' }],
    commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }],
  }
  assert.equal(hasValidQualityTaskFields(legacyRepair), true)
  assert.equal('sourceGateTaskId' in legacyRepair, false)
  // And the same record still goes through the blank-normalizer untouched.
  assert.equal(normalizeBlankOptionalTaskFields(legacyRepair).sourceGateTaskId, undefined)
})

test('bug A: a gate take-over clears the red light; a separately dispatched write or verification does not', () => {
  const closed = baseTeam([implementation(), failedVerification({ findings: [] }), gateRepair()])
  assert.deepEqual(
    unresolvedGates(closed).map((item) => item.id),
    [],
    'the failed verification is still reported as unresolved work after its repair',
  )
  // Two independent shapes that people reach for instead: another implementation
  // that depends on the failed gate, and another verification that depends on it.
  // Neither is a repair, so neither may clear the red light.
  for (const extra of [
    { id: 't4', subject: 'another impl', kind: 'implementation', status: 'completed', dependencies: ['t3'] },
    { id: 't4', subject: 'another verify', kind: 'verification', status: 'completed', dependencies: ['t3'] },
  ]) {
    const team = baseTeam([implementation(), failedVerification({ findings: [] }), extra])
    assert.deepEqual(
      unresolvedGates(team).map((item) => item.id),
      ['t3'],
      `a ${extra.kind} that merely depends on the failed gate was read as its repair`,
    )
  }
})

// 缺口一（变异 M2）：unresolvedGates 只把 status==='failed' 的门算作未解决。
// 变异成「非 completed」后，取消的验证任务会一直压着交付，理由还看不出它已作废。
test('gap 1: a cancelled or in-progress verification is not an unresolved gate', () => {
  const team = baseTeam([
    implementation(),
    failedVerification({ id: 't3', status: 'cancelled' }),
    failedVerification({ id: 't4', status: 'in_progress' }),
    failedVerification({ id: 't5', status: 'claimed' }),
    failedVerification({ id: 't6', status: 'failed' }),
  ])
  assert.deepEqual(
    unresolvedGates(team).map((item) => item.id),
    ['t6'],
    `only a failed gate is unresolved work: ${JSON.stringify(unresolvedGates(team).map((item) => `${item.id}:${item.status}`))}`,
  )
})

// 缺口二（变异 M3）：承接要求后续 requirements 的 round 严格更大。
// 改成 >= 后，同轮新起的 requirements 就能把一道红灯抹掉——正是 bug A 要防的
// 「换个形状重新开一张就假装解决了」。
test('gap 2: a requirements task of the same round does not take over a failed requirements gate', () => {
  const failed = {
    id: 't1', subject: 'requirements-round-1', status: 'failed', dependencies: [],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'requirements', round: 1,
    assignee: 'reviewer', verdict: 'needs_revision', objective: 'Requirements',
    acceptance: ['complete'], findings: [{ id: 'F1', severity: 'high', problem: 'p', requiredFix: 'fix' }],
  }
  const sameRound = {
    id: 't2', subject: 'requirements-round-1-retry', status: 'pending', dependencies: [],
    createdAt: 1, updatedAt: 1, attempt: 0, kind: 'requirements', round: 1,
    assignee: 'reviewer', objective: 'Requirements', acceptance: ['complete'],
  }
  assert.deepEqual(
    unresolvedGates(baseTeam([failed, sameRound])).map((item) => item.id),
    ['t1'],
    'a same-round requirements task silently closed the failed one',
  )
  const nextRound = { ...sameRound, id: 't3', round: 2 }
  assert.deepEqual(
    unresolvedGates(baseTeam([failed, nextRound])).map((item) => item.id),
    [],
    'a genuinely later requirements round is the legitimate take-over',
  )
})
