import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveTeamDir, createTeamDir, readArchivedTeam, readMailbox, appendMailbox, createMessage, listArchiveGenerations, listArchivedTeamIds, readTeam, writeArchivedSummary } from '../lib/state.js'
import { collectArchivedTeamsActivity } from '../lib/snapshot.js'

const team = name => ({ id: 't', name, captainSessionId: 'captain', createdAt: 0, taskSeq: 0, members: [], tasks: [] })
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'teams-generations-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('same-id archives retain every generation and its own mailbox and summary', async t => {
  const root = await fixture(t)
  await createTeamDir(root, team('first'))
  await appendMailbox(root, 't', 'captain', createMessage('captain', 'captain', 'first mail'))
  const first = await archiveTeamDir(root, 't')
  const firstPath = await writeArchivedSummary(root, 't', 'first summary', first.generation)
  const before = await readFile(join(first.stateRoot, 't', 'team.json'), 'utf8')
  await createTeamDir(root, team('second'))
  await appendMailbox(root, 't', 'captain', createMessage('captain', 'captain', 'second mail'))
  const second = await archiveTeamDir(root, 't')
  await writeArchivedSummary(root, 't', 'second summary', second.generation)
  assert.notEqual(first.generation, second.generation)
  assert.equal((await readArchivedTeam(root, 't')).name, 'second')
  assert.equal((await readArchivedTeam(root, 't', first.generation)).name, 'first')
  assert.equal(await readFile(join(first.stateRoot, 't', 'team.json'), 'utf8'), before)
  assert.equal(await readFile(firstPath, 'utf8'), 'first summary')
  assert.equal((await readMailbox(first.stateRoot, 't', 'captain'))[0].content, 'first mail')
  assert.equal((await readMailbox(second.stateRoot, 't', 'captain'))[0].content, 'second mail')
  assert.deepEqual(await listArchivedTeamIds(root), ['t'])
  await assert.rejects(writeArchivedSummary(root, 't', 'overwrite old', first.generation), /EEXIST/)
  await assert.rejects(readArchivedTeam(root, 't', '../../t'), /invalid archive generation/)
})

test('failed later archive leaves the live source and all historical bytes intact', async t => {
  const root = await fixture(t)
  await createTeamDir(root, team('first')); const first = await archiveTeamDir(root, 't')
  await createTeamDir(root, team('second'))
  const original = fs.rename
  fs.rename = async (source, target) => {
    if (source === join(root, 't')) throw Object.assign(new Error('injected archive move failure'), { code: 'EIO' })
    return original(source, target)
  }; syncBuiltinESMExports()
  try { await assert.rejects(archiveTeamDir(root, 't'), /injected archive move failure/) }
  finally { fs.rename = original; syncBuiltinESMExports() }
  assert.equal((await readTeam(root, 't')).name, 'second')
  assert.equal((await readArchivedTeam(root, 't', first.generation)).name, 'first')
  assert.equal((await listArchiveGenerations(root, 't')).length, 1)
})

test('interrupted empty preparation is ignored; committed archive needs no index or summary', async t => {
  const root = await fixture(t)
  await createTeamDir(root, team('original')); await archiveTeamDir(root, 't')
  await mkdir(join(root, 'archive', '.generations', 't', '9999999999999-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), { recursive: true })
  assert.equal((await readArchivedTeam(root, 't')).name, 'original')
  await createTeamDir(root, team('committed')); const next = await archiveTeamDir(root, 't')
  assert.equal((await readArchivedTeam(root, 't')).name, 'committed')
  const roots = [{ workspace: 'workspace', stateRoot: root }], ctx = { logger: { warn() {} }, agents: { get() {} } }
  const latest = await collectArchivedTeamsActivity(ctx, roots, 'captain')
  assert.equal(latest.length, 1); assert.equal(latest[0].archiveGeneration, next.generation)
  assert.equal(latest[0].name, 'committed')
  const history = await collectArchivedTeamsActivity(ctx, roots, 'captain', 'all')
  assert.equal(history.length, 2)
  assert.equal((await collectArchivedTeamsActivity(ctx, roots, 'captain', 'original'))[0].name, 'original')
  assert.equal((await collectArchivedTeamsActivity(ctx, roots, 'other', 'all')).length, 0)
  // A damaged latest record is an error, not permission to present an older record as latest.
  await writeFile(join(next.stateRoot, 't', 'team.json'), '{broken')
  await assert.rejects(readArchivedTeam(root, 't'))
  assert.equal((await readArchivedTeam(root, 't', 'original')).name, 'original')
})

test('reusing a team id under another captain does not hide the original conversation history', async t => {
  const root = await fixture(t)
  await createTeamDir(root, team('old captain')); await archiveTeamDir(root, 't')
  await createTeamDir(root, { ...team('new captain'), captainSessionId: 'other' }); await archiveTeamDir(root, 't')
  const ctx = { logger: { warn() {} }, agents: { get() {} } }, roots = [{ workspace: 'workspace', stateRoot: root }]
  const old = await collectArchivedTeamsActivity(ctx, roots, 'captain')
  assert.equal(old.length, 1); assert.equal(old[0].name, 'old captain'); assert.deepEqual(old[0].archiveGenerations, ['original'])
  const latest = await collectArchivedTeamsActivity(ctx, roots, 'other')
  assert.equal(latest.length, 1); assert.equal(latest[0].name, 'new captain')
})
