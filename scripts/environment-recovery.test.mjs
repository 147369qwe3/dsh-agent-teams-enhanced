import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { firstTurnWithoutOutput, hasEnvironmentRecovery, isEnvironmentFailure, sameCompleteSnapshot } from '../lib/environment-recovery.js'
import { installMemberSelectionRuntime } from '../lib/members.js'
import { snapshotWorkspacePaths } from '../lib/artifacts.js'
import { createTeamDir, readTeam, writeTeam } from '../lib/state.js'
import { validateCreateTask, evaluateQualityCompletion, amendTaskContract } from '../lib/quality-gates.js'
import { canDeclareDelivery } from '../lib/qg-delivery.js'

const failure = { code: 'PI_AI_ERROR', message: 'sandbox setup failed: SetNamedSecurityInfoW (Win32 5)' }
const start = { type: 'turn/start', data: { turn: 1 } }
const digest = { path: 'app.ts', present: true, sha256: 'aa' }
const snapshot = { at: 1, artifacts: [digest] }
const source = (overrides = {}) => ({
  id: 't1', subject: 'write', kind: 'implementation', status: 'failed', assignee: 'writer',
  dependencies: [], attempt: 1, attemptId: 'a1', inScope: ['app.ts'], outOfScope: ['secrets/'], nonGoals: ['no release'], acceptance: ['works'], verify: ['node --test'],
  writeAuthorsComplete: true, writeAuthors: ['writer'], createdAt: 1, updatedAt: 2,
  environmentFailure: { directoryEvidenceVersion: 1, ...failure, attempt: 1, attemptId: 'a1', memberId: 'child', workspace: '/workspace', at: 2 },
  ...overrides,
})
const teamOf = tasks => ({ id: 'team', name: 'team', captainSessionId: 'captain', createdAt: 1, taskSeq: tasks.length,
  members: ['writer', 'verifier', 'reviewer'].map(name => ({ id: name, name, joinedAt: 1, status: 'idle' })), tasks })
const repairInput = { subject: 'continue', kind: 'repair', sourceTaskId: 't1', objective: 'continue safely',
  inScope: ['app.ts'], outOfScope: ['secrets/'], nonGoals: ['no release'], acceptance: ['works'], verify: ['node --test'] }

test('only a concrete environment fault and complete first-turn history qualify', () => {
  assert.equal(isEnvironmentFailure(failure), true)
  assert.equal(isEnvironmentFailure({ ...failure, message: 'provider failed' }), false)
  assert.equal(isEnvironmentFailure({ ...failure, code: 'UNKNOWN' }), false)
  assert.equal(firstTurnWithoutOutput([start], 1), true)
  for (const events of [[], [start, start], [start, { type: 'tool/call', data: {} }],
    [start, { type: 'assistant/message', data: {} }], [start, { type: 'assistant/chunk', data: {} }],
    [start, { type: 'assistant/attempt', data: {} }], [start, { type: 'assistant/attempt', data: { stream: [{}] } }]]) {
    assert.equal(firstTurnWithoutOutput(events, 1), false)
  }
  assert.equal(firstTurnWithoutOutput([start], 2), false)
  assert.equal(sameCompleteSnapshot(snapshot, { ...snapshot, at: 2 }), true)
  assert.equal(sameCompleteSnapshot(snapshot, { at: 2, artifacts: [] }), false)
  assert.equal(sameCompleteSnapshot(snapshot, { ...snapshot, gaps: [{ pattern: 'app.ts', reason: 'unreadable' }] }), false)
  assert.equal(sameCompleteSnapshot(snapshot, { ...snapshot, artifacts: [{ ...digest, sha256: 'bb' }] }), false)
})

