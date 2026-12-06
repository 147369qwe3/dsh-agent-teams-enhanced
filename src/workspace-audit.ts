/**
 * The single workspace audit shared by every surface that reports a delivery
 * or quality-loop conclusion.
 *
 * `agent_teams_status`, the activity-panel route and any Web API consumer must
 * read the same current bytes: if only one of them compared recorded verdicts
 * against the workspace, the other would keep advertising a passing gate over
 * a revision no review ever saw (issue #161).
 *
 * The audit consumes the artifact reader's *complete* result — digests, the
 * enumeration gaps and unreadable paths — because a partial read must never
 * look like a clean one: a scope that outgrew its cap after the review would
 * otherwise be reported as fully verified.
 * @module dsh-agent-teams/workspace-audit
 */

import { MAX_EXPANDED_ARTIFACTS, readArtifactScopes } from './artifacts.ts'
import { deliveryArtifactPaths, deliveryScopePatterns } from './quality-gates.ts'
import type { DeliveryAudit } from './quality-gates.ts'
import type { ArtifactDigest, ArtifactScopeGap, TeamState } from './types.ts'

/**
 * Split one accumulated list into reads of at most one expansion cap each.
 *
 * {@link MAX_EXPANDED_ARTIFACTS} bounds one read so a single scope cannot walk
 * an unbounded tree. A team's *accumulated* evidence is not one scope: it is
 * the union of what every verdict and work order recorded, and a long-lived
 * team legitimately ends up with more entries than the cap. Handing that union
 * to a single read made it stop at the cap and report a gap no later review
 * could clear, because recorded history never shrinks — delivery then stayed
 * blocked forever over an audit that was merely larger than one read. Each
 * chunk keeps the per-read bound while every recorded entry still gets read.
 */
function chunkPatterns(patterns: readonly string[]): string[][] {
  const chunks: string[][] = []
  for (let index = 0; index < patterns.length; index += MAX_EXPANDED_ARTIFACTS) {
    chunks.push(patterns.slice(index, index + MAX_EXPANDED_ARTIFACTS))
  }
  return chunks
}

/**
 * Read the current workspace bytes a team's recorded verdicts and generated
 * work orders depend on.
 * @param workspace - absolute path of the owning workspace.
 * @param team - the durable team record.
 * @returns digests of every recorded path, the current contents of the scopes
 * the verdicts bound (so a new file cannot slip into a broad scope), and every
 * gap that makes this audit incomplete.
 */
export function auditTeamWorkspace(workspace: string, team: TeamState): DeliveryAudit {
  const pathChunks = chunkPatterns(deliveryArtifactPaths(team))
  const scopeChunks = chunkPatterns(deliveryScopePatterns(team))
  const reads = readArtifactScopes(workspace, [...pathChunks, ...scopeChunks])
  const pathReads = reads.slice(0, pathChunks.length)
  const scopeReads = reads.slice(pathChunks.length)
  const gaps: ArtifactScopeGap[] = []
  const seen = new Set<string>()
  const recordGap = (pattern: string, reason: string): void => {
    const key = `${pattern}\u0000${reason}`
    if (seen.has(key)) return
    seen.add(key)
    gaps.push({ pattern, reason })
  }
  for (const read of reads) {
    for (const gap of read.gaps) recordGap(gap.pattern, gap.reason)
  }
  const artifacts: ArtifactDigest[] = pathReads.flatMap((read) => read.artifacts)
  for (const artifact of reads.flatMap((read) => read.artifacts)) {
    // An unreadable path is not a gap in enumeration but a gap in evidence:
    // report it the same way so no surface treats it as a clean read.
    if (artifact.unreadable === true) recordGap(artifact.path, artifact.reason ?? 'path could not be read')
  }
  return {
    artifacts,
    expandedScope: scopeReads.flatMap((read) => read.artifacts.map((artifact) => ({ path: artifact.path, present: artifact.present }))),
    ...gaps.length === 0 ? {} : { gaps },
  }
}
