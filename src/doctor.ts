/**
 * Runtime self-check (`agent_teams_doctor`): answer, from inside the running
 * process, which copy of this plugin is loaded, what build stamp it carries,
 * whether that stamp agrees with the installed `package.json`, whether member
 * routes drifted, and whether the team state directory is readable.
 *
 * Read-only by construction: file reads only — no writes, no `git`/child
 * processes, no network. Provenance limits are part of the answer: the stamp
 * `source`/`output` values are build-time digests, and `gitCommit` is read from
 * a workspace `.git` directory, so an installed copy without one says
 * `unknown` rather than guessing. `buildCommit` answers a different question:
 * it is the commit id the build recorded in `lib/source-commit.txt`, or `null`
 * when that sidecar is missing or invalid — never a value guessed from `.git`.
 */

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readBuildIdentity, type BuildIdentity } from './build-identity.ts'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'

/** One persisted member route, with the route the configuration expects. */
export interface DoctorRoute {
  readonly name: string
  readonly provider: string
  readonly model: string
  readonly expectedProvider?: string
}

/** Everything the report needs; the builder reads nothing itself. */
export interface DoctorInput {
  readonly modulePath: string
  readonly moduleRealPath?: string
  readonly packageVersion: string
  readonly identity: BuildIdentity
  readonly gitCommit: string
  /**
   * The build-time commit sidecar value. Optional so a report can be built from
   * an older input shape; `undefined` is reported as `null`, never as itself.
   */
  readonly buildCommit?: string | null
  readonly routes: readonly DoctorRoute[]
  readonly statePath: string
  readonly stateReadable: boolean
  readonly teamsRead?: number
}

/** What `agent_teams_doctor` reports. */
export interface DoctorReport {
  readonly modulePath: string
  readonly moduleRealPath: string
  readonly stamp: {
    readonly version: string
    readonly builtAt: string
    readonly source: string
    readonly output: string
  }
  readonly gitCommit: string
  /**
   * The commit id recorded next to the compiled module at build time, or
   * `null` when the sidecar is missing, unreadable, or not exactly one
   * 40-character lowercase commit id. Distinct from `gitCommit`: this value
   * never comes from `.git` and never degrades to `unknown`.
   */
  readonly buildCommit: string | null
  readonly packageVersion: string
  readonly versionMatch: boolean
  /** Digest of the compiled output file set, as recorded by stamp.output. */
  readonly outputDigest: string
  /**
   * The member routes actually found in stored team files. Reported even when
   * nothing drifted: "which provider are the members on" is the question, and
   * an empty drift list alone cannot answer it.
   */
  readonly memberRoutes: ReadonlyArray<{ readonly name: string; readonly provider: string; readonly model: string }>
  readonly routeDrift: ReadonlyArray<{ name: string; provider: string; expectedProvider: string }>
  readonly stateDirectory: { path: string; readable: boolean; teamsRead: number }
}

/** `unknown` for every degraded field, matching `readBuildIdentity()`. */
const UNKNOWN = 'unknown'

/** A commit id as this plugin writes and reports it: lowercase, 40 characters. */
const COMMIT_ID = /^[0-9a-f]{40}$/u

/**
 * The sidecar file `scripts/git-artifacts.mjs` writes next to the compiled
 * module (so `lib/source-commit.txt` sits beside `lib/doctor.js`).
 */
export const BUILD_COMMIT_FILE = 'source-commit.txt'

/** One commit id passes through; everything else is `null`, never a guess. */
function normalizeBuildCommit(value: string | null | undefined): string | null {
  return typeof value === 'string' && COMMIT_ID.test(value) ? value : null
}

/**
 * Read the build-time commit recorded next to the compiled module. One file
 * read and nothing else: no `.git`, no child process, no network. `null` for a
 * missing/unreadable file or for content that is not exactly one commit id, so
 * a truncated write, a hand edit, or a stale placeholder cannot become a
 * reported commit.
 */
export function readBuildCommit(moduleDirectory: string): string | null {
  try {
    return normalizeBuildCommit(readFileSync(join(moduleDirectory, BUILD_COMMIT_FILE), 'utf8').trim())
  } catch {
    return null
  }
}

/**
 * Build the report. Pure: callers pass every observation in, so tests can feed
 * the four required shapes (consistent, version mismatch, missing stamp,
 * unreadable directory) without a host or a real workspace.
 */
