/** Integration: production tool entrypoints, durable state, real command reruns; no model/network calls. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir, readTeam } from '../lib/state.js'

const check = `"${process.execPath}" -e "if(require('fs').readFileSync('app.txt','utf8')!=='ready')process.exit(3)"`
const noop = () => {}

async function fixture(t) {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-recovery-flow-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  await writeFile(join(workspace, 'app.txt'), 'original')
  const stateRoot = join(workspace, '.agent-teams')
  const definitions = new Map(), listeners = new Map(), agents = new Map(), warnings = []
  let setup, settle
  const idle = new Promise(resolve => { settle = resolve })
  const captain = { id: 'captain', status: 'running', steer: noop,
    session: { header: { cwd: workspace }, events: [], append: noop } }
  agents.set(captain.id, captain)
  for (const name of ['writer', 'verifier', 'reviewer']) {
    const events = [{ type: 'subagent/descriptor', data: { version: 3, mode: 'continuable', provider: 'spawn', label: `agent-teams:flow:${name}` } }]
    const member = { id: name, status: 'running', steer: noop, whenIdle: () => idle,
      session: { header: { cwd: workspace, parentSession: 'captain', seedLength: 0 }, events, append(type, data) { events.push({ type, data }) } } }
    agents.set(name, member)
  }
  const ctx = { on: () => noop, effect: fn => fn(), logger: { warn: text => warnings.push(text), debug: noop },
    tools: { register: tool => definitions.set(tool.name, tool) },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    subagents: { registerContinuableSetup(fn) { setup = fn; return noop }, followup: async () => 'accepted' } }
  ctx.get = name => name === 'workingDirectory' ? { get: () => workspace } : undefined
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {} })
  await createTeamDir(stateRoot, { id: 'flow', name: 'flow', captainSessionId: 'captain', createdAt: Date.now(),
    phase: 'running', rerunChecks: true, taskSeq: 0, tasks: [],
    members: ['writer', 'verifier', 'reviewer'].map(name => ({ id: name, name, status: 'working', joinedAt: Date.now() })) })
  const writer = agents.get('writer')
  const dispose = await setup({ agent: writer, on(name, fn) { listeners.set(name, fn); return noop } })
  t.after(dispose)
  const call = (role, name, args = {}) => definitions.get(`agent_teams_${name}`).execute(args, { agent: agents.get(role), signal: new AbortController().signal })
  const state = () => readTeam(stateRoot, 'flow')
  const claim = async (role, id) => {
    const result = await call(role, 'claim_task', { task_id: id })
    const attempt = result.attempt_id
    assert.ok(attempt)
    await call(role, 'update_task', { task_id: id, attempt_id: attempt, status: 'in_progress' })
    return attempt
  }
  return { workspace, stateRoot, agents, warnings, state, call, claim, async fail() {
    writer.session.events.push({ type: 'turn/start', data: { turn: 1 } })
    const pending = listeners.get('agent/error')({ agent: writer, turn: 1, error: new LlmError('sandbox setup failed: SetNamedSecurityInfoW (Win32 5)', 'PI_AI_ERROR') })
    writer.status = 'idle'; settle(); await pending
  } }
}

test('environment failure -> new repair -> real verification rerun -> independent review -> declarable delivery', async t => {
  const h = await fixture(t)
  const contract = { objective: 'Make app ready', inScope: ['app.txt'], acceptance: ['ready'], verify: [check], assignee: 'writer' }
  const original = await h.call('captain', 'create_task', { ...contract, subject: 'original implementation', kind: 'implementation' })
  const oldAttempt = await h.claim('writer', original.task_id)
  await h.fail()
  const failed = structuredClone((await h.state()).tasks[0])
  assert.equal(failed.status, 'failed')
  assert.ok(failed.environmentFailure)
  const blocked = await h.call('captain', 'status')
  assert.equal(blocked.delivery.ok, false)
  assert.match(blocked.tasks[0].environment_recovery, /first-turn failure/)
  await assert.rejects(h.call('writer', 'update_task', { task_id: original.task_id, attempt_id: oldAttempt, status: 'in_progress' }), /immutable|terminal|cannot/)
  // Mark the simulated member busy so automatic scheduling cannot race the explicit member tool calls.
  h.agents.get('writer').status = 'running'
  const repair = await h.call('captain', 'create_task', { ...contract, subject: 'recover original implementation', kind: 'repair', sourceTaskId: original.task_id })
  await assert.rejects(h.call('captain', 'amend_task', { task_id: repair.task_id, reason: 'Try dropping original checks', verify: ['echo unchecked'] }), /preserve the source verify/)
  await assert.rejects(h.call('captain', 'amend_task', { task_id: repair.task_id, reason: 'Try checking another directory', rerunCwd: 'other' }), /preserve the source rerunCwd/)
  const repairAttempt = await h.claim('writer', repair.task_id)
  assert.notEqual(repairAttempt, oldAttempt)
  await assert.rejects(h.call('writer', 'update_task', { task_id: repair.task_id, attempt_id: oldAttempt, status: 'completed' }), /stale attempt/)
  await writeFile(join(h.workspace, 'app.txt'), 'ready')
  const evidence = { acceptanceResults: [{ criterion: 'ready', status: 'passed' }], commandsRun: [{ command: check, status: 'passed', exitCode: 0 }] }
  await h.call('writer', 'update_task', { task_id: repair.task_id, attempt_id: repairAttempt, status: 'completed', changedPaths: ['app.txt'], ...evidence })
  assert.equal((await h.call('captain', 'status')).delivery.ok, false)
  const verify = await h.call('captain', 'create_task', { subject: 'independently verify recovery', kind: 'verification', objective: 'Verify ready',
    assignee: 'verifier', dependencies: [repair.task_id], acceptance: ['ready'], verify: [check], inScope: ['app.txt'] })
  const verifyAttempt = await h.claim('verifier', verify.task_id)
  await assert.rejects(h.call('verifier', 'update_task', { task_id: verify.task_id, attempt_id: verifyAttempt, status: 'completed',
    acceptanceResults: evidence.acceptanceResults, commandsRun: [{ command: check, status: 'not_run' }] }), /not_run/)
  await assert.rejects(h.call('verifier', 'update_task', { task_id: verify.task_id, attempt_id: verifyAttempt, status: 'completed',
    acceptanceResults: evidence.acceptanceResults, commandsRun: [{ command: check, status: 'blocked' }] }), /blocked/)
  // A false green claim is rejected by a real process before the genuine success.
  await writeFile(join(h.workspace, 'app.txt'), 'wrong')
  await assert.rejects(h.call('verifier', 'update_task', { task_id: verify.task_id, attempt_id: verifyAttempt, status: 'completed', ...evidence }), /rerun rejected/)
  await writeFile(join(h.workspace, 'app.txt'), 'ready')
  await h.call('verifier', 'update_task', { task_id: verify.task_id, attempt_id: verifyAttempt, status: 'completed', ...evidence })
  const verified = (await h.state()).tasks.find(task => task.id === verify.task_id)
  assert.equal(verified.rerun.results[0].exitCode, 0)
  assert.equal((await h.call('captain', 'status')).delivery.ok, false)
  const review = await h.call('captain', 'create_task', { subject: 'independently review recovery', kind: 'review', objective: 'Review ready change',
    assignee: 'reviewer', reviewedTaskId: repair.task_id, dependencies: [verify.task_id], acceptance: ['no blockers'] })
  await assert.rejects(h.call('writer', 'claim_task', { task_id: review.task_id }), /assigned|independent|authored/)
  const reviewAttempt = await h.claim('reviewer', review.task_id)
  await h.call('reviewer', 'update_task', { task_id: review.task_id, attempt_id: reviewAttempt, status: 'completed', verdict: 'pass', output: 'Reviewed app.txt after independent verification; no blockers.' })
  const final = await h.call('captain', 'status')
  assert.equal(final.delivery.ok, true, JSON.stringify(final.delivery))
  assert.deepEqual((await h.state()).tasks[0], failed, 'failed history was rewritten')
  // Editing after the green verdict invalidates delivery again.
  await writeFile(join(h.workspace, 'app.txt'), 'unreviewed')
  assert.equal((await h.call('captain', 'status')).delivery.ok, false)
})
