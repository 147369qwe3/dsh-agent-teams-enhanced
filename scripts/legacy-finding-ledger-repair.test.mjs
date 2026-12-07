import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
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

// --- AC-2 / AC-5: crash, truncation, and recovery at the process boundary ---

const ledgerPath = teamDir => join(teamDir, 'finding-dispositions.jsonl')

function tailEvent(team, index) {
  return {
    eventId: `tail-${index}`,
    ledgerSeq: (team.findingLedgerHead ?? 0) + index,
    teamId: team.id,
    taskId: 't1',
    seq: (team.findingLedgerHead ?? 0) + index,
    attempt: 1,
    at: 1,
    actor: 'crash-writer',
    action: 'observed',
    finding: finding(`F-tail-${index}`),
    revision: `tail-revision-${index}`,
  }
}

test('readTeam fails closed on a ledger tail the team record never committed', async () => {
  await withTeam(async (root, teamDir) => {
    execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--apply'], { stdio: 'ignore' })
    const team = JSON.parse(readFileSync(join(teamDir, 'team.json'), 'utf8'))
    appendFileSync(ledgerPath(teamDir), `${JSON.stringify(tailEvent(team, 1))}\n`)
    const crashed = await readTeam(root, 'legacy')
    assert.match(crashed.findingLedgerError, /finding ledger head mismatch: state=3, ledger=4/u)
  })
})

test('truncate-to-head removes only the uncommitted tail and never invents a resolution', async () => {
  await withTeam(async (root, teamDir) => {
    execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--apply'], { stdio: 'ignore' })
    const team = JSON.parse(readFileSync(join(teamDir, 'team.json'), 'utf8'))
    const committed = readFileSync(ledgerPath(teamDir), 'utf8')
    appendFileSync(ledgerPath(teamDir), `${JSON.stringify(tailEvent(team, 1))}\n`)
    const dry = JSON.parse(execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--truncate-to-head'], { encoding: 'utf8' }))
    assert.equal(dry.mode, 'truncate-to-head')
    assert.equal(dry.head, 3)
    assert.equal(dry.before, 4)
    assert.equal(dry.removed, 1)
    assert.equal(dry.apply, false)
    // Dry run changes nothing; only `--apply` rewrites the ledger.
    assert.equal(readFileSync(ledgerPath(teamDir), 'utf8'), `${committed}${JSON.stringify(tailEvent(team, 1))}\n`)
    execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--truncate-to-head', '--apply'], { stdio: 'ignore' })
    assert.equal(readFileSync(ledgerPath(teamDir), 'utf8'), committed)
    assert.ok(existsSync(`${ledgerPath(teamDir)}.pre-truncate.bak`))
    assert.deepEqual(JSON.parse(readFileSync(join(teamDir, 'team.json'), 'utf8')), team)
    const repaired = await readTeam(root, 'legacy')
    assert.equal(repaired.findingLedgerError, undefined)
    assert.equal(repaired.findingLedgerHead, 3)
    assert.deepEqual(repaired.tasks.flatMap(task => task.findingHistory.map(event => event.action)), ['observed', 'observed', 'observed'])
  })
})

test('truncate-to-head refuses a ledger whose committed prefix is invalid', async () => {
  await withTeam(async (root, teamDir) => {
    execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--apply'], { stdio: 'ignore' })
    const team = JSON.parse(readFileSync(join(teamDir, 'team.json'), 'utf8'))
    appendFileSync(ledgerPath(teamDir), `${JSON.stringify(tailEvent(team, 1))}\n`)
    const lines = readFileSync(ledgerPath(teamDir), 'utf8').trim().split('\n')
    lines[1] = '[]'
    writeFileSync(ledgerPath(teamDir), `${lines.join('\n')}\n`)
    assert.throws(
      () => execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--truncate-to-head', '--apply'], { stdio: 'pipe' }),
      (error) => /committed prefix is invalid|does not match the committed head/u.test(String(error.stderr ?? '')),
    )
    assert.equal(readFileSync(ledgerPath(teamDir), 'utf8').trim().split('\n').length, 4)
  })
})

test('truncate-to-head repairs a partially written trailing JSON line', async () => {
  await withTeam(async (root, teamDir) => {
    execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--apply'], { stdio: 'ignore' })
    const committed = readFileSync(ledgerPath(teamDir), 'utf8')
    appendFileSync(ledgerPath(teamDir), '{"eventId":"half-written"')
    const crashed = await readTeam(root, 'legacy')
    assert.match(crashed.findingLedgerError, /malformed JSON at line 4/u)
    execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--truncate-to-head', '--apply'], { stdio: 'ignore' })
    assert.equal(readFileSync(ledgerPath(teamDir), 'utf8'), committed)
    assert.equal((await readTeam(root, 'legacy')).findingLedgerError, undefined)
  })
})

test('a process killed between the ledger append and the team commit stays detectable', async () => {
  await withTeam(async (root, teamDir) => {
    execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--apply'], { stdio: 'ignore' })
    const team = JSON.parse(readFileSync(join(teamDir, 'team.json'), 'utf8'))
    // The child appends exactly one committed-shaped event and then kills
    // itself at the process boundary; there is no sleep and no chance for the
    // team record to catch up.
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { appendFileSync, readFileSync } from 'node:fs'
      import { join } from 'node:path'
      const dir = process.argv[1]
      const team = JSON.parse(readFileSync(join(dir, 'team.json'), 'utf8'))
      const event = ${JSON.stringify(tailEvent(team, 1)).replace(/"ledgerSeq":3/u, '"ledgerSeq":4').replace(/"seq":3/u, '"seq":4')}
      appendFileSync(join(dir, 'finding-dispositions.jsonl'), JSON.stringify(event) + '\\n')
      process.kill(process.pid, 'SIGKILL')
    `, teamDir], { encoding: 'utf8' })
    assert.ok(child.status !== 0 || child.signal !== null, `child exited normally: status=${child.status} signal=${child.signal}`)
    const crashed = await readTeam(root, 'legacy')
    assert.match(crashed.findingLedgerError, /head mismatch/u)
    execFileSync(process.execPath, [REPAIR, '--team-dir', teamDir, '--truncate-to-head', '--apply'], { stdio: 'ignore' })
    const repaired = await readTeam(root, 'legacy')
    assert.equal(repaired.findingLedgerError, undefined)
    assert.equal(repaired.findingLedgerHead, 3)
  })
})
