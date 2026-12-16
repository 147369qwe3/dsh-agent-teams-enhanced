/** Read-only scope preview; current-byte evidence is always re-read on completion. */
import { readArtifactScope, MAX_EXPANDED_ARTIFACTS } from './artifacts.ts'
import { classifyScopePath, parseScopeEntry, pathMatchesScope } from './qg-paths.ts'
import { validateContractCoherence } from './qg-contract.ts'
import type { ScopePreviewInput, ScopePreviewResult } from './workflow-types.ts'
import { statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * A write capability snapshots its inScope before work starts, and a directory
 * entry without a trailing slash cannot be snapshotted (`exact_directory_requires_slash`).
 * The failure used to surface only when the member was already claimed, which
 * reads as "the team is stuck". Catch it where the contract is written instead.
 */
export function directoryEntryWithoutSlash(workspace: string, entries: readonly string[]): string | undefined {
  for (const entry of entries) {
    if (entry === '' || entry.endsWith('/') || entry.includes('*')) continue
    const absolute = entry.startsWith('/') || /^[A-Za-z]:[\\/]/.test(entry) ? entry : join(workspace, entry)
    try {
      if (statSync(absolute).isDirectory()) return entry
    } catch {
      // An absent path is a different (also reported) problem; leave it alone.
    }
  }
  return undefined
}

export async function previewTaskScope(workspace: string, input: ScopePreviewInput, signal?: AbortSignal): Promise<ScopePreviewResult> {
  signal?.throwIfAborted()
  const entries = [...input.inScope ?? [], ...input.outOfScope ?? [], ...input.verifyWrites ?? []].map(raw => parseScopeEntry(raw, input.scopeSyntax))
  const read = readArtifactScope(workspace, input.inScope ?? [], input.scopeSyntax)
  signal?.throwIfAborted()
  const paths = [...new Set([...read.artifacts.map(a => a.path), ...input.changedPaths ?? []])].map(path => classifyScopePath(path, input))
  const warnings = ['node_modules is excluded from artifact enumeration.', 'Preview does not grant permission or replace completion evidence.']
  if (input.scopeSyntax === undefined) {
    const different = read.artifacts.filter(a => !(input.inScope ?? []).some(p => pathMatchesScope(a.path, p)))
    if (different.length > 0) warnings.push('Legacy artifact expansion includes files that the literal completion matcher does not cover; explicitly amend the contract to exact-v1 to change semantics.')
  }
  const coherence = validateContractCoherence(undefined, { scopeSyntax: input.scopeSyntax, inScope: [...input.inScope ?? []], outOfScope: [...input.outOfScope ?? []], verifyWrites: [...input.verifyWrites ?? []], deliverables: [...input.deliverables ?? []] })
  const gaps = [...read.gaps, ...read.artifacts.filter(a => a.unreadable).map(a => ({ pattern: a.path, reason: a.reason ?? 'unreadable' }))]
  return { schemaVersion: 1, syntax: input.scopeSyntax ?? 'legacy', entries, paths, coverage: { complete: gaps.length === 0 && entries.every(e => e.valid), fileCount: read.artifacts.filter(a => a.present).length, cap: MAX_EXPANDED_ARTIFACTS }, gaps, warnings: [...warnings, ...coherence.warnings], contractConflicts: coherence.conflicts, checkedAt: Date.now() }
}
