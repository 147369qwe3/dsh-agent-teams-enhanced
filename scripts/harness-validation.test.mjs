import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { policy } from './compatibility.mjs'
import { describeEvidence, hostVerification, installAssertions, runtimeTargets, requiredRuntimeScenarios, scenarioAssertions, validatePluginIdentity, validateRuntimeReport, validateRuntimeReports } from './harness-validation.mjs'
import { runPluginInstallation } from './harness-runtime-scenarios.mjs'
import { describeIdentity, UPSTREAM_IDENTITY } from './harness-runtime-identity.mjs'
import { packTarball } from './fixtures/tarball.mjs'

const futureVersion = '0.2.1-rc.999' // Fictional regression input, never a support claim.
const future = { ...policy, supportedHosts: [...policy.supportedHosts, { version: futureVersion, track: 'preview' }] }
const expected = { pluginVersion: '0.1.26', artifactSha256: 'a'.repeat(64) }
const FORK = Object.freeze({
  packageName: '@local/dsh-agent-teams-enhanced',
  rowId: 'agent-teams-enhanced',
  stateDir: '.agent-teams-enhanced',
  routePrefix: 'dsh-agent-teams-enhanced',
  usageSection: 'agent-teams:usage',
  commandName: 'agent-teams',
})
// The runner writes one digest per file it hashed out of its own checkout.
const testFiles = { 'harness-runtime-verify.mjs': 'b'.repeat(64), 'fixtures/harness-runtime-identity.mjs': 'c'.repeat(64) }
const allInstallAssertions = () => Object.fromEntries(installAssertions.map(name => [name, true]))
const allScenarioAssertions = scenario => Object.fromEntries(scenarioAssertions[scenario].map(name => [name, true]))
function reportFor(target, install = true, identity = UPSTREAM_IDENTITY) {
  return { passed: true, version: target.host, platform: target.os === 'windows-latest' ? 'win32' : 'linux', ...expected,
    pluginIdentity: identity, renamedFork: identity.packageName !== UPSTREAM_IDENTITY.packageName, testFiles,
    runs: [...requiredRuntimeScenarios, ...(install ? ['plugin-manager-install'] : [])].map(scenario => ({ scenario, passed: true,
      assertions: allScenarioAssertions(scenario),
      ...(scenario === 'plugin-manager-install' ? { identity: describeIdentity(identity) } : {}) })) }
}
/** The install run of a report, for counterexamples that only touch the probe. */
const installRun = report => report.runs.find(run => run.scenario === 'plugin-manager-install')

test('future targets automatically receive both platforms and a required install probe', () => {
  assert.deepEqual(runtimeTargets(future).filter(t => t.host === futureVersion), [
    { host: futureVersion, os: 'ubuntu-latest' }, { host: futureVersion, os: 'windows-latest' },
  ])
  assert.equal(hostVerification(futureVersion).pluginManagerInstall, true, 'Unlisted prequalification candidates must also exercise installation')
  for (const target of runtimeTargets(future).filter(t => t.host === futureVersion)) {
    assert.throws(() => validateRuntimeReport(reportFor(target, false), target, expected, future), /plugin-manager-install/)
    assert.doesNotThrow(() => validateRuntimeReport(reportFor(target), target, expected, future))
  }
})

test('historical coverage remains explicit without exempting adjacent or unknown versions', () => {
  for (const host of ['0.2.1-rc.2', '0.2.1-rc.3']) {
    for (const os of ['ubuntu-latest', 'windows-latest']) assert.ok(runtimeTargets().some(target => target.host === host && target.os === os))
  }
  const legacy = { host: '0.2.1-rc.1', os: 'ubuntu-latest' }
  assert.ok(hostVerification(legacy.host).legacyDirectInstallReason)
  assert.doesNotThrow(() => validateRuntimeReport(reportFor(legacy, false), legacy, expected))
  for (const host of ['0.2.1-rc.2', '0.2.1-rc.3', futureVersion, '0.3.0']) assert.equal(hostVerification(host).pluginManagerInstall, true)
  for (const version of ['latest', '*', futureVersion + '\n']) assert.throws(() => hostVerification(version), /exact host/)
  for (const properties of [{ platforms: [] }, { platforms: ['windows-latest'] }, { platforms: ['ubuntu-latest', 'macos-latest'] }, { legacyDirectInstallReason: '' }]) {
    const invalid = { ...policy, supportedHosts: policy.supportedHosts.map((host, i) => i ? host : { ...host, ...properties }) }
    assert.throws(() => runtimeTargets(invalid))
  }
})

