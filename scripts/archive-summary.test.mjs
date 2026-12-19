import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveSummaryMarkdown } from '../lib/archive-summary.js'
import { createTeamDir, readArchivedTeam, readTeam, writeArchivedSummary } from '../lib/state.js'
import { registerAgentTeamsTools } from '../lib/tools.js'

function task(id, status, kind = 'work', extra = {}) {
  return { id, subject: `task ${id}`, kind, status, dependencies: [], attempt: 0, createdAt: 1, updatedAt: 2, ...extra }
}

function teamState(tasks = [], members = []) {
  return { id: 'd', name: 'd', captainSessionId: 'captain', createdAt: 0, taskSeq: tasks.length, members, tasks }
}

/**
 * Two days of real usage left eleven teams whose archive was only readable by
 * parsing team.json: nothing said which tasks carried a gate, which verdicts
 * were recorded, or where the evidence went.
 */
test('archive summary: states the gate, the verdicts and the evidence that bound them', () => {
  const text = archiveSummaryMarkdown(teamState([
    task('t1', 'completed', 'implementation', {
      assignee: 'writer',
      changedPaths: ['src/a.ts', 'src/a.ts', 'src/b.ts'],
      acceptanceResults: [
        { criterion: 'the fix is applied', status: 'passed' },
        { criterion: 'the suite passes', status: 'failed', evidence: 'exit 1' },
      ],
      commandsRun: [{ command: 'node --test tests/a.test.mjs', status: 'passed', exitCode: 0 }],
    }),
    task('t2', 'completed', 'review', {
      assignee: 'reviewer',
      verdict: 'needs_revision',
      round: 1,
      reviewedTaskId: 't1',
      findings: [{
        id: 'F1', severity: 'high', problem: 'the guard is skipped', requiredFix: 'check first', resolved: false,
        file: 'src/a.ts', line: 12,
      }],
    }),
    task('t3', 'cancelled', 'work', { supersedes: ['t0'] }),
  ], [{ id: 'm1', name: 'writer', status: 'removed', role: 'implementer', expert: 'engineering-minimal-change-engineer' }]), new Date('2026-11-17T00:00:00Z'))

  assert.match(text, /^# Team archive summary$/mu)
  assert.match(text, /\*\*d\*\* \(`d`\), archived 2026-11-17T00:00:00\.000Z\./u)
  assert.match(text, /quality gates: on — 2 gated, 1 work/u)
  assert.match(text, /expert: `engineering-minimal-change-engineer`/u)
  assert.match(text, /acceptance 1\/2 passed — failed: the suite passes/u)
  assert.match(text, /`node --test tests\/a\.test\.mjs` passed \(exit 0\)/u)
  assert.match(text, /\[high\] F1 open \(src\/a\.ts:12\): the guard is skipped/u)
  assert.match(text, /changed paths \(2\): `src\/a\.ts`, `src\/b\.ts`/u)
  assert.match(text, /replaces t0/u)
  assert.match(text, /reviewed t1/u)
  assert.match(text, /verdicts: needs_revision 1/u)
})

test('archive summary: an all-work team is told the gate never ran', () => {
  const text = archiveSummaryMarkdown(teamState([
    task('w1', 'completed', 'work', { verdict: 'pass' }),
    task('w2', 'completed', 'work'),
  ]))
  assert.match(text, /quality gates: off — 2 work task\(s\), 0 gated\. No gate bound evidence for this work\./u)
  assert.match(text, /kinds: work 2/u)
  assert.match(text, /verdicts: pass 1/u)
})

test('archive summary: a terminal task set is task state, not a delivery verdict', () => {
  // One failed and one cancelled task is the shape that used to read as
  // "open work: none" inside the Delivery section, i.e. as passing delivery.
  const text = archiveSummaryMarkdown(teamState([
    task('t1', 'completed', 'implementation'),
    task('t2', 'failed', 'review'),
    task('t3', 'cancelled', 'implementation'),
  ]))
  const delivery = text.slice(text.indexOf('## Delivery'), text.indexOf('## Members'))
  assert.match(delivery, /tasks: 3/u)
  assert.doesNotMatch(delivery, /open work|terminal status|delivery verdict/u)
  assert.match(text, /- task status: every task reached a terminal status \(completed, failed or cancelled\); a terminal status is not a delivery verdict/u)
})

test('archive summary: an empty team still renders a usable record', () => {
  const text = archiveSummaryMarkdown(teamState([], []))
  assert.match(text, /_no tasks_/u)
  assert.match(text, /_no teammates; the captain worked alone_/u)
  assert.doesNotMatch(text, /open work/u)
  assert.match(text, /delivery|quality gates: off/u)
})

test('archive summary: table cells cannot break the table or the document', () => {
  const text = archiveSummaryMarkdown(teamState([
    task('x|y', 'completed', 'work', { assignee: 'a\nb', subject: 'line\nbreak' }),
  ]))
  assert.match(text, /x\\\|y/u)
  assert.match(text, /a b/u)
  assert.doesNotMatch(text.split('\n').find(line => line.startsWith('| x')), /\n/u)
})

test('archive summary: a very large record is bounded instead of unbounded', () => {
  const findings = Array.from({ length: 80 }, (_, index) => ({
    id: `F${index}`, severity: 'low', problem: 'p'.repeat(200), requiredFix: 'f',
  }))
  const tasks = Array.from({ length: 200 }, (_, index) => task(
    `t${index}`, 'completed', index % 2 === 0 ? 'review' : 'work',
    { findings: index % 2 === 0 ? findings : undefined, changedPaths: [`src/f${index}.ts`] },
  ))
  const text = archiveSummaryMarkdown(teamState(tasks))
  assert.ok(text.length <= 24_000, `summary was ${text.length} characters`)
})

/** The summary must land beside the archive, not in the live team directory. */
test('delete: the archive carries a summary the next session can read', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'archive-summary-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    await createTeamDir(root, teamState([task('t1', 'completed', 'implementation', { changedPaths: ['src/a.ts'] })], []))
    const result = await rt.call('delete', {})
    assert.equal(result.deleted, true)
    assert.equal(typeof result.summary_path, 'string', 'delete did not report where the summary went')
    assert.equal(result.summary_path, join(root, 'archive', 'd', 'summary.md'))
    const text = await readFile(result.summary_path, 'utf8')
    assert.match(text, /^# Team archive summary/u)
    assert.match(text, /quality gates: on — 1 gated, 0 work/u)
    assert.ok(!text.includes('\uFFFD'), 'the summary contains a replacement character')
    // The digest is part of the archive, so the live directory is gone and the
    // archived record is still readable.
    assert.equal(existsSync(join(root, 'd')), false)
    assert.equal((await readArchivedTeam(root, 'd')).id, 'd')
    assert.match(rt.render('delete', result), /Archive summary: .*summary\.md/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('writeArchivedSummary writes the given text verbatim and reports its path', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'archive-write-'))
  try {
    await mkdir(join(workspace, 'archive', 'd'), { recursive: true })
    // A summary is part of a committed archive record. An incomplete directory
    // must not gain a sidecar that makes it look complete.
    await assert.rejects(writeArchivedSummary(workspace, 'd', '# orphan\n'), /missing team\.json/u)
    await writeFile(join(workspace, 'archive', 'd', 'team.json'), JSON.stringify(teamState()), 'utf8')
    const path = await writeArchivedSummary(workspace, 'd', '# hello\n')
    assert.equal(path, join(workspace, 'archive', 'd', 'summary.md'))
    assert.equal(await readFile(path, 'utf8'), '# hello\n')
    assert.ok((await stat(path)).size > 0)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('AC-3: the status tool paginates the finding ledger with a stable cursor', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'archive-status-'))
  const root = join(workspace, '.agent-teams')
  try {
    const finding = id => ({ id, severity: 'low', problem: `problem ${id}`, requiredFix: `fix ${id}` })
    const event = (seq, action, id) => ({
      eventId: `t1-${seq}`, ledgerSeq: seq, teamId: 'd', taskId: 't1', seq, attempt: 1, at: seq, actor: 'checker',
      action, finding: finding(id), revision: `rev-${seq}`,
      ...(action === 'resolved' ? { resolvingReviewTaskId: 'r1', resolvingReviewAttempt: 1 } : {}),
    })
    const events = [event(1, 'observed', 'F1'), event(2, 'resolved', 'F2'), event(3, 'withdrawn', 'F3'), event(4, 'observed', 'F4')]
    const rt = runtime(workspace)
    await createTeamDir(root, teamState([task('t1', 'completed', 'implementation', { findingHistory: events })]))
    const stored = await readTeam(root, 'd')
    await writeFile(join(root, 'd', 'finding-dispositions.jsonl'), `${events.map(item => JSON.stringify(item)).join('\n')}\n`)
    stored.findingLedgerHead = events.length
    await writeFile(join(root, 'd', 'team.json'), JSON.stringify(stored, null, 2))

    const first = await rt.call('status', { findings_limit: 2 })
    assert.equal(first.finding_history.total, 4)
    assert.equal(first.finding_history.shown, 2)
    assert.equal(first.finding_history.resolved, 1)
    assert.equal(first.finding_history.withdrawn, 1)
    assert.equal(first.finding_history.next_cursor, 2)
    assert.deepEqual(first.finding_history.events.map(item => item.event_id), ['t1-1', 't1-2'])
    const second = await rt.call('status', { findings_cursor: first.finding_history.next_cursor, findings_limit: 2 })
    assert.deepEqual(second.finding_history.events.map(item => item.event_id), ['t1-3', 't1-4'])
    assert.equal(second.finding_history.next_cursor, null)
    assert.equal(second.finding_history.has_more, false)
    assert.match(rt.render('status', first), /Finding history: 4 event\(s\)/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('AC-3: the archive summary names the archive id and canonical ledger instead of claiming completeness', () => {
  const events = [
    { eventId: 'e1', ledgerSeq: 1, teamId: 'd', taskId: 't1', seq: 1, attempt: 1, at: 1, actor: 'checker', action: 'observed', finding: { id: 'F1', severity: 'high', problem: 'open', requiredFix: 'fix' }, revision: 'rev-1' },
    { eventId: 'e2', ledgerSeq: 2, teamId: 'd', taskId: 't1', seq: 2, attempt: 2, at: 2, actor: 'checker', action: 'withdrawn', finding: { id: 'F1', severity: 'high', problem: 'open', requiredFix: 'fix' }, revision: 'rev-1' },
  ]
  const text = archiveSummaryMarkdown({ ...teamState([task('t1', 'completed', 'implementation', { attempt: 2, findingHistory: events })]), findingLedgerHead: 2 })
  assert.match(text, /archive id: `d`/u)
  assert.match(text, /canonical team record: `archive\/d\/team\.json`/u)
  assert.match(text, /canonical finding ledger: `archive\/d\/finding-dispositions\.jsonl`/u)
  assert.match(text, /^## Finding disposition history/mu)
  assert.match(text, /ledger head: 2 committed event\(s\)/u)
  assert.match(text, /recorded dispositions: withdrawn 1/u)
  assert.ok(text.length <= 24_000)
})

/**
 * Real case: `stage4-t8-formal-close` ran a clean quality chain and recorded no
 * findings, so no `finding-dispositions.jsonl` was ever written — yet its summary
 * promised one "next to this summary" as authoritative. Anyone auditing that archive
 * follows the promise and finds nothing, which reads as a deleted ledger.
 */
test('archive summary: names no finding ledger when the team recorded none', () => {
  const text = archiveSummaryMarkdown(teamState([
    task('t2', 'completed', 'implementation', {
      attempt: 1,
      findings: [{ id: 'F1', severity: 'medium', problem: 'carried over', requiredFix: 'fix it' }],
    }),
  ]))
  assert.match(text, /canonical team record: `archive\/d\/team\.json`/u)
  assert.doesNotMatch(text, /canonical finding ledger/u)
  assert.doesNotMatch(text, /^## Finding disposition history/mu)
})

/** Minimal real tool host, the same shape the quality-gate suites use. */
function runtime(workspace) {
  const definitions = new Map()
  const captain = { id: 'captain', status: 'idle', options: { provider: 'fake', model: 'fake' }, session: { header: { cwd: workspace, seedLength: 0 }, events: [], append() {}, requestHeader() { return { config: { provider: 'fake', model: 'fake' } } } }, steer() {}, followup() {}, cancel() {}, whenIdle: async () => {} }
  const ctx = {
    effect: setup => setup(), on: () => () => {},
    tools: { register: definition => definitions.set(definition.name, definition) },
    agents: { list: () => [], get: id => id === 'captain' ? captain : undefined, listChildren: async () => [], listDescendants: async () => [] },
    llm: { resolveCallConfig: async config => config, listModels: async () => [] },
    subagents: { registerContinuableSetup: () => () => {}, listChildren: async () => [], listDescendants: async () => [], followup: async () => 'accepted', interrupt() {}, drainContinuableChildren: async () => {} },
    logger: { debug() {}, warn() {} },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {}, toolPolicies: {} })
  return {
    definitions,
    call: (name, args) => definitions.get(`agent_teams_${name}`).execute(args, { agent: captain, signal: new AbortController().signal }),
    render: (name, value) => definitions.get(`agent_teams_${name}`).output.render({}, value).map(part => part.text).join('\n'),
  }
}
