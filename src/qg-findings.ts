/**
 * qg-findings: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  type ReviewFinding,
  type TeamTask,
} from './types.ts'

import { classifyChangedPath, isDefaultExcludedPath, normalizeWorkspacePath } from './qg-paths.ts'
import { nonemptyString } from './qg-shared.ts'

export function unresolvedFindings(task: TeamTask): ReviewFinding[] {
  return (task.findings ?? []).filter((finding) => finding.resolved !== true)
}

const REPAIR_SCOPE_PATH_PATTERN = /(?:[A-Za-z0-9_.\-]+(?:\/[A-Za-z0-9_.\-]+)+|[\w.\-]+\.(?:tsx?|jsx?|mjs|cjs|json|md|txt|ya?ml|py|rs|go|java|html?|css|scss|sh|ps1|toml|xml|sql))(?::\d+)?/gu

const REPAIR_SCOPE_LINE_SUFFIX = /:\d+$/

/**
 * Derive the repair round's inScope from the findings that caused it.
 *
 * `finding.file` records where the problem was OBSERVED, but the fix often
 * targets a different file named in `requiredFix` (docs vs sample data,
 * config vs code). Deriving the scope from both keeps the auto-generated
 * repair contract satisfiable; deriving from `file` alone can produce a
 * contract where the acceptance ("edit README.md") names a path the scope
 * forbids, so no honest completion exists and the repair dead-locks.
 *
 * Absolute and otherwise illegal paths are dropped (they can never match
 * workspace-relative scope patterns anyway), and so are paths the completion
 * gate refuses by default (`secrets/` segments, `.env*`, `.git`, `.dsh`,
 * `id_rsa*` — issue #183). `classifyChangedPath` checks that default-exclusion
 * set BEFORE inScope, so collecting such a path here would generate a contract
 * that demands an edit the gate calls `out_of_scope`: no honest completion
 * exists and the repair burns its rounds. Contract generation and the
 * completion gate must agree; the exemption channel stays the user-configured
 * outOfScope list, never a reviewer's finding.
 *
 * When nothing legal remains, the source task's own inScope is kept as the
 * fallback. Over-inclusion is accepted otherwise: inScope is an audit upper
 * bound, and the requiredFix text still tells the implementer what to touch.
 * Keep every remaining derived path until the generator resolves inherited
 * exclusions; filtering those first would silently discard a required fix
 * target.
 */

export function repairScopeFromFindings(
  findings: readonly ReviewFinding[],
  fallback: string[] | undefined,
): string[] | undefined {
  const derived: string[] = []
  for (const finding of findings) {
    for (const path of findingDerivedPaths(finding)) {
      if (isDefaultExcludedPath(path) || derived.includes(path)) continue
      derived.push(path)
    }
  }
  return derived.length > 0 ? derived : fallback === undefined ? undefined : [...new Set(fallback)]
}

/**
 * Every workspace-relative path one finding names, before any exclusion rule:
 * the observed file plus the fix targets referenced by `requiredFix`.
 */

export function findingDerivedPaths(finding: ReviewFinding): string[] {
  const paths: string[] = []
  const push = (raw: string): void => {
    const normalized = normalizeWorkspacePath(raw.replace(REPAIR_SCOPE_LINE_SUFFIX, ''))
    if (normalized === undefined || paths.includes(normalized)) return
    paths.push(normalized)
  }
  if (nonemptyString(finding.file)) push(finding.file)
  for (const match of finding.requiredFix.matchAll(REPAIR_SCOPE_PATH_PATTERN)) push(match[0])
  return paths
}

/**
 * Findings whose every cited path is default-excluded. They cannot become an
 * honest repair contract (see {@link repairScopeFromFindings}), so they are
 * surfaced to the captain instead of silently disappearing or dead-locking a
 * member. A finding that names no path at all is NOT excluded: it simply falls
 * back to the judged task's own scope, exactly as before.
 */

export function excludedFindingsOf(
  findings: readonly ReviewFinding[],
  pathExists?: (path: string) => boolean,
): ReviewFinding[] {
  return findings.filter((finding) => {
    const paths = findingDerivedPaths(finding)
    if (paths.length === 0) return false
    const own = normalizeWorkspacePath(finding.file ?? '')
    return paths.every((path) => {
      if (isDefaultExcludedPath(path)) return true
      // A path extracted from prose that does not exist is not something the
      // workspace can act on (real run: "console/stream write" became a
      // repair scope while the finding's actual target was excluded). The
      // finding's own `file` always counts, so "create this new file" stays
      // actionable.
      if (pathExists === undefined || path === own) return false
      return !pathExists(path)
    })
  })
}

/** Captain-only amendment payload: replacement values for contract fields. */

const LINE_ANCHOR_PATTERN = /(?<!\/\/)(?<=[A-Za-z_./\\-][A-Za-z0-9_./\\-]*):\d+(?:-\d+)?\b/gu

/** Remove drifting line anchors from generated contract text. */

export function stripLineAnchors(text: string): string {
  return text.replaceAll(LINE_ANCHOR_PATTERN, '')
}

/**
 * Acceptance items derived from a failed verification: the concrete failures
 * the member must resolve. A verification carries no review findings, so the
 * generator uses the evidence the task itself recorded.
 */

