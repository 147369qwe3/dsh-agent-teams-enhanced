import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Expert lookup over the Agency index that the deployment owner already has on
 * disk (`agency-index/agency-index.json`, built by the agency-agents plugin).
 *
 * This module never writes anything and never calls a model: it reads one JSON
 * file, scores entries against a keyword query, and returns matches. The index
 * is external data, so every field is validated before use and a malformed or
 * missing index degrades to an explicit problem instead of a silent empty list.
 */

export interface ExpertRecord {
  slug: string
  name: string
  division: string
  description: string
  file: string
}

export interface ExpertMatch extends ExpertRecord {
  score: number
  matched: string[]
}

export interface ExpertIndex {
  path: string
  experts: ExpertRecord[]
  /** Set when the index could not be read or failed validation. */
  problem?: string
}

/** Guard against a runaway/looping JSON file before it is parsed. */
const MAX_INDEX_BYTES = 16 * 1024 * 1024

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/

function asText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * Where the index lives. Explicit config wins, then the deployment home, then
 * the per-user default; the caller decides what to do when none of them exist.
 */
export function expertIndexPath(explicit?: string): string {
  const configured = asText(explicit)
  if (configured !== undefined) return configured
  const home = asText(process.env['DSH_AGENCY_INDEX'])
  if (home !== undefined) return home
  const dshHome = asText(process.env['DSH_HOME']) ?? join(homedir(), '.dsh')
  return join(dshHome, 'agency-index', 'agency-index.json')
}

/**
 * Read and validate the index. Returns `problem` rather than throwing so a
 * missing optional index cannot take down team creation or the read-only tool.
 */
export function loadExpertIndex(explicitPath?: string): ExpertIndex {
  const path = expertIndexPath(explicitPath)
  if (!existsSync(path)) {
    return { path, experts: [], problem: `expert index not found at ${path}` }
  }
  try {
    if (statSync(path).size > MAX_INDEX_BYTES) {
      return { path, experts: [], problem: `expert index at ${path} is larger than ${MAX_INDEX_BYTES} bytes` }
    }
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { path, experts: [], problem: `expert index at ${path} is not a JSON object` }
    }
    const divisions = (parsed as { divisions?: unknown }).divisions
    if (!Array.isArray(divisions)) {
      return { path, experts: [], problem: `expert index at ${path} has no divisions array` }
    }
    const experts: ExpertRecord[] = []
    const seen = new Set<string>()
    for (const division of divisions) {
      if (typeof division !== 'object' || division === null) continue
      const divisionName = asText((division as { division?: unknown }).division)
      const entries = (division as { experts?: unknown }).experts
      if (divisionName === undefined || !Array.isArray(entries)) continue
      for (const entry of entries) {
        if (typeof entry !== 'object' || entry === null) continue
        const slug = asText((entry as { slug?: unknown }).slug)
        const name = asText((entry as { name?: unknown }).name)
        if (slug === undefined || name === undefined) continue
        if (!SLUG_PATTERN.test(slug)) continue
        if (seen.has(slug)) continue
        seen.add(slug)
        experts.push({
          slug,
          name,
          division: divisionName,
          description: asText((entry as { description?: unknown }).description) ?? '',
          file: asText((entry as { file?: unknown }).file) ?? '',
        })
      }
    }
    if (experts.length === 0) {
      return { path, experts: [], problem: `expert index at ${path} contains no usable entries` }
    }
    return { path, experts }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { path, experts: [], problem: `expert index at ${path} could not be read: ${message}` }
  }
}