test('repair needs an exact attestation and preserves the source contract', () => {
  const team = teamOf([source()])
  assert.equal(validateCreateTask(team, repairInput).ok, true)
  for (const overrides of [{ environmentFailure: undefined }, { environmentFailure: null }, { attempt: 2 }, { attemptId: 'new' }, { status: 'cancelled' }]) {
    const task = source(overrides)
    assert.equal(hasEnvironmentRecovery(task), false)
    assert.equal(validateCreateTask(teamOf([task]), repairInput).ok, false)
  }
  for (const key of ['inScope', 'outOfScope', 'acceptance', 'verify', 'nonGoals']) {
    assert.equal(validateCreateTask(team, { ...repairInput, [key]: ['different'] }).ok, false)
  }
  assert.equal(validateCreateTask(team, { ...repairInput, dependencies: ['t1'] }).ok, false)
  // Failure history is final; the continuation is a new, independently gated write.
  const before = structuredClone(team)
  const pending = { ...repairInput, id: 't2', status: 'pending', dependencies: [], createdAt: 3, updatedAt: 3 }
  assert.equal(canDeclareDelivery(teamOf([...team.tasks, pending])).ok, false)
  assert.deepEqual(team, before)
})

test('a recovered write still requires a fresh passing independent review', () => {
  const failed = source()
  const repair = { ...repairInput, id: 't2', status: 'completed', dependencies: [], assignee: 'writer',
    attempt: 1, attemptId: 'a2', writeAuthorsComplete: true, writeAuthors: ['writer'],
    changedPaths: ['app.ts'], acceptanceResults: [{ criterion: 'works', status: 'passed' }],
    commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }], createdAt: 3, updatedAt: 4 }
  const review = { id: 't3', subject: 'review', kind: 'review', status: 'completed', dependencies: ['t4'],
    assignee: 'reviewer', attempt: 1, reviewedTaskId: 't2', reviewedAttempt: 1, verdict: 'pass',
    reviewedArtifacts: [digest], createdAt: 5, updatedAt: 6 }
  const audit = { artifacts: [digest] }
  assert.equal(canDeclareDelivery(teamOf([failed, repair]), audit).ok, false)
  const verification = { id: 't4', subject: 'verify', kind: 'verification', status: 'completed', dependencies: ['t2'],
    assignee: 'verifier', attempt: 1, reviewedTaskId: 't2', reviewedAttempt: 1, reviewedArtifacts: [digest],
    acceptance: ['works'], acceptanceResults: [{ criterion: 'works', status: 'passed' }],
    verify: ['node --test'], commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }], createdAt: 4, updatedAt: 5 }
  assert.equal(canDeclareDelivery(teamOf([failed, repair, { ...review, dependencies: ['t2'] }]), audit).ok, false)
  const final = canDeclareDelivery(teamOf([failed, repair, verification, review]), audit)
  assert.equal(final.ok, true, JSON.stringify(final))
  const legacy = structuredClone(failed); delete legacy.environmentFailure.directoryEvidenceVersion
  assert.equal(canDeclareDelivery(teamOf([legacy, repair, verification, review]), audit).ok, false)
  // A finding id supplied by the captain does not upgrade a v4 failure into a
  // repairable source. The delivery gate checks the environment lineage itself.
  const laundered = { ...repair, sourceFindingIds: ['does-not-exist'] }
  assert.equal(canDeclareDelivery(teamOf([legacy, laundered, verification, review]), audit).ok, false)
  for (const change of [{ assignee: 'writer' }, { reviewedAttempt: 0 }, { commandsRun: [] }, { reviewedArtifacts: [] }]) {
    assert.equal(canDeclareDelivery(teamOf([failed, repair, { ...verification, ...change }, review]), audit).ok, false)
  }
  assert.equal(canDeclareDelivery(teamOf([failed, repair, verification, { ...review, assignee: 'writer' }]), audit).ok, false)
  assert.equal(evaluateQualityCompletion(repair, { status: 'completed', commandsRun: [{ command: 'node --test', status: 'blocked' }] }).ok, false)
})

