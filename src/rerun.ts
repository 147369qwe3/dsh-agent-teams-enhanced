/**
 * 阶段四②：零信任验收重跑（学 goal-loop 的门控自检，只搬这一个机制）。
 * 团队开启 rerun_checks 后，verification 任务交活时插件自己在主工作区
 * 重跑 commandsRun，实际结果与成员自报对不上即打回。默认关闭，行为不变。
 */
import { spawn } from 'node:child_process'

export interface RerunClaim {
  command: string
  status: 'passed' | 'failed'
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

function runOnce(workspace: string, command: string): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(code)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, { shell: true, cwd: workspace, windowsHide: true, stdio: 'ignore' })
    } catch {
      resolve(null)
      return
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* already gone */ }
      finish(null)
    }, RERUN_TIMEOUT_MS)
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(typeof code === 'number' ? code : null))
  })
}

/** Re-run every claimed command sequentially in the workspace. */
export async function rerunCommands(workspace: string, claims: readonly RerunClaim[]): Promise<RerunOutcome[]> {
  const outcomes: RerunOutcome[] = []
  for (const claim of claims) {
    const actual = await runOnce(workspace, claim.command)
    const ok = actual !== null && (
      Number.isSafeInteger(claim.exitCode)
        ? actual === claim.exitCode
        : claim.status === 'passed' ? actual === 0 : actual !== 0
    )
    outcomes.push({ command: claim.command, exitCode: actual, ok })
  }
  return outcomes
}