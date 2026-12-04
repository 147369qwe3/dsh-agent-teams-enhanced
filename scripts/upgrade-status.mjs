/** Read-only release visibility. Registry discovery never adds a host to the tested matrix. */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { compareHostVersions, policy, requiredHostPeers, validatePolicy } from './compatibility.mjs'

/**
 * This checkout's own package name.
 *
 * `inspectUpgradeStatus` answers "does the manifest in front of me declare
 * support for the host channels?" — the manifest is this build's, so the
 * identity it must match is this build's. Reading it from the manifest instead
 * of a literal is what lets a renamed fork run the same check; a literal would
 * silently pass the *upstream* package and reject the fork, which is the
 * mis-attribution this check exists to prevent.
 */
const LOCAL_PACKAGE_NAME = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).name

/**
 * The published package this repository's release channel belongs to.
 *
 * Stated explicitly because it is a *different* package from this build: the
 * local fork is `private` and is never published, so the only registry release
 * worth reading is the upstream sibling it derives from. Keeping the path and
 * the expected identity in one object means a request for that package can only
 * be validated against that package's own name.
 */
export const PUBLISHED_PACKAGE = Object.freeze({
  name: '@nanmicoder/dsh-agent-teams',
  latestPath: '@nanmicoder%2Fdsh-agent-teams/latest',
  role: 'upstream release this build derives from; this build is never published',
})

/**
 * Exact release identity, split by what the value describes.
 *
 * A *host* channel is always an upstream Harness release: alpha, beta or rc.
 * A *plugin* version additionally allows `enhanced`, because this build's own
 * manifest is `0.1.30-enhanced.1` — a local layer over a released upstream
 * version. Folding the two into one pattern would either reject this checkout's
 * own manifest (the hardcoded-identity bug) or start accepting invented host
 * tags. Both sets stay closed: anything else is unrecognised, not free-form.
 */
const HOST_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.(0|[1-9]\d*))?$/
const PLUGIN_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:alpha|beta|rc|enhanced)\.(0|[1-9]\d*))?$/
const exactVersion = value => typeof value === 'string' && HOST_VERSION.test(value) && value.trim() === value
const exactPluginVersion = value => typeof value === 'string' && PLUGIN_VERSION.test(value) && value.trim() === value

// Understands the current `>=x` engines.dsh and `*` peers, and the exact lists of releases
// up to 0.1.27. Anything else requires review instead of a guessed semver answer.
function parseDeclaration(value) {
  if (typeof value !== 'string') return undefined
  if (value === '*') return () => true
  const lower = /^>=(\S+)$/.exec(value)
  if (lower && exactVersion(lower[1])) return version => compareHostVersions(version, lower[1]) >= 0
  const versions = value.split('||').map(v => v.trim())
  if (!versions.every(exactVersion) || new Set(versions).size !== versions.length) return undefined
  return version => versions.includes(version)
}

/**
 * Compare a plugin manifest's declarations with the host channels.
 *
 * `expectedName` defaults to this checkout's own package name, because the
 * manifest a caller hands in is normally its own. The registry probe passes
 * `PUBLISHED_PACKAGE.name` explicitly: it reads a *different* package from npm,
 * and a single shared literal would let one of the two silently accept the
 * other's manifest — the identity drift that made a renamed fork report
 * "registry plugin identity mismatch" against its own manifest.
 */
export function inspectUpgradeStatus({ hostTags, pluginManifest, expectedName = LOCAL_PACKAGE_NAME }, support = policy) {
  const supported = validatePolicy(support)
  if (typeof expectedName !== 'string' || expectedName === '') throw new Error('Expected plugin name is required')
  if (!hostTags || !exactVersion(hostTags.latest)
      || !exactVersion(hostTags.next)) throw new Error('Registry must return exact latest/next host identities')
  if (pluginManifest?.name !== expectedName) {
    throw new Error(`Registry plugin identity mismatch: expected ${expectedName}, received ${JSON.stringify(pluginManifest?.name)}`)
  }
  if (!exactPluginVersion(pluginManifest.version)) {
    throw new Error(`Unrecognised plugin version: ${JSON.stringify(pluginManifest.version)}`)
  }
  const channels = Object.fromEntries(['latest', 'next'].filter(tag => hostTags[tag]).map(tag => [tag, hostTags[tag]]))
  const unverifiedChannels = Object.entries(channels).filter(([, version]) => !supported.includes(version)).map(([channel, version]) => ({ channel, version }))
  const fields = Object.hasOwn(pluginManifest.engines ?? {}, 'dsh')
    ? { 'engines.dsh': pluginManifest.engines.dsh }
    : Object.fromEntries([
      ...requiredHostPeers.filter(name => name.startsWith('@deepseek-ai/dsh-')),
      ...Object.keys(pluginManifest.peerDependencies ?? {}).filter(name => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')),
    ].map(name => [name, pluginManifest.peerDependencies?.[name]]))
  const declarations = Object.entries(fields).map(([name, value]) => ({ name, accepts: parseDeclaration(value) }))
  const unrecognizedDeclarations = declarations.filter(({ accepts }) => !accepts).map(({ name }) => name)
  const accepted = version => declarations.every(({ accepts }) => accepts(version))
  // Users on these host channels cannot install the published plugin at all.
  const blockedChannels = unrecognizedDeclarations.length ? null
    : Object.entries(channels).filter(([, version]) => !accepted(version)).map(([channel, version]) => ({ channel, version }))
  const unpublishedSupport = unrecognizedDeclarations.length ? null : supported.filter(version => !accepted(version))
  return {
    needsAttention: unverifiedChannels.length > 0 || unrecognizedDeclarations.length > 0 || blockedChannels?.length > 0 || unpublishedSupport?.length > 0,
    hostChannels: channels,
    pluginName: expectedName, pluginChannel: 'latest', pluginVersion: pluginManifest.version,
    blockedChannels, unverifiedChannels, unpublishedSupport, unrecognizedDeclarations,
    limits: ['Compares declarations only; does not prove runtime compatibility or publish anything.', 'Checks host latest/next and plugin latest; other tags and untagged releases require an explicit audit.'],
  }
}

export async function fetchUpgradeStatus(fetcher = fetch, support = policy, published = PUBLISHED_PACKAGE) {
  if (published?.name !== PUBLISHED_PACKAGE.name || published?.latestPath !== PUBLISHED_PACKAGE.latestPath) {
    throw new Error('Only the declared upstream release can be probed; this build is never published')
  }
  async function read(path) {
    const response = await fetcher(`https://registry.npmjs.org/${path}`, { signal: AbortSignal.timeout(30000) })
    if (!response.ok) throw new Error(`Registry request failed: ${path}: HTTP ${response.status}`)
    return response.json()
  }
  const [hostTags, pluginManifest] = await Promise.all([
    read('-/package/@deepseek-ai%2Fdsh/dist-tags'),
    read(PUBLISHED_PACKAGE.latestPath),
  ])
  return inspectUpgradeStatus({ hostTags, pluginManifest, expectedName: PUBLISHED_PACKAGE.name }, support)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw new Error('Usage: node scripts/upgrade-status.mjs')
  const result = await fetchUpgradeStatus()
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), ...result }, null, 2))
  process.exitCode = result.needsAttention ? 1 : 0
}
