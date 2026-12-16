/**
 * qg-paths: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */

import type { ParsedScopeEntry, ScopeContract, ScopePathResult, ScopeSyntax } from './workflow-types.ts'

export type PathClassification = 'in_scope' | 'out_of_scope' | 'undeclared' | 'illegal'

/** Missing syntax deliberately retains the historical literal matcher. */
export function parseScopeEntry(raw: string, syntax?: ScopeSyntax): ParsedScopeEntry {
  const text = typeof raw === 'string' ? raw.trim().replaceAll('\\', '/') : ''
  const normalized = normalizeWorkspacePath(text)
  const directory = text.endsWith('/') || text === '.'
  if (syntax === 'exact-v1' && /[*?\[\]{}]/u.test(text)) {
    const prefix = text.split(/[*?\[\]{}]/u)[0]?.replace(/\/+$/u, '') ?? ''
    return { raw, kind: 'invalid', valid: false, code: 'SCOPE_GLOB_UNSUPPORTED', suggestions: prefix && normalizeWorkspacePath(prefix) !== undefined ? [`${prefix}/`, 'List exact file paths.'] : ['Use ./ or list exact file paths.'] }
  }
  if (normalized === undefined || text === '' || (syntax === 'exact-v1' && /[\u0000-\u001f\u007f]/u.test(raw))) {
    return { raw, kind: 'invalid', valid: false, code: 'SCOPE_PATH_INVALID', suggestions: ['Use a workspace-relative file or a directory with a trailing slash.'] }
  }
  return { raw, normalized, kind: directory ? 'directory' : 'file', valid: true, suggestions: [] }
}

export function classifyScopePath(path: string, contract: ScopeContract): ScopePathResult {
  if (normalizeWorkspacePath(path) === undefined || /[\u0000-\u001f\u007f]/u.test(path)) return { path, classification: 'illegal', remediation: 'Use a workspace-relative path without parent traversal or control characters.' }
  const matches = (entry: string): boolean => parseScopeEntry(entry, contract.scopeSyntax).valid && pathMatchesScope(path, entry)
  const matchedIn = contract.inScope?.find(matches)
  const matchedOut = contract.outOfScope?.find(matches)
  const defaultExclusion = defaultExclusionReason(path)
  const classification = defaultExclusion !== undefined || matchedOut !== undefined ? 'out_of_scope' : matchedIn !== undefined ? 'in_scope' : 'undeclared'
  return { path, classification, ...(matchedIn === undefined ? {} : { matchedIn }), ...(matchedOut === undefined ? {} : { matchedOut }), ...(defaultExclusion === undefined ? {} : { defaultExclusion }), ...(matchedIn !== undefined && matchedOut !== undefined ? { conflict: true } : {}), remediation: defaultExclusion !== undefined ? 'Default exclusions cannot be widened by a task contract.' : matchedOut !== undefined ? 'Remove the forbidden change or explicitly revise the contract before execution.' : matchedIn !== undefined ? 'Covered by the current contract; completion still audits current bytes.' : 'Declare the exact file or a trailing-slash directory before execution.' }
}

export function normalizeWorkspacePath(path: string): string | undefined {
  if (typeof path !== 'string') return undefined
  const trimmed = path.trim()
  if (trimmed === '') return undefined
  if (trimmed.startsWith('~') || /^[A-Za-z]:/.test(trimmed)) return undefined
  const posix = trimmed.replaceAll('\\', '/')
  if (posix.startsWith('/')) return undefined
  const parts: string[] = []
  for (const part of posix.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') return undefined
    parts.push(part)
  }
  return parts.join('/')
}

export function pathMatchesScope(path: string, pattern: string): boolean {
  const normalizedPath = normalizeWorkspacePath(path)
  if (normalizedPath === undefined) return false
  const rawPattern = pattern.trim().replaceAll('\\', '/')
  if (rawPattern.startsWith('~') || rawPattern.startsWith('/') || /^[A-Za-z]:/.test(rawPattern)) return false
  const directory = rawPattern.endsWith('/')
  const normalizedPattern = normalizeWorkspacePath(rawPattern)
  if (normalizedPattern === undefined) {
    if (directory && (rawPattern === './' || rawPattern === '/' || rawPattern === '.')) return true
    return false
  }
  if (directory || rawPattern === './' || rawPattern === '.') {
    if (normalizedPattern === '') return true
    return normalizedPath === normalizedPattern || normalizedPath.startsWith(`${normalizedPattern}/`)
  }
  return normalizedPath === normalizedPattern
}

