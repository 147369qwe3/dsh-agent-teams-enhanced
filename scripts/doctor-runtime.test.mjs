/**
 * Runtime doctor tests.
 *
 * The report builder is pure, so the four required shapes (consistent, version
 * mismatch, missing stamp, unreadable directory) are fed as inputs — no host,
 * no real workspace, no compiled copy of the plugin. The two file readers are
 * exercised against temporary directories in the `statusFixture` spirit of
 * `scripts/build-identity.test.mjs`: build the smallest tree the reader needs,
 * then assert what it reports, including the degraded branches.
 */

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import {
  collectRuntimeDoctor,
  diagnoseRuntime,
  formatDoctorReport,
  readBuildCommit,
  readGitCommit,
  readMemberRoutes,
  registerDoctorTool,
  resolveLooseRef,
} from '../lib/doctor.js'

const scratch = []
after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})

function fixture(label) {
  const dir = mkdtempSync(join(tmpdir(), `doctor-runtime-${label}-`))
  scratch.push(dir)
  return dir
}

/** Write one file under a fixture, creating parent directories. */
function put(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

/** Every path under `root` with its size and mtime, so a write cannot hide. */
function snapshot(root) {
  const rows = []
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) { walk(path); continue }
      const stats = statSync(path)
      rows.push([relative(root, path), stats.size, stats.mtimeMs])
    }
  }
  walk(root)
  return rows.sort((left, right) => (left[0] < right[0] ? -1 : 1))
}

const STAMP = {
  version: '0.1.30-enhanced.27',
  builtAt: '2026-12-17T07:35:26.627Z',
  source: 'a'.repeat(64),
  output: 'b'.repeat(64),
}
const UNKNOWN_STAMP = { version: 'unknown', builtAt: 'unknown', source: 'unknown', output: 'unknown' }

function input(extra = {}) {
  return {
    modulePath: '/installed/lib/doctor.js',
    packageVersion: STAMP.version,
    identity: STAMP,
    gitCommit: 'c'.repeat(40),
    routes: [],
    statePath: '/workspace/.agent-teams-enhanced',
    stateReadable: true,
    teamsRead: 0,
    ...extra,
  }
}

// Case 1 — consistent: every reported field is the value that was observed, and
// the stamp's four values pass through untouched (no renaming, no rounding).
test('a consistent install reports both paths, the stamp four values, the commit and a match', () => {
  const report = diagnoseRuntime(input({ moduleRealPath: '/workspace/lib/doctor.js' }))
  assert.equal(report.modulePath, '/installed/lib/doctor.js')
  assert.equal(report.moduleRealPath, '/workspace/lib/doctor.js')
  assert.deepEqual(report.stamp, STAMP)
  assert.equal(report.gitCommit, 'c'.repeat(40))
  assert.equal(report.outputDigest, STAMP.output)
  assert.equal(report.versionMatch, true)
  assert.deepEqual(report.routeDrift, [])
  assert.deepEqual(report.memberRoutes, [])
  assert.deepEqual(report.stateDirectory, { path: '/workspace/.agent-teams-enhanced', readable: true, teamsRead: 0 })
})

// Case 2 — version mismatch, including the near-miss a loose comparison would
// accept: `.1` versus `.10` shares a prefix, which is exactly a stale copy.
test('a version mismatch fails the exact comparison and names both sides', () => {
  const stale = diagnoseRuntime(input({ packageVersion: '0.1.30-enhanced.28' }))
  assert.equal(stale.versionMatch, false)
  assert.equal(stale.packageVersion, '0.1.30-enhanced.28')
  assert.equal(stale.stamp.version, STAMP.version)

  const nearMiss = diagnoseRuntime(input({
    packageVersion: '0.1.30-enhanced.2',
    identity: { ...STAMP, version: '0.1.30-enhanced.27' },
  }))
  assert.equal(nearMiss.versionMatch, false)
})

// Case 3 — missing stamp degrades instead of throwing: the four fields are
// `unknown` and the comparison is false, never "unknown === unknown".
test('a missing stamp degrades to unknown and never counts as a match', () => {
  const report = diagnoseRuntime(input({ identity: UNKNOWN_STAMP, gitCommit: 'unknown' }))
  assert.deepEqual(report.stamp, UNKNOWN_STAMP)
  assert.equal(report.outputDigest, 'unknown')
  assert.equal(report.gitCommit, 'unknown')
  assert.equal(report.versionMatch, false)
})

