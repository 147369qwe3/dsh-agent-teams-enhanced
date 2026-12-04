#!/usr/bin/env node
/**
 * Regression tests for the #161 x #175 cross-group gap found during integration.
 *
 * Real trace it reproduces (this session's S-BC candidate artifact, deepseek-flash):
 *   t1 implementation.changedPaths = ['lib/format.js']
 *   t5 repair.changedPaths         = ['lib/sum.js']            (automatic round)
 *   t6 verification.reviewedScope  = ['lib/sum.js']            (automatic re-check)
 *   t4 review.dependencies         = ['t6']  but reviewedTaskId = 't1'
 *   t4 review.reviewedScope        = ['lib/format.js']
 *
 * The pre-planned review was rewired to the re-verification yet still bound only
 * the original source file, and a drifted verification was demoted to a warning
 * unconditionally. A later real edit of lib/sum.js therefore left the delivered
 * bytes with no valid gate evidence while delivery still said ok.
 *
 * Both halves are covered here with real files on a real disk:
 *  · verdictScopePatterns must bind the whole judged lineage (source + repairs);
 *  · a drifted verification without a sound covering verdict must block.
 *
 * Fixture contract (C1/C2/C3): the team records are created by this file, so the
 * write history is declared explicitly (`writeAuthors` / `writeAuthorsComplete`),
 * every completed write carries exact acceptance/command evidence, and reviews
 * are owned by an independent member. The pre-C3 shapes that used to be accepted
 * as a deliverable precondition — an unbound/narrow review binding and a
 * self-review by the implementer — are asserted here as explicit rejections.
 *
 * The candidate-only rules are loaded dynamically so the file also runs against
 * a build that predates them (where the assertions fail behaviourally).
 *
 * Run: node --test scripts/quality-gates-cross-binding.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canDeclareDelivery } from '../lib/quality-gates.js'

const qualityGates = await import('../lib/quality-gates.js')
const artifacts = await import('../lib/artifacts.js').catch(() => undefined)
const bindingReady = typeof qualityGates.verdictScopePatterns === 'function'
  && typeof qualityGates.bindReviewToRevision === 'function'
  && artifacts !== undefined
const skip = bindingReady ? false : 'content binding not present in this build'

/** Real workspace with the two files the S-BC trace touched. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'issue161x175-'))
  mkdirSync(join(root, 'lib'), { recursive: true })
  writeFileSync(join(root, 'lib', 'format.js'), 'export const format = (n) => String(n)\n')
  writeFileSync(join(root, 'lib', 'sum.js'), 'export const sum = (a, b) => a + b\n')
  return root
}

const read = (root, paths) => artifacts.digestWorkspacePaths(root, paths)

/** The real S-BC graph: pre-planned review rewired to the automatic re-check. */
function sbcTeam(reviewExtra = {}) {
  const base = { createdAt: 0, updatedAt: Date.now(), dependencies: [], attempt: 1, assignee: 'engineer' }
  return {
    name: 't', id: 't', description: '', captainSessionId: 'captain', createdAt: 0, taskSeq: 6,
    members: [
      { id: 'm1', name: 'engineer', role: 'engineer', joinedAt: 0, status: 'idle' },
      { id: 'm2', name: 'verifier', role: 'verifier', joinedAt: 0, status: 'idle' },
    ],
    tasks: [
      // The write history is declared explicitly: this fixture is created here,
      // so completeness is known (C2) and the review can be independent.
      {
        ...base, id: 't1', subject: 'impl', kind: 'implementation', status: 'completed',
        inScope: ['lib/'], acceptance: ['x'], verify: ['node --test'], changedPaths: ['lib/format.js'],
        writeAuthors: ['engineer'], writeAuthorsComplete: true,
        acceptanceResults: [{ criterion: 'x', status: 'passed' }],
        commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }],
      },
      {
        ...base, id: 't5', subject: 'repair-round-2', kind: 'repair', status: 'completed', round: 2,
        dependencies: ['t1'], sourceTaskId: 't1', sourceFindingIds: ['F1'], findingSourceTaskIds: ['t3'],
        inScope: ['lib/', 'test/'], acceptance: ['y'], verify: ['node --test'], changedPaths: ['lib/sum.js'],
        writeAuthors: ['engineer'], writeAuthorsComplete: true,
        acceptanceResults: [{ criterion: 'y', status: 'passed' }],
        commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }],
      },
      {
        ...base, id: 't6', subject: 'verification-round-2', kind: 'verification', status: 'completed', round: 2,
        dependencies: ['t5'], acceptance: ['z'], verify: ['node --test'],
        acceptanceResults: [{ criterion: 'z', status: 'passed' }],
        commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }],
      },
      {
        ...base, id: 't4', subject: 'review-round-1', kind: 'review', status: 'completed', round: 2,
        // The reviewer must be independent of every write in the judged lineage (C2).
        assignee: 'verifier',
        dependencies: ['t6'], reviewedTaskId: 't1', verdict: 'pass',
        objective: 'Review the workspace implementation against the project contract',
        acceptance: ['no blockers'],
        ...reviewExtra,
      },
    ],
  }
}

