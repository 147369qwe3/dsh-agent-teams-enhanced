import { spawnSync } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyGitArtifacts } from './git-artifacts.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TEST_ROOT = join(ROOT, 'scripts')
// Baseline has 77 portable files; fail if collection/exclusions silently drop most of the suite.
const MINIMUM_TEST_FILES = 70
const EXCLUDED_TESTS = new Set([
  // These suites require filesystem symlink privileges that are unavailable in
  // some supported local/CI Windows environments. The install-channel test is
  // run by its dedicated CI job with the pinned DESKTOP_PNPM_CLI.
  'scripts/quality-gates-work-order.test.mjs',
  'scripts/update-skills.test.mjs',
  'scripts/check-install-channel.test.mjs',
])

// Scope: Node's built-in line/branch/function counters for loaded `lib/**/*.js`
// modules, reached by the recursively enumerated portable `scripts/**/*.test.mjs`
// suite. This is not source/client-only coverage, statement coverage, or coverage
// of E2E/other verify scripts; Node's table includes loaded files only, so an
// unimported built output is outside its denominator. The three excluded suites
// are listed above.
//
// Measured on clean baseline 7589487 on Windows with Node v24.16.0, serial
// execution of the 77 portable test files (709 tests, 708 pass, 1 skip). Two
// passing samples: lines 80.31/80.24, branches 79.49/79.35, functions
// 80.23/80.35. Floors are 1.2–1.35 percentage points below the lowest sample
// to tolerate small runtime variation while catching a measurable regression.
// They are not quality goals; Linux CI has no separate baseline sample yet.
export const COVERAGE_FLOORS = Object.freeze({ lines: 79, branches: 78, functions: 79 })

const COVERAGE_START = 'start of coverage report'
const COVERAGE_END = 'end of coverage report'
const ALL_FILES_ROW = /(?:ℹ\s*)?all files\s*\|\s*(\d+(?:\.\d+)?)\s*\|\s*(\d+(?:\.\d+)?)\s*\|\s*(\d+(?:\.\d+)?)\s*\|/iu
const SOURCE_ROW = /^\s*(?:ℹ\s*)?[^|\r\n]+\.js\s*\|/gimu
// Baseline `pnpm verify:coverage` on clean 7589487 (Windows, Node v24.16.0)
// reported 77 loaded lib/**/*.js files. Keep at least 90% of that denominator;
// ceil(77 * 0.90) = 70. Review/update this evidence when intentionally changing scope.
export const COVERAGE_BASELINE_SOURCE_FILES = 77
export const COVERAGE_MINIMUM_SOURCE_FILES = Math.ceil(COVERAGE_BASELINE_SOURCE_FILES * 0.9)

export function parseCoverageReport(output) {
  if (typeof output !== 'string') throw new Error('Node test coverage report is missing or incomplete')
  const start = output.indexOf(COVERAGE_START)
  const end = output.indexOf(COVERAGE_END)
  if (start < 0 || end < start) throw new Error('Node test coverage report is missing or incomplete')
  const report = output.slice(start, end)
  const sourceRows = [...report.matchAll(SOURCE_ROW)].map(([row]) => row)
  if (sourceRows.length < COVERAGE_MINIMUM_SOURCE_FILES) {
    throw new Error(`Node test coverage report lists only ${sourceRows.length} source files; expected at least ${COVERAGE_MINIMUM_SOURCE_FILES} (90% of baseline ${COVERAGE_BASELINE_SOURCE_FILES})`)
  }
  const match = report.match(ALL_FILES_ROW)
  if (!match) throw new Error('Node test coverage report has no parseable all-files row')
  const [lines, branches, functions] = match.slice(1).map(Number)
  if (![lines, branches, functions].every((value) => Number.isFinite(value) && value >= 0 && value <= 100)) {
    throw new Error('Node test coverage report contains invalid percentages')
  }
  return { lines, branches, functions }
}

export function evaluateCoverage(metrics, floors = COVERAGE_FLOORS) {
  const failures = Object.entries(floors)
    .filter(([metric, floor]) => !Number.isFinite(metrics?.[metric]) || metrics[metric] < floor)
    .map(([metric, minimum]) => ({ metric, actual: metrics?.[metric], minimum }))
  return { passed: failures.length === 0, failures }
}

export function verifyCoverageRun({ status, error, stdout = '', stderr = '' }) {
  if (error) throw new Error(`Could not complete Node coverage tests: ${error.message}`)
  if (status !== 0) throw new Error(`Node coverage test suite failed with exit code ${status ?? 'unknown'}`)

  const metrics = parseCoverageReport(`${stdout}\n${stderr}`)
  const outcome = evaluateCoverage(metrics)
  if (!outcome.passed) {
    const detail = outcome.failures.map(({ metric, actual, minimum }) => `${metric} ${actual ?? 'missing'}% < ${minimum}%`).join('; ')
    throw new Error(`Coverage floor not met: ${detail}`)
  }
  return metrics
}

async function collectTestFiles(directory = TEST_ROOT) {
  const entries = await readdir(directory, { withFileTypes: true })
  const paths = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) paths.push(...await collectTestFiles(absolute))
    else if (entry.isFile() && entry.name.endsWith('.test.mjs')) paths.push(absolute)
  }
  return paths
}

export function relativeTestPath(absolutePath) {
  return relative(ROOT, absolutePath).split('\\').join('/')
}

async function main() {
  try {
    verifyGitArtifacts(ROOT)
  } catch (error) {
    throw new Error(`A fresh build is required before measuring coverage: ${error.message}`)
  }

  const files = (await collectTestFiles())
    .map(relativeTestPath)
    .filter((path) => !EXCLUDED_TESTS.has(path))
  if (files.length < MINIMUM_TEST_FILES) {
    throw new Error(`Only ${files.length} portable test files were found; expected at least ${MINIMUM_TEST_FILES}`)
  }

  const args = [
    '--experimental-test-coverage',
    '--test',
    '--test-concurrency=1',
    '--test-coverage-include=lib/**/*.js',
    ...files,
  ]
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 15 * 60 * 1000,
    windowsHide: true,
  })

  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  const metrics = verifyCoverageRun(result)

  console.log(`Coverage gate passed: lines ${metrics.lines}%, branches ${metrics.branches}%, functions ${metrics.functions}%`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Coverage gate failed: ${error.message}`)
    process.exitCode = 1
  })
}
