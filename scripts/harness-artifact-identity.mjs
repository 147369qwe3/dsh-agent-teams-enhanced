/**
 * Artifact identity for the real-provider benchmark.
 *
 * The benchmark compares two tarballs: a baseline (the released upstream build)
 * and a candidate (this build). They legitimately carry *different* package
 * names, so a single hardcoded name cannot describe both — it either rejects the
 * candidate or accepts a third, unrelated package. These helpers take the pair
 * of acceptable names explicitly and keep "wrong artifact identity" a real
 * rejection: anything outside the pair still fails.
 */
import { readFileSync } from 'node:fs'

/** Package this build derives from; a baseline artifact is genuinely this one. */
export const UPSTREAM_PACKAGE_NAME = '@nanmicoder/dsh-agent-teams'

/** Host row id this build inserts; the upstream build uses its own row. */
export const LOCAL_ROW_ID = 'agent-teams-enhanced'
export const UPSTREAM_ROW_ID = 'agent-teams'

/** The checkout's own manifest is the other name that may appear as a candidate. */
export function localPackageName(root = new URL('../', import.meta.url)) {
  return JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).name
}

/**
 * Names a benchmark artifact may legitimately carry, in acceptance order.
 *
 * `localName` is passed in rather than re-read so a caller (and a test) can pin
 * the pair without touching disk.
 */
export function acceptedArtifactNames(localName) {
  if (typeof localName !== 'string' || localName === '') throw Error('A local package name is required')
  return [...new Set([localName, UPSTREAM_PACKAGE_NAME])]
}

/** Scope directory a package lives under, e.g. `@local` for `@local/thing`. */
export function scopeDirectory(packageName) {
  if (typeof packageName !== 'string' || packageName === '') throw Error('A package name is required')
  const slash = packageName.indexOf('/')
  if (!packageName.startsWith('@') || slash === -1) throw Error(`${packageName} is not a scoped package name`)
  return packageName.slice(0, slash)
}

/** Row id a build of this name patches; `undefined` for names neither build uses. */
export function rowIdFor(packageName, localName) {
  if (packageName === localName) return LOCAL_ROW_ID
  if (packageName === UPSTREAM_PACKAGE_NAME) return UPSTREAM_ROW_ID
  return undefined
}

/**
 * Default state directory a build writes its teams under.
 *
 * Mirrors each build's own manifest default; passed explicitly into the
 * benchmark patch so a run never lands in the other build's state tree.
 */
export function defaultStateDirFor(packageName, localName) {
  if (packageName === localName) return '.agent-teams-enhanced'
  if (packageName === UPSTREAM_PACKAGE_NAME) return '.agent-teams'
  throw Error(`No default state directory is known for ${packageName}`)
}

/**
 * Validate an extracted artifact and describe where it must be linked.
 *
 * Throws for anything outside the accepted pair, naming the offending value and
 * the pair it was measured against, so a wrong tarball fails at extraction
 * instead of producing a benchmark that silently measures another plugin.
 */
export function artifactIdentity(manifest, localName) {
  const accepted = acceptedArtifactNames(localName)
  const name = manifest?.name
  if (!accepted.includes(name)) {
    throw Error(`Wrong artifact identity: ${JSON.stringify(name)} is not ${accepted.join(' or ')}`)
  }
  const rowId = rowIdFor(name, localName)
  if (!rowId) throw Error(`Wrong artifact identity: no host row is known for ${name}`)
  return { name, rowId, scope: scopeDirectory(name), version: manifest.version }
}
