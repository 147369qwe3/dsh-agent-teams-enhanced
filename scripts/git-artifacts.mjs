/** Record and verify source/build-output digests for script-free Git installation. */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const STAMP = 'lib/git-artifact-stamp.json'
// Build-time commit sidecar: the commit id this copy was built from, written
// next to the compiled module so the running plugin can report it without a
// `.git` directory, a git process, or a network call.
const SOURCE_COMMIT = 'lib/source-commit.txt'
const COMMIT_ID = /^[0-9a-f]{40}$/u
const REQUIRED = ['lib/index.js', 'lib/client.js', 'lib/types/index.d.ts', 'lib/types/client/index.d.ts']
const CONFIG = ['tsconfig.json', 'tsconfig.client.json', 'tsdown.config.ts', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'scripts/clean-build.mjs', 'scripts/git-artifacts.mjs']
function files(root, directory) {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = `${directory}/${entry.name}`
    if (entry.isDirectory()) return files(root, path)
    if (!entry.isFile()) throw new Error(`Unsupported build input/output: ${path}`)
    return [path]
  }).sort()
}
function digest(root, paths, prefix = '') {
  const hash = createHash('sha256').update(prefix)
  for (const path of [...paths].sort()) hash.update(path).update('\0').update(readFileSync(join(root, path))).update('\0')
  return hash.digest('hex')
}
/**
 * The directory holding this workspace's git metadata, or `undefined`.
 * A worktree keeps `.git` as a file (`gitdir: <path>`) instead of a directory,
 * so both shapes are resolved here; the build never spawns `git`.
 */
function gitDirOf(root) {
  const dotGit = join(root, '.git')
  let stats
  try {
    stats = statSync(dotGit)
  } catch {
    return undefined
  }
  if (stats.isDirectory()) return dotGit
  try {
    const pointer = readFileSync(dotGit, 'utf8').trim()
    const target = /^gitdir:\s*(.+)$/u.exec(pointer)?.[1]
    return target === undefined ? undefined : resolve(root, target)
  } catch {
    return undefined
  }
}

/**
 * Does `ref` name a path git itself would accept? `HEAD` is repository input
 * that becomes a path here, so an absolute name, a `..` component, a control
 * character, or a forbidden ref character is rejected instead of read.
 */
function isSafeRef(ref) {
  if (ref === '' || ref.startsWith('/') || ref.includes('..') || ref.includes('@{')) return false
  // Control characters are exactly what git forbids in a ref, so they are
  // matched on purpose rather than escaped away.
  if (/[\u0000-\u001f\u007f\\~^:?*[\] ]/u.test(ref)) return false
  return ref.split('/').every(part =>
    part !== '' && part !== '.' && part !== '..' && !part.startsWith('.') && !part.endsWith('.'))
}

/** Resolve one ref from a loose file or `packed-refs`, without invoking git. */
function readRef(commonDir, ref) {
  try {
    const sha = readFileSync(join(commonDir, ...ref.split('/')), 'utf8').trim()
    if (COMMIT_ID.test(sha)) return sha
  } catch {
    // Not a loose ref; packed refs are next.
  }
  try {
    for (const line of readFileSync(join(commonDir, 'packed-refs'), 'utf8').split('\n')) {
      const parts = line.trim().split(/\s+/u)
      if (parts.length === 2 && parts[1] === ref && COMMIT_ID.test(parts[0])) return parts[0]
    }
  } catch {
    // No packed-refs file: nothing else can resolve the ref.
  }
  return undefined
}

/**
 * Resolve the repository HEAD to a 40-character lowercase commit id using file
 * reads only. `undefined` means "not resolvable" (no `.git`, a malformed HEAD,
 * an illegal ref, an unreadable file): the build must not guess.
 */
export function readHeadCommit(root) {
  const gitDir = gitDirOf(root)
  if (gitDir === undefined) return undefined
  let head
  try {
    head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim()
  } catch {
    return undefined
  }
  if (COMMIT_ID.test(head)) return head
  const ref = /^ref:\s*(.+)$/u.exec(head)?.[1]
  if (ref === undefined || !isSafeRef(ref)) return undefined
  // A linked worktree's refs and packed-refs live in the main repository,
  // named by the worktree's `commondir` file.
  let commonDir = gitDir
  try {
    const pointer = readFileSync(join(gitDir, 'commondir'), 'utf8').trim()
    commonDir = resolve(gitDir, pointer)
  } catch {
    // An ordinary repository keeps everything under `.git`.
  }
  return readRef(commonDir, ref)
}

