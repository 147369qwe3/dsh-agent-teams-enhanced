/** Shared execution plan and acceptance rules for real-host verification. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { policy, validatePolicy, validatePackageCompatibility } from './compatibility.mjs'
import { describeIdentity, normalizePluginIdentity, UPSTREAM_IDENTITY } from './harness-runtime-identity.mjs'

export const requiredRuntimeScenarios = [
  'lifecycle', 'lifecycle-cold-restore', 'fallback', 'fallback-cold-restore',
  'failure', 'captain-idle-wakeup', 'progressive-entry', 'web-approval',
  'protocol-compatibility', 'stability',
]

export function hostVerification(version, support = policy) {
  validatePolicy(support)
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(version)
      || version.trim() !== version) throw new Error('Verification requires an exact host version')
  const host = support.supportedHosts.find(host => host.version === version)
  // Unknown candidates are tested before being added to support. They receive
  // the full installation check, never the historical fixture-only exemption.
  return {
    platforms: host?.platforms ?? ['ubuntu-latest', 'windows-latest'],
    pluginManagerInstall: host?.legacyDirectInstallReason === undefined,
    ...(host?.legacyDirectInstallReason ? { legacyDirectInstallReason: host.legacyDirectInstallReason } : {}),
  }
}

export function runtimeTargets(support = policy) {
  return validatePolicy(support).flatMap(host => hostVerification(host, support).platforms.map(os => ({ host, os })))
}

/**
 * Bind a report to the plugin identity it claims.
 *
 * The runner records `pluginIdentity` and `renamedFork` in `result.json`, but a
 * report is just a file: before this check, a report from a renamed fork, from
 * the upstream release, or carrying a contradictory pair of fields all passed,
 * so the evidence did not say *which* plugin had been exercised.
 *
 * `expected` may carry a `pluginIdentity`. When it does, the report must declare
 * exactly that identity — a missing declaration is a mismatch, not a legacy
 * report. When it does not (the upstream caller), a report may omit the field
 * for the historical releases that never wrote it, but a report that claims to
 * be a renamed fork is still rejected: an unverified rename must not pass as
 * upstream evidence.
 */
export function validatePluginIdentity(report, expected = {}) {
  const declared = report.pluginIdentity === undefined ? undefined : normalizePluginIdentity(report.pluginIdentity)
  const claimedRenamed = declared === undefined ? undefined : declared.packageName !== UPSTREAM_IDENTITY.packageName
  if (report.renamedFork !== undefined && typeof report.renamedFork !== 'boolean')
    throw new Error('Report renamedFork must be a boolean')
  if (declared !== undefined && report.renamedFork !== undefined && report.renamedFork !== claimedRenamed)
    throw new Error('Report renamedFork contradicts its pluginIdentity')
  if (expected.pluginIdentity === undefined) {
    if (claimedRenamed === true || report.renamedFork === true)
      throw new Error('Report describes a renamed fork; verification must state the expected plugin identity')
    return declared ?? UPSTREAM_IDENTITY
  }
  const want = normalizePluginIdentity(expected.pluginIdentity)
  if (declared === undefined)
    throw new Error(`Report does not declare a plugin identity; expected ${want.packageName}`)
  assert.deepEqual(declared, want, 'Report plugin identity differs from the expected identity')
  const wantRenamed = want.packageName !== UPSTREAM_IDENTITY.packageName
  if (expected.renamedFork !== undefined) assert.equal(report.renamedFork, expected.renamedFork, 'Report renamedFork differs from the expected one')
  else assert.equal(report.renamedFork, wantRenamed, `Report renamedFork must be ${wantRenamed} for ${want.packageName}`)
  return declared
}

/**
 * Shape check for the runner digest table.
 *
 * These are the digests `harness-runtime-verify.mjs` hashed out of *its own*
 * checkout, so they prove that a report was produced by a runner whose files
 * matched when it ran; they cannot prove which commit that was, and nothing in
 * this reader can. The check therefore rejects an absent or malformed table and
 * `describeEvidence` reports the remaining gap instead of implying the binding.
 */
export function validateTestFiles(report) {
  const files = report.testFiles
  assert.ok(files !== null && typeof files === 'object' && !Array.isArray(files), 'Report lacks a testFiles digest table')
  const names = Object.keys(files)
  assert.ok(names.length > 0, 'Report testFiles digest table is empty')
  for (const name of names) assert.match(files[name], /^[a-f0-9]{64}$/, `Report testFiles digest for ${name} is not a sha256`)
}

/**
 * The five assertions the install probe must have made.
 *
 * `runPluginInstallation` collapses them into a single `passed` flag, so a report
 * reader that only looks at `passed` trusts the producer: deleting `assertions`,
 * emptying it, or flipping every entry to `false` while leaving `passed: true`
 * all looked identical to a genuine install. The reader therefore re-checks the
 * individual assertions instead of the summary.
 */
