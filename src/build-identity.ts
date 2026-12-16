/**
 * Runtime build identity: which version of this plugin is actually loaded, and
 * when those bytes were built.
 *
 * `pnpm build` writes the answer next to the compiled module (see
 * `scripts/git-artifacts.mjs`), so an installed copy can say what it is without
 * a `git` call, a network round trip, or a comparison against the workspace.
 * That is the gap this closes: a profile can resolve a stale copy through a
 * junction and every surface still looks healthy.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export interface BuildIdentity {
  readonly version: string
  readonly builtAt: string
  readonly source: string
  readonly output: string
}

/**
 * The degraded identity. `agent_teams_status` reads this on its own render
 * path, so a missing, unreadable, or malformed stamp must downgrade to
 * `unknown` instead of failing the status call.
 */
const UNKNOWN: BuildIdentity = {
  version: 'unknown',
  builtAt: 'unknown',
  source: 'unknown',
  output: 'unknown',
}

function field(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' ? value : undefined
}

/**
 * Read the build stamp written next to this module.
 *
 * Never throws: a missing file, invalid JSON, a non-object payload, or any
 * missing/non-string field all return the four `unknown` fields. One call reads
 * the file once; there is no caching, no `git` invocation, and no network.
 */
export function readBuildIdentity(): BuildIdentity {
  try {
    // `new URL('./…', import.meta.url)` resolves against the compiled module, so
    // `lib/build-identity.js` finds `lib/git-artifact-stamp.json` (the host build
    // keeps `import.meta.url` intact; tsdown only bundles the client half).
    const path = fileURLToPath(new URL('./git-artifact-stamp.json', import.meta.url))
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return UNKNOWN
    const record = parsed as Record<string, unknown>
    const version = field(record, 'version')
    const builtAt = field(record, 'builtAt')
    const source = field(record, 'source')
    const output = field(record, 'output')
    if (version === undefined || builtAt === undefined || source === undefined || output === undefined) return UNKNOWN
    return { version, builtAt, source, output }
  } catch {
    return UNKNOWN
  }
}