/**
 * Write the build-time commit sidecar. When HEAD is not resolvable the file is
 * written empty rather than skipped: an installed copy must report "no build
 * commit" (`null`) instead of keeping a commit id from an earlier build.
 *
 * A tree without `lib/` has no compiled output, no earlier sidecar to outlive,
 * and no directory to write into; the required-file check that follows raises
 * the actionable `Missing Git artifact` error, so nothing is created here.
 */
export function writeSourceCommit(root) {
  const commit = readHeadCommit(root)
  const target = join(root, SOURCE_COMMIT)
  if (!existsSync(dirname(target))) return commit
  writeFileSync(target, commit === undefined ? '' : commit)
  return commit
}

function current(root) {
  for (const path of REQUIRED) if (!existsSync(join(root, path))) throw new Error(`Missing Git artifact: ${path}; run pnpm build`)
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const settings = JSON.stringify({ name: pkg.name, version: pkg.version, type: pkg.type, exports: pkg.exports, devDependencies: pkg.devDependencies, dependencies: pkg.dependencies, build: pkg.scripts?.build })
  // The stamp describes the build to the running plugin (status reports
  // "Build: <version> (built <builtAt>)"), so it carries the version and the
  // moment of the build next to the digests.
  //
  // Two files under `lib/` are build bookkeeping rather than compiled output,
  // and both are excluded from the `output` digest:
  //
  // - `lib/git-artifact-stamp.json` (STAMP): hashing it would mean hashing the
  //   previous build's bytes while about to replace them, and `builtAt` would
  //   rewrite the digest on every rebuild. `builtAt` stays out of
  //   `verifyGitArtifacts()`'s comparison for the same reason — a rebuild that
  //   only moves the clock is not a stale artifact.
  // - `lib/source-commit.txt` (SOURCE_COMMIT): the commit id the build
  //   recorded. Excluding it is what makes `output` reproducible. If it were
  //   included, the digest would be self-referential: every commit moves HEAD,
  //   the next build rewrites the sidecar, that rewrite changes `output`, and
  //   moving `output` forces yet another commit to re-record the digest — a
  //   circular commit loop that can never settle. The sidecar still records the
  //   build's HEAD as a separate fact (see `writeSourceCommit`), and a
  //   hand-edited sidecar is still reported by `doctor` as `buildCommit`, but it
  //   is deliberately not folded into the compiled-output digest.
  //
  // With both excluded, `output` covers only the compiled bytes, so it stays
  // identical across a commit that changes no source — the recorded commit and
  // the digest no longer chase each other.
  const OUTPUT_BOOKKEEPING = new Set([STAMP, SOURCE_COMMIT])
  return {
    schema: 1,
    source: digest(root, [...files(root, 'src'), ...CONFIG], settings),
    output: digest(root, files(root, 'lib').filter(path => !OUTPUT_BOOKKEEPING.has(path))),
    version: pkg.version,
    builtAt: new Date().toISOString(),
  }
}
export function writeGitArtifactStamp(root) {
  // Record the commit before writing the stamp so a build that fails while
  // writing the stamp still leaves a truthful commit next to the compiled
  // bytes. The sidecar is no longer part of `output` (see `current`), so this
  // ordering is for that failure case only, not a digest dependency.
  writeSourceCommit(root)
  writeFileSync(join(root, STAMP), JSON.stringify(current(root), null, 2) + '\n')
}
export function verifyGitArtifacts(root) {
  if (!existsSync(join(root, STAMP))) throw new Error('Missing Git artifact stamp; run pnpm build')
  const saved = JSON.parse(readFileSync(join(root, STAMP), 'utf8'))
  const actual = current(root)
  // A stamp from another build carries another version, so a version mismatch
  // is a hard failure that names both sides; `builtAt` stays out of the
  // comparison (a rebuild that only moves the clock is not a stale artifact).
  if (typeof saved.version !== 'string') {
    throw new Error('Git artifact stamp has no version recorded; run pnpm build to rewrite it')
  }
  if (saved.version !== actual.version) {
    throw new Error(`build stamp version ${saved.version} does not match package.json version ${actual.version}; run pnpm build`)
  }
  if (saved.schema !== actual.schema || saved.source !== actual.source || saved.output !== actual.output) {
    throw new Error('Git artifacts are stale or modified; run pnpm build and include lib/ with the source changes')
  }
  return actual
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  if (process.argv[2] === '--write') writeGitArtifactStamp(root)
  else { verifyGitArtifacts(root); console.log('Git artifacts match source and build settings.') }
}