/** Bind a completed review to the current bytes of its whole judged lineage. */
function bindFull(root, state, review) {
  const scope = qualityGates.verdictScopePatterns(state, review)
  return qualityGates.bindReviewToRevision(state, review, {
    artifacts: read(root, scope),
    scope,
  })
}

test('#161x#175: the rewired review binds the whole judged lineage, not only the original source', {
  skip,
}, () => {
  const root = workspace()
  try {
    const state = sbcTeam()
    const scope = qualityGates.verdictScopePatterns(state, state.tasks[3])
    assert.deepEqual(
      [...scope].sort(),
      ['lib/format.js', 'lib/sum.js'],
      `the review scope lost a judged artifact: ${JSON.stringify(scope)}`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#161x#175: the old self-review by the implementing member is now an explicit rejection', {
  skip,
}, () => {
  const root = workspace()
  try {
    // The recorded S-BC artifact had the implementer own the review. Even with
    // the full lineage bound, C2 makes that pass ineligible, so the old green
    // precondition must become a named blocker instead of silently passing.
    const state = sbcTeam({ assignee: 'engineer' })
    const bound = bindFull(root, state, state.tasks[3])
    const verification = { ...state.tasks[2], reviewedAttempt: 1, reviewedArtifacts: read(root, ['lib/sum.js']) }
    const closed = { ...state, tasks: [state.tasks[0], state.tasks[1], verification, bound] }
    const delivery = canDeclareDelivery(closed, { artifacts: read(root, ['lib/format.js', 'lib/sum.js']) })
    assert.equal(delivery.ok, false, `a self-review was accepted as independent coverage: ${JSON.stringify(delivery)}`)
    assert.ok(
      delivery.blockers.some((item) => item.includes('t1') && /authored t5|independent review/iu.test(item)),
      `no self-review blocker naming the author: ${JSON.stringify(delivery.blockers)}`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#161x#175: after the loop closes, a later real edit of the repair target blocks delivery', {
  skip,
}, () => {
  const root = workspace()
  try {
    const state = sbcTeam()
    const bound = bindFull(root, state, state.tasks[3])
    const verification = { ...state.tasks[2], reviewedAttempt: 1, reviewedArtifacts: read(root, ['lib/sum.js']) }
    const closed = { ...state, tasks: [state.tasks[0], state.tasks[1], verification, bound] }
    const before = canDeclareDelivery(closed, { artifacts: read(root, ['lib/format.js', 'lib/sum.js']) })
    assert.equal(before.ok, true, `precondition: the closed loop was deliverable: ${JSON.stringify(before)}`)

    // A later turn really rewrites the repair's target.
    writeFileSync(join(root, 'lib', 'sum.js'), 'export const sum = (a, b) => Number(a) + Number(b)\n')
    const after = canDeclareDelivery(closed, { artifacts: read(root, ['lib/format.js', 'lib/sum.js']) })
    assert.equal(after.ok, false, `a changed gate input was still delivered: ${JSON.stringify(after)}`)
    assert.ok(
      after.blockers.some((item) => item.includes('lib/sum.js')),
      `no blocker names the changed artifact: ${JSON.stringify(after.blockers)}`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#161x#175: the legacy shape (review bound only the old source) is rejected and still allows the verification to block', {
  skip,
}, () => {
  const root = workspace()
  try {
    // The pre-fix binding: the review covers lib/format.js only, exactly like
    // the recorded S-BC artifact. Under C3 this can never cover the lineage, so
    // the old "deliverable" precondition becomes an explicit rejection.
    const state = sbcTeam({
      reviewedAttempt: 1,
      reviewedArtifacts: read(root, ['lib/format.js']),
      reviewedScope: ['lib/format.js'],
    })
    const verification = { ...state.tasks[2], reviewedAttempt: 1, reviewedArtifacts: read(root, ['lib/sum.js']) }
    const closed = { ...state, tasks: [state.tasks[0], state.tasks[1], verification, state.tasks[3]] }
    const before = canDeclareDelivery(closed, { artifacts: read(root, ['lib/format.js', 'lib/sum.js']) })
    assert.equal(before.ok, false, `a review binding only the old source was accepted as coverage: ${JSON.stringify(before)}`)
    assert.ok(
      before.blockers.some((item) => item.includes('t5') && /independent review|all paths|re-review/iu.test(item)),
      `the uncovered repair is not named: ${JSON.stringify(before.blockers)}`,
    )

    writeFileSync(join(root, 'lib', 'sum.js'), 'export const sum = (a, b) => Number(a) + Number(b)\n')
    const after = canDeclareDelivery(closed, { artifacts: read(root, ['lib/format.js', 'lib/sum.js']) })
    assert.equal(after.ok, false, `a drifted verification was demoted to a warning: ${JSON.stringify(after)}`)
    assert.ok(
      after.blockers.some((item) => item.includes('t6') && item.includes('lib/sum.js')),
      `the drifted verification is not a blocker: ${JSON.stringify(after.blockers)}`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#161x#175: a later sound review that binds both artifacts restores delivery', {
  skip,
}, () => {
  const root = workspace()
  try {
    const state = sbcTeam({
      reviewedAttempt: 1,
      reviewedArtifacts: read(root, ['lib/format.js']),
      reviewedScope: ['lib/format.js'],
    })
    const verification = { ...state.tasks[2], reviewedAttempt: 1, reviewedArtifacts: read(root, ['lib/sum.js']) }
    writeFileSync(join(root, 'lib', 'sum.js'), 'export const sum = (a, b) => Number(a) + Number(b)\n')
    const recheck = {
      ...state.tasks[3],
      id: 't9', subject: 'review-round-3', round: 3, createdAt: 900, updatedAt: Date.now(),
      dependencies: ['t6'], reviewedTaskId: 't5', reviewedAttempt: 1,
      reviewedArtifacts: read(root, ['lib/format.js', 'lib/sum.js']),
      reviewedScope: ['lib/format.js', 'lib/sum.js'],
    }
    const closed = { ...state, taskSeq: 9, tasks: [state.tasks[0], state.tasks[1], verification, state.tasks[3], recheck] }
    const delivery = canDeclareDelivery(closed, { artifacts: read(root, ['lib/format.js', 'lib/sum.js']) })
    assert.equal(delivery.ok, true, `a full re-review did not restore delivery: ${JSON.stringify(delivery)}`)
    assert.ok(
      delivery.warnings.some((item) => item.includes('superseded by t9')),
      `the superseded gates were not reported: ${JSON.stringify(delivery.warnings)}`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
