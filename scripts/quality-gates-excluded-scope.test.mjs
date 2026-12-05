#!/usr/bin/env node
/**
 * Regression tests for default-excluded paths in auto-generated repair scope.
 *
 * Default-excluded paths (.git/, .dsh/, .agent-teams/, .env*, secrets/, id_rsa*)
 * must never become an auto-generated repair's inScope, and must never keep a
 * finding open forever: a repair whose contract lists them can never satisfy
 * `evaluateQualityCompletion` (the same classifier rejects the write), so the
 * team dead-locks.
 *
 * Since §2 the scope comes from the repaired implementation's changedPaths and
 * the findings' observed `file` — prose is no longer parsed, so a finding that
 * only names an excluded path in its requiredFix text cannot manufacture a
 * legitimate target.
 *
 * Run: node --test scripts/quality-gates-excluded-scope.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateQualityCompletion, planQualityFollowUp, repairScopeFromRevision } from '../lib/quality-gates.js'

function finding(extra = {}) {
  return { id: 'F1', severity: 'medium', problem: 'problem', requiredFix: 'fix it', ...extra }
}

function member(name, role) {
  return { id: `member-${name}`, name, role, joinedAt: 0, status: 'idle' }
}

function teamWithSource(extra = {}) {
  return {
    name: 't', id: 't', description: '', captainSessionId: 'captain',
    createdAt: 0, taskSeq: 1,
    members: [member('implementer', 'implementer'), member('reviewer', 'reviewer')],
    tasks: [{
      id: 't1', subject: 'impl', status: 'completed', dependencies: [],
      createdAt: 0, updatedAt: 0, attempt: 1, kind: 'implementation',
      assignee: 'implementer',
      inScope: ['src/'], acceptance: ['done'], verify: ['pnpm test'],
      ...extra,
    }],
  }
}

function failedReview(extra = {}) {
  return {
    id: 't2', subject: 'review', status: 'failed', dependencies: ['t1'],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'review', round: 1,
    assignee: 'reviewer', verdict: 'needs_revision', reviewedTaskId: 't1',
    objective: 'Review', acceptance: ['no blockers'],
    findings: [finding()],
    ...extra,
  }
}

test('derived repair scope drops default-excluded changedPaths', () => {
  const scope = repairScopeFromRevision(
    { inScope: ['src/'], changedPaths: ['src/app.ts', '.env.local', '.agent-teams/t.json', 'src/secrets/key.ts'] },
    [finding({ file: 'src/app.ts' })],
  )
  assert.deepEqual(scope.scope, ['src/app.ts', 'src/'])
})

test('a finding that cites only excluded paths cannot become a repair contract', () => {
  const result = planQualityFollowUp(
    teamWithSource({ changedPaths: [] }),
    failedReview({
      findings: [
        finding({ id: 'F1', file: '.env.example' }),
        finding({ id: 'F2', file: 'secrets/token.ts' }),
      ],
    }),
  )
  assert.equal(result.created.length, 0, `no task may be generated from excluded paths: ${JSON.stringify(result.created.map((item) => item.inScope))}`)
  assert.equal(result.escalated, true)
  assert.equal(result.status, 'escalated')
  assert.match(result.reason, /default-excluded/)
  assert.deepEqual(result.excludedFindings, ['F1', 'F2'])
})

test('mixed findings keep the legitimate target and record the excluded ones', () => {
  const result = planQualityFollowUp(
    teamWithSource({ changedPaths: [] }),
    failedReview({
      findings: [
        finding({ id: 'F1', file: 'src/app.ts' }),
        finding({ id: 'F2', file: '.env.example' }),
      ],
    }),
  )
  const repair = result.created.find((item) => item.kind === 'repair')
  assert.ok(repair, 'repair round must be generated for the legitimate finding')
  // No changedPaths on the source: the scope falls back to its own inScope and
  // a cited file inside it stays actionable.
  assert.equal(repair.scopeBasis, 'sourceInScope')
  assert.deepEqual(repair.inScope, ['src/'])
  assert.deepEqual(repair.sourceFindingIds, ['F1'])
  assert.deepEqual(repair.excludedFindingIds, ['F2'])
  assert.deepEqual(result.excludedFindings, ['F2'])
})

test('the source outOfScope survives the generated repair contract', () => {
  const result = planQualityFollowUp(
    teamWithSource({ outOfScope: ['reports/', 'secrets/'], changedPaths: ['src/app.ts'] }),
    failedReview({ findings: [finding({ file: 'src/app.ts' })] }),
  )
  const repair = result.created.find((item) => item.kind === 'repair')
  assert.deepEqual(repair.outOfScope, ['reports/', 'secrets/'])
})

test('a prose-only path cannot rescue an excluded finding', () => {
  const result = planQualityFollowUp(
    teamWithSource({ changedPaths: [] }),
    failedReview({
      findings: [finding({ file: '.env.example', requiredFix: 'copy the value into src/config.ts' })],
    }),
  )
  assert.equal(result.created.length, 0)
  assert.equal(result.escalated, true)
  assert.deepEqual(result.excludedFindings, ['F1'])
})

test('an unobserved finding without a file is not excluded, it inherits the source inScope', () => {
  const result = planQualityFollowUp(
    teamWithSource({ changedPaths: [] }),
    failedReview({ findings: [finding({ requiredFix: 'reinstall the tool and retry' })] }),
  )
  const repair = result.created.find((item) => item.kind === 'repair')
  assert.equal(repair.scopeBasis, 'sourceInScope')
  assert.deepEqual(repair.inScope, ['src/'])
  assert.equal(result.escalated, undefined)
})

// #177: the completion gate must explain *which* list to touch, and whether
// the author can touch it at all. A default-excluded path can never be claimed
// by narrowing a scope, so it gets its own refusal instead of the generic
// `is out_of_scope` line that sent implementers hunting for the wrong fix.
function completable(extra = {}) {
  return {
    id: 't1', subject: 'impl', status: 'in_progress', dependencies: [],
    createdAt: 0, updatedAt: 0, attempt: 1, kind: 'implementation',
    assignee: 'implementer',
    acceptance: ['done'], verify: ['pnpm test'],
    acceptanceResults: [{ criterion: 'done', status: 'passed', evidence: 'ok' }],
    commandsRun: [{ command: 'pnpm test', status: 'passed', exitCode: 0, evidence: 'ok' }],
    ...extra,
  }
}

test('#177 a default-excluded path names its rule and never claims a scope contradiction', () => {
  const result = evaluateQualityCompletion(
    completable({ inScope: ['src/', '**/.env*'], outOfScope: ['**/.env*'] }),
    { status: 'completed', changedPaths: ['.env.local'] },
  )
  assert.equal(result.ok, false)
  assert.match(result.error, /default-excluded \(\.env\*\)/)
  assert.match(result.error, /no scope can claim it/)
  assert.doesNotMatch(result.error, /is out_of_scope: it matches outOfScope pattern/)
  assert.doesNotMatch(result.error, /contradict each other/)
})