// Case 4 — unreadable state directory: reported false, still a complete report.
test('an unreadable state directory is reported without failing the report', () => {
  const report = diagnoseRuntime(input({ stateReadable: false }))
  assert.deepEqual(report.stateDirectory, { path: '/workspace/.agent-teams-enhanced', readable: false, teamsRead: 0 })
  assert.equal(report.versionMatch, true)
})

// The report carries the sidecar value through unchanged, and the field is
// always present: an input without it (an older caller) yields `null`, and an
// invalid value is never echoed as a commit.
test('the report carries buildCommit through and never reports undefined', () => {
  const commit = 'a'.repeat(40)
  assert.equal(diagnoseRuntime(input({ buildCommit: commit })).buildCommit, commit)

  const absent = diagnoseRuntime(input())
  assert.ok(Object.hasOwn(absent, 'buildCommit'), 'buildCommit must be a key of every report')
  assert.equal(absent.buildCommit, null)

  for (const value of [null, 'unknown', '', 'A'.repeat(40), 'a'.repeat(39)]) {
    assert.equal(diagnoseRuntime(input({ buildCommit: value })).buildCommit, null, `${JSON.stringify(value)} must degrade to null`)
  }
})

// Provider route drift: a configured expectation that a persisted member route
// does not meet is named; members without an expectation are never guessed at.
test('provider route drift is reported only where an expected route exists', () => {
  const report = diagnoseRuntime(input({
    routes: [
      { name: 'impl', provider: 'wrong', model: 'm', expectedProvider: 'right' },
      { name: 'reviewer', provider: 'wrong', model: 'm' },
      { name: 'verify', provider: 'right', model: 'm', expectedProvider: 'right' },
    ],
  }))
  assert.deepEqual(report.routeDrift, [{ name: 'impl', provider: 'wrong', expectedProvider: 'right' }])
  // Providers are reported even where nothing drifted: the drift list alone
  // cannot say which provider a member is actually on.
  assert.deepEqual(report.memberRoutes, [
    { name: 'impl', provider: 'wrong', model: 'm' },
    { name: 'reviewer', provider: 'wrong', model: 'm' },
    { name: 'verify', provider: 'right', model: 'm' },
  ])
})

// Reader 1 — git commit without a git process: loose ref, packed ref, detached
// HEAD, and a missing .git all resolve, and the unreadable one degrades.
test('readGitCommit resolves loose, packed and detached refs and degrades safely', () => {
  const loose = fixture('git-loose')
  put(loose, '.git/HEAD', 'ref: refs/heads/main\n')
  put(loose, '.git/refs/heads/main', `${'d'.repeat(40)}\n`)
  assert.equal(readGitCommit(loose), 'd'.repeat(40))

  const packed = fixture('git-packed')
  put(packed, '.git/HEAD', 'ref: refs/heads/feature/x\n')
  put(packed, '.git/packed-refs', `# pack-refs with: peeled fully-peeled sorted\n${'e'.repeat(40)} refs/heads/feature/x\n`)
  assert.equal(readGitCommit(packed), 'e'.repeat(40))

  const detached = fixture('git-detached')
  put(detached, '.git/HEAD', `${'f'.repeat(40)}\n`)
  assert.equal(readGitCommit(detached), 'f'.repeat(40))

  assert.equal(readGitCommit(fixture('git-absent')), 'unknown')

  const broken = fixture('git-broken')
  put(broken, '.git/HEAD', 'ref: refs/heads/gone\n')
  assert.equal(readGitCommit(broken), 'unknown')
})

