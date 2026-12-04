import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evaluateQualityCompletion, validateCreateTask, canDeclareDelivery, appendTaskEvidence } from '../lib/quality-gates.js'
import { createTeamDir, readTeam } from '../lib/state.js'
import { registerAgentTeamsTools } from '../lib/tools.js'

const task = () => ({ id: 'A', subject: 'A', kind: 'implementation', status: 'in_progress', dependencies: [], attempt: 1, createdAt: 0, updatedAt: 0, acceptance: ['A', 'B'], verify: ['node test/a', 'node test/b'], inScope: ['src/'] })
const result = () => ({ status: 'completed', changedPaths: ['src/a'], acceptanceResults: ['A', 'B'].map(criterion => ({ criterion, status: 'passed' })), commandsRun: ['node test/a', 'node test/b'].map(command => ({ command, status: 'passed', exitCode: 0 })) })
const gate = (change = {}, target = task()) => evaluateQualityCompletion(target, { ...result(), ...change })

test('strict evidence: trim and order, but no semantic or command rewriting', () => {
  const report = result()
  report.acceptanceResults.reverse().forEach(item => { item.criterion = ` ${item.criterion}\n` })
  report.commandsRun.reverse().forEach(item => { item.command = ` ${item.command}\n` })
  assert.equal(gate(report).ok, true)
  for (const criterion of ['a', 'A.', 'A B']) assert.equal(gate({ acceptanceResults: [{ criterion, status: 'passed' }, { criterion: 'B', status: 'passed' }] }).ok, false)
  for (const command of ['node  test/a', 'NODE test/a', 'node "test/a"', 'echo bypass']) {
    const report = result(); report.commandsRun[0].command = command
    assert.equal(gate(report).ok, false)
  }
})

for (const field of ['acceptanceResults', 'commandsRun']) {
  test(`strict evidence: ${field} rejects missing, unknown and duplicate rows`, () => {
    for (const mode of ['missing', 'empty', 'unknown', 'duplicate', 'extra']) {
      const report = result()
      if (mode === 'missing') report[field].pop()
      if (mode === 'empty') report[field] = []
      if (mode === 'unknown') report[field][0][field === 'commandsRun' ? 'command' : 'criterion'] = 'unrelated'
      if (mode === 'duplicate') report[field][1] = { ...report[field][0] }
      if (mode === 'extra') report[field].push({ ...report[field][0] })
      assert.equal(gate(report).ok, false, mode)
    }
    const report = result(); delete report[field]
    assert.equal(evaluateQualityCompletion(task(), report).ok, false)
  })
}

test('strict evidence: exit contradictions, explicit failure, optional exit code', () => {
  for (const exitCode of [1, 7, -1]) {
    const report = result(); report.commandsRun[0].exitCode = exitCode
    assert.equal(gate(report).ok, false)
  }
  const report = result(); delete report.commandsRun[0].exitCode
  assert.equal(gate(report).ok, true)
  report.commandsRun[0].status = 'failed'
  assert.equal(gate(report).ok, false)
  assert.equal(gate({ ...report, status: 'failed' }).ok, true)
})

test('strict evidence: duplicate contracts reject and empty verify remains legal', () => {
  const target = task(); target.acceptance = ['A', ' A ']
  assert.equal(gate({}, target).ok, false)
  assert.equal(validateCreateTask({ tasks: [], members: [] }, { ...target, subject: 'new' }).ok, false)
  target.acceptance = ['A']; target.kind = 'integration'; target.verify = []
  assert.equal(evaluateQualityCompletion(target, { status: 'completed', acceptanceResults: [{ criterion: 'A', status: 'passed' }], commandsRun: [] }).ok, true)
})

test('strict evidence: saved fields and new fields are evaluated together', () => {
  const target = { ...task(), ...result(), status: 'in_progress' }
  assert.equal(evaluateQualityCompletion(target, { status: 'completed' }).ok, true)
  assert.equal(evaluateQualityCompletion(target, { status: 'completed', commandsRun: [{ command: 'echo bypass', status: 'passed' }] }).ok, false)
})

test('strict evidence: historical terminal contradictions block delivery without mutation', () => {
  const target = { ...task(), ...result() }; target.commandsRun[0].exitCode = 7
  const team = { tasks: [target], members: [] }
  const before = JSON.stringify(team)
  const delivery = canDeclareDelivery(team)
  assert.ok(delivery.blockers.some(item => item.includes('nonzero exitCode')))
  assert.equal(JSON.stringify(team), before)
})

/**
 * Minimal real tool host: registers the production tools against a temporary
 * workspace so the write side (`parseCommandResults` → `writeTeam`) is the code
 * under test, not a re-implementation of it.
 */
function runtime(workspace) {
  const definitions = new Map()
  const captain = { id: 'captain', status: 'idle', options: { provider: 'fake', model: 'fake' }, session: { header: { cwd: workspace, seedLength: 0 }, events: [], append() {}, requestHeader() { return { config: { provider: 'fake', model: 'fake' } } } }, steer() {}, followup() {}, cancel() {}, whenIdle: async () => {} }
  const ctx = {
    effect: setup => setup(), on: () => () => {},
    tools: { register: definition => definitions.set(definition.name, definition) },
    agents: { list: () => [], get: id => id === 'captain' ? captain : undefined, listChildren: async () => [], listDescendants: async () => [] },
    llm: { resolveCallConfig: async config => config, listModels: async () => [] },
    subagents: { registerContinuableSetup: () => () => {}, listChildren: async () => [], listDescendants: async () => [], followup: async () => 'accepted', interrupt() {}, drainContinuableChildren: async () => {} },
    logger: { debug() {}, warn() {} },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {}, toolPolicies: {} })
  return { ctx, captain, call: (name, args) => definitions.get(`agent_teams_${name}`).execute(args, { agent: captain, signal: new AbortController().signal }) }
}

