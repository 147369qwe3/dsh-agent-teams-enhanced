/** Record and verify source/build-output digests for script-free Git installation. */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const STAMP = 'lib/git-artifact-stamp.json'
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
function current(root) {
  for (const path of REQUIRED) if (!existsSync(join(root, path))) throw new Error(`Missing Git artifact: ${path}; run pnpm build`)
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const settings = JSON.stringify({ name: pkg.name, version: pkg.version, type: pkg.type, exports: pkg.exports, devDependencies: pkg.devDependencies, dependencies: pkg.dependencies, build: pkg.scripts?.build })
  // The stamp describes the build to the running plugin (status reports
  // "Build: <version> (built <builtAt>)"), so it carries the version and the
  // moment of the build next to the digests.
  //
  // The stamp file itself is excluded from the `output` digest: otherwise the
  // stamp would have to hash the bytes it is about to write, and adding
  // `builtAt` would make every rebuild rewrite the digest it was hashed into.
  // `builtAt` must stay out of `verifyGitArtifacts()`'s comparison for the same
  // reason — a rebuild that only moves the clock is not a stale artifact.
  return {
    schema: 1,
    source: digest(root, [...files(root, 'src'), ...CONFIG], settings),
    output: digest(root, files(root, 'lib').filter(path => path !== STAMP)),
    version: pkg.version,
    builtAt: new Date().toISOString(),
  }
}
export function writeGitArtifactStamp(root) {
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
