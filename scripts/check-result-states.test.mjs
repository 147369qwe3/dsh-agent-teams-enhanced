import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, access } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseCommandResults } from '../lib/tools-quality.js'
import { createTeamDir, readTeam } from '../lib/state.js'
import { evaluateQualityCompletion } from '../lib/quality-gates.js'
import { deliveryReport } from '../lib/qg-delivery.js'
import { rerunCommands } from '../lib/rerun.js'

const commands = ['passed', 'failed', 'not_run', 'blocked'].map(status => ({ command: `check-${status}`, status }))
const task = { id: 't1', subject: 'verify', kind: 'verification', status: 'in_progress', attempt: 1, dependencies: [],
  acceptance: ['works'], acceptanceResults: [{ criterion: 'works', status: 'passed' }],
  verify: commands.map(result => result.command), commandsRun: commands, createdAt: 1, updatedAt: 1 }

test('all four states survive durable storage and are counted separately', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-check-states-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const team = { id: 'team', name: 'team', captainSessionId: 'captain', createdAt: 1, taskSeq: 1, members: [], tasks: [task] }
  await createTeamDir(root, team)
  const actual = await readTeam(root, 'team')
  assert.deepEqual(actual.tasks[0].commandsRun, parseCommandResults(commands))
  const report = deliveryReport(actual, { ok: false, blockers: ['pending'], warnings: [] })
  assert.ok(report.evidence.some(line => line.includes('1 passed, 1 failed, 1 not_run, 1 blocked')))
})

for (const status of ['not_run', 'blocked']) test(`${status} cannot satisfy completion or acquire an exit code`, () => {
  const update = { status: 'completed', commandsRun: [{ command: 'check', status }] }
  const result = evaluateQualityCompletion({ ...task, verify: ['check'], commandsRun: undefined }, update)
  assert.equal(result.ok, false)
  assert.match(result.error, new RegExp(status))
  assert.throws(() => parseCommandResults([{ command: 'check', status, exitCode: 0 }]), /cannot have an exitCode/)
})

test('unexecuted and blocked checks do not execute a command during rerun', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-check-rerun-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const marker = join(root, 'must-not-exist')
  const command = `"${process.execPath}" -e "require('fs').writeFileSync('must-not-exist', 'ran')"`
  const outcomes = await rerunCommands(root, [{ command, status: 'not_run' }, { command, status: 'blocked' }])
  assert.deepEqual(outcomes.map(({ exitCode, ok }) => ({ exitCode, ok })), [{ exitCode: null, ok: false }, { exitCode: null, ok: false }])
  await assert.rejects(access(marker), { code: 'ENOENT' })
})