export function diagnoseRuntime(input: DoctorInput): DoctorReport {
  const stamp = input.identity
  const routeDrift = input.routes.flatMap(route =>
    route.expectedProvider === undefined || route.expectedProvider === route.provider
      ? []
      : [{ name: route.name, provider: route.provider, expectedProvider: route.expectedProvider }])
  return {
    modulePath: input.modulePath,
    moduleRealPath: input.moduleRealPath ?? input.modulePath,
    stamp: { version: stamp.version, builtAt: stamp.builtAt, source: stamp.source, output: stamp.output },
    gitCommit: input.gitCommit,
    buildCommit: normalizeBuildCommit(input.buildCommit),
    packageVersion: input.packageVersion,
    // Exact string equality: `0.1.30.1` and `0.1.30.10` share a prefix, and a
    // stale copy is exactly the case that must not pass a loose comparison.
    versionMatch: stamp.version !== UNKNOWN && input.packageVersion === stamp.version,
    outputDigest: stamp.output,
    memberRoutes: input.routes.map(route => ({ name: route.name, provider: route.provider, model: route.model })),
    routeDrift,
    stateDirectory: { path: input.statePath, readable: input.stateReadable, teamsRead: input.teamsRead ?? 0 },
  }
}

/**
 * Characters git forbids anywhere in a ref name. `@{` and `..` are rejected as
 * sequences, and control characters are rejected by code point, because a ref
 * is about to become a path relative to `.git`.
 */
const UNSAFE_REF_CHARACTERS = new Set(['\\', '~', '^', ':', '?', '*', '[', ']', ' ', '\t', '\n', '\r', '\u007f'])

/**
 * Is `ref` a name git would accept as a loose ref? The rules that matter here
 * are the ones that make it a path: absolute, empty, `.`, `..`, and names with
 * characters the filesystem would reinterpret.
 */
function isLegalRef(ref: string): boolean {
  if (ref === '' || ref.startsWith('/') || ref.endsWith('/')) return false
  if (ref.includes('..') || ref.includes('@{')) return false
  for (const character of ref) {
    if (UNSAFE_REF_CHARACTERS.has(character)) return false
    const code = character.codePointAt(0)
    if (code !== undefined && (code < 0x20 || code === 0x7f)) return false
  }
  return ref.split('/').every(component =>
    component !== ''
    && component !== '.'
    && component !== '..'
    // Git also rejects components that begin with `.` or end with `.`/`.lock`.
    && !component.startsWith('.')
    && !component.endsWith('.lock')
    && !component.endsWith('.'))
}

/**
 * Is `candidate` strictly inside `root`? `path.relative` is the check, not a
 * string prefix: on Windows a prefix test lets `C:\x` match `C:\xy`, and
 * separators/case differences would otherwise hide an escape.
 */
function isContained(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  if (path === '' || isAbsolute(path)) return false
  return !path.split(sep).includes('..')
}

/**
 * Resolve a loose-ref name to the exact file to read, or `undefined` when the
 * name is illegal, the file is absent, or the canonical path leaves `gitDir`.
 * Returning the canonical path means the caller never builds its own path from
 * an untrusted ref — the containment decision happens once, here.
 */
export function resolveLooseRef(gitDir: string, ref: string): string | undefined {
  if (!isLegalRef(ref)) return undefined
  let canonicalGitDir: string
  try {
    canonicalGitDir = realpathSync(gitDir)
  } catch {
    canonicalGitDir = resolve(gitDir)
  }
  const candidate = resolve(canonicalGitDir, ...ref.split('/'))
  if (!isContained(canonicalGitDir, candidate) || !existsSync(candidate)) return undefined
  // Canonicalize the file too: a symlinked loose ref can point out of the
  // repository even when its own path looks contained.
  let realPath: string
  try {
    realPath = realpathSync(candidate)
  } catch {
    return undefined
  }
  return isContained(canonicalGitDir, realPath) ? realPath : undefined
}

/** Read the workspace commit from `.git` without invoking git. */
export function readGitCommit(packageRoot: string): string {
  const gitDir = join(packageRoot, '.git')
  try {
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim()
    const ref = /^ref:\s*(.+)$/u.exec(head)?.[1]
    if (ref === undefined) return COMMIT_ID.test(head) ? head : UNKNOWN
    // A ref is untrusted input that becomes a path: an illegal or escaping name
    // is `unknown`, never a guess, and never a read.
    const loose = resolveLooseRef(gitDir, ref)
    if (loose !== undefined) {
      const sha = readFileSync(loose, 'utf8').trim()
      return COMMIT_ID.test(sha) ? sha : UNKNOWN
    }
    if (!isLegalRef(ref)) return UNKNOWN
    // Packed refs: `packed-refs` lists `<sha> <ref>` lines; the file's own
    // header/comments never match the shape, so no separate skip is needed.
    const packed = readFileSync(join(gitDir, 'packed-refs'), 'utf8')
    for (const line of packed.split('\n')) {
      const parts = line.trim().split(/\s+/u)
      if (parts.length === 2 && parts[1] === ref && COMMIT_ID.test(parts[0]!)) return parts[0]!
    }
    return UNKNOWN
  } catch {
    return UNKNOWN
  }
}

/**
 * Member routes from `<stateRoot>/<teamId>/team.json`. A team whose file is
 * missing, unreadable, or malformed is skipped; `stateDirectory.readable`
 * already reports the directory itself, so one bad team cannot fail the call.
 */
