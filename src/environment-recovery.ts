import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
/** Narrow host-attested recovery; unchanged bytes alone never prove no execution. */
import type { TeamTask, ArtifactSnapshot } from './types.ts'

export function isEnvironmentFailure(failure: { code: string; message: string }): boolean {
  // PI_AI_ERROR alone is a provider wrapper, not evidence of an environment fault.
  return ['PI_AI_ERROR', 'SANDBOX_ERROR'].includes(failure.code)
    && /SetNamedSecurityInfoW|sandbox.*(?:initialization failed|setup failed|access denied)|(?:EACCES|EPERM).*sandbox/i.test(failure.message)
}

export function firstTurnWithoutOutput(events: readonly { type: string; data: unknown }[], turn: number): boolean {
  const turns = events.filter(event => event.type === 'turn/start')
  if (turns.length !== 1 || (turns[0]?.data as { turn?: number })?.turn !== turn) return false
  return !events.some(event => {
    if (event.type.startsWith('tool/') || event.type === 'assistant/message' || event.type === 'assistant/chunk') return true
    if (event.type !== 'assistant/attempt') return false
    const stream = (event.data as { stream?: unknown[] })?.stream
    // Unknown/partial history cannot attest an empty model response.
    return !Array.isArray(stream) || stream.length !== 0
  })
}

export function sameCompleteSnapshot(before: ArtifactSnapshot, after: ArtifactSnapshot): boolean {
  const complete = (snapshot: ArtifactSnapshot): boolean => !(snapshot.gaps?.length)
    && snapshot.artifacts.length > 0
    && snapshot.artifacts.every(item => !item.unreadable && (!item.present || !!item.sha256))
  const identity = (snapshot: ArtifactSnapshot): string => JSON.stringify(snapshot.artifacts
    .map(({ path, present, sha256 }) => ({ path, present, sha256 })).sort((a, b) => a.path.localeCompare(b.path)))
  return complete(before) && complete(after) && identity(before) === identity(after)
}

export function hasEnvironmentRecovery(task: TeamTask): boolean {
  const proof = task.environmentFailure
  return task.status === 'failed' && (task.kind === 'implementation' || task.kind === 'repair')
    && task.attempt === 1 && task.attemptId !== undefined && proof !== undefined && proof !== null
    && proof.directoryEvidenceVersion === 1
    && proof.attempt === task.attempt && proof.attemptId === task.attemptId
    && typeof proof.memberId === 'string' && proof.memberId.length > 0
    && typeof proof.workspace === 'string' && proof.workspace.length > 0
    && Number.isFinite(proof.at) && proof.at > 0
    && typeof proof.code === 'string' && typeof proof.message === 'string' && isEnvironmentFailure(proof)
}

/** The source-only exception cannot weaken the failed contract, including via amendment. */
export function environmentRecoveryContractError(
  source: TeamTask,
  next: Pick<TeamTask, 'inScope' | 'outOfScope' | 'acceptance' | 'verify' | 'nonGoals' | 'verifyWrites' | 'deliverables' | 'rerunCwd'>,
): string | undefined {
  if (!hasEnvironmentRecovery(source)) return undefined
  for (const key of ['inScope', 'outOfScope', 'acceptance', 'verify', 'nonGoals', 'verifyWrites', 'deliverables'] as const) {
    if (!(source[key] ?? []).every(value => next[key]?.includes(value))) return `environment recovery must preserve the source ${key} contract`
  }
  if (source.rerunCwd !== next.rerunCwd) return 'environment recovery must preserve the source rerunCwd contract'
  return undefined
}

/**
 * A repair may name an earlier repair as its source. The original failed
 * environment contract therefore remains binding through the whole source
 * chain, not only on the immediate parent. A legacy environment failure
 * without v5 directory evidence cannot regain a continuation path through a
 * finding or gate parameter either.
 */
export function environmentRecoveryLineageError(
  tasks: readonly TeamTask[],
  sourceTaskId: string | undefined,
  next: Pick<TeamTask, 'inScope' | 'outOfScope' | 'acceptance' | 'verify' | 'nonGoals' | 'verifyWrites' | 'deliverables' | 'rerunCwd'>,
): string | undefined {
  const seen = new Set<string>()
  let currentId = sourceTaskId
  while (currentId !== undefined) {
    if (seen.has(currentId)) return `environment recovery source lineage contains a cycle at ${currentId}`
    seen.add(currentId)
    const current = tasks.find(task => task.id === currentId)
    if (current === undefined) return undefined
    if (current.environmentFailure !== undefined) {
      if (!hasEnvironmentRecovery(current)) {
        return `environment recovery source ${current.id} has no verified effective-directory attestation; do not reuse a v4 source-only recovery`
      }
      const error = environmentRecoveryContractError(current, next)
      if (error !== undefined) return error
    }
    currentId = current.sourceTaskId
  }
  return undefined
}

/** Read the effective directory from the host, never from session identity metadata. */
export function recoveryExecutionDirectory(contexts: readonly unknown[], session: unknown): string | undefined {
  for (const context of contexts) {
    try {
      const ctx = context as { get?: (name: string) => unknown }
      if (typeof ctx?.get !== 'function') continue
      const service = ctx.get('workingDirectory') as { get?: (session: unknown) => unknown } | undefined
      if (service === undefined) continue
      if (typeof service.get !== 'function') return undefined
      const value = service.get(session)
      return typeof value === 'string' && isAbsolute(value) ? realpathSync(value) : undefined
    } catch { return undefined }
  }
  return undefined
}

export function recoveryBaselineDirectory(workspace: string): string | undefined {
  try { return isAbsolute(workspace) ? realpathSync(workspace) : undefined } catch { return undefined }
}
