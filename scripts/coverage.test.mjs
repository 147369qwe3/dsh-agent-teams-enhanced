import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  COVERAGE_BASELINE_SOURCE_FILES,
  COVERAGE_FLOORS,
  COVERAGE_MINIMUM_SOURCE_FILES,
  evaluateCoverage,
  parseCoverageReport,
  verifyCoverageRun,
  relativeTestPath,
} from './coverage.mjs'

function report({ lines = 80.31, branches = 79.49, functions = 80.23, sourceCount = COVERAGE_MINIMUM_SOURCE_FILES } = {}) {
  return [
    'ℹ start of coverage report',
    'ℹ file      | line % | branch % | funcs % | uncovered lines',
    ...Array.from({ length: sourceCount }, (_, index) => `ℹ module-${index}.js | 80.00 | 80.00 | 80.00 |`),
    `ℹ all files | ${lines.toFixed(2)} | ${branches.toFixed(2)} | ${functions.toFixed(2)} |`,
    'ℹ end of coverage report',
  ].join('\n')
}

test('coverage report parser reads the aggregate Node metrics', () => {
  assert.deepEqual(parseCoverageReport(report()), { lines: 80.31, branches: 79.49, functions: 80.23 })
})

test('coverage report parser rejects missing, incomplete, and malformed output', () => {
  assert.throws(() => parseCoverageReport('tests passed, but no report'), /missing or incomplete/u)
  assert.throws(() => parseCoverageReport('start of coverage report\nall files | 80 | 79 | 80\n'), /missing or incomplete/u)
  assert.throws(() => parseCoverageReport('start of coverage report\nall files | unknown | 79 | 80 |\nend of coverage report'), new RegExp(`only 0 source files; expected at least ${COVERAGE_MINIMUM_SOURCE_FILES}`, 'u'))
  assert.throws(() => parseCoverageReport(report({ sourceCount: COVERAGE_MINIMUM_SOURCE_FILES - 1 })), new RegExp(`only ${COVERAGE_MINIMUM_SOURCE_FILES - 1} source files; expected at least ${COVERAGE_MINIMUM_SOURCE_FILES}`, 'u'))
  const missingAggregate = report().replace('all files | 80.31', 'files all | 80.31')
  assert.throws(() => parseCoverageReport(missingAggregate), /no parseable all-files row/u)
  const invalid = report().replace('all files | 80.31', 'all files | 101')
  assert.throws(() => parseCoverageReport(invalid), /invalid percentages/u)
})

test('coverage evaluator accepts the measured floor and values above it', () => {
  assert.equal(evaluateCoverage(COVERAGE_FLOORS).passed, true)
  assert.deepEqual(evaluateCoverage({ lines: 80.31, branches: 79.49, functions: 80.23 }).failures, [])
})

test('coverage evaluator reports every metric below its measured floor', () => {
  const result = evaluateCoverage({ lines: 78.99, branches: 77.99, functions: 78.99 })
  assert.equal(result.passed, false)
  assert.deepEqual(result.failures, [
    { metric: 'lines', actual: 78.99, minimum: 79 },
    { metric: 'branches', actual: 77.99, minimum: 78 },
    { metric: 'functions', actual: 78.99, minimum: 79 },
  ])
})

test('coverage evaluator fails closed on missing or non-finite metrics', () => {
  const result = evaluateCoverage({ lines: 90, branches: Number.NaN })
  assert.equal(result.passed, false)
  assert.deepEqual(result.failures.map(({ metric }) => metric), ['branches', 'functions'])
})

test('coverage run requires a passing test process and a complete report', () => {
  assert.deepEqual(verifyCoverageRun({ status: 0, stdout: report() }), { lines: 80.31, branches: 79.49, functions: 80.23 })
  assert.throws(() => verifyCoverageRun({ status: 1, stdout: report() }), /test suite failed with exit code 1/u)
  assert.throws(() => verifyCoverageRun({ status: 0, stdout: report({ lines: 78.99, branches: 77.99, functions: 78.99 }) }), /Coverage floor not met: lines 78.99% < 79%; branches 77.99% < 78%; functions 78.99% < 79%/u)
  assert.throws(() => verifyCoverageRun({ status: 0, stdout: 'tests passed without coverage' }), /report is missing or incomplete/u)
  assert.throws(() => verifyCoverageRun({ status: null, error: new Error('spawn failed') }), /spawn failed/u)
})

test('test paths are normalized to the same POSIX form used by exclusions', () => {
  // Derive the root from this file instead of hardcoding a machine-specific
  // one: relativeTestPath measures against the checkout it is running in, so a
  // literal D:\...\agent-teams-plugin path passes only on the author's disk and
  // fails on every CI runner.
  const root = fileURLToPath(new URL('..', import.meta.url))
  assert.equal(relativeTestPath(join(root, 'scripts', 'x.test.mjs')), 'scripts/x.test.mjs')
})