/**
 * Why a path can never belong to a quality contract. The completion gate turns
 * this into a dedicated message (#177): a default-excluded path is not a scope
 * violation the author can fix by narrowing a scope list, so reporting it as
 * `out_of_scope` sends implementers looking for the wrong fix.
 */
export type DefaultExclusionRule =
  | 'vcs-metadata'
  | 'harness-state'
  | 'plugin-state'
  | 'env-file'
  | 'secrets-directory'
  | 'private-key'

/**
 * Paths no quality contract may claim: version control, harness/plugin state,
 * secrets and private keys. The reason variant exists so the gate can name the
 * rule; `isDefaultExcludedPath` remains the single predicate the artifact
 * reader (which must not walk into `.agent-teams/`, `secrets/` or `.env*`)
 * shares with the gate.
 */
export function defaultExclusionReason(path: string): DefaultExclusionRule | undefined {
  const normalized = normalizeWorkspacePath(path)
  if (normalized === undefined) return undefined
  const segments = normalized.split('/')
  const base = segments[segments.length - 1] ?? ''
  if (segments[0] === '.git') return 'vcs-metadata'
  if (segments[0] === '.dsh') return 'harness-state'
  if (segments[0] === '.agent-teams') return 'plugin-state'
  if (base === '.env' || base.startsWith('.env.')) return 'env-file'
  if (segments.includes('secrets')) return 'secrets-directory'
  if (base.startsWith('id_rsa')) return 'private-key'
  return undefined
}

export function isDefaultExcludedPath(path: string): boolean {
  return defaultExclusionReason(path) !== undefined
}

function isDefaultExcluded(path: string): boolean {
  return isDefaultExcludedPath(path)
}

export function classifyChangedPath(
  path: string,
  inScope: readonly string[] = [],
  outOfScope: readonly string[] = [],
): PathClassification {
  if (normalizeWorkspacePath(path) === undefined) return 'illegal'
  if (isDefaultExcluded(path)) return 'out_of_scope'
  if (outOfScope.some((pattern) => pathMatchesScope(path, pattern))) return 'out_of_scope'
  if (inScope.some((pattern) => pathMatchesScope(path, pattern))) return 'in_scope'
  return 'undeclared'
}

export function collectChangedPaths(gitStatusText: string): string[] {
  const paths: string[] = []
  const seen = new Set<string>()
  for (const rawLine of gitStatusText.split(/\r?\n/u)) {
    const line = rawLine.trimEnd()
    if (line.trim() === '') continue
    let candidate = line
    const rename = /->\s+(\S+)$/u.exec(line)
    if (/^[ MADRCU?!]{1,2}\s+/u.test(line)) {
      candidate = rename?.[1] ?? line.replace(/^[ MADRCU?!]{1,2}\s+/u, '')
    }
    const cleaned = candidate.replace(/^"|"$/gu, '').trim()
    const normalized = normalizeWorkspacePath(cleaned)
    if (normalized === undefined || seen.has(normalized)) continue
    seen.add(normalized)
    paths.push(normalized)
  }
  return paths
}

export function inScopeOverlap(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): string[] {
  if (left === undefined || right === undefined) return []
  const hits: string[] = []
  for (const a of left) {
    for (const b of right) {
      if (pathMatchesScope(a, b) || pathMatchesScope(b, a) || a === b) {
        if (!hits.includes(a)) hits.push(a)
      }
    }
  }
  return hits
}

export function isDirectoryPattern(pattern: string): boolean {
  const trimmed = pattern.trim()
  return trimmed.endsWith('/') || trimmed === '.' || trimmed === './'
}

/**
 * Normalize a `rerun_cwd`-style directory reference. Unlike a changed path this
 * may be `.` (the workspace root itself), so the empty string is legitimate.
 * Absolute paths, drive letters, `~` and `..` are refused: the rerun must stay
 * inside whichever base the plugin resolved it against.
 */
const RERUN_DIR_MAX_LENGTH = 200
const RERUN_DIR_CONTROL = /[\u0000-\u001f\u007f]/u