test('readGitCommit rejects a traversal ref without taking the outside value', () => {
  const container = fixture('git-ref-traversal')
  const root = join(container, 'one', 'two')
  mkdirSync(root, { recursive: true })
  // Each parent of `.git` holds a valid-looking object at the path a naive
  // join would reach. The old implementation read the outermost one.
  put(root, 'escape', `${'c'.repeat(40)}\n`)
  put(join(root, '.git'), 'escape', `${'b'.repeat(40)}\n`)
  // The file outside `gitDir` holds a perfectly valid commit id: if the reader
  // still resolved the ref, it would echo that id instead of `unknown`.
  const outside = join(container, 'escape')
  writeFileSync(outside, `${'a'.repeat(40)}\n`)
  put(root, '.git/HEAD', 'ref: ../../../escape\n')

  assert.equal(resolveLooseRef(join(root, '.git'), '../../../escape'), undefined)
  assert.equal(readGitCommit(root), 'unknown')
  assert.equal(readFileSync(outside, 'utf8'), `${'a'.repeat(40)}\n`, 'fixture outside gitDir remains untouched')
})

// Every shape git itself refuses, or a path the filesystem would reinterpret.
// `HEAD` is untrusted: one illegal ref must not become one read.
test('readGitCommit rejects illegal ref names instead of resolving them', () => {
  const invalid = [
    '/etc/passwd', // absolute
    'refs//heads/main', // empty component
    'refs/heads/./main', // dot component
    'refs/heads/../main', // dot-dot component
    'refs/heads/../../escape',
    'refs/heads/my branch', // space
    'refs/heads/my\tbranch', // control character
    'refs/heads/my\nbranch',
    'refs/heads/main~1', // ~
    'refs/heads/main^', // ^
    'refs/heads/C:/main', // :
    'refs/heads/main?', // ?
    'refs/heads/*', // *
    'refs/heads/[main]', // [
    'refs\\heads\\main', // backslash
    'refs/heads/main.lock', // .lock
    'refs/heads/main.', // trailing dot
    'refs/heads/main@{1}', // @{
    'refs/heads/.hidden', // leading dot component
  ]
  for (const ref of invalid) {
    const root = fixture('git-ref-illegal')
    put(root, '.git/HEAD', `ref: ${ref}\n`)
    // Both the loose path and a packed entry that literally names the ref: a
    // rejected ref must not fall through to the packed-refs scan either.
    put(root, '.git/packed-refs', `${'a'.repeat(40)} ${ref}\n`)
    assert.equal(readGitCommit(root), 'unknown', `ref ${JSON.stringify(ref)} must be rejected`)
  }
})

// Containment, not just validation: a loose ref that is a symlink out of the
// repository resolves to a path outside `gitDir` and must not be read.
test('readGitCommit refuses a loose ref whose real path escapes gitDir', t => {
  const container = fixture('git-ref-symlink')
  const root = join(container, 'repo')
  const outside = join(container, 'outside-commit')
  writeFileSync(outside, `${'b'.repeat(40)}\n`)
  put(root, '.git/HEAD', 'ref: refs/heads/main\n')
  mkdirSync(join(root, '.git/refs/heads'), { recursive: true })
  try {
    symlinkSync(outside, join(root, '.git/refs/heads/main'), 'file')
  } catch {
    t.skip('this platform/account cannot create symlinks')
    return
  }
  assert.equal(readGitCommit(root), 'unknown')
})

// Reader 1b — the build-time commit sidecar. A valid value is reported
// verbatim; a missing file, an empty file, and content that is not exactly one
// 40-character lowercase commit id all degrade to `null` instead of a guess.
test('readBuildCommit reports the recorded commit and rejects anything else', () => {
  const commit = 'a'.repeat(40)

  const recorded = fixture('build-commit')
  put(recorded, 'source-commit.txt', `${commit}\n`)
  assert.equal(readBuildCommit(recorded), commit)

  // Installations built without git metadata carry no sidecar at all.
  assert.equal(readBuildCommit(fixture('build-commit-absent')), null)

  const empty = fixture('build-commit-empty')
  put(empty, 'source-commit.txt', '')
  assert.equal(readBuildCommit(empty), null)

  const invalid = [
    'a'.repeat(39), // truncated write
    'a'.repeat(41), // extra character
    'A'.repeat(40), // uppercase is not the recorded form
    `${'a'.repeat(40)}\n${'b'.repeat(40)}\n`, // two ids
    `commit ${'a'.repeat(40)}`, // prose, not an id
    'unknown', // a placeholder must not become a commit
  ]
  for (const content of invalid) {
    const root = fixture('build-commit-invalid')
    put(root, 'source-commit.txt', content)
    assert.equal(readBuildCommit(root), null, `content ${JSON.stringify(content)} must be rejected`)
  }
})