export const installAssertions = Object.freeze([
  'exit0', 'exactPluginVersion', 'exactPackageName', 'installedFromCandidate', 'isolatedHome',
])

/**
 * The assertions every required scenario records, one entry list per scenario.
 *
 * The runner collapses each scenario into `passed` too, so a `passed`-only check
 * accepted a report whose assertions were all `false`, or whose assertions had
 * been deleted outright: the summary flag and the parts could disagree and
 * nothing noticed. Every required scenario is therefore pinned to the exact
 * assertion names `scripts/harness-runtime-scenarios.mjs` emits for it, and the
 * reader requires each of them to be literally `true`.
 *
 * The table is deliberately literal rather than derived from the runner: this
 * file is the gate, and a gate that asks the producer what it produced checks
 * nothing. When a scenario gains an assertion the gate fails closed until the
 * name is added here — which is the review step this table exists to force.
 * The names below match the committed evidence in
 * `docs/harness-0.2.2-rc.2/runtime-0.2.2-rc.2.json` for the ten scenarios it
 * contains; `plugin-manager-install` has grown since that report was written,
 * and old reports that predate the newer assertions fail this gate on purpose.
 */
export const scenarioAssertions = Object.freeze({
  lifecycle: Object.freeze([
    'exit0', 'productMarker', 'pluginToolsVisible', 'memberExecuted', 'memberToolsRestricted',
    'explicitReasoning', 'taskTerminal', 'secondWake', 'fifoMessageOrder', 'messagesSentWhileBusy',
  ]),
  'lifecycle-cold-restore': Object.freeze([
    'memberToolsRestricted', 'exit0', 'driverCompleted', 'sameMemberRestored', 'routeRestored', 'reasoningRestored',
  ]),
  fallback: Object.freeze([
    'exit0', 'productMarker', 'pluginToolsVisible', 'memberExecuted', 'memberToolsRestricted',
    'explicitReasoning', 'taskTerminal', 'secondWake', 'fallbackActivated', 'fallbackReasoningReset',
    'fallbackPreservedAttempt',
  ]),
  'fallback-cold-restore': Object.freeze([
    'memberToolsRestricted', 'exit0', 'driverCompleted', 'sameMemberRestored', 'routeRestored', 'reasoningRestored',
  ]),
  failure: Object.freeze([
    'exit0', 'productMarker', 'pluginToolsVisible', 'memberExecuted', 'memberToolsRestricted',
    'explicitReasoning', 'taskTerminal',
  ]),
  'captain-idle-wakeup': Object.freeze([
    'exit0', 'productMarker', 'pluginToolsVisible', 'memberExecuted', 'memberToolsRestricted',
    'explicitReasoning', 'taskTerminal', 'captainActuallyYielded', 'notifiedAfterIdle',
  ]),
  'progressive-entry': Object.freeze([
    'exit0', 'productMarker', 'allEntries', 'stablePrefixes', 'thirtyOrdinaryTurns',
  ]),
  'web-approval': Object.freeze([
    'claimedProjection', 'exit0', 'productMarker', 'driverCompleted', 'stagedBeforeApproval',
    'independentApprovalWake', 'reportWakeAfterYield', 'noPollingOrDuplicateApproval',
    'oneUserMessageAndHttpApproval', 'invalidTeamRejected', 'repeatApprovalRejected',
    'stableCaptainHeaders', 'memberFourTools', 'taskCompleted', 'byteAuditSnapshot',
  ]),
  'protocol-compatibility': Object.freeze([
    'exit0', 'productMarker', 'legacyAllowlistAndColdRestore', 'legacyProfileDirectory', 'actualPtcDiscard',
    'actualPruning', 'actualCompaction', 'existingPlanRevised', 'lifecycleArchived',
  ]),
  stability: Object.freeze([
    'exit0', 'productMarker', 'hmr', 'lazy-start', 'running-plan-correction', 'steering',
    'read-receipt-continuation', 'reassign', 'archive', 'batch-plan', 'terminal-evidence', 'report-retry',
    'settlement-dedup',
  ]),
  'plugin-manager-install': installAssertions,
})

/**
 * Re-check one scenario run against its pinned assertion list.
 *
 * Every comparison is written as `=== true` on purpose. The reader must not
 * inherit its strictness from the `node:assert/strict` import: switching that
 * import to the loose `node:assert` would otherwise turn `isolatedHome: 1` — or
 * `'true'`, or `{}` — back into a pass without anyone editing this function.
 */
