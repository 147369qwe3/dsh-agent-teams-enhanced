import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readTeam } from '../lib/state.js'

const REPAIR = fileURLToPath(new URL('./legacy-finding-ledger-repair.mjs', import.meta.url))
const finding = id => ({ id, severity: 'medium', problem: `problem ${id}`, requiredFix: `fix ${id}` })
const team = {
  id: 'legacy',
  name: 'legacy',
  captainSessionId: 'session-1',
  createdAt: 1,
  taskSeq: 3,
  members: [],
  tasks: [
    { id: 't1', subject: 'one', status: 'failed', dependencies: [], createdAt: 1, updatedAt: 1, kind: 'implementation', attempt: 1, findings: [finding('F-1')] },
    { id: 't2', subject: 'two', status: 'failed', dependencies: [], createdAt: 1, updatedAt: 1, kind: 'requirements', attempt: 2, findings: [finding('F-2'), finding('F-3')] },
  ],
}

async function withTeam(body) {
  const root = mkdtempSync(join(tmpdir(), 'agentteams-ledger-repair-'))
  const teamDir = join(root, 'legacy')
  try {
    mkdirSync(join(teamDir, 'inbox'), { recursive: true })
    writeFileSync(join(teamDir, 'team.json'), JSON.stringify(team, null, 2))
    await body(root, teamDir)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('dry run reports scope without touching the team or ledger', async () => {
  await withTeam((root, teamDir) => {
    const output = execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir], { encoding: 'utf8' })
    const report = JSON.parse(output)
    assert.equal(report.apply, false)
    assert.deepEqual(report.tasks, ['t1', 't2'])
    assert.equal(report.events, 3)
    assert.equal(readdirSync(teamDir).includes('finding-dispositions.jsonl'), false)
    assert.deepEqual(JSON.parse(readFileSync(join(teamDir, 'team.json'), 'utf8')), team)
  })
})

test('apply records immutable observations and leaves after-read writable', async () => {
  await withTeam(async (root, teamDir) => {
    execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--apply'], { stdio: 'ignore' })
    const ledger = readFileSync(join(teamDir, 'finding-dispositions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(ledger.length, 3)
    assert.deepEqual(ledger.map(event => event.action), ['observed', 'observed', 'observed'])
    assert.deepEqual(ledger.map(event => event.ledgerSeq), [1, 2, 3])
    const repaired = await readTeam(root, 'legacy')
    assert.equal(repaired.findingLedgerError, undefined)
    assert.equal(repaired.findingLedgerHead, 3)
    assert.equal(repaired.tasks[0].findingHistory.length, 1)
    assert.equal(repaired.tasks[1].findingHistory.length, 2)
    assert.equal(repaired.tasks[0].findings[0].resolved, undefined)
    assert.equal(repaired.tasks[1].findings[0].resolved, undefined)
  })
})

test('a second apply is refused instead of duplicating observations', async () => {
  await withTeam((root, teamDir) => {
    execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--apply'], { stdio: 'ignore' })
    assert.throws(
      () => execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir], { stdio: 'pipe' }),
      (error) => /already has a finding ledger head/u.test(String(error.stderr ?? '')),
    )
  })
})
