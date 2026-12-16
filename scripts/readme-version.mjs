import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

// npm writes a package's README into the tarball at publish time and offers no way
// to update it afterwards, so a README that still names an older plugin version is
// only fixable by cutting another release. Catch it before the tag is pushed.

const README_FILES = ['README.md', 'README_ZH.md']

// Node's `utf8` decoder never fails: it substitutes U+FFFD for every byte sequence
// it cannot decode, so a README damaged by a wrong-encoding write still parses and
// still passes every check below. On 2026-12-16 a shell-redirect write left 186 of
// those in README_ZH.md and `pnpm verify` stayed green, which is the whole reason
// this guard exists. Decode the bytes strictly, and treat a literal U+FFFD in the
// file as damage too: a file that already lost characters encodes as valid UTF-8.
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true })

export function decodeUtf8Strict(bytes, label = 'file') {
  let text
  try {
    text = UTF8_STRICT.decode(bytes)
  } catch {
    throw new Error(`${label} is not valid UTF-8`)
  }
  const damaged = (text.match(/\uFFFD/g) ?? []).length
  if (damaged > 0) {
    throw new Error(`${label} contains ${damaged} U+FFFD replacement character(s), so characters were lost to a bad encoding write`)
  }
  return text
}

// The package may be renamed (this fork was), so the install specifier is read
// from the manifest instead of a literal. A stale literal here would silently
// stop matching the README and let a wrong pin through.
const PACKAGE_NAME = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8')
).name

// A README may name only the version being released. Older plugin versions stay
// reachable through their own release-notes links, which every check strips first.
function stripReleaseNoteLinks(markdown) {
  return markdown.replace(/\[[^\]]*\]\([^)]*release-notes\/v[0-9A-Za-z.-]+\.md[^)]*\)/g, '')
}

function escapeForRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function publishedVersions(notesDirectory) {
  return readdirSync(notesDirectory)
    .map(name => /^v(.+)\.md$/.exec(name)?.[1])
    .filter(Boolean)
    .sort()
}

export function findStaleVersionReferences(markdown, version, known) {
  const body = stripReleaseNoteLinks(markdown)
  const stale = []
  for (const candidate of known) {
    if (candidate === version) continue
    // Match whole versions only: `0.1.5` must not be found inside `0.1.5-rc.1`.
    const pattern = new RegExp(`(?<![0-9A-Za-z.-])${escapeForRegExp(candidate)}(?![0-9A-Za-z.-])`, 'g')
    for (const match of body.matchAll(pattern)) {
      stale.push({ version: candidate, index: match.index })
    }
  }
  return stale
}

export function findPinnedInstallVersions(markdown, packageName = PACKAGE_NAME) {
  const pattern = new RegExp(`${escapeForRegExp(packageName)}@([0-9A-Za-z.-]+)`, 'g')
  return [...markdown.matchAll(pattern)].map(match => match[1])
}

// The version badge encodes a hyphen as a doubled hyphen (`0.1.30--enhanced.27`),
// so a stale badge URL is invisible to the plain version match: `0.1.30--enhanced.24`
// simply does not contain the string `0.1.30-enhanced.24`. The badge is also the
// first thing a reader sees, so it must be checked on its own terms.
export function findShieldVersionBadges(markdown) {
  const pattern = /img\.shields\.io\/badge\/version-([^?"')\s]+)/g
  return [...markdown.matchAll(pattern)].map(match => {
    const encoded = match[1].replace(/-[0-9A-Fa-f]{3,8}$/, '')
    return { encoded, version: encoded.replace(/--/g, '-') }
  })
}

export function checkReadmeVersions({ version, known, files, packageName = PACKAGE_NAME }) {
  const problems = []
  for (const [name, markdown] of Object.entries(files)) {
    for (const stale of findStaleVersionReferences(markdown, version, known)) {
      problems.push(`${name} still names ${stale.version} outside a release-notes link`)
    }
    for (const pinned of findPinnedInstallVersions(markdown, packageName)) {
      // The stable channel requests an update without pinning a numeric version.
      if (pinned !== version && pinned !== 'latest') {
        problems.push(`${name} pins ${packageName}@${pinned} but the package is ${version}`)
      }
    }
    for (const badge of findShieldVersionBadges(markdown)) {
      if (badge.version !== version) {
        problems.push(`${name} version badge reads ${badge.version} (encoded ${badge.encoded}) but the package is ${version}`)
      }
    }
  }
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const notesDirectory = fileURLToPath(new URL('../release-notes', import.meta.url))
  let files
  try {
    files = Object.fromEntries(
      README_FILES.map(name => [name, decodeUtf8Strict(readFileSync(new URL(`../${name}`, import.meta.url)), name)])
    )
  } catch (error) {
    console.error(`README encoding check failed: ${error.message}`)
    console.error('Rewrite the file from a UTF-8 source with an editor or `node` fs, never with shell redirection.')
    process.exit(1)
  }
  const problems = checkReadmeVersions({
    version: pkg.version,
    known: publishedVersions(notesDirectory),
    files
  })
  if (problems.length > 0) {
    console.error(`README version check failed for ${pkg.version}:`)
    for (const problem of problems) console.error(`  - ${problem}`)
    console.error('Sync the README version references with package.json, or move old versions into release-notes links.')
    process.exit(1)
  }
  console.log(`README version references match ${pkg.version}`)
}