test('missing scenarios, failed runs, wrong platform or a different candidate cannot pass', () => {
  const target = { host: futureVersion, os: 'windows-latest' }
  const valid = reportFor(target)
  for (const scenario of [...requiredRuntimeScenarios, 'plugin-manager-install']) {
    assert.throws(() => validateRuntimeReport({ ...valid, runs: valid.runs.filter(run => run.scenario !== scenario) }, target, expected, future), new RegExp(scenario))
  }
  for (const change of [{ passed: false }, { version: '0.2.1-rc.3' }, { platform: 'linux' }, { pluginVersion: 'old' }, { artifactSha256: 'b'.repeat(64) }, { runs: [...valid.runs, { scenario: 'extra', passed: false }] }]) {
    assert.throws(() => validateRuntimeReport({ ...valid, ...change }, target, expected, future))
  }
})

test('a report must declare the identity it exercised, and cannot contradict itself', () => {
  const target = { host: futureVersion, os: 'windows-latest' }
  const upstream = reportFor(target)
  // Historical reports (no declaration) stay readable when upstream is expected…
  const { pluginIdentity, renamedFork, ...legacyShape } = upstream
  assert.deepEqual(validatePluginIdentity(legacyShape, {}), UPSTREAM_IDENTITY)
  // …but a report describing a renamed fork is never accepted as upstream evidence.
  assert.throws(() => validatePluginIdentity(reportFor(target, true, FORK), {}), /must state the expected plugin identity/)
  assert.throws(() => validatePluginIdentity({ ...legacyShape, renamedFork: true }, {}), /must state the expected plugin identity/)
  // With an expected identity, a missing declaration is a mismatch, not a legacy report.
  assert.throws(() => validatePluginIdentity(legacyShape, { pluginIdentity: FORK }), /does not declare a plugin identity/)
  assert.deepEqual(validatePluginIdentity(reportFor(target, true, FORK), { pluginIdentity: FORK }), FORK)
  // Every contradiction is caught: swapped identity, wrong flag, inconsistent boolean.
  assert.throws(() => validatePluginIdentity(reportFor(target), { pluginIdentity: FORK }), /differs from the expected identity/)
  assert.throws(() => validatePluginIdentity({ ...reportFor(target, true, FORK), renamedFork: false }, { pluginIdentity: FORK }), /renamedFork/)
  assert.throws(() => validatePluginIdentity({ ...reportFor(target), renamedFork: true }, { pluginIdentity: UPSTREAM_IDENTITY }), /renamedFork/)
  assert.throws(() => validatePluginIdentity({ ...reportFor(target), renamedFork: 'yes' }, {}), /must be a boolean/)
  // An identity that fails the shared grammar is rejected, not trusted.
  assert.throws(() => validatePluginIdentity({ ...reportFor(target), pluginIdentity: { ...FORK, stateDir: '../escape' } }, {}), /must not contain empty/)
  // The whole report is bound, so a fork report cannot pass the upstream expectation.
  assert.throws(() => validateRuntimeReport(reportFor(target, true, FORK), target, expected, future), /must state the expected plugin identity/)
  assert.doesNotThrow(() => validateRuntimeReport(reportFor(target, true, FORK), target, { ...expected, pluginIdentity: FORK }, future))
  // The install probe must name the verified identity, not merely pass.
  const mislabelled = reportFor(target, true, FORK)
  mislabelled.runs.find(run => run.scenario === 'plugin-manager-install').identity = `${UPSTREAM_IDENTITY.packageName} row=agent-teams`
  assert.throws(() => validateRuntimeReport(mislabelled, target, { ...expected, pluginIdentity: FORK }, future), /Install probe/)
})

test('a report without a usable digest table cannot pass', () => {
  const target = { host: futureVersion, os: 'windows-latest' }
  for (const testFilesChange of [undefined, null, [], {}, { 'a.mjs': 'not-a-digest' }]) {
    assert.throws(() => validateRuntimeReport({ ...reportFor(target), testFiles: testFilesChange }, target, expected, future), /testFiles/)
  }
  // The scope note must not let a self-reported digest read as a commit binding.
  assert.match(describeEvidence(FORK), /renamed fork @local\/dsh-agent-teams-enhanced/u)
  assert.match(describeEvidence(UPSTREAM_IDENTITY), /upstream release identity/u)
  assert.match(describeEvidence(UPSTREAM_IDENTITY), /not bound to a commit/u)
})