test('legacy environment failures cannot be laundered into a repair through findings or a gate', () => {
  const legacy = source()
  delete legacy.environmentFailure.directoryEvidenceVersion
  const laundered = {
    ...repairInput,
    sourceFindingIds: ['does-not-exist'],
    acceptance: ['trivial'],
    verify: ['echo unchecked'],
    rerunCwd: 'elsewhere',
  }
  const result = validateCreateTask(teamOf([legacy]), laundered)
  assert.equal(result.ok, false)
  assert.match(String(result.error), /no verified effective-directory attestation/u)
  // The same shape from a verified v5 source is admitted (and still bound).
  assert.equal(validateCreateTask(teamOf([source()]), {
    ...repairInput,
    sourceFindingIds: ['does-not-exist'],
  }).ok, true)
})

test('a chained repair preserves the original verified environment contract', () => {
  const recovered = {
    id: 't2', subject: 'recover', kind: 'repair', status: 'completed', sourceTaskId: 't1',
    dependencies: [], assignee: 'writer', attempt: 1, createdAt: 3, updatedAt: 4,
    inScope: ['app.ts'], outOfScope: ['secrets/'], nonGoals: ['no release'], acceptance: ['works'], verify: ['node --test'],
  }
  const team = teamOf([source(), recovered])
  for (const change of [
    { acceptance: ['trivial'] },
    { verify: ['echo unchecked'] },
    { rerunCwd: 'elsewhere' },
    { inScope: ['other.ts'] },
  ]) {
    const child = {
      ...repairInput, subject: 'follow-up repair', sourceTaskId: 't2', sourceFindingIds: ['f1'],
      ...change,
    }
    const result = validateCreateTask(team, child)
    assert.equal(result.ok, false, JSON.stringify(change))
    assert.match(String(result.error), /environment recovery must preserve/u)

    // The same lineage rule applies when an existing child is amended.
    const pending = {
      ...repairInput, id: 't3', subject: 'pending repair', status: 'pending',
      sourceTaskId: 't2', sourceFindingIds: ['f1'], attempt: 0, createdAt: 5, updatedAt: 6,
    }
    const amended = amendTaskContract(teamOf([source(), recovered, pending]), pending,
      change, 'captain', 'try to weaken the inherited recovery contract')
    assert.equal(amended.ok, false, JSON.stringify(change))
    assert.match(String(amended.error), /environment recovery must preserve/u)
  }
})

// Drive the real terminal error listener and whenIdle boundary, including lock-time races.
async function runtimeFixture(t, { extraEvents = [], mutate, message = failure.message, baseline = true, unknownError = false, directoryMode = 'shared', privateBaseline = false, switchDirectory = false, privateTeam = false, sharedOptOut = false } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-recovery-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  await writeFile(join(workspace, 'app.ts'), 'original')
  const copy = join(workspace, '.agent-teams', 'worktrees', 'team', 'writer'); await mkdir(copy, { recursive: true })
  await writeFile(join(copy, 'app.ts'), 'different private bytes')
  let effectiveDirectory = directoryMode === 'private' ? copy : workspace
  const baselineRoot = privateBaseline ? copy : workspace
  const stateRoot = join(workspace, '.agent-teams')
  const task = source({ environmentFailure: undefined, status: 'in_progress',
    ...(baseline ? { writeBaseline: { attempt: 1, attemptId: 'a1', owner: 'writer', workspace: baselineRoot,
      scope: ['app.ts'], snapshot: snapshotWorkspacePaths(baselineRoot, ['app.ts']) } } : {}) })
  const team = teamOf([task]); if (privateTeam || directoryMode === 'private') team.isolation = 'worktree'; if (sharedOptOut) team.members[0].worktree = false; team.members[0].id = 'child'; team.members[0].status = 'working'
  await createTeamDir(stateRoot, team)
  let settle
  const settled = new Promise(resolve => { settle = resolve })
  const listeners = new Map()
  const events = [{ type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'spawn', label: 'agent-teams:team:writer' } }, start, ...extraEvents]
  const child = { id: 'child', status: 'running', session: { header: { cwd: workspace, parentSession: 'captain' }, ownEvents: () => events }, whenIdle: () => settled }
  const ctx = { logger: { debug() {}, warn(message) { console.error(message) } }, agents: { get: id => id === child.id ? child : undefined },
    subagents: { registerContinuableSetup(fn) { this.setup = fn } }, on() { return () => {} } }
  ctx.get = name => name !== 'workingDirectory' || directoryMode === 'missing' ? undefined : {
    get(session) {
      assert.equal(session, child.session)
      if (directoryMode === 'throws') throw new Error('directory service unavailable')
      return directoryMode === 'relative' ? '.' : effectiveDirectory
    },
  }
  const runtime = installMemberSelectionRuntime(ctx, '.agent-teams')
  const dispose = await ctx.subagents.setup({ agent: child, on(name, fn) { listeners.set(name, fn); return () => {} } }, child)
  t.after(() => { dispose?.(); runtime.dispose?.() })
  const promise = listeners.get('agent/error')({ agent: child, turn: 1,
    error: unknownError ? new Error(message) : new LlmError(message, failure.code) })
  // failMemberOpenAttempt first persists the failure, before awaiting quiescence.
  for (let i = 0; i < 100; i++) {
    if ((await readTeam(stateRoot, 'team')).tasks[0].status === 'failed') break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal((await readTeam(stateRoot, 'team')).tasks[0].environmentFailure, undefined)
  await mutate?.({ stateRoot, workspace, events })
  if (switchDirectory) effectiveDirectory = copy
  child.status = 'idle'; settle()
  await promise
  return (await readTeam(stateRoot, 'team')).tasks[0]
}

