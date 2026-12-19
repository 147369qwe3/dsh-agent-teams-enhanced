import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveTeamDir, createTeamDir, readArchivedTeam, readMailbox, appendMailbox, createMessage, listArchiveGenerations, listArchivedTeamIds, readTeam, writeArchivedSummary } from '../lib/state.js'
import { collectArchivedTeamsActivity } from '../lib/snapshot.js'

const team = name => ({ id: 't', name, captainSessionId: 'captain', createdAt: 0, taskSeq: 0, members: [], tasks: [] })
const preparedMarker = (teamState = team('prepared')) => `prepared:${createHash('sha256')
  .update(JSON.stringify([teamState.id, teamState.createdAt, teamState.captainSessionId]))
  .digest('hex')}\n`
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

test('archive marker preparation fails before the live source is moved', async t => {
  const root = await fixture(t)
  await createTeamDir(root, team('still-live'))
  await mkdir(join(root, 'archive'), { recursive: true })
  await mkdir(join(root, 'archive', '.committed-t'))
  await assert.rejects(archiveTeamDir(root, 't'), /EISDIR|EACCES|EPERM/u)
  assert.equal((await readTeam(root, 't')).name, 'still-live')
  await assert.rejects(listArchiveGenerations(root, 't'), /EISDIR|EACCES|EPERM/u)
})

test('a prepared marker without a live source still exposes a committed-but-missing archive', async t => {
  const root = await fixture(t)
  await mkdir(join(root, 'archive'), { recursive: true })
  await writeFile(join(root, 'archive', '.committed-t'), preparedMarker())
  assert.deepEqual((await listArchiveGenerations(root, 't')).map(item => item.generation), ['original'])
  await assert.rejects(readArchivedTeam(root, 't'), /incomplete: missing team directory/u)
})

test('retry after a crash between preparing and moving the original archive succeeds', async t => {
  const root = await fixture(t)
  await createTeamDir(root, team('original'))
  await mkdir(join(root, 'archive'), { recursive: true })
  await writeFile(join(root, 'archive', '.committed-t'), preparedMarker())
  const archived = await archiveTeamDir(root, 't')
  assert.equal(archived.generation, 'original')
  assert.equal((await readArchivedTeam(root, 't')).name, 'original')
  assert.deepEqual((await listArchiveGenerations(root, 't')).map(item => item.generation), ['original'])
})

test('retry after a crash preparing a later generation removes only the draft and keeps real history', async t => {
  const root = await fixture(t)
  await createTeamDir(root, team('first')); const first = await archiveTeamDir(root, 't')
  await createTeamDir(root, team('second'))
  const draft = '9999999999999-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const draftRoot = join(root, 'archive', '.generations', 't', draft)
  await mkdir(draftRoot, { recursive: true })
  await writeFile(join(draftRoot, '.committed-t'), preparedMarker())
  const second = await archiveTeamDir(root, 't')
  assert.notEqual(second.generation, draft)
  assert.equal((await readArchivedTeam(root, 't')).name, 'second')
  assert.deepEqual((await listArchiveGenerations(root, 't')).map(item => item.generation), [first.generation, second.generation])
  assert.equal((await readArchivedTeam(root, 't', first.generation)).name, 'first')
})

test('a new team reusing an id cannot turn a lost committed archive into a disposable draft', async t => {
  const root = await fixture(t)
  const oldTeam = team('old')
  await createTeamDir(root, oldTeam)
  await archiveTeamDir(root, 't')
  const marker = join(root, 'archive', '.committed-t')
  // Simulate final marker finalization failing, then the committed directory
  // itself being lost. A fresh team may legitimately reuse the id.
  await writeFile(marker, preparedMarker(oldTeam))
  await rm(join(root, 'archive', 't'), { recursive: true })
  await createTeamDir(root, { ...team('new'), createdAt: 1 })
  assert.deepEqual((await listArchiveGenerations(root, 't')).map(item => item.generation), ['original'])
  await assert.rejects(readArchivedTeam(root, 't'), /incomplete: missing team directory/u)
  const next = await archiveTeamDir(root, 't')
  assert.notEqual(next.generation, 'original')
  assert.deepEqual((await listArchiveGenerations(root, 't')).map(item => item.generation), ['original', next.generation])
  assert.equal(await readFile(marker, 'utf8'), preparedMarker(oldTeam), 'the lost archive evidence was replaced or discarded')
  await assert.rejects(readArchivedTeam(root, 't', 'original'), /incomplete: missing team directory/u)
  assert.equal((await readArchivedTeam(root, 't')).name, 'new')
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

test('a latest generation missing team.json is damaged, not permission to fall back', async t => {
  const root = await fixture(t)
  await createTeamDir(root, team('first')); const first = await archiveTeamDir(root, 't')
  await createTeamDir(root, team('second')); const second = await archiveTeamDir(root, 't')
  await rm(join(second.stateRoot, 't', 'team.json'))
  assert.deepEqual((await listArchiveGenerations(root, 't')).map(item => item.generation), [first.generation, second.generation])
  await assert.rejects(readArchivedTeam(root, 't'), /incomplete: missing team\.json/u)
  assert.equal((await readArchivedTeam(root, 't', first.generation)).name, 'first')
  const explicit = await collectArchivedTeamsActivity(
    { logger: { warn() {} }, agents: { get() {} } },
    [{ workspace: 'workspace', stateRoot: root }], 'captain', first.generation,
  )
  assert.equal(explicit[0].name, 'first')
  const warnings = []
  const activity = await collectArchivedTeamsActivity(
    { logger: { warn: message => warnings.push(message) }, agents: { get() {} } },
    [{ workspace: 'workspace', stateRoot: root }], 'captain',
  )
  assert.deepEqual(activity, [])
  assert.equal(warnings.length, 1)
})

test('a latest generation missing its committed team directory cannot fall back, but older history stays selectable', async t => {
  const root = await fixture(t)
  await createTeamDir(root, team('first')); const first = await archiveTeamDir(root, 't')
  await createTeamDir(root, team('second')); const second = await archiveTeamDir(root, 't')
  await rm(join(second.stateRoot, 't'), { recursive: true })
  assert.deepEqual((await listArchiveGenerations(root, 't')).map(item => item.generation), [first.generation, second.generation])
  await assert.rejects(readArchivedTeam(root, 't'), /incomplete: missing team directory/u)
  assert.equal((await readArchivedTeam(root, 't', first.generation)).name, 'first')
  const warnings = []
  const ctx = { logger: { warn: message => warnings.push(message) }, agents: { get() {} } }
  const roots = [{ workspace: 'workspace', stateRoot: root }]
  assert.deepEqual(await collectArchivedTeamsActivity(ctx, roots, 'captain'), [])
  assert.equal(warnings.length, 1)
  const explicit = await collectArchivedTeamsActivity(ctx, roots, 'captain', first.generation)
  assert.equal(explicit[0].name, 'first')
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
