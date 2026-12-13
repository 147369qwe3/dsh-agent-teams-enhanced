/** Read-only scope preview; current-byte evidence is always re-read on completion. */
import { readArtifactScope, MAX_EXPANDED_ARTIFACTS } from "./artifacts.js";
import { classifyScopePath, parseScopeEntry, pathMatchesScope } from "./qg-paths.js";
import { validateContractCoherence } from "./qg-contract.js";
export async function previewTaskScope(workspace, input, signal) {
    signal?.throwIfAborted();
    const entries = [...input.inScope ?? [], ...input.outOfScope ?? [], ...input.verifyWrites ?? []].map(raw => parseScopeEntry(raw, input.scopeSyntax));
    const read = readArtifactScope(workspace, input.inScope ?? [], input.scopeSyntax);
    signal?.throwIfAborted();
    const paths = [...new Set([...read.artifacts.map(a => a.path), ...input.changedPaths ?? []])].map(path => classifyScopePath(path, input));
    const warnings = ['node_modules is excluded from artifact enumeration.', 'Preview does not grant permission or replace completion evidence.'];
    if (input.scopeSyntax === undefined) {
        const different = read.artifacts.filter(a => !(input.inScope ?? []).some(p => pathMatchesScope(a.path, p)));
        if (different.length > 0)
            warnings.push('Legacy artifact expansion includes files that the literal completion matcher does not cover; explicitly amend the contract to exact-v1 to change semantics.');
    }
    const coherence = validateContractCoherence(undefined, { scopeSyntax: input.scopeSyntax, inScope: [...input.inScope ?? []], outOfScope: [...input.outOfScope ?? []], verifyWrites: [...input.verifyWrites ?? []], deliverables: [...input.deliverables ?? []] });
    const gaps = [...read.gaps, ...read.artifacts.filter(a => a.unreadable).map(a => ({ pattern: a.path, reason: a.reason ?? 'unreadable' }))];
    return { schemaVersion: 1, syntax: input.scopeSyntax ?? 'legacy', entries, paths, coverage: { complete: gaps.length === 0 && entries.every(e => e.valid), fileCount: read.artifacts.filter(a => a.present).length, cap: MAX_EXPANDED_ARTIFACTS }, gaps, warnings: [...warnings, ...coherence.warnings], contractConflicts: coherence.conflicts, checkedAt: Date.now() };
}