/** An active quality task whose completion carries the given commandsRun. */
async function evidenceTeam(root) {
  const spec = { ...task(), status: 'in_progress', attemptId: 'attempt-1', status_transition: undefined }
  const team = { id: 'd', name: 'd', captainSessionId: 'captain', createdAt: 0, taskSeq: 1, members: [], tasks: [{ ...spec, status: 'in_progress' }] }
  await createTeamDir(root, team)
  return team
}

test('CORE-D: a non-integer commandsRun.exitCode is rejected before anything is written', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'strict-evidence-exitcode-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    const team = await evidenceTeam(root)
    const file = join(root, team.id, 'team.json')
    const before = await readFile(file, 'utf8')
    const started = (await readTeam(root, team.id)).tasks[0]
    // 1.5 and 1e21 are typeof 'number' but not safe integers: persisting either
    // used to brick the team on the next read (issue #188/#105 class).
    for (const exitCode of [1.5, 1e21]) {
      await assert.rejects(
        rt.call('update_task', {
          task_id: 'A', attempt_id: 'attempt-1', status: 'completed',
          acceptanceResults: result().acceptanceResults,
          commandsRun: [{ command: 'node test/a', status: 'passed', exitCode }, { command: 'node test/b', status: 'passed', exitCode: 0 }],
          changedPaths: ['src/a'],
        }),
        /exitCode must be a safe integer/u,
        `${String(exitCode)} was persisted`,
      )
      assert.equal(await readFile(file, 'utf8'), before, `the state file changed after rejecting ${String(exitCode)}`)
      const reread = (await readTeam(root, team.id)).tasks[0]
      assert.equal(reread.status, 'in_progress', 'the task status changed')
      assert.equal(reread.attemptId, started.attemptId, 'the attempt id changed')
      assert.equal(reread.attempt, started.attempt, 'the attempt counter changed')
      assert.equal(reread.commandsRun, undefined, 'the rejected evidence was saved')
    }
    // A legal integer still saves, unchanged.
    await rt.call('update_task', {
      task_id: 'A', attempt_id: 'attempt-1', status: 'completed',
      acceptanceResults: result().acceptanceResults,
      commandsRun: [{ command: 'node test/a', status: 'passed', exitCode: 0 }, { command: 'node test/b', status: 'passed', exitCode: 0 }],
      changedPaths: ['src/a'],
    })
    const saved = await readTeam(root, team.id)
    assert.equal(saved.tasks[0].status, 'completed')
    assert.deepEqual(saved.tasks[0].commandsRun.map(item => item.exitCode), [0, 0])
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('CORE-D: terminal supplemental evidence rejects an invalid exitCode and leaves the record untouched', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'strict-evidence-terminal-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    const team = await evidenceTeam(root)
    await rt.call('update_task', {
      task_id: 'A', attempt_id: 'attempt-1', status: 'completed',
      acceptanceResults: result().acceptanceResults,
      commandsRun: [{ command: 'node test/a', status: 'passed', exitCode: 0 }, { command: 'node test/b', status: 'passed', exitCode: 0 }],
      changedPaths: ['src/a'],
    })
    const file = join(root, team.id, 'team.json')
    const before = await readFile(file, 'utf8')
    await assert.rejects(
      rt.call('update_task', {
        task_id: 'A',
        acceptanceResults: [{ criterion: 'A', status: 'passed' }],
        commandsRun: [{ command: 'node test/a', status: 'passed', exitCode: 1.5 }],
      }),
      /exitCode must be a safe integer/u,
    )
    assert.equal(await readFile(file, 'utf8'), before, 'the terminal record changed after rejecting the evidence')
    const reread = await readTeam(root, team.id)
    assert.equal(reread.tasks[0].supplementalEvidence, undefined, 'the rejected supplemental evidence was saved')
    assert.equal(reread.tasks[0].status, 'completed')
    // The same record accepts a legal integer without touching the verdict.
    await rt.call('update_task', {
      task_id: 'A',
      acceptanceResults: [{ criterion: 'A', status: 'passed' }],
      commandsRun: [{ command: 'node test/a', status: 'passed', exitCode: 0 }],
      evidence_note: 'rerun confirmed',
    })
    const appended = await readTeam(root, team.id)
    assert.equal(appended.tasks[0].supplementalEvidence?.length, 1)
    assert.equal(appended.tasks[0].verdict, undefined, 'appending evidence fabricated a verdict')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('CORE-D: appendTaskEvidence names the invalid exitCode instead of a generic verdict', () => {
  // The tool parser rejects first, but a direct caller of the evidence helper
  // must still get a message that names the offending field and index.
  const closed = { ...task(), ...result(), status: 'completed' }
  assert.throws(
    () => appendTaskEvidence(structuredClone(closed), { commandsRun: [{ command: 'x', status: 'passed', exitCode: 0 }, { command: 'y', status: 'passed', exitCode: 1.5 }] }, 'captain'),
    /commandsRun\[1\]\.exitCode must be a safe integer \(got 1\.5\)/u,
  )
  assert.throws(
    () => appendTaskEvidence(structuredClone(closed), { commandsRun: [{ command: 'y', status: 'passed', exitCode: 1e21 }] }, 'captain'),
    /commandsRun\[0\]\.exitCode must be a safe integer/u,
  )
  const target = structuredClone(closed)
  assert.equal(appendTaskEvidence(target, { commandsRun: [{ command: 'node test/a', status: 'passed', exitCode: -1 }] }, 'captain'), true)
  assert.equal(target.supplementalEvidence[0].commandsRun[0].exitCode, -1, 'a legal negative exit code was rejected')
})