test('host records attestation only after the member is idle', async t => {
  const task = await runtimeFixture(t)
  assert.equal(task.status, 'failed')
  assert.equal(hasEnvironmentRecovery(task), true)
  assert.equal(task.output.includes('PI_AI_ERROR'), true)
})

for (const [name, options] of [
  ['a previous tool call', { extraEvents: [{ type: 'tool/call', data: {} }] }],
  ['a generic model failure', { message: 'request failed' }],
  ['an untyped error', { unknownError: true }],
  ['missing baseline', { baseline: false }],
  ['changed files', { mutate: ({ workspace }) => writeFile(join(workspace, 'app.ts'), 'changed') }],
  ['late assistant output', { mutate: ({ events }) => events.push({ type: 'assistant/message', data: {} }) }],
  ['a replaced member', { mutate: async ({ stateRoot }) => { const team = await readTeam(stateRoot, 'team'); team.members[0].id = 'replacement'; await writeTeam(stateRoot, team) } }],
]) test(`host denies recovery after ${name}`, async t => {
  const task = await runtimeFixture(t, options)
  assert.equal(task.environmentFailure, undefined)
})


for (const directoryMode of ['private', 'missing', 'throws', 'relative']) {
  test(`directory proof rejects a main-tree baseline with directory mode ${directoryMode}`, async t => {
    assert.equal((await runtimeFixture(t, { directoryMode })).environmentFailure, undefined)
  })
}
test('directory proof rejects a directory change between failure and idle', async t => {
  assert.equal((await runtimeFixture(t, { switchDirectory: true })).environmentFailure, undefined)
})
test('directory proof can bind a matching private-directory baseline without relocating team state', async t => {
  const result = await runtimeFixture(t, { directoryMode: 'private', privateBaseline: true })
  assert.equal(hasEnvironmentRecovery(result), true)
  assert.ok(result.environmentFailure.workspace.endsWith(join('worktrees', 'team', 'writer')))
})

test('directory proof rejects host fallback to the main tree for a configured private member', async t => {
  assert.equal((await runtimeFixture(t, { privateTeam: true })).environmentFailure, undefined)
})
test('a member explicitly opting into the shared tree can retain shared-directory recovery', async t => {
  assert.equal(hasEnvironmentRecovery(await runtimeFixture(t, { privateTeam: true, sharedOptOut: true })), true)
})