export function validateScenarioRun(run, scenario, host) {
  const label = `Scenario ${scenario}${host === undefined ? '' : ` on ${host}`}`
  assert.ok(run !== undefined, `${label} did not run`)
  const { assertions } = run
  assert.ok(assertions !== null && typeof assertions === 'object' && !Array.isArray(assertions),
    `${label} did not report its individual assertions`)
  const expected = scenarioAssertions[scenario]
  assert.ok(expected !== undefined, `Scenario ${scenario} has no pinned assertion list`)
  const missing = expected.filter(name => !Object.hasOwn(assertions, name))
  assert.deepEqual(missing, [], `${label} did not report assertion(s) ${missing.join(', ')}`)
  const unknown = Object.keys(assertions).filter(name => !expected.includes(name))
  assert.deepEqual(unknown, [], `${label} reported unknown assertion(s) ${unknown.join(', ')}`)
  for (const name of expected) assert.ok(assertions[name] === true, `${label} assertion ${name} did not pass`)
  assert.ok(run.passed === true, `${label} did not pass`)
}

/** The install probe must also name the identity it installed, exactly. */
export function validateInstallProbe(run, identity) {
  validateScenarioRun(run, 'plugin-manager-install')
  assert.ok(run.identity === describeIdentity(identity), 'Install probe did not report the verified plugin identity')
}

export function validateRuntimeReport(report, target, expected, support = policy) {
  const { host, os } = target
  assert.ok(runtimeTargets(support).some(t => t.host === host && t.os === os), 'Report target is not in the verification plan')
  assert.equal(report.passed, true, `Host ${host} did not pass`)
  assert.equal(report.version, host)
  assert.equal(report.platform, os === 'windows-latest' ? 'win32' : 'linux')
  assert.equal(report.pluginVersion, expected.pluginVersion)
  assert.equal(report.artifactSha256, expected.artifactSha256)
  const identity = validatePluginIdentity(report, expected)
  validateTestFiles(report)
  assert.ok(Array.isArray(report.runs) && report.runs.length > 0 && report.runs.every(run => run.passed === true), `Host ${host} lacks successful functional evidence`)
  const required = [...requiredRuntimeScenarios, ...(hostVerification(host, support).pluginManagerInstall ? ['plugin-manager-install'] : [])]
  for (const scenario of required) {
    // One scenario, one run. `find` used to take the first match and `some` was
    // satisfied by any match, so appending a second contradictory run for the
    // same scenario left the report passing while the extra run said something
    // else. Evidence that appears twice is ambiguous evidence, so the reader
    // refuses it instead of silently picking a winner.
    const matches = report.runs.filter(run => run.scenario === scenario)
    assert.equal(matches.length, 1, `Host ${host} reports ${matches.length} ${scenario} run(s); expected exactly one`)
    validateScenarioRun(matches[0], scenario, host)
  }
  // The install probe is the only evidence that a user-facing install accepts
  // the artifact, so it must also name the identity it installed.
  if (hostVerification(host, support).pluginManagerInstall)
    validateInstallProbe(report.runs.find(run => run.scenario === 'plugin-manager-install'), identity)
  return identity
}

/** One line of evidence scope, so a passing run cannot read as more than it is. */
export function describeEvidence(identity) {
  const scope = identity.packageName === UPSTREAM_IDENTITY.packageName
    ? 'upstream release identity'
    : `renamed fork ${identity.packageName}`
  return `Verified ${scope}; runner digests are self-reported by the producing checkout, not bound to a commit`
}

export function validateRuntimeReports(directory, expected, support = policy) {
  const targets = runtimeTargets(support)
  for (const target of targets) {
    const report = JSON.parse(readFileSync(join(directory, `harness-${target.os}-${target.host}`, 'result.json'), 'utf8'))
    validateRuntimeReport(report, target, expected, support)
  }
  return targets.length
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const hosts = validatePackageCompatibility(pkg)
  if (process.argv.length === 3 && process.argv[2] === '--github-output') {
    console.log(`targets=${JSON.stringify(runtimeTargets())}`)
  } else if (process.argv.length === 6 && process.argv[2] === '--reports' && process.argv[4] === '--sha256') {
    const artifactSha256 = process.argv[5]
    assert.match(artifactSha256, /^[a-f0-9]{64}$/, 'Expected candidate SHA-256 is required')
    if (process.env.EXPECTED_HOSTS) assert.deepEqual(hosts, JSON.parse(process.env.EXPECTED_HOSTS))
    // The reports in this directory were produced by this checkout's runner, so
    // the expected identity is derived from it rather than passed by hand: a
    // release that renames a row cannot leave CI asserting the old name.
    const { deriveIdentity } = await import('./plugin-identity.mjs')
    const identity = deriveIdentity(new URL('../', import.meta.url))
    const count = validateRuntimeReports(process.argv[3], { pluginVersion: pkg.version, artifactSha256, pluginIdentity: identity })
    console.log(`Verified one package against ${count} host/platform targets: ${hosts.join(', ')}`)
    console.log(describeEvidence(identity))
  } else throw new Error('Usage: node scripts/harness-validation.mjs --github-output | --reports <directory> --sha256 <digest>')
}
