import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectStateWriter, recoverStateWriter } from '../lib/state-writer.js'
import { readTeam, readArchivedTeam, readMailbox } from '../lib/state.js'

async function fixture(t, operation) {
  const workspace = await mkdtemp(join(tmpdir(), 'teams-hard-crash-')), root = join(workspace, '.agent-teams')
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const member = name => ({ id: name, name, status: 'working', provider: 'fake', model: 'fake', joinedAt: 1 })
  const task = { id: 't1', subject: 'work', kind: 'work', status: 'in_progress', assignee: 'writer', dependencies: [], attempt: 1, attemptId: 'old', createdAt: 1, updatedAt: 1 }
  const team = { id: 't', name: 't', captainSessionId: 'captain', createdAt: 1, taskSeq: 1, phase: 'running', halted: true,
    members: [member('writer'), member('successor')], tasks: [task] }
  if (operation === 'approve') { team.phase = 'staged'; delete team.halted; team.members = [{ ...member('writer'), id: '', status: 'idle' }]; Object.assign(task, { status: 'pending', attempt: 0 }); delete task.attemptId }
  if (operation === 'archive') { team.members = []; team.tasks = []; team.taskSeq = 0 }
  await mkdir(join(root, 't', 'inbox'), { recursive: true })
  await writeFile(join(root, 't', 'team.json'), JSON.stringify(team))
  if (operation === 'remove') await writeFile(join(root, 't', 'inbox', 'writer.jsonl'), JSON.stringify({ id: 'm', from: 'captain', to: 'writer', content: 'old assignment', ts: 1 }) + '\n')
  return { workspace, root }
}
async function launch(t, fixture, operation, boundary) {
  const child = fork(new URL('./fixtures/state-crash-worker.mjs', import.meta.url), [fixture.workspace, operation, boundary], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  let stderr = ''; child.stderr.on('data', value => { stderr += value })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  const [message] = await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw new Error(`worker exited early: ${stderr}`) })])
  return { child, message }
}
async function crash(t, f, operation, boundary) {
  const { child, message } = await launch(t, f, operation, boundary)
  assert.equal(message.boundary, boundary, JSON.stringify(message))
  const owner = inspectStateWriter(f.root), ended = once(child, 'exit'); child.kill('SIGKILL'); await ended
  recoverStateWriter(f.root, owner.token, true)
}
async function retry(t, f, operation) {
  const { child, message } = await launch(t, f, operation, 'none')
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
  return message
}

for (const side of ['before', 'after']) test(`approval hard crash ${side} commit retains a truthful approval phase`, { timeout: 30000 }, async t => {
  const f = await fixture(t, 'approve'); await crash(t, f, 'approve', `team-1:${side}`)
  const saved = await readTeam(f.root, 't')
  assert.equal(saved.phase, side === 'before' ? 'staged' : 'running')
  const result = await retry(t, f, 'approve')
  if (side === 'before') assert.equal(result.result?.status, 'running', JSON.stringify(result))
  else { assert.ok(result.error, JSON.stringify(result)); assert.equal((await readTeam(f.root, 't')).approvedAt, saved.approvedAt) }
})

for (const boundary of ['discard:before', 'discard:after', 'team-1:before', 'team-1:after', 'retired:before', 'retired:after', 'team-2:before', 'team-2:after']) test(`member removal hard crash at ${boundary} preserves revocation and can retry`, { timeout: 30000 }, async t => {
  const f = await fixture(t, 'remove'); await crash(t, f, 'remove', boundary)
  const saved = await readTeam(f.root, 't'), task = saved.tasks[0]
  const beforeRevocation = ['discard:before', 'discard:after', 'team-1:before'].includes(boundary)
  assert.equal(task.status, beforeRevocation ? 'in_progress' : 'pending'); assert.equal(task.attemptId, beforeRevocation ? 'old' : undefined)
  if (!beforeRevocation) assert.equal(task.reassigning, boundary !== 'team-2:after')
  const result = await retry(t, f, 'remove')
  assert.equal(result.error, undefined, JSON.stringify(result)); assert.ok(result.drains >= 1)
  const finished = (await readTeam(f.root, 't')).tasks[0]
  assert.equal(finished.reassigning, false); assert.equal(finished.attemptId, undefined); assert.equal(finished.attempt, 1)
})

for (const boundary of ['mail-1:before', 'mail-1:after', 'mail-2:before', 'mail-2:after']) test(`mailbox hard crash at ${boundary} does not duplicate a retried report`, { timeout: 30000 }, async t => {
  const f = await fixture(t, 'mail'); await crash(t, f, 'mail', boundary)
  assert.equal((await readMailbox(f.root, 't', 'captain')).length, boundary === 'mail-1:before' ? 0 : 1)
  const result = await retry(t, f, 'mail'); assert.equal(result.error, undefined, JSON.stringify(result))
  const messages = await readMailbox(f.root, 't', 'captain')
  assert.equal(messages.length, 1); assert.equal(messages[0].content, 'retained report')
})

for (const boundary of ['team-1:before', 'team-1:after', 'archive:before', 'archive:after', 'summary:before', 'summary:after']) test(`archive hard crash at ${boundary} retains exactly one complete team location`, { timeout: 30000 }, async t => {
  const f = await fixture(t, 'archive'); await crash(t, f, 'archive', boundary)
  const moved = ['archive:after', 'summary:before', 'summary:after'].includes(boundary)
  assert.equal((await readTeam(f.root, 't'))?.id, moved ? undefined : 't')
  assert.equal((await readArchivedTeam(f.root, 't'))?.id, moved ? 't' : undefined)
  const result = await retry(t, f, 'archive')
  if (!moved) assert.equal(result.result?.deleted, true, JSON.stringify(result))
  else assert.ok(result.error, JSON.stringify(result))
  assert.equal((await readArchivedTeam(f.root, 't')).id, 't'); assert.equal(await readTeam(f.root, 't'), undefined)
})
