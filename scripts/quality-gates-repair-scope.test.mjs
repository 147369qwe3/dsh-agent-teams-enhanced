#!/usr/bin/env node
/**
 * Regression tests for auto-repair inScope derivation (planQualityFollowUp).
 *
 * Fix (§2, iteration-trial): the generated repair inScope is derived from the
 * changedPaths the repaired implementation actually recorded — not from prose.
 * `repairScopeFromFindings` used to regex-scan `finding.requiredFix` for paths,
 * so a sentence written for a human reader silently became the repair's write
 * contract: the scope tracked text instead of the tree, and inherited directory
 * patterns were widened to "whatever the sentence mentioned".
 *
 * Incident: a review finding observed the mismatch in `data/sample.txt` but its
 * requiredFix said "edit README.md". The repair then declared README.md in
 * inScope even though the implementation never changed it — a path nobody
 * reviewed became writable, and the old F_DOC case shipped README.md changes
 * that no changedPath ever recorded.
 *
 * Contract after the fix:
 *   1. source.changedPaths (normalized, default-excluded removed, de-duplicated);
 *   2. source.inScope directory patterns kept only when they cover a recorded change;
 *   3. otherwise findings' observed `file`;
 *   4. otherwise the source inScope verbatim.
 * Prose still feeds acceptance text (stripLineAnchors) and nothing else.
 *
 * Run: node --test scripts/quality-gates-repair-scope.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyChangedPath,
  evaluateQualityCompletion,
  planQualityFollowUp,
  repairScopeFromRevision,
} from '../lib/quality-gates.js'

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

test('repair scope is the changedPaths the implementation recorded, never the finding prose', () => {
  const source = {
    inScope: ['src/', 'lib/'],
    changedPaths: ['src/app/config.ts', 'docs/readme-fix.md'],
  }
  const scope = repairScopeFromRevision(source, [
    finding({ file: 'src/app/config.ts', requiredFix: 'change README.md:5 and lib/util.ts to agree' }),
  ])
  assert.equal(scope.basis, 'changedPaths')
  assert.deepEqual(scope.scope, ['src/app/config.ts', 'docs/readme-fix.md', 'src/'])
  assert.ok(!scope.scope.includes('README.md'), `prose path leaked into ${JSON.stringify(scope.scope)}`)
  assert.ok(!scope.scope.includes('lib/util.ts'), `prose path leaked into ${JSON.stringify(scope.scope)}`)
})

test('inherited directory patterns are kept only when they cover a recorded change', () => {
  const scope = repairScopeFromRevision(
    { inScope: ['src/', 'lib/', 'docs/'], changedPaths: ['src/a.ts'] },
    [finding({ file: 'src/a.ts' })],
  )
  assert.equal(scope.basis, 'changedPaths')
  assert.deepEqual(scope.scope, ['src/a.ts', 'src/'])
})

test('a source that recorded no changedPaths falls back to the source inScope, never the finding file', () => {
  const scope = repairScopeFromRevision({ inScope: ['src/'] }, [finding({ file: 'docs/guide.md' })])
  assert.equal(scope.basis, 'sourceInScope')
  assert.deepEqual(scope.scope, ['src/'])
  assert.ok(!scope.scope.includes('docs/guide.md'), `a finding must not widen the repair scope: ${JSON.stringify(scope.scope)}`)
})

test('nothing legal falls back to the source inScope', () => {
  const scope = repairScopeFromRevision({ inScope: ['src/', 'docs/'] }, [finding({ requiredFix: 'reinstall the tool globally and retry' })])
  assert.equal(scope.basis, 'sourceInScope')
  assert.deepEqual(scope.scope, ['src/', 'docs/'])
})

test('default-excluded changedPaths are dropped and the fallback continues to the source inScope', () => {
  const scope = repairScopeFromRevision(
    { inScope: ['src/'], changedPaths: ['.env.local', 'src/secrets/token.ts'] },
    [finding({ file: 'src/app/config.ts' })],
  )
  assert.equal(scope.basis, 'sourceInScope')
  assert.deepEqual(scope.scope, ['src/'])
})

test('line-number anchors are stripped from acceptance text but never become scope', () => {
  const result = planQualityFollowUp(
    teamWithSource({ changedPaths: ['docs/guide.md'] }),
    failedReview({ findings: [finding({ file: 'docs/guide.md', requiredFix: 'rewrite docs/guide.md:42 to match the new flow' })] }),
  )
  const repair = result.created.find((item) => item.kind === 'repair')
  assert.deepEqual(repair.acceptance, ['rewrite docs/guide.md to match the new flow'])
  assert.deepEqual(repair.inScope, ['docs/guide.md'])
})

test('end-to-end: generated repair is satisfiable from changedPaths and keeps the source contract untouched', () => {
  const state = teamWithSource({
    inScope: ['data/'],
    outOfScope: ['README.md'],
    changedPaths: ['data/sample.txt', 'lib/wc.js'],
  })
  const original = structuredClone(state)
  const closed = failedReview({
    findings: [finding({
      file: 'data/sample.txt',
      requiredFix: 'A (recommended) change README.md to "2 lines / 5 words"; do not modify wc.js',
    })],
  })
  const result = planQualityFollowUp(state, closed)
  const repair = result.created.find((item) => item.kind === 'repair')
  assert.ok(repair, 'repair round must be generated')
  assert.deepEqual(repair.inScope, ['data/sample.txt', 'lib/wc.js', 'data/'])
  assert.equal(repair.scopeBasis, 'changedPaths')
  assert.deepEqual(repair.contractPaths, repair.inScope)
  assert.deepEqual(repair.outOfScope, ['README.md'])
  assert.deepEqual(state, original, 'source contract must remain untouched')
  const review = result.created.find((item) => item.kind === 'review')
  assert.equal(review.reviewedTaskId, repair.id)
  for (const path of repair.inScope) {
    const concretePath = path.endsWith('/') ? `${path}fixed.ts` : path
    assert.equal(classifyChangedPath(concretePath, repair.inScope, repair.outOfScope), 'in_scope')
    const completion = evaluateQualityCompletion({ ...repair, status: 'in_progress' }, {
      status: 'completed', changedPaths: [concretePath],
      acceptanceResults: repair.acceptance.map((criterion) => ({ criterion, status: 'passed' })),
      commandsRun: [{ command: 'pnpm test', status: 'passed', exitCode: 0 }],
    })
    assert.equal(completion.ok, true, completion.error)
  }
  for (const path of repair.outOfScope) {
    assert.equal(classifyChangedPath(path, repair.inScope, repair.outOfScope), 'out_of_scope')
  }
})

test('T2.5: a finding that cites a path outside the repaired changedPaths is excluded and never widens the scope', () => {
  const state = teamWithSource({ changedPaths: ['src/a.ts'] })
  const result = planQualityFollowUp(state, failedReview({
    findings: [
      finding({ id: 'F1', file: 'scripts/other.mjs', requiredFix: 'add the helper next to src/a.ts' }),
      finding({ id: 'F2', file: 'src/a.ts', requiredFix: 'align src/a.ts with the new flow' }),
    ],
  }))
  const repair = result.created.find((item) => item.kind === 'repair')
  assert.ok(repair, 'one in-scope finding still produces a repair')
  assert.deepEqual(repair.inScope, ['src/a.ts', 'src/'])
  assert.deepEqual(repair.sourceFindingIds, ['F2'])
  assert.deepEqual(repair.excludedFindingIds, ['F1'])
  assert.ok((repair.nonGoals ?? []).join(' ').includes('F1'), JSON.stringify(repair.nonGoals))
  assert.ok(!repair.inScope.includes('scripts/other.mjs'))
  assert.ok((repair.description ?? '').includes('scripts/other.mjs'), repair.description)
})

test('T2.6: when every finding cites a path outside the repaired revision the loop refuses to generate a repair', () => {
  const state = teamWithSource({ changedPaths: ['src/a.ts'] })
  const result = planQualityFollowUp(state, failedReview({
    findings: [
      finding({ id: 'F1', file: 'scripts/one.mjs' }),
      finding({ id: 'F2', file: 'scripts/two.mjs' }),
    ],
  }))
  assert.equal(result.created.length, 0)
  assert.equal(result.escalated, true)
  assert.match(result.reason, /every finding of t2 that cites a path is outside/)
  assert.deepEqual(result.excludedFindings, ['F1', 'F2'])
})
