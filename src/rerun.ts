/**
 * 阶段四②：零信任验收重跑（学 goal-loop 的门控自检，只搬这一个机制）。
 * 团队开启 rerun_checks 后，verification 任务交活时插件自己在工作区
 * 重跑 commandsRun，实际结果与成员自报对不上即打回。默认关闭，行为不变。
 *
 * The commands do not have to run at the workspace root: `rerun_cwd` (team
 * default, per-task override) names a workspace-relative directory such as a
 * monorepo package. The directory is resolved against whichever base the stage
 * is bound to (the shared workspace, or the member worktree before landing) and
 * must stay inside it — a symlink that escapes the base is refused rather than
 * silently reading files outside the team's tree.
 */
import { spawn } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { normalizeRerunDir } from './qg-paths.ts'

export interface RerunClaim {
  command: string
  status: 'passed' | 'failed' | 'not_run' | 'blocked'
  exitCode?: number
}

export interface RerunOutcome {
  command: string
  /** Actual exit code; null when the command timed out or failed to spawn. */
  exitCode: number | null
  /** True when the actual outcome matches the member's claim. */
  ok: boolean
}

/** Per-command ceiling; a hung verify must not hold the team lock forever. */
export const RERUN_TIMEOUT_MS = 120_000

/**
 * Accepted range for a team's `rerun_timeout_ms` override. The floor keeps a
 * budget from silently disabling the rerun, and the ceiling keeps one slow check
 * from holding the team lock for an unbounded time.
 */
export const RERUN_TIMEOUT_MIN_MS = 5_000
export const RERUN_TIMEOUT_MAX_MS = 900_000

export type RerunBase = 'workspace' | 'worktree'

export interface ResolvedRerunCwd {
  /** Absolute directory the commands run in. */
  dir: string
  /** Which root `relative` is relative to. */
  base: RerunBase
  /** Normalized directory relative to `base`; empty means the base itself. */
  relative: string
}

export type RerunCwdResolution = { ok: true; value: ResolvedRerunCwd } | { ok: false; reason: string }

function realPathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

/**
 * Resolve a `rerun_cwd` against a base directory. An absent value keeps the
 * pre-existing behaviour (run at the base root). Everything else fails closed:
 * a missing directory, a file instead of a directory, or a symlink/`..` that
 * escapes the base is reported as a reason the caller rejects the completion.
 */
export function resolveRerunCwd(
  baseDir: string,
  base: RerunBase,
  raw: string | undefined,
): RerunCwdResolution {
  const normalized = normalizeRerunDir(raw)
  if (!normalized.ok) {
    return { ok: false, reason: `rerun cwd ${JSON.stringify(raw ?? '')} is not a workspace-relative path (${normalized.reason})` }
  }
  const relativeDir = normalized.relative
  const dir = relativeDir === '' ? resolve(baseDir) : resolve(baseDir, relativeDir)
  try {
    if (!statSync(dir).isDirectory()) return { ok: false, reason: `rerun cwd "${relativeDir}" is not a directory` }
  } catch {
    return { ok: false, reason: `rerun cwd "${relativeDir}" does not exist under the team workspace (${baseDir})` }
  }
  const rootReal = realPathOrUndefined(baseDir)
  const dirReal = realPathOrUndefined(dir)
  if (rootReal === undefined || dirReal === undefined) {
    return { ok: false, reason: `rerun cwd "${relativeDir}" cannot be resolved under the team workspace (${baseDir})` }
  }
  const escape = relative(rootReal, dirReal)
  if (escape !== '' && (isAbsolute(escape) || escape === '..' || escape.startsWith(`..${'\\'}`) || escape.startsWith('../'))) {
    return { ok: false, reason: `rerun cwd "${relativeDir}" resolves outside the team workspace (${baseDir})` }
  }
  return { ok: true, value: { dir, base, relative: relativeDir } }
}

/** A failed tree cleanup must stop the caller before another command can run. */
export class RerunCleanupError extends Error {}