test('the install probe is re-checked item by item, not through its summary flag', () => {
  const target = { host: futureVersion, os: 'windows-latest' }
  const expectation = { ...expected, pluginIdentity: FORK }
  const valid = reportFor(target, true, FORK)
  assert.doesNotThrow(() => validateRuntimeReport(valid, target, expectation, future))
  // A producer that keeps `passed: true` but removes or alters the assertions is
  // claiming a different install than the one it recorded.
  const tamper = [
    [{ assertions: undefined }, /did not report its individual assertions/u],
    [{ assertions: null }, /did not report its individual assertions/u],
    [{ assertions: [] }, /did not report its individual assertions/u],
    [{ assertions: 'all true' }, /did not report its individual assertions/u],
    [{ assertions: {} }, /did not report assertion\(s\) exit0/u],
    [{ assertions: { ...allInstallAssertions(), exit0: false } }, /assertion exit0 did not pass/u],
    [{ assertions: { ...allInstallAssertions(), exactPluginVersion: false } }, /assertion exactPluginVersion did not pass/u],
    [{ assertions: { ...allInstallAssertions(), exactPackageName: false } }, /assertion exactPackageName did not pass/u],
    [{ assertions: { ...allInstallAssertions(), installedFromCandidate: false } }, /assertion installedFromCandidate did not pass/u],
    [{ assertions: { ...allInstallAssertions(), isolatedHome: false } }, /assertion isolatedHome did not pass/u],
    [{ assertions: { ...allInstallAssertions(), exit0: 'true' } }, /assertion exit0 did not pass/u],
    [{ assertions: { ...allInstallAssertions(), extraCheck: true } }, /unknown assertion/u],
    [{ passed: false }, /successful functional evidence/u],
  ]
  for (const [change, pattern] of tamper) {
    const report = reportFor(target, true, FORK)
    installRun(report).assertions = 'assertions' in change ? change.assertions : installRun(report).assertions
    if ('passed' in change) installRun(report).passed = change.passed
    assert.throws(() => validateRuntimeReport(report, target, expectation, future), pattern, JSON.stringify(change))
  }
  // Every assertion the runner records must be one this reader knows about.
  assert.deepEqual([...installAssertions], ['exit0', 'exactPluginVersion', 'exactPackageName', 'installedFromCandidate', 'isolatedHome'])
})

test('the install probe names the exact identity, so a wrong row or state directory cannot pass', () => {
  const target = { host: futureVersion, os: 'windows-latest' }
  const expectation = { ...expected, pluginIdentity: FORK }
  const wrongIdentities = [
    '@local/dsh-agent-teams-enhanced row=agent-teams stateDir=.agent-teams-enhanced route=/plugins/dsh-agent-teams-enhanced',
    '@local/dsh-agent-teams-enhanced row= stateDir=.agent-teams-enhanced route=/plugins/dsh-agent-teams-enhanced',
    '@local/dsh-agent-teams-enhanced row=agent-teams-enhanced stateDir=../outside route=/plugins/dsh-agent-teams-enhanced',
    '@local/dsh-agent-teams-enhanced row=agent-teams-enhanced stateDir=.agent-teams route=/plugins/dsh-agent-teams-enhanced',
    '@local/dsh-agent-teams-enhanced row=agent-teams-enhanced stateDir=.agent-teams-enhanced route=/plugins/dsh-agent-teams',
    UPSTREAM_IDENTITY.packageName + ' row=agent-teams stateDir=.agent-teams route=/plugins/dsh-agent-teams',
    '',
  ]
  for (const identity of wrongIdentities) {
    const report = reportFor(target, true, FORK)
    installRun(report).identity = identity
    assert.throws(() => validateRuntimeReport(report, target, expectation, future), /Install probe did not report the verified plugin identity/u, identity)
  }
  // A prefix match used to accept `... row=` with nothing after it.
  const emptyRow = reportFor(target, true, FORK)
  installRun(emptyRow).identity = `${FORK.packageName} row=`
  assert.throws(() => validateRuntimeReport(emptyRow, target, expectation, future), /did not report the verified plugin identity/u)
})