// Reader 2 — member routes come from stored team files; a non-team directory
// and a corrupt team file are skipped, and the readable count stays honest.
test('readMemberRoutes reads stored members and skips non-team entries', () => {
  const root = fixture('state')
  put(root, 'team-1/team.json', JSON.stringify({
    members: [
      { name: 'impl', provider: 'provider-a', model: 'model-a' },
      { name: 'verify', provider: 'provider-a', model: 'model-b' },
    ],
  }))
  put(root, 'team-2/team.json', '{"members": [')
  mkdirSync(join(root, 'locks'), { recursive: true })
  const { routes, teamsRead } = readMemberRoutes(root)
  assert.deepEqual(routes, [
    { name: 'impl', provider: 'provider-a', model: 'model-a' },
    { name: 'verify', provider: 'provider-a', model: 'model-b' },
  ])
  assert.equal(teamsRead, 1)

  const absent = readMemberRoutes(join(root, 'does-not-exist'))
  assert.deepEqual(absent, { routes: [], teamsRead: 0 })
})

test('collectRuntimeDoctor marks a directory unreadable when enumeration throws', () => {
  const workspace = fixture('enumeration-failure')
  // A regular file where the state directory is configured: the path exists,
  // but `readdirSync` throws ENOTDIR. Readability is decided by that
  // enumeration attempt, not by a successful stat.
  put(workspace, '.agent-teams-enhanced', 'not a directory\n')
  assert.equal(statSync(join(workspace, '.agent-teams-enhanced')).isDirectory(), false)
  const report = collectRuntimeDoctor({ workspace, stateDir: '.agent-teams-enhanced' })
  assert.equal(report.stateDirectory.readable, false)
  assert.equal(report.stateDirectory.teamsRead, 0)
})

test('collectRuntimeDoctor wires fixture git, stamp and persisted routes into one report', () => {
  // The package root is derived from the module path, so pointing it at a
  // fixture puts both the git commit and packageVersion under test control.
  // The stamp itself always belongs to the compiled module; it is read and
  // compared instead of hard-coded, so a rebuild cannot make this stale.
  const install = fixture('collect-install')
  const workspace = fixture('collect-workspace')
  const stamp = JSON.parse(readFileSync(new URL('../lib/git-artifact-stamp.json', import.meta.url), 'utf8'))
  put(install, 'package.json', JSON.stringify({ version: stamp.version }))
  put(install, '.git/HEAD', 'ref: refs/heads/main\n')
  put(install, '.git/refs/heads/main', `${'1'.repeat(40)}\n`)
  put(install, 'lib/source-commit.txt', `${'2'.repeat(40)}\n`)
  put(workspace, '.agent-teams-enhanced/team-a/team.json', JSON.stringify({
    members: [{ name: 'impl', provider: 'provider-a', model: 'model-a' }],
  }))
  const report = collectRuntimeDoctor({
    modulePath: join(install, 'lib', 'doctor.js'),
    workspace,
    stateDir: '.agent-teams-enhanced',
    expectedProvider: 'provider-b',
  })
  assert.equal(report.gitCommit, '1'.repeat(40))
  assert.equal(report.buildCommit, '2'.repeat(40))
  assert.equal(report.packageVersion, stamp.version)
  assert.equal(report.versionMatch, true)
  assert.deepEqual(report.stamp, { version: stamp.version, builtAt: stamp.builtAt, source: stamp.source, output: stamp.output })
  assert.equal(report.outputDigest, stamp.output)
  assert.deepEqual(report.memberRoutes, [{ name: 'impl', provider: 'provider-a', model: 'model-a' }])
  assert.deepEqual(report.routeDrift, [{ name: 'impl', provider: 'provider-a', expectedProvider: 'provider-b' }])
  assert.equal(report.stateDirectory.readable, true)
  assert.equal(report.stateDirectory.teamsRead, 1)
})