export function readMemberRoutes(statePath: string): { routes: DoctorRoute[]; teamsRead: number } {
  const routes: DoctorRoute[] = []
  let teamsRead = 0
  let entries
  try {
    entries = readdirSync(statePath, { withFileTypes: true })
  } catch {
    return { routes, teamsRead }
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    try {
      const state = JSON.parse(readFileSync(join(statePath, entry.name, 'team.json'), 'utf8')) as {
        members?: ReadonlyArray<{ name?: unknown; provider?: unknown; model?: unknown }>
      }
      teamsRead += 1
      for (const member of Array.isArray(state.members) ? state.members : []) {
        routes.push({
          name: typeof member.name === 'string' ? member.name : '',
          provider: typeof member.provider === 'string' ? member.provider : '',
          model: typeof member.model === 'string' ? member.model : '',
        })
      }
    } catch {
      // Not every directory under the state root is a team (archive, locks…).
    }
  }
  return { routes, teamsRead }
}

/** Options a host supplies; every default is derived from the module or cwd. */
export interface DoctorOptions {
  /** Module path override (defaults to this compiled module). */
  readonly modulePath?: string
  /** State directory name or absolute path (defaults to the fork's `.agent-teams-enhanced`). */
  readonly stateDir?: string
  /** Route the configuration expects every member to use, when it names one. */
  readonly expectedProvider?: string
  /** Workspace root whose state directory is inspected (defaults to `process.cwd()`). */
  readonly workspace?: string
}

const DEFAULT_STATE_DIR = '.agent-teams-enhanced'

/**
 * Collect and report. Every step is a bounded, read-only observation; a
 * missing stamp, `.git`, `package.json`, or state directory downgrades the
 * affected field and never throws.
 */
export function collectRuntimeDoctor(options: DoctorOptions = {}): DoctorReport {
  const modulePath = options.modulePath ?? fileURLToPath(import.meta.url)
  let moduleRealPath = modulePath
  try {
    moduleRealPath = realpathSync(modulePath)
  } catch {
    // A copied module can be removed between load and diagnosis.
  }
  const packageRoot = dirname(dirname(moduleRealPath))
  let packageVersion = UNKNOWN
  try {
    const parsed = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { version?: unknown }
    if (typeof parsed.version === 'string') packageVersion = parsed.version
  } catch {
    // Reported as a mismatch below; the stamp is still worth reading.
  }
  const statePath = resolve(options.workspace ?? process.cwd(), options.stateDir ?? DEFAULT_STATE_DIR)
  // Readability means the operation the doctor needs can actually complete:
  // enumerate the directory. A successful stat alone can still hide EACCES,
  // EPERM, or an enumeration failure.
  let stateReadable = false
  try {
    readdirSync(statePath)
    stateReadable = true
  } catch {
    stateReadable = false
  }
  const { routes, teamsRead } = readMemberRoutes(statePath)
  return diagnoseRuntime({
    modulePath,
    moduleRealPath,
    packageVersion,
    identity: readBuildIdentity(),
    gitCommit: readGitCommit(packageRoot),
    // The sidecar travels with the compiled output, so its directory — not the
    // package root, which a test fixture may point anywhere — is the location.
    buildCommit: readBuildCommit(dirname(moduleRealPath)),
    routes: routes.map(route =>
      options.expectedProvider === undefined ? route : { ...route, expectedProvider: options.expectedProvider }),
    statePath,
    stateReadable,
    teamsRead,
  })
}

/**
 * One-line-per-fact rendering for the model. JSON keeps every value exact and
 * machine-checkable, which is what a diagnosis has to be.
 */
export function formatDoctorReport(report: DoctorReport): string {
  return JSON.stringify(report, null, 2)
}

/** Register the read-only `agent_teams_doctor` tool. */
export function registerDoctorTool({ ctx, config }: {
  ctx: Context
  config?: { stateDir?: string; memberLlmProvider?: string }
}): void {
  // The state directory belongs to the workspace, not the process: a doctor
  // call reads the same `.agent-teams-*` tree the caller's team uses.
  const stateDir = config?.stateDir
  const expectedProvider = config?.memberLlmProvider
  ctx.tools.register(defineTool({
    name: 'agent_teams_doctor',
    description:
       'Read-only runtime self-check for this plugin. Answers: which module path is actually loaded (with its real path, so a junction or stale profile copy shows up), the build stamp values (version/builtAt/source/output digests), the build-time commit recorded in lib/source-commit.txt (null when absent or invalid) next to the workspace git commit read from .git (unknown when absent), whether the stamp version exactly equals the nearby package.json version, the compiled output file-set digest recorded in stamp.output, member provider route drift, and whether the team state directory is readable. Reads files only: no writes, no child processes, no network. Call it before blaming code that "should" be running.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { result: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.result }],
    },
    async execute(_args, exec) {
      const workspace = exec.agent?.session.header.cwd ?? process.cwd()
      return { result: formatDoctorReport(collectRuntimeDoctor({ stateDir, expectedProvider, workspace })) }
    },
  }))
}