test('every required scenario is re-checked item by item, not through its summary flag', () => {
  const target = { host: futureVersion, os: 'windows-latest' }
  const valid = reportFor(target)
  assert.doesNotThrow(() => validateRuntimeReport(valid, target, expected, future))
  // Before this check, a report whose non-install runs each kept `passed: true`
  // while their assertions said `false` was accepted: the gate only looked at the
  // summary flag for the ten required scenarios.
  for (const scenario of requiredRuntimeScenarios) {
    const allFalse = reportFor(target)
    allFalse.runs.find(run => run.scenario === scenario).assertions =
      Object.fromEntries(scenarioAssertions[scenario].map(name => [name, false]))
    assert.throws(() => validateRuntimeReport(allFalse, target, expected, future),
      new RegExp(`Scenario ${scenario} on \\S+ assertion \\w+ did not pass`), `${scenario} with false assertions`)

    const oneFalse = reportFor(target)
    oneFalse.runs.find(run => run.scenario === scenario).assertions[scenarioAssertions[scenario].at(-1)] = false
    assert.throws(() => validateRuntimeReport(oneFalse, target, expected, future),
      new RegExp(`Scenario ${scenario} on \\S+ assertion .* did not pass`), `${scenario} with one false assertion`)

    // A deleted assertion table is a claim without evidence, not a claim of nothing.
    for (const assertions of [undefined, null, [], 'true']) {
      const missing = reportFor(target)
      missing.runs.find(run => run.scenario === scenario).assertions = assertions
      assert.throws(() => validateRuntimeReport(missing, target, expected, future),
        new RegExp(`Scenario ${scenario} on \\S+ did not report its individual assertions`), `${scenario} assertions=${String(assertions)}`)
    }

    // Dropping one name is also refused: the pinned list is exact, not a subset.
    const dropped = reportFor(target)
    delete dropped.runs.find(run => run.scenario === scenario).assertions[scenarioAssertions[scenario][0]]
    assert.throws(() => validateRuntimeReport(dropped, target, expected, future),
      /did not report assertion\(s\)/u, `${scenario} missing ${scenarioAssertions[scenario][0]}`)

    // So is an extra name: an unknown assertion means the reader and the runner
    // disagree about what this scenario proves.
    const extra = reportFor(target)
    extra.runs.find(run => run.scenario === scenario).assertions.somethingNew = true
    assert.throws(() => validateRuntimeReport(extra, target, expected, future), /unknown assertion/u, `${scenario} extra`)

    // A truthy non-boolean is not a pass.
    const truthy = reportFor(target)
    truthy.runs.find(run => run.scenario === scenario).assertions[scenarioAssertions[scenario][0]] = 1
    assert.throws(() => validateRuntimeReport(truthy, target, expected, future), /did not pass/u, `${scenario} truthy 1`)
  }
  // Every required scenario must have a pinned list, or the gate would fail open.
  for (const scenario of [...requiredRuntimeScenarios, 'plugin-manager-install']) {
    assert.ok(Array.isArray(scenarioAssertions[scenario]) && scenarioAssertions[scenario].length > 0, scenario)
  }
})

test('a duplicated run for the same scenario is refused instead of picking a winner', () => {
  const target = { host: futureVersion, os: 'windows-latest' }
  const expectation = { ...expected, pluginIdentity: FORK }
  assert.doesNotThrow(() => validateRuntimeReport(reportFor(target, true, FORK), target, expectation, future))
  const contradictory = [
    // A second install probe naming the upstream package used to be ignored
    // because the reader took the first match.
    () => ({ scenario: 'plugin-manager-install', passed: true, identity: describeIdentity(UPSTREAM_IDENTITY), assertions: allInstallAssertions() }),
    () => ({ scenario: 'plugin-manager-install', passed: true, identity: describeIdentity(FORK), assertions: Object.fromEntries(installAssertions.map(name => [name, false])) }),
    () => ({ scenario: 'plugin-manager-install', passed: true, identity: describeIdentity(FORK) }),
    // The same hole existed for every other required scenario.
    ...requiredRuntimeScenarios.map(scenario => () => ({ scenario, passed: true, assertions: allScenarioAssertions(scenario) })),
  ]
  for (const makeRun of contradictory) {
    const report = reportFor(target, true, FORK)
    const run = makeRun()
    report.runs.push(run)
    assert.throws(() => validateRuntimeReport(report, target, expectation, future),
      /expected exactly one/u, `duplicate ${run.scenario} must be refused`)
  }
  // Removing the only install run is still a missing probe, not a duplicate.
  const absent = reportFor(target, true, FORK)
  absent.runs = absent.runs.filter(run => run.scenario !== 'plugin-manager-install')
  assert.throws(() => validateRuntimeReport(absent, target, expectation, future), /plugin-manager-install/u)
})