test('#177 an explicit inScope/outOfScope overlap names both patterns', () => {
  const result = evaluateQualityCompletion(
    completable({
      inScope: ['deploy/compose/postfix/master.cf.inc'],
      outOfScope: ['deploy/compose/postfix/'],
    }),
    { status: 'completed', changedPaths: ['deploy/compose/postfix/master.cf.inc'] },
  )
  assert.equal(result.ok, false)
  assert.match(result.error, /inScope \("deploy\/compose\/postfix\/master\.cf\.inc"\)/)
  assert.match(result.error, /outOfScope \("deploy\/compose\/postfix\/"\)/)
  assert.match(result.error, /contradict each other/)
})

test('#177 an outOfScope match names the pattern that rejected the path', () => {
  const result = evaluateQualityCompletion(
    completable({ inScope: ['src/'], outOfScope: ['reports/'] }),
    { status: 'completed', changedPaths: ['reports/weekly.md'] },
  )
  assert.equal(result.ok, false)
  assert.match(result.error, /out_of_scope: it matches outOfScope pattern "reports\/"/)
})

test('#177 an undeclared path names what is missing from inScope', () => {
  const result = evaluateQualityCompletion(
    completable({ inScope: ['src/'] }),
    { status: 'completed', changedPaths: ['docs/notes.md'] },
  )
  assert.equal(result.ok, false)
  assert.match(result.error, /undeclared: it matches no inScope pattern/)
})

test('#177 an in-scope change still completes', () => {
  const result = evaluateQualityCompletion(
    completable({ inScope: ['src/'] }),
    { status: 'completed', changedPaths: ['src/app.ts'] },
  )
  assert.deepEqual(result, { ok: true })
})
