/**
 * Test-only ESM loader for `scripts/verify-events.mjs` (#140).
 *
 * The event write-protection regression must prove what happens when the
 * *running* harness does not know the `agent-teams/*` vocabulary yet. Pinning
 * that with the installed `@deepseek-ai/dsh-session` package would make the
 * suite depend on whichever harness version happens to be linked, so instead
 * this loader short-circuits the bare specifier and substitutes a stub that
 * exposes exactly the three event types upstream declared.
 *
 * The stub is intentionally minimal: `lib/events.js` is the only module that
 * reads `KNOWN_SESSION_EVENT_TYPES`, and it reads it through a namespace
 * import, so no other export is needed. Keep the set in sync with upstream's
 * `scripts/mock-dsh-session-loader.mjs` stub.
 */
const SESSION_SPECIFIER = '@deepseek-ai/dsh-session'

const STUB_SOURCE = [
  'export const KNOWN_SESSION_EVENT_TYPES = new Set([',
  "  'agent/created',",
  "  'tool-workflow/run-started',",
  "  'tool-workflow/run-completed',",
  '])',
  '',
].join('\n')

export async function resolve(specifier, context, nextResolve) {
  if (specifier === SESSION_SPECIFIER) {
    return { url: 'mock:dsh-session', shortCircuit: true }
  }
  return nextResolve(specifier, context)
}

export async function load(url, context, nextLoad) {
  if (url === 'mock:dsh-session') {
    return { format: 'module', source: STUB_SOURCE, shortCircuit: true }
  }
  return nextLoad(url, context)
}