test('collection consumes the same platform plan and refuses missing Windows evidence', t => {
  const root = mkdtempSync(join(tmpdir(), 'harness-evidence-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const target of runtimeTargets(future)) {
    const directory = join(root, `harness-${target.os}-${target.host}`)
    mkdirSync(directory)
    writeFileSync(join(directory, 'result.json'), JSON.stringify(reportFor(target)))
  }
  assert.equal(validateRuntimeReports(root, expected, future), runtimeTargets(future).length)
  rmSync(join(root, `harness-windows-latest-${futureVersion}`, 'result.json'))
  assert.throws(() => validateRuntimeReports(root, expected, future), /ENOENT/)
})

/** A real npm-pack-shaped candidate whose files the fake CLI installs verbatim. */
function candidateFiles(version = '0.1.30-enhanced.1', name = FORK.packageName) {
  return [
    { path: 'package.json', content: JSON.stringify({ name, version }) },
    { path: 'lib/index.js', content: 'export const name = "agent-teams-enhanced"\n' },
  ]
}

test('real installation entry is invoked for an unknown candidate and preserves its failures', async t => {
  const report = mkdtempSync(join(tmpdir(), 'harness-install-'))
  t.after(() => rmSync(report, { recursive: true, force: true }))
  const artifact = join(report, 'candidate.tgz')
  writeFileSync(artifact, packTarball(candidateFiles()))
  let calls = 0
  let exit = 0
  let installedVersion = '0.1.30-enhanced.1'
  let installedName = FORK.packageName
  let timedOut = false
  let installedFiles = candidateFiles()
  const options = { version: futureVersion, pluginVersion: '0.1.30-enhanced.1', artifact, runtime: join(report, 'runtime'), report, identity: FORK, environment: extra => extra,
    async command(argv, cwd, env, label) {
      calls++
      assert.equal(label, 'plugin-manager-install')
      assert.deepEqual(argv.slice(2), ['plugin', '--profile', 'web', 'add', '--save-exact', options.artifact])
      const installed = join(env.DSH_HOME, 'profiles/web/node_modules/@local/dsh-agent-teams-enhanced')
      mkdirSync(installed, { recursive: true })
      for (const file of installedFiles) {
        const path = join(installed, file.path)
        mkdirSync(join(path, '..'), { recursive: true })
        writeFileSync(path, file.content)
      }
      // The CLI exit code and the manifest are the only things the runner can
      // trust from the host; the files are what prove *which* package arrived.
      writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: installedName, version: installedVersion }))
      return { code: exit, timedOut }
    } }
  const [installed] = await runPluginInstallation(options)
  assert.equal(installed.passed, true, installed.difference)
  assert.equal(installed.assertions.installedFromCandidate, true)
  assert.equal(installed.assertions.isolatedHome, true)
  exit = 1
  assert.equal((await runPluginInstallation(options))[0].passed, false, 'A leftover package must not hide CLI rejection')
  exit = 0; installedVersion = '0.1.15'
  assert.equal((await runPluginInstallation(options))[0].passed, false)
  installedVersion = '0.1.30-enhanced.1'
  installedName = UPSTREAM_IDENTITY.packageName
  assert.equal((await runPluginInstallation(options))[0].passed, false, 'Another package name at the fork path must not pass')
  installedName = FORK.packageName
  // Same name, same version, different bytes: an installed *other* build.
  installedFiles = [candidateFiles()[0], { path: 'lib/index.js', content: 'export const name = "agent-teams"\n' }]
  const differentBuild = (await runPluginInstallation(options))[0]
  assert.equal(differentBuild.passed, false, 'A same-version build from elsewhere must not satisfy the probe')
  assert.equal(differentBuild.assertions.installedFromCandidate, false)
  assert.match(differentBuild.difference, /lib\/index\.js/)
  installedFiles = [...candidateFiles(), { path: 'lib/extra.js', content: '// extra\n' }]
  assert.equal((await runPluginInstallation(options))[0].passed, false, 'An unexpected installed file must not pass')
  installedFiles = candidateFiles().slice(0, 1)
  assert.equal((await runPluginInstallation(options))[0].passed, false, 'A missing installed file must not pass')
  installedFiles = candidateFiles(); timedOut = true
  assert.equal((await runPluginInstallation(options))[0].passed, false)
  assert.equal(calls, 8)
  assert.deepEqual(await runPluginInstallation({ ...options, version: '0.2.1-rc.1' }), [])
  assert.equal(calls, 8, 'Historical limitation must not silently change coverage')
})

