/**
 * qg-shared: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import {
  type ReviewFinding,
  type TeamTask,
} from './types.ts'

export function nonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

export function nonemptyStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(nonemptyString)
}

export function dependencyClosureContains(
  tasks: readonly TeamTask[],
  dependencies: readonly string[],
  targetId: string,
): boolean {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const pending = [...dependencies]
  const visited = new Set<string>()
  while (pending.length > 0) {
    const id = pending.pop()
    if (id === undefined || visited.has(id)) continue
    if (id === targetId) return true
    visited.add(id)
    pending.push(...(byId.get(id)?.dependencies ?? []))
  }
  return false
}

export function openHighFindings(findings: readonly ReviewFinding[] | undefined): ReviewFinding[] {
  return (findings ?? []).filter((finding) => (
    finding.resolved !== true && (finding.severity === 'high' || finding.severity === 'blocker')
  ))
}

export function contractKeyError(values: readonly string[] | undefined, label: string): string | undefined {
  const seen = new Set<string>()
  for (const raw of values ?? []) {
    const key = raw.trim()
    if (key === '') return `${label} has an empty contract item`
    if (seen.has(key)) return `${label} has duplicate contract item: ${key}`
    seen.add(key)
  }
  return undefined
}

export function findingKey(ids: readonly string[]): string {
  return [...ids].sort().join(',')
}

/**
 * Path-like tokens worth considering as repair-scope candidates. Two shapes:
 * slash paths (`src/parser.ts`, `docs/guide.md`) and bare filenames with a
 * known code/doc extension (`README.md`, `wc.js`). An optional `:line`
 * suffix is tolerated and stripped. The extension allowlist keeps version
 * tokens (`v0.1.17`), hex hashes, and prose out of the derived scope.
 */

export function dependencyClosureIds(tasks: readonly TeamTask[], seeds: readonly string[]): string[] {
  const byId = new Map(tasks.map(task => [task.id, task]))
  const pending = [...seeds]
  const visited = new Set<string>()
  const found: string[] = []
  while (pending.length > 0) {
    const id = pending.pop()
    if (id === undefined || visited.has(id)) continue
    visited.add(id)
    const item = byId.get(id)
    if (item === undefined) continue
    found.push(id)
    pending.push(...item.dependencies)
  }
  return found
}

/** Scope patterns recorded verdicts bound, for new-file detection. */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

