import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  acceptedArtifactNames,
  artifactIdentity,
  defaultStateDirFor,
  LOCAL_ROW_ID,
  localPackageName,
  rowIdFor,
  scopeDirectory,
  UPSTREAM_PACKAGE_NAME,
  UPSTREAM_ROW_ID,
} from './harness-artifact-identity.mjs'

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const LOCAL = localPackageName()

test('the benchmark accepts this build and the upstream release, and nothing else', () => {
  assert.equal(LOCAL, PKG.name)
  assert.notEqual(LOCAL, UPSTREAM_PACKAGE_NAME)
  assert.deepEqual(acceptedArtifactNames(LOCAL), [LOCAL, UPSTREAM_PACKAGE_NAME])
  // A caller that names the upstream build first still gets both, deduped.
  assert.deepEqual(acceptedArtifactNames(UPSTREAM_PACKAGE_NAME), [UPSTREAM_PACKAGE_NAME])
  assert.throws(() => acceptedArtifactNames(''), /A local package name is required/u)
  assert.throws(() => acceptedArtifactNames(undefined), /A local package name is required/u)
})

test('each artifact is identified by its own name, row and state directory', () => {
  assert.deepEqual(artifactIdentity({ name: LOCAL, version: '0.1.30-enhanced.1' }, LOCAL), { name: LOCAL, rowId: LOCAL_ROW_ID, scope: '@local', version: '0.1.30-enhanced.1' })
  assert.deepEqual(artifactIdentity({ name: UPSTREAM_PACKAGE_NAME, version: '0.1.30' }, LOCAL), { name: UPSTREAM_PACKAGE_NAME, rowId: UPSTREAM_ROW_ID, scope: '@nanmicoder', version: '0.1.30' })
  assert.equal(rowIdFor(LOCAL, LOCAL), LOCAL_ROW_ID)
  assert.equal(rowIdFor(UPSTREAM_PACKAGE_NAME, LOCAL), UPSTREAM_ROW_ID)
  assert.equal(rowIdFor('@example/other', LOCAL), undefined)
  assert.equal(defaultStateDirFor(LOCAL, LOCAL), '.agent-teams-enhanced')
  assert.equal(defaultStateDirFor(UPSTREAM_PACKAGE_NAME, LOCAL), '.agent-teams')
  assert.throws(() => defaultStateDirFor('@example/other', LOCAL), /No default state directory/u)
})

test('a wrong tarball still fails at extraction instead of being measured', () => {
  for (const bad of [{ name: '@example/imposter', version: '1.0.0' }, { name: LOCAL + '-extra', version: '1.0.0' }, { name: undefined }, {}, undefined]) {
    assert.throws(() => artifactIdentity(bad, LOCAL), /Wrong artifact identity/u)
  }
  // The message names both what arrived and what was acceptable, so a reader
  // can tell a renamed fork apart from a genuinely unrelated tarball.
  assert.throws(() => artifactIdentity({ name: '@example/imposter', version: '1.0.0' }, LOCAL), new RegExp(`"@example/imposter" is not ${LOCAL} or ${UPSTREAM_PACKAGE_NAME}`, 'u'))
})

test('scope directories come from the name, so staging never assumes one org', () => {
  assert.equal(scopeDirectory(LOCAL), '@local')
  assert.equal(scopeDirectory(UPSTREAM_PACKAGE_NAME), '@nanmicoder')
  assert.throws(() => scopeDirectory('unscoped'), /not a scoped package name/u)
  assert.throws(() => scopeDirectory(''), /A package name is required/u)
})

test('the benchmark script routes identity through this helper rather than a literal', () => {
  const source = readFileSync(new URL('./harness-model-benchmark.mjs', import.meta.url), 'utf8')
  assert.match(source, /from '\.\/harness-artifact-identity\.mjs'/u)
  assert.match(source, /artifactIdentity\(pkg,localName\)/u)
  assert.match(source, /defaultStateDirFor\(extracted\.packageName,localName\)/u)
  // The staging path must be derived from the artifact, not from a fixed org.
  assert.match(source, /join\(profile,'node_modules',\.\.\.extracted\.packageName\.split\('\/'\)\)/u)
  assert.doesNotMatch(source, /node_modules\/@nanmicoder\/dsh-agent-teams/u)
  assert.doesNotMatch(source, /pkg\.name!=='@nanmicoder\/dsh-agent-teams'/u)
})