export function normalizeRerunDir(raw: string | undefined): { ok: true; relative: string } | { ok: false; reason: string } {
  if (raw !== undefined && RERUN_DIR_CONTROL.test(raw)) return { ok: false, reason: 'control characters are not a directory name' }
  if (raw !== undefined && raw.trim().length > RERUN_DIR_MAX_LENGTH) return { ok: false, reason: `the path is longer than ${RERUN_DIR_MAX_LENGTH} characters` }
  const text = (raw ?? '').trim().replaceAll('\\', '/')
  if (text === '' || text === '.' || text === './') return { ok: true, relative: '' }
  if (text.startsWith('~')) return { ok: false, reason: '`~` expansions are not workspace-relative' }
  if (/^[A-Za-z]:/.test(text) || text.startsWith('//')) return { ok: false, reason: 'absolute paths are not workspace-relative' }
  if (text.startsWith('/')) return { ok: false, reason: 'absolute paths are not workspace-relative' }
  const normalized = normalizeWorkspacePath(text)
  if (normalized === undefined) return { ok: false, reason: 'parent-directory segments (`..`) are refused' }
  if (isDefaultExcludedPath(normalized)) return { ok: false, reason: `${normalized} is a default-excluded directory` }
  return { ok: true, relative: normalized }
}

const PATH_LIKE_FILE = /\.(?:tsx?|jsx?|mjs|cjs|json|mdx?|txt|ya?ml|py|rs|go|java|html?|css|scss|sass|sh|ps1|toml|xml|sql|lock)$/iu

/**
 * Whether a deliverable string is a path at all. `deliverables` also carries
 * human labels ("version bump", "release note"), which have no scope to check;
 * only values shaped like a workspace path (a slash segment or a known file
 * suffix) are range-checked (WORK-ORDER T3.7).
 */

export function looksLikePath(value: string): boolean {
  const text = value.trim()
  return text.includes('/') || text.includes('\\') || PATH_LIKE_FILE.test(text)
}

const DOC_EXTENSIONS = ['.md', '.mdx', '.markdown', '.txt', '.rst', '.adoc']
const DOC_BASENAMES = ['readme', 'changelog', 'license', 'handoff', 'enhanced', 'contributing', 'code_of_conduct']
const DOC_DIRECTORIES = ['docs', 'doc', 'release-notes', 'notes']
const VERSION_METADATA_BASENAMES = ['package.json', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json']
const GENERATED_DIRECTORIES = ['dist', 'build', 'out', 'coverage', 'node_modules']

function baseName(path: string): string {
  const normalized = normalizeWorkspacePath(path)
  if (normalized === undefined) return ''
  return normalized.split('/').pop() ?? ''
}

/** Files whose content is prose rather than behaviour. */
export function isDocumentationPath(path: string): boolean {
  const normalized = normalizeWorkspacePath(path)
  if (normalized === undefined) return false
  const segments = normalized.split('/')
  const base = segments[segments.length - 1] ?? ''
  const lower = base.toLowerCase()
  if (DOC_EXTENSIONS.some((extension) => lower.endsWith(extension))) return true
  if (DOC_BASENAMES.some((name) => lower === name || lower.startsWith(`${name}.`))) return true
  return segments.slice(0, -1).some((segment) => DOC_DIRECTORIES.includes(segment))
}

/** Files that pin a version or build identity and are regenerated, not judged. */
export function isVersionMetadataPath(path: string): boolean {
  const lower = baseName(path).toLowerCase()
  if (lower === '') return false
  if (VERSION_METADATA_BASENAMES.includes(lower)) return true
  return /(?:^|[-_.])stamp\.json$/u.test(lower)
}

/** Build output: generated by `pnpm build`, reproducible from source. */
export function isGeneratedPath(path: string): boolean {
  const normalized = normalizeWorkspacePath(path)
  if (normalized === undefined) return false
  const segments = normalized.split('/')
  return segments.slice(0, -1).some((segment) => GENERATED_DIRECTORIES.includes(segment))
}

/**
 * The part of a change a review's verdict actually rests on: source, tests,
 * scripts and contracts. Documentation, version metadata and build output are
 * excluded so a later release bump does not invalidate a code review.
 */
export function isSemanticPath(path: string): boolean {
  if (isDocumentationPath(path)) return false
  if (isVersionMetadataPath(path)) return false
  if (isGeneratedPath(path)) return false
  return true
}

/** Root of the artifact lineage a gate judges (the implementation/repair chain). */