/** @internal Test-only process hooks keep timeout cleanup failures deterministic. */
export interface RerunRuntime {
  platform: NodeJS.Platform
  spawn: typeof spawn
  kill: typeof process.kill
  commandTimeoutMs?: number
  cleanupTimeoutMs?: number
}

const defaultRerunRuntime: RerunRuntime = {
  platform: process.platform,
  spawn,
  kill: process.kill.bind(process),
}

function runOnce(cwd: string, command: string, timeoutMs: number, runtime: RerunRuntime): Promise<number | null> {
  return new Promise((resolve, reject) => {
    let settled = false
    let cleaning = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (code: number | null) => {
      if (settled || cleaning) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(code)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = runtime.spawn(command, { shell: true, cwd, windowsHide: true, stdio: 'ignore', detached: runtime.platform !== 'win32' })
    } catch {
      resolve(null)
      return
    }
    timer = setTimeout(() => {
      if (settled) return
      cleaning = true
      void (async () => {
        try {
          if (child.pid === undefined) throw new Error('the command has no process id')
          const cleanupTimeoutMs = runtime.cleanupTimeoutMs ?? 5_000
          if (runtime.platform === 'win32') {
            await new Promise<void>((done, fail) => {
              const killer = runtime.spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
              const limit = setTimeout(() => { killer.kill(); fail(new Error('taskkill did not finish')) }, cleanupTimeoutMs)
              killer.once('error', error => { clearTimeout(limit); fail(error) })
              killer.once('close', code => {
                clearTimeout(limit)
                if (code === 0) done()
                else fail(new Error(`taskkill exited ${code}`))
              })
            })
          } else {
            // The shell and descendants share a fresh process group.
            runtime.kill(-child.pid!, 'SIGKILL')
          }
          await new Promise<void>((done, fail) => {
            if (child.exitCode !== null || child.signalCode !== null) { done(); return }
            const limit = setTimeout(() => fail(new Error('command did not exit after tree cleanup')), cleanupTimeoutMs)
            child.once('close', () => { clearTimeout(limit); done() })
          })
          settled = true
          resolve(null)
        } catch (error) {
          settled = true
          reject(new RerunCleanupError(`rerun timed out; process-tree cleanup is unconfirmed: ${error instanceof Error ? error.message : String(error)}`))
        }
      })()
    }, timeoutMs)
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(typeof code === 'number' ? code : null))
  })
}

/**
 * Clamp a caller-supplied per-command budget. Slow but honest checks (a full
 * `node --test` spawns a verifier per negative case and can legitimately take
 * minutes) used to fail as `exit=timeout/spawn-failure` with no way to raise the
 * limit, which made a correct result reportable only by shrinking the contract.
 */

export function resolveRerunTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isSafeInteger(timeoutMs)) return RERUN_TIMEOUT_MS
  return Math.min(RERUN_TIMEOUT_MAX_MS, Math.max(RERUN_TIMEOUT_MIN_MS, timeoutMs))
}

/** Re-run every claimed command sequentially in `cwd` (resolved by {@link resolveRerunCwd}). */
export async function rerunCommands(
  cwd: string,
  claims: readonly RerunClaim[],
  timeoutMs?: number,
  runtime: RerunRuntime = defaultRerunRuntime,
): Promise<RerunOutcome[]> {
  const budget = runtime.commandTimeoutMs ?? resolveRerunTimeout(timeoutMs)
  const outcomes: RerunOutcome[] = []
  for (const claim of claims) {
    if (claim.status === 'not_run' || claim.status === 'blocked') {
      outcomes.push({ command: claim.command, exitCode: null, ok: false })
      continue
    }
    const actual = await runOnce(cwd, claim.command, budget, runtime)
    const ok = actual !== null && (
      Number.isSafeInteger(claim.exitCode)
        ? actual === claim.exitCode
        : claim.status === 'passed' ? actual === 0 : actual !== 0
    )
    outcomes.push({ command: claim.command, exitCode: actual, ok })
  }
  return outcomes
}