// The sidecar is looked up beside the loaded module: a copy whose directory has
// no source-commit.txt reports null, even when the workspace root does have a
// `.git` directory — the two provenance fields answer different questions.
test('a module directory without a sidecar reports buildCommit null', () => {
  const install = fixture('build-commit-install')
  put(install, 'package.json', JSON.stringify({ version: '0.0.0-fixture' }))
  put(install, '.git/HEAD', `${'3'.repeat(40)}\n`)
  const workspace = fixture('build-commit-workspace')
  const report = collectRuntimeDoctor({
    modulePath: join(install, 'lib', 'doctor.js'),
    workspace,
    stateDir: '.agent-teams-enhanced',
  })
  assert.equal(report.gitCommit, '3'.repeat(40))
  assert.equal(report.buildCommit, null)
})

// The shape the sidecar exists for: an installed copy that has the build-time
// sidecar but no `.git` directory at all. `buildCommit` answers with the
// recorded id while `gitCommit` degrades to `unknown` — neither value is
// derived from the other, and the missing `.git` cannot suppress the sidecar.
test('an install with a sidecar but no .git reports buildCommit and unknown gitCommit', () => {
  const install = fixture('build-commit-no-git')
  put(install, 'package.json', JSON.stringify({ version: '0.0.0-fixture' }))
  put(install, 'lib/source-commit.txt', `${'4'.repeat(40)}\n`)
  const workspace = fixture('build-commit-no-git-workspace')
  const report = collectRuntimeDoctor({
    modulePath: join(install, 'lib', 'doctor.js'),
    workspace,
    stateDir: '.agent-teams-enhanced',
  })
  assert.equal(report.buildCommit, '4'.repeat(40))
  assert.equal(report.gitCommit, 'unknown')
})

