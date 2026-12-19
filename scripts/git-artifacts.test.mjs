import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeGitArtifactStamp, verifyGitArtifacts } from './git-artifacts.mjs'
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'agent-teams-artifact-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (path, value = '') => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), value) }
  put('package.json', JSON.stringify({ name: 'test', version: '1.0.0', devDependencies: { typescript: '5.9.3' }, scripts: { build: 'compile' } }))
  for (const path of ['src/index.ts', 'lib/index.js', 'lib/client.js', 'lib/types/index.d.ts', 'lib/types/client/index.d.ts', 'tsconfig.json', 'tsconfig.client.json', 'tsdown.config.ts', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'scripts/clean-build.mjs', 'scripts/git-artifacts.mjs']) put(path)
  return { root, put }
}
test('complete build matches its stamp and README changes do not invalidate it', t => {
  const { root, put } = fixture(t); writeGitArtifactStamp(root); put('README.md', 'new instructions'); assert.equal(verifyGitArtifacts(root).schema, 1)
})
test('build writes the resolved HEAD commit sidecar without a newline', t => {
  const { root, put } = fixture(t)
  const sha = '0123456789abcdef0123456789abcdef01234567'
  put('.git/HEAD', 'ref: refs/heads/main\n')
  put('.git/refs/heads/main', `${sha}\n`)

  assert.doesNotThrow(() => writeGitArtifactStamp(root))
  const sidecar = join(root, 'lib/source-commit.txt')
  const contents = readFileSync(sidecar, 'utf8')
  assert.equal(contents.length, 40)
  assert.equal(contents, sha)
  assert.equal(contents.endsWith('\n'), false)
})
test('unresolvable HEAD leaves an empty sidecar and build succeeds', t => {
  const { root, put } = fixture(t)
  put('.git/HEAD', 'ref: refs/heads/missing\n')

  assert.doesNotThrow(() => writeGitArtifactStamp(root))
  assert.equal(readFileSync(join(root, 'lib/source-commit.txt'), 'utf8'), '')
})
test('source changes require rebuilding', t => {
  const { root, put } = fixture(t); writeGitArtifactStamp(root); put('src/index.ts', 'changed'); assert.throws(() => verifyGitArtifacts(root), /stale or modified/)
})
test('dependency settings require rebuilding', t => {
  const { root, put } = fixture(t); writeGitArtifactStamp(root); put('pnpm-workspace.yaml', 'changed'); assert.throws(() => verifyGitArtifacts(root), /stale or modified/)
})
test('modified and extra output cannot pass the stamp', t => {
  const { root, put } = fixture(t); writeGitArtifactStamp(root); put('lib/extra.js', 'unexpected'); assert.throws(() => verifyGitArtifacts(root), /stale or modified/)
})
test('missing entry cannot be stamped as a valid build', t => {
  const { root } = fixture(t); rmSync(join(root, 'lib/client.js')); assert.throws(() => writeGitArtifactStamp(root), /Missing Git artifact/)
})
test('a source tree with no build stamp cannot pass', t => {
  const { root } = fixture(t); assert.throws(() => verifyGitArtifacts(root), /Missing Git artifact stamp/)
})

// The legacy `output` digest hashed every file under lib/ except the stamp
// itself, so it included lib/source-commit.txt. These helpers reproduce that
// old digest so a test can prove the self-reference really changed the output
// digest across a commit; the fixed implementation must NOT.
function walkLib(root, dir = 'lib') {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const rel = `${dir}/${entry.name}`
    return entry.isDirectory() ? walkLib(root, rel) : [rel]
  }).sort()
}
function legacyOutputDigest(root) {
  const hash = createHash('sha256').update('')
  for (const rel of walkLib(root)) {
    if (rel === 'lib/git-artifact-stamp.json') continue
    hash.update(rel).update('\0').update(readFileSync(join(root, rel))).update('\0')
  }
  return hash.digest('hex')
}

test('clean checkout: standard build records HEAD and two consecutive builds are stable', t => {
  const { root, put } = fixture(t)
  const sha = '1'.repeat(40)
  put('.git/HEAD', 'ref: refs/heads/main\n')
  put('.git/refs/heads/main', `${sha}\n`)

  writeGitArtifactStamp(root)
  const first = JSON.parse(readFileSync(join(root, 'lib/git-artifact-stamp.json'), 'utf8'))
  assert.equal(readFileSync(join(root, 'lib/source-commit.txt'), 'utf8'), sha)

  writeGitArtifactStamp(root)
  const second = JSON.parse(readFileSync(join(root, 'lib/git-artifact-stamp.json'), 'utf8'))

  // A clean checkout builds to the checkout's own HEAD, and rebuilding the same
  // bytes lands on the same output digest — no second commit is needed.
  assert.equal(first.output, second.output)
  assert.equal(verifyGitArtifacts(root).output, first.output)
})

test('output digest is independent of the recorded commit (the legacy digest was not)', t => {
  const { root, put } = fixture(t)
  const sha1 = '2'.repeat(40)
  const sha2 = '3'.repeat(40)
  put('.git/HEAD', 'ref: refs/heads/main\n')
  put('.git/refs/heads/main', `${sha1}\n`)

  writeGitArtifactStamp(root)
  const a = JSON.parse(readFileSync(join(root, 'lib/git-artifact-stamp.json'), 'utf8'))
  const legacyA = legacyOutputDigest(root)

  // A commit that changes no compiled bytes only moves HEAD.
  put('.git/refs/heads/main', `${sha2}\n`)
  writeGitArtifactStamp(root)
  const b = JSON.parse(readFileSync(join(root, 'lib/git-artifact-stamp.json'), 'utf8'))
  const legacyB = legacyOutputDigest(root)

  // Fixed: the output digest is the same across the commit id change...
  assert.equal(a.output, b.output)
  // ...the sidecar tracks the new HEAD...
  assert.equal(readFileSync(join(root, 'lib/source-commit.txt'), 'utf8'), sha2)
  // ...and the legacy self-referential digest is exactly the bug: it moved.
  assert.notEqual(legacyA, legacyB)
})

test('editing the commit sidecar does not invalidate the compiled-output digest', t => {
  const { root, put } = fixture(t)
  const sha = '4'.repeat(40)
  put('.git/HEAD', 'ref: refs/heads/main\n')
  put('.git/refs/heads/main', `${sha}\n`)
  writeGitArtifactStamp(root)

  // The sidecar is build bookkeeping, not compiled output; rewriting it must not
  // look like a stale build (otherwise every commit after a build would).
  put('lib/source-commit.txt', '5'.repeat(40))
  assert.doesNotThrow(() => verifyGitArtifacts(root))
})
