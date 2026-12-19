import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir, readTeam } from '../lib/state.js'
const noop = () => {}
async function fixture(t, { failFirst = false } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-remove-drain-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), definitions = new Map()
  const agents = new Map(['captain', 'writer', 'successor'].map(id => [id, { id, status: 'running',
    session: { header: { cwd: workspace, ...id === 'captain' ? {} : { parentSession: 'captain' } }, events: [], append: noop } }]))
  let drains = 0
  const ctx = { on: () => noop, effect: fn => fn(), logger: { warn: noop, debug: noop },
    tools: { register: tool => definitions.set(tool.name, tool) },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    llm: { resolveCallConfig: async request => request, listModels: async () => [{ id: 'fake' }], listProviders: () => [{ id: 'fake' }] },
    subagents: { registerContinuableSetup: () => noop, followup: async () => 'accepted',
      async drainContinuableChildren() { drains++; entered.resolve(); if (failFirst && drains === 1) throw new Error('injected drain failure'); await release.promise } } }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {} })
  const stateRoot = join(workspace, '.agent-teams')
  await createTeamDir(stateRoot, { id: 'remove', name: 'remove', captainSessionId: 'captain', createdAt: 1, taskSeq: 1, phase: 'running',
    members: ['writer', 'successor'].map(name => ({ id: name, name, status: 'working', joinedAt: 1 })),
    tasks: [{ id: 't1', subject: 'work', kind: 'work', status: 'in_progress', assignee: 'writer', dependencies: [], attempt: 1, attemptId: 'old', createdAt: 1, updatedAt: 1 }] })
  t.after(() => release.resolve())
  return { entered, release, state: () => readTeam(stateRoot, 'remove'),
    call: (role, name, args) => definitions.get(`agent_teams_${name}`).execute(args, { agent: agents.get(role), signal: new AbortController().signal }) }
}

test('removed member tasks cannot be claimed before its activation has drained', async t => {
  const h = await fixture(t)
  const removing = h.call('captain', 'remove_member', { name: 'writer' })
  const outcome = removing.then(value => ({ value }), error => ({ error }))
  await h.entered.promise
  try {
    await assert.rejects(h.call('successor', 'claim_task', { task_id: 't1' }), /reassign|handoff|stopping/)
    const task = (await h.state()).tasks[0]
    assert.equal(task.attemptId, undefined)
    assert.equal(task.reassigning, true)
  } finally { h.release.resolve(); await outcome }
  const result = await outcome
  assert.equal(result.error, undefined)
  const claim = await h.call('successor', 'claim_task', { task_id: 't1' })
  assert.notEqual(claim.attempt_id, 'old')
})

test('failed member removal stays fenced, rejects revival, and can retry the same drain', async t => {
  const h = await fixture(t, { failFirst: true })
  await assert.rejects(h.call('captain', 'remove_member', { name: 'writer' }), /injected drain failure/)
  await assert.rejects(h.call('successor', 'claim_task', { task_id: 't1' }), /reassign|handoff|stopping/)
  await assert.rejects(h.call('captain', 'add_member', { name: 'writer', provider: 'fake', model: 'fake' }), /still stopping/)
  h.release.resolve()
  const retry = await h.call('captain', 'remove_member', { name: 'writer' })
  assert.deepEqual(retry.requeued_tasks, ['t1'])
  assert.equal((await h.state()).tasks[0].reassigning, false)
  assert.ok((await h.call('successor', 'claim_task', { task_id: 't1' })).attempt_id)
})

test('removal completion does not reopen a task cancelled while the member was draining', async t => {
  const h = await fixture(t)
  const removing = h.call('captain', 'remove_member', { name: 'writer' })
  const outcome = removing.then(value => ({ value }), error => ({ error }))
  await h.entered.promise
  try {
    await h.call('captain', 'update_task', { task_id: 't1', status: 'cancelled', output: 'abandoned during removal' })
  } finally { h.release.resolve(); await outcome }
  assert.equal((await outcome).error, undefined)
  const task = (await h.state()).tasks[0]
  assert.equal(task.status, 'cancelled')
  assert.equal(task.reassigning, false)
  assert.equal(task.attemptId, undefined)
  await assert.rejects(h.call('successor', 'claim_task', { task_id: 't1' }), /cancelled|finished|cannot|closed/)
})
