#!/usr/bin/env node
/**
 * One-off offline recovery for a legacy AgentTeams team that predates the
 * append-only finding ledger. Dry-run by default; `--apply` writes a new
 * `finding-dispositions.jsonl` and team record. It records only findings
 * already present in team.json as immutable observations and never infers a
 * resolution, verdict, or task state. An existing ledger or a team with any
 * findingHistory is refused.
 *
 * Usage:
 *   node scripts/legacy-finding-ledger-repair.mjs --team-dir <dir>
 *   node scripts/legacy-finding-ledger-repair.mjs --team-dir <dir> --apply
 *   node scripts/legacy-finding-ledger-repair.mjs --team-dir <dir> --truncate-to-head [--apply]
 *
 * `--truncate-to-head` is the recovery path for a ledger whose tail was
 * appended but whose team record never committed the new head (for example a
 * process killed between the ledger append and the team.json rename). It only
 * removes lines beyond the committed `findingLedgerHead`; it never invents an
 * event, a resolution, or a head, and it refuses when the committed prefix is
 * itself malformed.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

function fail(message) {
  console.error(`legacy finding ledger repair: ${message}`)
  process.exitCode = 1
}

const args = process.argv.slice(2)
let teamDir
let apply = false
let truncateToHead = false
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--team-dir') teamDir = args[++i]
  else if (args[i] === '--apply') apply = true
  else if (args[i] === '--truncate-to-head') truncateToHead = true
  else { fail(`unknown argument ${args[i]}`); process.exit(1) }
}
if (!teamDir) { fail('--team-dir is required'); process.exit(1) }

const teamPath = join(teamDir, 'team.json')
if (!existsSync(teamPath)) { fail(`missing ${teamPath}`); process.exit(1) }
const before = readFileSync(teamPath, 'utf8')
const team = JSON.parse(before.replace(/^\uFEFF/u, ''))
const teamId = basename(teamDir)
const ledgerPath = join(teamDir, 'finding-dispositions.jsonl')

function revision(finding) {
  return createHash('sha256').update(JSON.stringify({
    id: finding.id, severity: finding.severity, file: finding.file, line: finding.line,
    problem: finding.problem, requiredFix: finding.requiredFix,
  })).digest('hex')
}

// Recovery mode runs before the legacy-bootstrap guards: it exists precisely
// for a team that already has a ledger and a committed head.
if (truncateToHead) {
  if (team.findingLedgerHead === undefined) { fail('team has no committed finding ledger head to truncate to'); process.exit(1) }
  if (!existsSync(ledgerPath)) { fail(`missing ${ledgerPath}`); process.exit(1) }
  const head = team.findingLedgerHead
  const raw = readFileSync(ledgerPath, 'utf8')
  const lines = raw.split(/\r?\n/u).filter(Boolean)
  if (lines.length <= head) { fail(`ledger has ${lines.length} line(s); nothing beyond committed head ${head} to truncate`); process.exit(1) }
  for (let index = 0; index < head; index += 1) {
    try {
      const event = JSON.parse(lines[index])
      if (event.ledgerSeq !== index + 1 || event.teamId !== (team.id ?? teamId)) {
        fail(`ledger line ${index + 1} does not match the committed head; refusing to truncate`)
        process.exit(1)
      }
    } catch {
      fail(`ledger line ${index + 1} is malformed; refusing to truncate a ledger whose committed prefix is invalid`)
      process.exit(1)
    }
  }
  const removed = lines.length - head
  console.log(JSON.stringify({
    teamId: team.id ?? teamId, mode: 'truncate-to-head', head,
    before: lines.length, after: head, removed, ledgerPath, apply,
  }, null, 2))
  if (!apply) process.exit(0)
  const backupPath = `${ledgerPath}.pre-truncate.bak`
  if (!existsSync(backupPath)) writeFileSync(backupPath, raw, 'utf8')
  const tempLedger = `${ledgerPath}.tmp`
  writeFileSync(tempLedger, lines.slice(0, head).join('\n') + '\n', { encoding: 'utf8' })
  renameSync(tempLedger, ledgerPath)
  console.log(`truncated: removed ${removed} line(s) beyond head ${head}; backup at ${backupPath}`)
  process.exit(0)
}

if (team.findingLedgerHead !== undefined) { fail('team already has a finding ledger head'); process.exit(1) }
if (team.tasks.some(task => (task.findingHistory?.length ?? 0) > 0)) { fail('team already has finding history'); process.exit(1) }
if (existsSync(ledgerPath)) { fail('finding-dispositions.jsonl already exists'); process.exit(1) }

const records = []
for (const task of team.tasks) for (const finding of task.findings ?? []) records.push({ taskId: task.id, finding })
const at = Date.now()
const events = records.map((record, index) => ({
  eventId: randomUUID(),
  ledgerSeq: index + 1,
  teamId: team.id ?? teamId,
  taskId: record.taskId,
  seq: index + 1,
  attempt: team.tasks.find(task => task.id === record.taskId)?.attempt,
  at,
  actor: 'system-ledger-recovery',
  action: 'observed',
  finding: record.finding,
  revision: revision(record.finding),
}))

const report = {
  teamId: team.id ?? teamId,
  tasks: [...new Set(records.map(record => record.taskId))],
  events: records.length,
  ledgerPath,
  apply,
}
console.log(JSON.stringify(report, null, 2))
if (!apply || records.length === 0) process.exit(0)

const backupPath = `${teamPath}.pre-ledger.bak`
if (!existsSync(backupPath)) copyFileSync(teamPath, backupPath)
const tempLedger = `${ledgerPath}.tmp`
writeFileSync(tempLedger, events.map(event => JSON.stringify(event)).join('\n') + '\n', { encoding: 'utf8', flag: 'wx' })
for (const event of events) {
  const task = team.tasks.find(candidate => candidate.id === event.taskId)
  task.findingHistory = [...(task.findingHistory ?? []), event]
}
team.findingLedgerHead = events.length
const tempTeam = `${teamPath}.tmp`
writeFileSync(tempTeam, JSON.stringify(team, null, 2) + '\n', 'utf8')
renameSync(tempLedger, ledgerPath)
renameSync(tempTeam, teamPath)
console.log(`applied: ${events.length} observation(s); backup at ${backupPath}`)