// Real artifact: the compiled module reads its own package version and stamp,
// and the report is the same shape a caller would receive from the tool.
test('the compiled doctor reports the built artifact it was loaded from', () => {
  const report = collectRuntimeDoctor({ stateDir: 'doctor-runtime-nonexistent-state' })
  assert.ok(report.modulePath.endsWith('/lib/doctor.js') || report.modulePath.endsWith('\\lib\\doctor.js'))
  assert.equal(report.packageVersion, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
  assert.equal(report.versionMatch, true)
  assert.match(report.outputDigest, /^[0-9a-f]{64}$/u)
  assert.equal(report.stateDirectory.readable, false)
  // The real build writes the sidecar beside lib/doctor.js. This assertion
  // checks "read with the same rule the implementation uses" by re-applying
  // that rule (one 40-character lowercase id, else null) to the file. The
  // rejection branches — empty, truncated, uppercase, two ids, prose, a
  // placeholder — are covered by the `readBuildCommit` cases above; a value
  // from the workspace `.git` can never satisfy them.
  const sidecar = (() => {
    try {
      const value = readFileSync(new URL('../lib/source-commit.txt', import.meta.url), 'utf8').trim()
      return /^[0-9a-f]{40}$/u.test(value) ? value : null
    } catch {
      return null
    }
  })()
  assert.equal(report.buildCommit, sidecar)
  const rendered = JSON.parse(formatDoctorReport(report))
  assert.deepEqual(rendered, report)
  assert.ok(Object.hasOwn(rendered, 'buildCommit'))
})

// Read-only by construction: diagnosing a real state tree creates no file,
// grows no file and moves no mtime — the tool cannot "help" by repairing.
test('a doctor run leaves the inspected workspace byte-identical', () => {
  const workspace = fixture('read-only')
  put(workspace, '.agent-teams-enhanced/team-a/team.json', JSON.stringify({
    members: [{ name: 'impl', provider: 'provider-a', model: 'model-a' }],
  }))
  put(workspace, '.agent-teams-enhanced/README.txt', 'not a team\n')
  const before = snapshot(workspace)

  const report = collectRuntimeDoctor({ workspace, stateDir: '.agent-teams-enhanced', expectedProvider: 'provider-b' })
  const after = snapshot(workspace)

  assert.deepEqual(after, before, 'the doctor must not write, create or touch anything it inspects')
  assert.equal(report.stateDirectory.readable, true)
  assert.equal(report.stateDirectory.path, join(workspace, '.agent-teams-enhanced'))
  assert.equal(report.stateDirectory.teamsRead, 1)
  assert.deepEqual(report.routeDrift, [{ name: 'impl', provider: 'provider-a', expectedProvider: 'provider-b' }])
  assert.deepEqual(report.memberRoutes, [{ name: 'impl', provider: 'provider-a', model: 'model-a' }])
})

// Registration and execution through the real tool runtime: the schema is
// validated by the host (not by this file), the diagnosis follows the caller's
// own workspace, and unload removes the tool again.
test('the registered tool executes through the real tool runtime and unloads', async () => {
  const { pathToFileURL } = await import('node:url')
  const requireTools = createRequire(import.meta.resolve('@deepseek-ai/dsh-tools'))
  const { createScope } = await import(pathToFileURL(requireTools.resolve('@deepseek-ai/dsh-scope')).href)

  const host = new Context()
  // ToolRuntime injects the prompt service, so the host needs it mounted before
  // the runtime and the plugin fiber will stay pending without it.
  const prompt = host.plugin(SystemPrompt, { includeHarnessIdentity: false })
  await prompt.await()
  const runtime = host.plugin(ToolRuntime, { mode: 'native' })
  await runtime.await()
  let owner
  const plugin = host.plugin({
    inject: ['tools'],
    apply(ctx) {
      owner = ctx
  registerDoctorTool({ ctx, config: { stateDir: '.agent-teams-enhanced', memberLlmProvider: 'provider-b' } })
    },
  })
  await plugin.await()
  const workspace = fixture('runtime')
  put(workspace, '.agent-teams-enhanced/team-a/team.json', JSON.stringify({
    members: [{ name: 'impl', provider: 'provider-a', model: 'model-a' }],
  }))
  const agent = { id: 'doctor-owner', session: { header: { version: 4, cwd: workspace }, events: [] } }
  const scope = createScope(owner, agent)
  agent.ctx = scope.ctx
  try {
    assert.ok(host.tools.get('agent_teams_doctor', agent), 'the tool must be visible to its owner session')
    const result = await host.tools.execute({
      name: 'agent_teams_doctor',
      arguments: {},
      callId: 'doctor-call',
      agent,
      signal: new AbortController().signal,
    })
    assert.equal(result.isError, false, JSON.stringify(result))
    const report = JSON.parse(result.value.result)
    assert.ok(report.modulePath.endsWith('/lib/doctor.js') || report.modulePath.endsWith('\\lib\\doctor.js'))
    assert.equal(report.stateDirectory.path, join(workspace, '.agent-teams-enhanced'))
    assert.equal(report.versionMatch, true)
    assert.equal(typeof report.outputDigest, 'string')
    const stamp = JSON.parse(readFileSync(new URL('../lib/git-artifact-stamp.json', import.meta.url), 'utf8'))
    assert.deepEqual(report.stamp, {
      version: stamp.version,
      builtAt: stamp.builtAt,
      source: stamp.source,
      output: stamp.output,
    })
    assert.equal(report.outputDigest, stamp.output)
    assert.ok(
      report.gitCommit === 'unknown' || /^[0-9a-f]{40}$/u.test(report.gitCommit),
      `gitCommit must be 'unknown' or a 40-character lowercase SHA, got ${JSON.stringify(report.gitCommit)}`,
    )
    assert.ok(
      report.buildCommit === null || /^[0-9a-f]{40}$/u.test(report.buildCommit),
      `buildCommit must be null or a 40-character lowercase SHA, got ${JSON.stringify(report.buildCommit)}`,
    )
    assert.ok(Object.hasOwn(report, 'buildCommit'), 'buildCommit must be present in the tool output')
    assert.deepEqual(report.memberRoutes, [{ name: 'impl', provider: 'provider-a', model: 'model-a' }])
    assert.deepEqual(report.routeDrift, [{ name: 'impl', provider: 'provider-a', expectedProvider: 'provider-b' }])
    await plugin.dispose()
    assert.equal(host.tools.get('agent_teams_doctor', agent), undefined)
  } finally {
    scope.dispose()
    await plugin.dispose()
    await runtime.dispose()
    await prompt.dispose()
  }
})
