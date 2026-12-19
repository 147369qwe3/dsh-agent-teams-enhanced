import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotWorkspacePaths } from '../lib/artifacts.js'
import { canDeclareDelivery } from '../lib/quality-gates.js'
import { auditTeamWorkspace } from '../lib/workspace-audit.js'

test('directory/evidence matrix binds the reviewed bytes and attempt, including valid main and private flows', async t => {
  const root = await mkdtemp(join(tmpdir(), 'teams-evidence-matrix-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const main = join(root, 'main'), copy = join(root, 'private')
  for (const directory of [main, copy]) { await mkdir(join(directory, 'src'), { recursive: true }); await writeFile(join(directory, 'src', 'app.ts'), 'export const value = 1\n') }
  const bind = directory => snapshotWorkspacePaths(directory, ['src/app.ts']).artifacts
  const make = directory => ({ id: 'matrix', name: 'matrix', captainSessionId: 'captain', createdAt: 1, taskSeq: 2,
    members: ['writer', 'reviewer'].map(name => ({ id: name, name, status: 'idle', joinedAt: 1 })), tasks: [
      { id: 'w', subject: 'write', kind: 'implementation', status: 'completed', assignee: 'writer', attempt: 1, dependencies: [], createdAt: 1, updatedAt: 2,
        objective: 'produce the module', acceptance: ['module works'], inScope: ['src/'], verify: ['node --test'], changedPaths: ['src/app.ts'], writeAuthors: ['writer'], writeAuthorsComplete: true,
        acceptanceResults: [{ criterion: 'module works', status: 'passed' }], commandsRun: [{ command: 'node --test', status: 'passed', exitCode: 0 }] },
      { id: 'r', subject: 'review', kind: 'review', status: 'completed', assignee: 'reviewer', attempt: 1, dependencies: ['w'], reviewedTaskId: 'w', reviewedAttempt: 1,
        verdict: 'pass', reviewedScope: ['src/'], reviewedArtifacts: bind(directory), objective: 'review module', acceptance: ['no blockers'], createdAt: 2, updatedAt: 3 },
    ] })
  const deliver = (team, directory) => canDeclareDelivery(team, auditTeamWorkspace(directory, team))
  for (const directory of [main, copy]) { const result = deliver(make(directory), directory); assert.equal(result.ok, true, JSON.stringify(result)) }
  const recorded = make(copy)
  await writeFile(join(copy, 'src', 'app.ts'), 'export const value = 2\n')
  assert.equal(deliver(recorded, main).ok, true, 'unchanged main bytes still match their recorded content')
  assert.equal(deliver(recorded, copy).ok, false, 'main-tree evidence must not vouch for changed private bytes')
  const fresh = make(copy)
  assert.equal(deliver(fresh, copy).ok, true)
  assert.equal(deliver(fresh, main).ok, false, 'private-tree evidence must not vouch for changed main bytes')
  const staleAttempt = structuredClone(fresh); staleAttempt.tasks[0].attempt++
  assert.equal(deliver(staleAttempt, copy).ok, false)
  const selfReview = structuredClone(fresh); selfReview.tasks[1].assignee = 'writer'
  assert.equal(deliver(selfReview, copy).ok, false)
  await writeFile(join(copy, 'src', 'added.ts'), 'export const newUnreviewedFile = true\n')
  assert.equal(deliver(fresh, copy).ok, false, 'directory scopes cannot admit new unreviewed files')
})