test('every install probe uses a fresh home so no earlier run can satisfy it', async t => {
  const report = mkdtempSync(join(tmpdir(), 'harness-install-homes-'))
  t.after(() => rmSync(report, { recursive: true, force: true }))
  const artifact = join(report, 'candidate.tgz')
  writeFileSync(artifact, packTarball(candidateFiles()))
  const homes = []
  const options = { version: futureVersion, pluginVersion: '0.1.30-enhanced.1', artifact, runtime: join(report, 'runtime'), report, identity: FORK,
    environment: extra => extra,
    async command(_argv, _cwd, env) {
      homes.push(env.DSH_HOME)
      const installed = join(env.DSH_HOME, 'profiles/web/node_modules/@local/dsh-agent-teams-enhanced')
      mkdirSync(installed, { recursive: true })
      for (const file of candidateFiles()) {
        const path = join(installed, file.path)
        mkdirSync(join(path, '..'), { recursive: true })
        writeFileSync(path, file.content)
      }
      return { code: 0, timedOut: false }
    } }
  assert.equal((await runPluginInstallation(options))[0].passed, true)
  assert.equal((await runPluginInstallation(options))[0].passed, true)
  assert.notEqual(homes[0], homes[1], 'the second probe must not reuse the first home')
  // A directory that an earlier invocation could have filled is never the home.
  assert.equal(homes.some(home => home === join(report, 'plugin-install-home')), false)
  // The first home is emptied by the fake CLI's own directory: remove the package
  // and confirm the second run does not inherit it.
  rmSync(homes[1], { recursive: true, force: true })
  const third = (await runPluginInstallation({ ...options, command: async (_argv, _cwd, env) => {
    homes.push(env.DSH_HOME)
    mkdirSync(join(env.DSH_HOME, 'profiles/web'), { recursive: true })
    return { code: 0, timedOut: false }
  } }))[0]
  assert.equal(third.passed, false, 'an install that wrote nothing must not pass')
})

test('a renamed fork probes its own profile path instead of the upstream one', async t => {
  const report = mkdtempSync(join(tmpdir(), 'harness-install-fork-'))
  t.after(() => rmSync(report, { recursive: true, force: true }))
  const artifact = join(report, 'candidate.tgz')
  writeFileSync(artifact, packTarball(candidateFiles()))
  // A previous pre-review run left a complete package at the old fixed home.
  // That directory must not be consulted for the probe.
  const stale = join(report, 'plugin-install-home', 'profiles/web/node_modules/@local/dsh-agent-teams-enhanced')
  mkdirSync(stale, { recursive: true })
  for (const file of candidateFiles()) {
    const path = join(stale, file.path)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, file.content)
  }
  const fork = { version: futureVersion, pluginVersion: '0.1.30-enhanced.1', artifact, runtime: join(report, 'runtime'), report, identity: FORK, environment: extra => extra,
    async command(_argv, _cwd, env) {
      // A host that only installed the upstream package must not satisfy the run.
      const upstream = join(env.DSH_HOME, 'profiles/web/node_modules/@nanmicoder/dsh-agent-teams')
      mkdirSync(upstream, { recursive: true })
      writeFileSync(join(upstream, 'package.json'), JSON.stringify({ name: UPSTREAM_IDENTITY.packageName, version: '0.1.30-enhanced.1' }))
      return { code: 0, timedOut: false }
    } }
  const runs = await runPluginInstallation(fork)
  assert.equal(runs[0].passed, false, 'the upstream installation must not stand in for the fork')
  assert.equal(runs[0].assertions.exactPackageName, false)
  assert.notEqual(runs[0].home, join(report, 'plugin-install-home'), 'the stale fixed home must never be the probe home')
  // The fork path is where a real install lands, and it satisfies the probe.
  const second = await runPluginInstallation({ ...fork, async command(_argv, _cwd, env) {
    const installedAt = join(env.DSH_HOME, 'profiles/web/node_modules/@local/dsh-agent-teams-enhanced')
    mkdirSync(installedAt, { recursive: true })
    for (const file of candidateFiles()) {
      const path = join(installedAt, file.path)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, file.content)
    }
    return { code: 0, timedOut: false }
  } })
  assert.equal(second[0].passed, true, second[0].difference)
  assert.match(second[0].identity, /^@local\/dsh-agent-teams-enhanced row=agent-teams-enhanced/u)
})
