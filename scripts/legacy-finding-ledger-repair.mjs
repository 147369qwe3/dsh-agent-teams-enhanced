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
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--team-dir') teamDir = args[++i]
  else if (args[i] === '--apply') apply = true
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
