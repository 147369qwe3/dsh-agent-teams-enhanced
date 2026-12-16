import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  checkReadmeVersions,
  decodeUtf8Strict,
  findPinnedInstallVersions,
  findShieldVersionBadges,
  findStaleVersionReferences,
  publishedVersions,
} from './readme-version.mjs'

const KNOWN = ['0.1.17', '0.1.19', '0.1.20']
// The fork keeps its own install specifier; the checks must follow it rather
// than a literal, otherwise a rename silently disables this whole gate.
const NAME = '@local/dsh-agent-teams-enhanced'

test('a README that still names an older plugin version is rejected', () => {
  const markdown = `Install with \`dsh plugin add ${NAME}@0.1.17\`.`
  const problems = checkReadmeVersions({ version: '0.1.20', known: KNOWN, files: { 'README.md': markdown } })
  assert.ok(
    problems.includes(`README.md pins ${NAME}@0.1.17 but the package is 0.1.20`),
    `expected a pinned-install problem, got ${JSON.stringify(problems)}`
  )
})

test('an older version left in prose is rejected even without an install command', () => {
  const markdown = 'The npm `latest` tag points to `0.1.17` on a fresh profile.'
  assert.deepEqual(
    findStaleVersionReferences(markdown, '0.1.20', KNOWN).map(stale => stale.version),
    ['0.1.17']
  )
})

test('older versions stay reachable through their release-notes links', () => {
  const markdown = [
    'See [v0.1.19](./release-notes/v0.1.19.md) for the previous release.',
    'See [0.1.17](./release-notes/v0.1.17.md) for an older one.',
    'See [release verification](./docs/releases/v0.1.19/README.md) for the evidence.',
  ].join('\n')
  assert.deepEqual(findStaleVersionReferences(markdown, '0.1.20', KNOWN), [])
})

test('a shorter version does not match inside a longer prerelease', () => {
  const markdown = 'Recommended host: DeepSeek Harness `0.1.5-rc.1`, plus `0.1.2-alpha.5` and `0.1.2-alpha.2`.'
  assert.deepEqual(findStaleVersionReferences(markdown, '0.1.20', ['0.1.5', '0.1.2', ...KNOWN]), [])
})

test('install commands are extracted regardless of version', () => {
  const markdown = `add --save-exact ${NAME}@0.1.16 and ${NAME}@0.1.20`
  assert.deepEqual(findPinnedInstallVersions(markdown), ['0.1.16', '0.1.20'])
})

test('latest updates are allowed while stale pins and undeclared channels remain rejected', () => {
  const check = spec => checkReadmeVersions({
    version: '0.1.20', known: KNOWN,
    files: { 'README.md': `dsh plugin add ${NAME}@${spec}` },
  })
  assert.deepEqual(check('latest'), [])
  assert.ok(check('0.1.19').length > 0)
  assert.ok(check('next').length > 0)
})

test('the upstream specifier is no longer what the gate looks for', () => {
  const upstream = 'dsh plugin add @nanmicoder/dsh-agent-teams@0.1.17'
  assert.deepEqual(findPinnedInstallVersions(upstream), [])
})

test('a fork prerelease is not mistaken for the upstream version it derives from', () => {
  // `0.1.30-enhanced.1` contains `0.1.30`; the whole-version guard must not
  // flag the fork's own README for naming its base release.
  const markdown = `This build is ${NAME}@0.1.30-enhanced.1, derived from AgentTeams 0.1.30.`
  assert.deepEqual(findStaleVersionReferences(markdown, '0.1.30-enhanced.1', ['0.1.30']), [])
  assert.deepEqual(findPinnedInstallVersions(markdown), ['0.1.30-enhanced.1'])
})

test('published versions come from the release notes themselves', () => {
  const known = publishedVersions(fileURLToPath(new URL('../release-notes', import.meta.url)))
  assert.ok(known.includes('0.1.18') && known.includes('0.1.16-rc.2'), known.join(', '))
})

test('a README damaged by a wrong-encoding write is rejected before it is parsed', () => {
  // `readFileSync(..., 'utf8')` never throws on bad bytes, so the version checks
  // below cannot see encoding damage. The 2026-12-16 incident wrote 186 U+FFFD
  // into README_ZH.md and `pnpm verify` stayed green. Both shapes must be caught:
  // bytes that are invalid UTF-8, and bytes that are a literal U+FFFD.
  assert.equal(decodeUtf8Strict(Buffer.from('安装向导', 'utf8'), 'README_ZH.md'), '安装向导')
  assert.throws(() => decodeUtf8Strict(Buffer.from([0x8b, 0x8a]), 'README_ZH.md'), /README_ZH\.md is not valid UTF-8/)
  assert.throws(
    () => decodeUtf8Strict(Buffer.from([0x41, 0xef, 0xbf, 0xbd, 0x42]), 'README.md'),
    /README\.md contains 1 U\+FFFD replacement character/
  )
})

test('the checked-in READMEs match the package version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const files = Object.fromEntries(
    ['README.md', 'README_ZH.md'].map(name => [name, readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')])
  )
  const known = publishedVersions(fileURLToPath(new URL('../release-notes', import.meta.url)))
  assert.deepEqual(checkReadmeVersions({ version: pkg.version, known, files }), [])
})

test('a stale version badge is caught even though it encodes the hyphen as a double hyphen', () => {
  // The badge URL spells `0.1.30-enhanced.24` as `0.1.30--enhanced.24`, which is
  // not a substring of the package version, so the prose check alone misses it.
  const markdown = '<img src="https://img.shields.io/badge/version-0.1.30--enhanced.24-5B4CF0?style=flat-square" alt="Version 0.1.30-enhanced.27">'
  assert.deepEqual(findShieldVersionBadges(markdown), [
    { encoded: '0.1.30--enhanced.24', version: '0.1.30-enhanced.24' }
  ])
  const problems = checkReadmeVersions({
    version: '0.1.30-enhanced.27',
    known: ['0.1.30-enhanced.24'],
    files: { 'README.md': markdown },
  })
  assert.ok(
    problems.some(problem => problem.startsWith('README.md version badge reads 0.1.30-enhanced.24')),
    `expected a badge problem, got ${JSON.stringify(problems)}`
  )
})