/** Split a query into latin words plus CJK bigrams, so "代码审查" still matches. */
function queryTerms(query: string): string[] {
  const normalized = query.toLowerCase().trim()
  if (normalized === '') return []
  const terms = new Set<string>()
  // Hyphens split terms: a slug typed as one word still contributes its words.
  for (const word of normalized.split(/[^\p{L}\p{N}+#.]+/u)) {
    if (word !== '') terms.add(word)
  }
  const cjk = /[\u3400-\u9fff]+/gu
  for (const run of normalized.match(cjk) ?? []) {
    if (run.length <= 2) {
      terms.add(run)
      continue
    }
    for (let index = 0; index < run.length - 1; index += 1) terms.add(run.slice(index, index + 2))
  }
  return [...terms]
}

/**
 * Rank experts against a free-text query. Scoring is deliberately simple and
 * deterministic: an exact name hit beats a name substring beats a slug hit
 * beats description overlap, and the returned order is stable.
 */
export function searchExperts(query: string, options: { limit?: number; division?: string; index?: ExpertIndex } = {}): ExpertMatch[] {
  const index = options.index ?? loadExpertIndex()
  const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 8)))
  const terms = queryTerms(query)
  const division = asText(options.division)?.toLowerCase()
  const pool = division === undefined
    ? index.experts
    : index.experts.filter(expert => expert.division.toLowerCase() === division)
  if (terms.length === 0) {
    return pool.slice(0, limit).map(expert => ({ ...expert, score: 0, matched: [] }))
  }
  const normalizedQuery = query.toLowerCase().trim()
  const scored: ExpertMatch[] = []
  for (const expert of pool) {
    const name = expert.name.toLowerCase()
    const slug = expert.slug.toLowerCase()
    const description = expert.description.toLowerCase()
    let score = 0
    const matched: string[] = []
    if (name === normalizedQuery) {
      score += 120
      matched.push('name')
    } else if (name.includes(normalizedQuery)) {
      score += 80
      matched.push('name')
    }
    if (slug.includes(normalizedQuery.replace(/\s+/g, '-'))) {
      score += 45
      matched.push('slug')
    }
    let hits = 0
    for (const term of terms) {
      if (name.includes(term)) {
        score += 12
        hits += 1
        continue
      }
      if (description.includes(term)) {
        score += 4
        hits += 1
        continue
      }
      // Slug words keep a half-remembered slug findable ("release" still
      // reaches engineering-release-engineer) and give the typo suggestion
      // something to work with when names and descriptions are non-latin.
      if (slug.includes(term)) {
        score += 6
        hits += 1
      }
    }
    if (hits > 0) matched.push('terms')
    score += hits
    if (score === 0) continue
    scored.push({ ...expert, score, matched })
  }
  scored.sort((left, right) => right.score - left.score || left.slug.localeCompare(right.slug))
  return scored.slice(0, limit)
}

/** Resolve one slug. Throws with a nearby suggestion so a typo is obvious. */
export function resolveExpert(slug: string, index?: ExpertIndex): ExpertRecord {
  const wanted = slug.trim()
  if (wanted === '') throw new Error('expert must not be empty')
  const source = index ?? loadExpertIndex()
  const found = source.experts.find(expert => expert.slug === wanted)
  if (found !== undefined) return found
  const suggestion = searchExperts(wanted, { limit: 3, index: source })
    .map(candidate => candidate.slug)
  const hint = suggestion.length === 0
    ? ''
    : ` Did you mean: ${suggestion.join(', ')}?`
  const reason = source.problem === undefined ? '' : ` (${source.problem})`
  throw new Error(`unknown expert "${wanted}"${reason}.${hint}`.trim())
}

/**
 * Fail-closed roster check: every named slug must resolve before the team
 * directory is written. An empty list skips the index read entirely, so teams
 * that do not use experts keep working on hosts without an index.
 */
export function assertKnownExperts(slugs: readonly (string | undefined)[]): void {
  const named = [...new Set(slugs.filter((slug): slug is string => slug !== undefined))]
  if (named.length === 0) return
  const index = loadExpertIndex()
  for (const slug of named) resolveExpert(slug, index)
}

/** Section headings whose bullets become the injected expertise. */
const MISSION_HEADINGS = ['核心使命', '身份与记忆', 'core mission', 'identity']

/**
 * Pull a short, verbatim slice of the expert file: the bullets under the
 * identity / core-mission headings. No rewriting, no model call — if the file
 * does not use those headings, the description alone is used.
 */
export function expertBrief(record: ExpertRecord, maxChars = 1200): string {
  const lines: string[] = []
  if (record.file !== '' && existsSync(record.file)) {
    try {
      if (statSync(record.file).size <= 512 * 1024) {
        const text = readFileSync(record.file, 'utf8')
        let capturing = false
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trimEnd()
          const heading = /^(#{1,6})\s+(.*)$/.exec(line)
          if (heading !== null) {
            const title = heading[2]!.trim().toLowerCase()
            capturing = MISSION_HEADINGS.some(name => title.includes(name))
            continue
          }
          if (!capturing) continue
          if (!/^\s*[-*+]\s+/.test(line) && !/^\s*\d+\.\s+/.test(line)) continue
          const bullet = line.replace(/^\s*[-*+]\s+/, '').replace(/^\s*\d+\.\s+/, '').trim()
          if (bullet === '') continue
          lines.push(bullet)
          if (lines.length >= 5) break
        }
      }
    } catch {
      // A readable index with an unreadable file still yields the description.
    }
  }
  const header = `Expert identity: ${record.name} (division: ${record.division})`
  const summary = record.description === '' ? '' : `\nSummary: ${record.description}`
  const bullets = lines.length === 0 ? '' : `\nOperating principles:\n${lines.map(line => `- ${line}`).join('\n')}`
  const block = `${header}${summary}${bullets}`
  if (block.length <= maxChars) return block
  return `${block.slice(0, Math.max(0, maxChars - 14)).trimEnd()}… [truncated]`
}
