/**
 * Build identity tests: the stamp `pnpm build` writes next to the compiled
 * module, the reader that degrades to `unknown` instead of throwing, and the
 * first line of the status text view that reports it.
 *
 * The reader resolves the stamp relative to its own module, so the degraded
 * cases cannot point it at a temporary directory directly; they copy the
 * compiled module next to the stamp they want it to see. That is the same
 * resolution the host performs, not a re-implementation of it.
 */

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readBuildIdentity } from '../lib/build-identity.js'
import { renderStatus } from '../lib/tools-profile.js'
import { verifyGitArtifacts, writeGitArtifactStamp } from './git-artifacts.mjs'

const COMPILED = new URL('../lib/build-identity.js', import.meta.url)
const packageVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const scratch = []
after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})

/** A temp dir holding a copy of the compiled reader, so it resolves a local stamp. */
function fixture(label) {
  const dir = mkdtempSync(join(tmpdir(), `build-identity-${label}-`))
  scratch.push(dir)
  copyFileSync(COMPILED, join(dir, 'build-identity.js'))
  return dir
}

async function identityFrom(dir) {
  const module = await import(pathToFileURL(join(dir, 'build-identity.js')).href)
  return module.readBuildIdentity()
}

const UNKNOWN = { version: 'unknown', builtAt: 'unknown', source: 'unknown', output: 'unknown' }

/** A complete temporary artifact tree for exercising the real verify path. */
function artifactFixture(label) {
  const dir = mkdtempSync(join(tmpdir(), `build-artifacts-${label}-`))
  scratch.push(dir)
  const put = (path, value = '') => {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), value)
  }
  put('package.json', JSON.stringify({ name: 'test', version: packageVersion, type: 'module', scripts: { build: 'compile' } }))
  for (const path of [
    'src/index.ts', 'lib/index.js', 'lib/client.js', 'lib/types/index.d.ts', 'lib/types/client/index.d.ts',
    'tsconfig.json', 'tsconfig.client.json', 'tsdown.config.ts', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
    'scripts/clean-build.mjs', 'scripts/git-artifacts.mjs',
  ]) put(path)
  return dir
}

function statusFixture(extra = {}) {
  return {
    team_name: 'runtime-fingerprint',
    viewer: 'captain',
    members: [{
      name: 'captain',
      role: 'captain',
      provider: '',
      model: '',
      reasoning_effort: '',
      tool_policy: '',
      capability: { status: 'applied', fields: [] },
      status: 'idle',
      activity: 'ready',
    }],
    tasks: [],
    captain_inbox: [],
    member_inboxes: {},
    mailbox_warnings: [],
    mailbox_warning_count: 0,
    ...extra,
  }
}

// Case 1: the checked-in build reads back as the version the package claims.
test('the built artifact reports the package version and a build moment', () => {
  const identity = readBuildIdentity()
  assert.equal(identity.version, packageVersion)
  assert.match(identity.builtAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u)
  assert.equal(typeof identity.source, 'string')
  assert.equal(typeof identity.output, 'string')
})

// Case 2: the guard is not decorative — a stamp from another build fails loudly
// and names both versions.
test('a stamp from a different build fails the real verify path and names both versions', () => {
  const dir = artifactFixture('mismatch')
  writeGitArtifactStamp(dir)
  // The matching stamp passes the real verify path, so the failure below is the
  // version check and not an artifact of the fixture.
  assert.equal(verifyGitArtifacts(dir).version, packageVersion)

  const stampPath = join(dir, 'lib/git-artifact-stamp.json')
  const stamp = JSON.parse(readFileSync(stampPath, 'utf8'))
  stamp.version = '0.1.30-enhanced.26'
  writeFileSync(stampPath, JSON.stringify(stamp))
  assert.throws(() => verifyGitArtifacts(dir), (error) => {
    assert.match(error.message, /^build stamp version 0\.1\.30-enhanced\.26 does not match package\.json version /u)
    assert.ok(error.message.includes(packageVersion), error.message)
    return true
  })
})

// Case 3: every degraded stamp ends as four `unknown` fields and throws nothing.
test('a missing, corrupt, or incomplete stamp degrades to unknown without throwing', async () => {
  const missing = fixture('missing')
  assert.deepEqual(await identityFrom(missing), UNKNOWN)

  const corrupt = fixture('corrupt')
  writeFileSync(join(corrupt, 'git-artifact-stamp.json'), '{"schema":1,')
  assert.deepEqual(await identityFrom(corrupt), UNKNOWN)

  const incomplete = fixture('incomplete')
  writeFileSync(join(incomplete, 'git-artifact-stamp.json'), JSON.stringify({ schema: 1, version: '0.1.30-enhanced.27' }))
  assert.deepEqual(await identityFrom(incomplete), UNKNOWN)

  const wrongType = fixture('types')
  writeFileSync(join(wrongType, 'git-artifact-stamp.json'), JSON.stringify({ schema: 1, version: 27, builtAt: null, source: [], output: {} }))
  assert.deepEqual(await identityFrom(wrongType), UNKNOWN)
})

// Case 4: the text view reports the build right under the title line, and an
// older status payload (no `build` object at all) still renders. The title line
// stays line 0: `scripts/quality-gates-plan-trail.test.mjs` counts the states it
// names, so moving the build above it would break a caller that predates it.
test('the status text view reports the build under the title line', () => {
  const rendered = renderStatus(statusFixture({
    build: { version: '0.1.30-enhanced.27', builtAt: '2026-12-16T20:05:11.000Z', source: 'source-digest', output: 'output-digest' },
  }))
  const [, buildLine] = rendered.split('\n')
  assert.equal(buildLine, 'Build: 0.1.30-enhanced.27 (built 2026-12-16T20:05:11.000Z)')
  assert.match(rendered.split('\n')[0], /^Team "runtime-fingerprint"/u)

  const partial = renderStatus(statusFixture({ build: { version: '0.1.30-enhanced.27' } }))
  assert.equal(partial.split('\n')[1], 'Build: 0.1.30-enhanced.27 (built unknown)')

  const legacy = renderStatus(statusFixture())
  assert.equal(legacy.split('\n')[1], 'Build: unknown (built unknown)')
  assert.match(legacy, /Team "runtime-fingerprint"/u)
})
