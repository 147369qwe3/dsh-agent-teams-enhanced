import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reviewEligibilityError, reviewBlocker, validateCreateTask, evaluateQualityCompletion, canDeclareDelivery, planQualityFollowUp, verdictScopePatterns } from '../lib/quality-gates.js'
import { reviewCoverageIssue } from '../lib/qg-delivery.js'
import { findingRecords, findingRevision, recordFindingHistory } from '../lib/qg-findings.js'
import { beginTaskAttempt, invalidateTaskAttempt, createTeamDir, readTeam, writeTeam, setWriteBaseline } from '../lib/state.js'
import { installTeamScheduler } from '../lib/scheduler.js'
import { registerAgentTeamsTools } from '../lib/tools.js'

const member = name => ({ id: name, name, status: 'idle', joinedAt: 0 })
const artifact = path => ({ path, present: true, sha256: 'a'.repeat(64) })
const baseline = (task, owner) => setWriteBaseline(task, { at: 0, artifacts: [artifact('a.js')] }, ['a.js'], owner)
const writer = (id = 'A', owner = 'writerA', paths = ['a.js']) => ({ id, subject: id, kind: 'implementation', status: 'completed', dependencies: [], assignee: owner, writeAuthors: [owner], writeAuthorsComplete: true, attempt: 1, createdAt: 0, updatedAt: 1, acceptance: ['done'], verify: ['test'], acceptanceResults: [{ criterion: 'done', status: 'passed' }], commandsRun: [{ command: 'test', status: 'passed', exitCode: 0 }], inScope: ['./'], changedPaths: paths })
const review = (target = 'A', paths = ['a.js']) => ({ id: `R${target}`, subject: 'review', kind: 'review', status: 'pending', reviewedTaskId: target, dependencies: [target], assignee: 'checker', attempt: 0, createdAt: 2, updatedAt: 3, objective: 'review', acceptance: ['no blockers'], reviewedAttempt: 1, reviewedArtifacts: paths.map(artifact) })
const teamOf = tasks => ({ id: 'fixture', name: 'fixture', captainSessionId: 'captain', createdAt: 0, taskSeq: tasks.length, members: ['writerA', 'writerB', 'checker'].map(member), tasks })
const passed = review => ({ ...review, status: 'completed', verdict: 'pass', attempt: 1 })
const lifecycle = events => events.map((event, index) => ({ seq: index + 1, at: index + 1, ...event }))
const validNoExecution = () => ({ state: 'audited-no-execution', scope: ['a.js'], reason: 'No capability was issued.' })
const validNoDelta = () => {
  const snapshot = { at: 1, artifacts: [artifact('a.js')] }
  const writeBaseline = { attempt: 1, attemptId: 'cap-1', owner: 'writerA', scope: ['a.js'], snapshot }
  const writeLifecycle = lifecycle([
    { event: 'created' }, { event: 'baseline', attempt: 1, attemptId: 'cap-1', owner: 'writerA', scope: ['a.js'], snapshot },
    { event: 'capability-granted', attempt: 1, attemptId: 'cap-1', owner: 'writerA' },
    { event: 'capability-revoked', attempt: 1, attemptId: 'cap-1', owner: 'writerA' },
    { event: 'cancelled', attempt: 1, attemptId: 'cap-1', owner: 'writerA' },
    { event: 'writer-quiescent', attempt: 1, attemptId: 'cap-1', owner: 'writerA' },
  ])
  return { writeBaseline, writeLifecycle, cancelledWriteAudit: { state: 'audited-no-delta', scope: ['a.js'], baseline: snapshot, final: { ...snapshot, at: 2 } } }
}

test('independent review: author chain, bad target/dependency/source and cycles fail closed', () => {
  const a = writer(); const r = review(); const team = teamOf([a, r])
  assert.equal(reviewEligibilityError(team, r, 'checker', true), undefined)
  assert.match(reviewEligibilityError(team, r, 'writerA'), /authored/)
  assert.equal(validateCreateTask(team, { ...r, assignee: 'writerA' }).ok, false)
  assert.match(reviewEligibilityError(team, { ...r, dependencies: [] }), /depend/)
  for (const kind of ['work', 'review', 'verification', 'requirements', 'integration']) assert.match(reviewEligibilityError(teamOf([{ ...a, kind }]), r), /implementation\/repair/)
  const repair = { ...writer('B', 'writerB'), kind: 'repair', sourceTaskId: 'A', dependencies: ['A'] }
  const rb = review('B'); const chain = teamOf([a, repair, rb])
  for (const author of ['writerA', 'writerB']) assert.match(reviewEligibilityError(chain, rb, author), /authored/)
  repair.sourceTaskId = 'missing'
  assert.match(reviewEligibilityError(chain, rb), /invalid source/)
  repair.sourceTaskId = 'B'
  assert.match(reviewEligibilityError(chain, rb), /cycle/)
})

test('independent review: reassignment retains prior authors; legacy unknown stays unknown', () => {
  const a = { ...writer(), status: 'pending', attempt: 0, writeAuthors: undefined, writeAuthorsComplete: undefined }
  baseline(a, 'writerA')
  beginTaskAttempt(a, 'writerA'); invalidateTaskAttempt(a, 'writerB'); baseline(a, 'writerB'); beginTaskAttempt(a, 'writerB')
  a.status = 'completed'
  assert.deepEqual(a.writeAuthors, ['writerA', 'writerB'])
  assert.equal(a.writeAuthorsComplete, true)
  assert.match(reviewEligibilityError(teamOf([a]), review(), 'writerA'), /authored/)
  const legacy = { ...writer(), writeAuthors: undefined, writeAuthorsComplete: undefined }
  invalidateTaskAttempt(legacy, 'writerB'); baseline(legacy, 'writerB'); beginTaskAttempt(legacy, 'writerB'); legacy.status = 'completed'
  assert.equal(legacy.writeAuthorsComplete, false)
  assert.match(reviewEligibilityError(teamOf([legacy]), review()), /unknown historical/)
})

test('independent review: no candidate and automatic repair never select a source author', () => {
  const a = writer(); const r = { ...review(), assignee: undefined }
  const team = teamOf([a, r]); team.members = [member('writerA')]
  assert.match(reviewBlocker(team, r), /no independent reviewer/)
  const failed = { ...r, assignee: 'writerA', status: 'failed', verdict: 'needs_revision', findings: [{ id: 'F', severity: 'high', problem: 'bug', requiredFix: 'fix a.js', file: 'a.js' }] }
  team.tasks = [a, failed]
  const next = planQualityFollowUp(team, failed).created.find(item => item.kind === 'review')
  assert.equal(next.assignee, undefined)
})

test('delivery: A never covers B; repair must bind all ancestor paths and current attempt', () => {
  const a = writer('A', 'writerA', ['a.js', 'b.js']); const b = writer('B', 'writerB', ['c.js'])
  const ra = passed(review('A', ['a.js', 'b.js'])); const rb = passed(review('B', ['c.js']))
  const team = teamOf([a, b, ra]); const audit = { artifacts: ['a.js', 'b.js', 'c.js'].map(artifact) }
  assert.ok(canDeclareDelivery(team, audit).blockers.some(item => item.startsWith('B:')))
  team.tasks.push(rb)
  assert.equal(canDeclareDelivery(team, audit).ok, true)
  const repair = { ...writer('P', 'writerB', ['a.js']), kind: 'repair', dependencies: ['A'], sourceTaskId: 'A' }
  const rp = passed(review('P', ['a.js']))
  team.tasks.push(repair, rp)
  assert.ok(canDeclareDelivery(team, audit).blockers.some(item => item.startsWith('P:')))
  rp.reviewedArtifacts.push(artifact('b.js'))
  assert.equal(canDeclareDelivery(team, audit).ok, true)
  rp.reviewedAttempt = 0
  assert.equal(canDeclareDelivery(team, audit).ok, false)
  rp.reviewedAttempt = 1
  rp.supplementalEvidence = [{ note: 'review c.js too' }]
  team.tasks = team.tasks.filter(item => item !== rb)
  assert.equal(canDeclareDelivery(team, audit).ok, false)
})

test('CORE-A: a failed write superseded by a completed repair may be reviewed; an active one may not', () => {
  // A failed implementation is history once a repair in the same chain carries
  // the current revision. The failed record itself is never rewritten.
  const failed = { ...writer('A'), status: 'failed' }
  const repair = { ...writer('P', 'writerB', ['a.js']), kind: 'repair', sourceTaskId: 'A', dependencies: ['A'] }
  // The legal shape depends only on the repair: the failed ancestor enters the
  // chain through its sourceTaskId, never as a dependency edge.
  const rp = { ...review('P', ['a.js']), dependencies: ['P'] }
  const team = teamOf([failed, repair, rp])
  assert.equal(validateCreateTask(team, rp).ok, true, `the legal shape was rejected: ${JSON.stringify(validateCreateTask(team, rp).error)}`)
  assert.match(String(validateCreateTask(team, { ...rp, dependencies: ['A', 'P'] }).error), /must not depend on failed task/u)
  assert.equal(reviewEligibilityError(team, rp, 'checker', true), undefined, 'a superseded failed ancestor still blocked the review')
  assert.equal(reviewBlocker(team, rp), undefined)
  const audit = { artifacts: ['a.js'].map(artifact) }
  const delivered = canDeclareDelivery({ ...team, tasks: [failed, repair, passed(rp)] }, audit)
  assert.equal(delivered.ok, true, `a repaired-and-reviewed chain was not deliverable: ${JSON.stringify(delivered.blockers)}`)
  assert.equal(failed.status, 'failed', 'the failed record was rewritten')

  // A still-active ancestor is not history: the review must wait for it.
  for (const status of ['pending', 'claimed', 'in_progress']) {
    const active = { ...writer('A'), status }
    const blocked = reviewEligibilityError({ ...teamOf([active, repair, rp]) }, rp, 'checker', true)
    assert.match(String(blocked), new RegExp(`task A is ${status}`), `an active ancestor was reviewed over: ${blocked}`)
  }
  // A repair that exists but never completed supersedes nothing: the review is
  // blocked on the incomplete repair itself, so the failed ancestor is never
  // quietly reviewed through it.
  const incomplete = { ...repair, status: 'in_progress' }
  assert.match(String(reviewEligibilityError(teamOf([failed, incomplete, rp]), rp, 'checker', true)), /task P is in_progress/u)
  // Completeness is never relaxed for the superseded record either.
  const unknown = { ...failed, writeAuthors: undefined, writeAuthorsComplete: undefined }
  assert.match(String(reviewEligibilityError(teamOf([unknown, repair, rp]), rp, 'checker', true)), /unknown historical write authors/)
})

test('CORE-B: the author set follows dependencies, the coverage set only the explicit chain', () => {
  const a = writer('A', 'writerA', ['a/x.js'])
  const c = writer('C', 'writerC', ['c/secret.js'])
  // R serialises behind C but only judges A.
  const r = passed({ ...review('A', ['a/x.js']), dependencies: ['A', 'C'] })
  const audit = { artifacts: ['a/x.js', 'c/secret.js'].map(artifact) }
  const authorsBlocked = canDeclareDelivery(teamOf([a, c, r]), audit)
  assert.ok(authorsBlocked.blockers.some(item => item.startsWith('C:')), `a review that never judged C covered it: ${JSON.stringify(authorsBlocked.blockers)}`)
  // The dependency edge still disqualifies the serialised branch's author: a
  // review that merely waited behind a write must never be its reviewer.
  const serialised = { ...review('A', ['a/x.js']), dependencies: ['A', 'C'] }
  const withAuthor = teamOf([a, c, serialised])
  withAuthor.members = [...withAuthor.members, member('writerC')]
  assert.match(String(reviewEligibilityError(withAuthor, serialised, 'writerC')), /authored C/)
  // And C's own review closes the gap without widening A's coverage.
  const rc = passed({ ...review('C', ['c/secret.js']), dependencies: ['C'] })
  const solved = canDeclareDelivery(teamOf([a, c, r, rc]), audit)
  assert.equal(solved.ok, true, `independent branch reviews did not close delivery: ${JSON.stringify(solved.blockers)}`)
})

test('CORE-C: a coverage blocker names the uncovered path, the attempt and the drift, without repeating itself', () => {
  const twoPaths = writer('A', 'writerA', ['a.js', 'b.js'])
  const partial = passed(review('A', ['b.js']))
  const team = teamOf([twoPaths, partial])
  const audit = { artifacts: ['a.js', 'b.js'].map(artifact) }
  const covered = canDeclareDelivery(team, audit)
  const reason = covered.blockers.find(item => item.startsWith('A:')) ?? ''
  assert.match(reason, /a\.js/, `the uncovered path is not named: ${reason}`)
  assert.doesNotMatch(reason, /current attempt or complete path\/content binding is missing/, `the opaque pre-fix reason is still emitted: ${reason}`)
  const phrases = reason.replace(/^A: /, '').split('; ').map(part => part.replace(/\(.*\)$/u, ''))
  assert.equal(new Set(phrases).size, phrases.length, `the same reason is repeated: ${reason}`)
  // Attempt drift is reported as such, not as an anonymous binding failure.
  const drifted = canDeclareDelivery(teamOf([{ ...twoPaths, attempt: 2 }, passed(review('A', ['a.js', 'b.js']))]), audit)
  assert.ok(drifted.blockers.some(item => /attempt 2 .*bound attempt 1/u.test(item)), `attempt drift is not explained: ${JSON.stringify(drifted.blockers)}`)
  // Byte drift is likewise named.
  const edited = canDeclareDelivery(teamOf([twoPaths, passed(review('A', ['a.js', 'b.js']))]), { artifacts: ['a.js'].map(artifact).concat([{ path: 'b.js', present: true, sha256: 'b'.repeat(64) }]) })
  assert.ok(edited.blockers.some(item => /b\.js changed \(sha256/u.test(item)), `byte drift is not explained: ${JSON.stringify(edited.blockers)}`)
})

test('CORE-E18: a replacement verification must itself be re-reviewed on the current bytes', () => {
  const historical = { ...writer('A'), commandsRun: [{ command: 'test', status: 'passed', exitCode: 7 }], updatedAt: 10 }
  const firstReview = passed({ ...review('A'), createdAt: 3, updatedAt: 3 })
  const verification = { id: 'V', subject: 'verify', kind: 'verification', status: 'completed', dependencies: ['A'], assignee: 'checker', attempt: 1, createdAt: 12, updatedAt: 12, acceptance: ['done'], verify: ['test'], acceptanceResults: [{ criterion: 'done', status: 'passed' }], commandsRun: [{ command: 'test', status: 'passed', exitCode: 0 }], reviewedArtifacts: ['a.js'].map(artifact) }
  const audit = { artifacts: ['a.js'].map(artifact) }
  const base = () => ({ ...teamOf([historical, firstReview, verification]), tasks: [{ ...historical }, { ...firstReview }, { ...verification }] })

  const withoutRereview = canDeclareDelivery(base(), audit)
  assert.equal(withoutRereview.ok, false, 'a replacement verification alone cleared delivery')
  assert.ok(withoutRereview.blockers.some(item => item.includes('V') && /no independent review of V/u.test(item)), `the missing re-review is not named: ${JSON.stringify(withoutRereview.blockers)}`)

  const forEachRereview = (rereview) => {
    const team = base(); team.tasks[1] = rereview
    return canDeclareDelivery(team, audit)
  }
  const okRereview = passed({ ...review('A'), createdAt: 13, updatedAt: 13, dependencies: ['A', 'V'] })
  const accepted = forEachRereview(okRereview)
  assert.equal(accepted.ok, true, `a correct re-review did not clear delivery: ${JSON.stringify(accepted.blockers)}`)
  assert.ok(accepted.warnings.some(item => item.includes('re-reviewed by R')), `the re-review is not reported: ${JSON.stringify(accepted.warnings)}`)
  assert.equal(historical.commandsRun[0].exitCode, 7, 'the historical record was rewritten')

  const predating = forEachRereview(passed({ ...review('A'), createdAt: 11, updatedAt: 11, dependencies: ['A', 'V'] }))
  assert.equal(predating.ok, false, 'a re-review that predates the verification was accepted')
  const unrelated = forEachRereview(passed({ ...review('A'), createdAt: 13, updatedAt: 13 }))
  assert.equal(unrelated.ok, false, 'a re-review that never consumed the verification was accepted')
})

test('F1: an ancestor that never recorded changedPaths still owes the scope its contract declared', () => {
  // A failed round writes no changedPaths, so the repair that supersedes it is
  // the only path record in the chain. The binding must still include the
  // ancestor's declared scope, or the coverage check can never be satisfied and
  // "re-review the current revision" would be advice that cannot work.
  const failed = { ...writer('A', 'writerA', ['src/aa/a.js']), status: 'failed', changedPaths: undefined, inScope: ['src/aa/'], acceptanceResults: undefined, commandsRun: undefined }
  const repair = { ...writer('P', 'writerB', ['src/bb/b.js']), kind: 'repair', sourceTaskId: 'A', dependencies: ['A'], inScope: ['src/aa/', 'src/bb/'] }
  const rp = { ...review('P', ['src/aa/a.js', 'src/bb/b.js']), dependencies: ['P'], reviewedAttempt: 1 }
  const team = teamOf([failed, repair, rp])
  const scope = verdictScopePatterns(team, rp)
  assert.deepEqual([...scope].sort(), ['src/aa/', 'src/bb/b.js'], 'the directory scope of the failed ancestor is missing from the binding')
  const audit = { artifacts: ['src/aa/a.js', 'src/bb/b.js'].map(artifact), expandedScope: ['src/aa/a.js', 'src/bb/b.js'].map(artifact) }
  const delivered = canDeclareDelivery({ ...team, tasks: [failed, repair, passed(rp)] }, audit)
  assert.equal(delivered.ok, true, `a directory inScope on the failed ancestor stayed unsatisfiable: ${JSON.stringify(delivered.blockers)}`)
  assert.ok(!JSON.stringify(delivered.blockers).includes('could not be enumerated'), 'the blocker claimed the directory could not be enumerated')

  // A single-file inScope is the same requirement, not a weaker one.
  const fileScope = { ...failed, inScope: ['src/aa/a.js'] }
  const fileRepair = { ...repair, inScope: ['src/aa/a.js', 'src/bb/'] }
  const fileScope2 = verdictScopePatterns(teamOf([fileScope, fileRepair, rp]), rp)
  assert.deepEqual([...fileScope2].sort(), ['src/aa/a.js', 'src/bb/b.js'], 'the single-file scope of the failed ancestor is missing from the binding')
  const fileDelivered = canDeclareDelivery({ ...team, tasks: [fileScope, fileRepair, passed(rp)] }, audit)
  assert.equal(fileDelivered.ok, true, `a single-file inScope on the failed ancestor stayed unsatisfiable: ${JSON.stringify(fileDelivered.blockers)}`)

  // Changing a path nobody bound must still fail: the check is not relaxed.
  const unbound = { ...rp, reviewedArtifacts: ['src/bb/b.js'].map(artifact) }
  const blocked = canDeclareDelivery({ ...team, tasks: [failed, repair, passed(unbound)] }, audit)
  assert.equal(blocked.ok, false, 'an unbound declared path was accepted')
  assert.ok(blocked.blockers.some(item => item.includes('src/aa/')) || blocked.blockers.some(item => item.includes('src/aa/a.js')),
    `the unbound scope is not named: ${JSON.stringify(blocked.blockers)}`)
})

test('F3: an ordering dependency contributes no bytes to the verdict', () => {
  // A review that merely serialises behind another branch must not be
  // invalidated when that branch legitimately changes afterwards.
  const a = writer('A', 'writerA', ['src/a/x.js'])
  const c = writer('C', 'writerC', ['src/c/y.js'])
  const rp = { ...review('A', ['src/a/x.js']), dependencies: ['A', 'C'] }
  const team = { ...teamOf([a, c, rp]), members: [...teamOf([]).members, member('writerC')] }
  const scope = verdictScopePatterns(team, rp)
  assert.deepEqual([...scope].sort(), ['src/a/x.js'], `an ordering dependency was bound into the verdict: ${JSON.stringify(scope)}`)

  // A real repair chain is still bound: only ordering edges are excluded.
  const repair = { ...writer('P', 'writerB', ['src/a/x.js']), kind: 'repair', sourceTaskId: 'A', dependencies: ['A'] }
  const onRepair = { ...review('P', ['src/a/x.js']), dependencies: ['P'] }
  assert.deepEqual([...verdictScopePatterns(teamOf([a, repair, onRepair]), onRepair)].sort(), ['src/a/x.js'],
    'the repair chain lost its bytes')
})

test('F6: a review whose dependency already failed is rejected on read, not only on create', () => {
  // Only migration or a hand-written record can produce this; the claim path
  // must reject it rather than trusting that creation sealed it.
  const failed = { ...writer('A'), status: 'failed' }
  const legacy = { ...review('A'), dependencies: ['A'] }
  const team = teamOf([failed, legacy])
  const blocked = reviewEligibilityError(team, legacy, 'checker', true)
  assert.match(String(blocked), /must not depend on failed task "A"/u, `a failed dependency was not re-checked: ${blocked}`)
  assert.match(String(reviewBlocker(team, legacy)), /must not depend on failed task "A"/u,
    'the structural blocker hid the failed dependency')

  // The one exception is F4's: a completed repair in the same chain carries
  // that revision, so the dead edge is history rather than an open gap.
  const repair = { ...writer('P', 'writerB', ['a.js']), kind: 'repair', sourceTaskId: 'A', dependencies: ['A'] }
  const onRepair = { ...review('P'), dependencies: ['A', 'P'] }
  assert.equal(reviewEligibilityError(teamOf([failed, repair, onRepair]), onRepair, 'checker', true), undefined,
    'a repaired ancestor was still reported as an unsatisfiable dependency')
})

test('F5: a repair must fix an implementation or a repair, never a verdict', () => {
  // Such a chain can never be judged, and once created it cannot be withdrawn:
  // `cancel` refuses terminal records, `amend` refuses terminal contracts and
  // `remove_task` is staged-only, so the mistake is permanent (F5).
  const a = writer()
  const failedReview = { ...review(), status: 'failed', verdict: undefined }
  const team = teamOf([a, failedReview])
  const created = validateCreateTask(team, { kind: 'repair', subject: 'fix', sourceTaskId: failedReview.id, sourceFindingIds: ['f1'], objective: 'o', acceptance: ['x'], verify: ['t'], inScope: ['a.js'], assignee: 'writerB' })
  assert.equal(created.ok, false, 'a repair of a review was accepted')
  assert.match(String(created.error), /invalid source/u, `the rejection does not name the causal problem: ${created.error}`)

  // The legal sources still work.
  assert.equal(validateCreateTask(team, { kind: 'repair', subject: 'fix', sourceTaskId: 'A', sourceFindingIds: ['f1'], objective: 'o', acceptance: ['x'], verify: ['t'], inScope: ['a.js'], assignee: 'writerB' }).ok, true, 'a repair of an implementation was rejected')
})

test('F2: a review stuck behind a dead ancestor says so, and the captain can still abandon it', async () => {
  // Before this, `reviewBlocker` answered "undefined" for such a review, the
  // scheduler returned silently, and the team had no move left: `edit_plan`
  // refuses a running team, `remove_task` is staged-only, `update_task cancel`
  // demanded a reassign the unfinished dependency rejected (F2).
  const workspace = await mkdtemp(join(tmpdir(), 'f2-blocker-')); const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    const failed = { ...writer('A'), status: 'failed', changedPaths: ['a.js'] }
    const r = { ...review(), id: 'RV', reviewedTaskId: 'A', dependencies: ['A'], assignee: 'checker', attempt: 0 }
    const team = teamOf([failed, r]); team.halted = true
    await createTeamDir(root, team)
    const reason = reviewBlocker(team, r)
    assert.match(String(reason), /failed task "A"|task A is failed/u, `the blocker did not name the dead ancestor: ${reason}`)
    // The same sentence a claim would produce, so status and claim agree.
    assert.equal(reviewEligibilityError(team, r, 'checker', true), reason.slice('RV: '.length))

    // The captain can abandon an unclaimable review without a reassign it
    // could never perform.
    const cancelled = await rt.call('update_task', { task_id: 'RV', status: 'cancelled' })
    assert.equal(cancelled.status, 'cancelled')
    assert.equal((await readTeam(root, team.id)).tasks[1].status, 'cancelled')

    // The allowance is narrow. A review that already started and can actually
    // run stays with its owner: the captain is still told to reassign first.
    const done = writer('B')
    const runnable = { ...review('B'), id: 'RR', reviewedTaskId: 'B', dependencies: ['B'], assignee: 'checker', attempt: 1, status: 'in_progress' }
    const current = await readTeam(root, team.id)
    current.tasks = [done, runnable]; current.halted = true; await writeTeam(root, current)
    await assert.rejects(rt.call('update_task', { task_id: 'RR', status: 'cancelled' }), /reassign_task/u)
    assert.equal((await readTeam(root, team.id)).tasks[1].status, 'in_progress')

    // And a review that is merely *waiting* is not dead: its ancestor is still
    // running, so it may finish and make the review runnable. Cancelling it
    // would throw away work that works a moment later, so the captain is still
    // told to reassign — being blocked is not the same as being over. (A task
    // that never started stays droppable on the older rule, hence attempt 1.)
    const busy = { ...writer('C'), status: 'in_progress', attempt: 1 }
    const waiting = { ...review('C'), id: 'RW', reviewedTaskId: 'C', dependencies: ['C'], assignee: 'checker', attempt: 1 }
    const live = await readTeam(root, team.id)
    live.tasks = [busy, waiting]; live.halted = true; await writeTeam(root, live)
    assert.match(String(reviewBlocker(live, waiting)), /task C is in_progress/u,
      'a waiting review reported no reason while its ancestor was still running')
    await assert.rejects(rt.call('update_task', { task_id: 'RW', status: 'cancelled' }), /reassign_task/u,
      'the captain abandoned a review that could still run')
    assert.equal((await readTeam(root, team.id)).tasks[1].status, 'pending')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('F4: a review whose failed ancestor is already repaired becomes claimable again', async () => {
  // The dependency edge can never turn green on its own once the ancestor
  // failed; the causal edge moved to the repair's sourceTaskId (F4/TOCTOU).
  const workspace = await mkdtemp(join(tmpdir(), 'f4-toctou-')); const root = join(workspace, '.agent-teams')
  try {
    await writeFile(join(workspace, 'a.js'), 'fixture')
    const rt = runtime(workspace)
    const failed = { ...writer('A'), status: 'failed' }
    const repair = { ...writer('P', 'writerB', ['a.js']), kind: 'repair', sourceTaskId: 'A', dependencies: ['A'], attempt: 1 }
    const r = { ...review('P'), id: 'RV', reviewedTaskId: 'P', dependencies: ['A', 'P'], assignee: 'checker', attempt: 0 }
    const team = teamOf([failed, repair, r]); team.halted = true
    await createTeamDir(root, team)
    const claimed = await rt.call('claim_task', { task_id: 'RV' }, rt.agents.get('checker'))
    assert.equal(claimed.status, 'claimed', 'the repaired ancestor still blocked the claim')

    // Without the repair it stays blocked: the allowance is specific.
    const bare = await readTeam(root, team.id)
    bare.tasks = [failed, { ...repair, status: 'in_progress' }, { ...r, status: 'pending', attempt: 0, attemptId: undefined }]
    await writeTeam(root, bare)
    await assert.rejects(rt.call('claim_task', { task_id: 'RV' }, rt.agents.get('checker')), /failed task "A"/u)
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('F7: an invalid record is refused before it reaches disk', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'f7-durable-')); const root = join(workspace, '.agent-teams')
  try {
    const duplicate = teamOf([writer('A'), { ...writer('A'), subject: 'again' }])
    await assert.rejects(createTeamDir(root, duplicate), /duplicated task id/u)
    await assert.rejects(readFile(join(root, duplicate.id, 'team.json'), 'utf8'), /ENOENT/u,
      'a record the reader would reject was written anyway')
    // A valid record still lands.
    await createTeamDir(root, teamOf([writer('A')]))
    assert.equal((await readTeam(root, teamOf([writer('A')]).id)).tasks.length, 1)
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

function runtime(workspace) {
  const definitions = new Map(); const agents = new Map(); const deliveries = []
  const captain = { id: 'captain', status: 'idle', options: { provider: 'fake', model: 'fake' }, session: { header: { cwd: workspace, seedLength: 0 }, events: [], append() {}, requestHeader() { return { config: { provider: 'fake', model: 'fake' } } } }, steer() {}, followup() {}, cancel() {}, whenIdle: async () => {} }
  agents.set(captain.id, captain)
  for (const name of ['writerA', 'writerB', 'checker']) agents.set(name, { ...captain, id: name, status: 'idle' })
  const ctx = { effect: setup => setup(), on: () => () => {}, tools: { register: definition => definitions.set(definition.name, definition) }, agents: { list: () => [], get: id => agents.get(id) }, llm: { resolveCallConfig: async config => config, listModels: async () => [] }, subagents: { registerContinuableSetup: () => () => {}, listChildren: async () => [...agents.keys()].filter(id => id !== 'captain').map(id => ({ id, label: `agent-teams:fixture:${id}` })), listDescendants: async () => [], followup: async (_parent, id) => { deliveries.push(id); return 'accepted' }, interrupt() {}, drainContinuableChildren: async () => {} }, logger: { debug() {}, warn() {} } }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {}, toolPolicies: {} })
  return { ctx, agents, captain, deliveries, call: (name, args, who = captain) => definitions.get(`agent_teams_${name}`).execute(args, { agent: who, signal: new AbortController().signal }) }
}

test('real tools: create/edit/claim/reassign/completion reject authors atomically; partial evidence cannot bypass', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'strict-review-tools-')); const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace); const a = writer(); const r = { ...review(), assignee: undefined }; const team = teamOf([a, r]); team.halted = true
    await createTeamDir(root, team)
    await assert.rejects(rt.call('claim_task', { task_id: r.id }, rt.agents.get('writerA')), /authored/)
    assert.equal((await readTeam(root, team.id)).tasks[1].attempt, 0)
    const claim = await rt.call('claim_task', { task_id: r.id }, rt.agents.get('checker'))
    await assert.rejects(rt.call('reassign_task', { task_id: r.id, assignee: 'writerA' }), /authored/)
    assert.equal((await readTeam(root, team.id)).tasks[1].attemptId, claim.attempt_id)
    const bad = await readTeam(root, team.id); bad.tasks[1].assignee = 'writerA'; bad.tasks[1].status = 'in_progress'; await writeTeam(root, bad)
    await assert.rejects(rt.call('update_task', { task_id: r.id, attempt_id: claim.attempt_id, status: 'completed', verdict: 'pass' }, rt.agents.get('writerA')), /authored/)
    bad.halted = false; bad.tasks = [a]; await writeTeam(root, bad)
    await assert.rejects(rt.call('create_task', { ...review(), subject: 'bad', assignee: 'writerA' }), /authored/)
    bad.tasks.push({ ...review(), assignee: 'checker', attempt: 0 }); await writeTeam(root, bad)
    await assert.rejects(rt.call('edit_plan', { operations: [{ action: 'update_task', task_id: 'RA', assignee: 'writerA' }] }), /authored/)
    const current = await readTeam(root, team.id); assert.equal(current.tasks[1].assignee, 'checker')
    const active = { ...writer('E'), status: 'in_progress', attemptId: 'evidence-attempt' }; current.tasks = [active]; current.halted = true; await writeTeam(root, current)
    await rt.call('update_task', { task_id: 'E', attempt_id: active.attemptId, acceptanceResults: [{ criterion: 'done', status: 'passed' }] }, rt.agents.get('writerA'))
    await assert.rejects(rt.call('update_task', { task_id: 'E', attempt_id: active.attemptId, status: 'completed', commandsRun: [{ command: 'test', status: 'passed', exitCode: 7 }], changedPaths: ['a.js'] }, rt.agents.get('writerA')), /nonzero/)
    assert.equal((await readTeam(root, team.id)).tasks[0].status, 'in_progress')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('cancelled writes fail closed on fabricated no-execution and incomplete no-delta evidence', () => {
  const base = { ...writer(), status: 'cancelled', attempt: 0, findings: undefined, writeLifecycle: lifecycle([{ event: 'created' }, { event: 'cancelled' }]), cancelledWriteAudit: validNoExecution() }
  const noExecution = canDeclareDelivery(teamOf([base]))
  assert.equal(noExecution.blockers.some(item => item.includes('cancelled write evidence is not sufficient')), false)

  const forged = { ...base, writeLifecycle: lifecycle([{ event: 'created' }, { event: 'capability-granted', attempt: 1, attemptId: 'cap-1' }, { event: 'cancelled' }]) }
  assert.match(canDeclareDelivery(teamOf([forged])).blockers.join('\n'), /never-started lifecycle proof/u)

  const delta = { ...writer(), status: 'cancelled', ...validNoDelta() }
  delta.writeLifecycle = delta.writeLifecycle.filter(event => event.event !== 'writer-quiescent').map((event, index) => ({ ...event, seq: index + 1 }))
  assert.match(canDeclareDelivery(teamOf([delta])).blockers.join('\n'), /cannot be proven from the host APIs/u)
})

test('unresolved low findings and ledger integrity failures block delivery', () => {
  const task = { ...writer(), findings: [{ id: 'LOW-1', severity: 'low', problem: 'small defect', requiredFix: 'fix it', disposition: 'risk-acceptance', dispositionReason: 'accepted for now' }] }
  const result = canDeclareDelivery(teamOf([task]))
  assert.match(result.blockers.join('\n'), /finding LOW-1@.*unresolved \[risk-acceptance: accepted for now\]/u)
  const corrupt = teamOf([task]); corrupt.findingLedgerError = 'sequence gap'
  assert.match(canDeclareDelivery(corrupt).blockers.join('\n'), /finding ledger integrity error: sequence gap/u)
})

test('real scheduler: shared review skips author; no candidate never rotates attempts', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'strict-review-scheduler-')); const root = join(workspace, '.agent-teams')
  try {
    await writeFile(join(workspace, 'a.js'), 'fixture')
    const rt = runtime(workspace); const team = teamOf([writer(), { ...review(), assignee: undefined }]); team.members = [member('writerA'), member('checker')]
    await createTeamDir(root, team)
    const dispatched = []; const scheduler = installTeamScheduler(rt.ctx, { stateDir: '.agent-teams', dispatch: async (_captain, _team, member) => { dispatched.push(member); return true } })
    await scheduler.kickTeam(workspace, team.id, rt.captain)
    assert.deepEqual(dispatched, ['checker'])
    const current = await readTeam(root, team.id); assert.equal(current.tasks[1].assignee, 'checker')
    current.tasks[1] = { ...review(), assignee: undefined }; current.members = [member('writerA')]; await writeTeam(root, current)
    await scheduler.kickTeam(workspace, team.id, rt.captain); await scheduler.kickTeam(workspace, team.id, rt.captain)
    assert.equal((await readTeam(root, team.id)).tasks[1].attempt, 0)
    assert.match(reviewBlocker(current, current.tasks[1]), /no independent/)
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

/** AC-4: no bypass may bind a review to a target it did not actually cover. */
function coverageTeam(reviewExtra, audit, targetExtra = {}) {
  const target = {
    id: 'i1', subject: 'i1', kind: 'implementation', status: 'completed', dependencies: [], attempt: 1,
    createdAt: 0, updatedAt: 1, assignee: 'writerA', writeAuthors: ['writerA'], writeAuthorsComplete: true,
    inScope: ['src/a.ts'], changedPaths: ['src/a.ts'], ...targetExtra,
  }
  const review = {
    id: 'r1', subject: 'r1', kind: 'review', status: 'completed', dependencies: ['i1'], attempt: 1,
    createdAt: 0, updatedAt: 1, assignee: 'checker', verdict: 'pass', reviewedTaskId: 'i1', reviewedAttempt: 1,
    reviewedArtifacts: [artifact('src/a.ts')], ...reviewExtra,
  }
  return { team: { id: 'd', name: 'd', captainSessionId: 'captain', createdAt: 0, members: [{ ...member('checker'), status: 'active' }], tasks: [target, review] }, review }
}

test('AC-4: a wildcard scope is rejected instead of binding a phantom path', () => {
  const { team, review } = coverageTeam({ reviewedScope: ['lib/**'], reviewedArtifacts: [artifact('lib/**')] }, { artifacts: [artifact('lib/**')] }, { inScope: ['lib/**'], changedPaths: [] })
  const issue = reviewCoverageIssue(team, review, { artifacts: [artifact('lib/**')] })
  assert.ok(issue, 'a literal `lib/**` scope must not bind anything')
  assert.match(issue, /wildcard|glob|concrete/iu)
})

test('AC-4: a directory scope must have been enumerated into concrete files', () => {
  const { team, review } = coverageTeam({ reviewedScope: ['src/'], reviewedArtifacts: [artifact('src/a.ts')] }, { artifacts: [artifact('src/a.ts')] }, { inScope: ['src/'], changedPaths: [] })
  assert.match(reviewCoverageIssue(team, review, { artifacts: [artifact('src/a.ts')] }), /never enumerated/iu)
  assert.match(reviewCoverageIssue(team, review, { artifacts: [artifact('src/a.ts')], expandedScope: [artifact('src/b.ts')] }), /src\/b\.ts.*never (bound|reviewed)/u)
})

function resolutionFixture() {
  const finding = { id: 'F1', severity: 'high', problem: 'still open', requiredFix: 'fix it' }
  const sourceEvent = { eventId: 'r1-e1', seq: 1, attempt: 1, at: 1, actor: 'checker', action: 'observed', finding, revision: findingRevision(finding) }
  const impl = { id: 'i1', subject: 'i1', kind: 'implementation', status: 'completed', dependencies: [], attempt: 1, createdAt: 0, updatedAt: 1, assignee: 'writerA', writeAuthors: ['writerA'], writeAuthorsComplete: true, inScope: ['src/a.ts'], changedPaths: ['src/a.ts'] }
  const sourceReview = { id: 'r1', subject: 'r1', kind: 'review', status: 'completed', dependencies: ['i1'], attempt: 1, createdAt: 0, updatedAt: 1, assignee: 'checker', verdict: 'needs_revision', reviewedTaskId: 'i1', reviewedAttempt: 1, findings: [finding], findingHistory: [sourceEvent] }
  const resolved = { ...finding, resolved: true, resolves: { taskId: 'r1', attempt: 1, findingId: 'F1', revision: findingRevision(finding) } }
  const closing = extra => ({ ...sourceReview, id: 'r2', verdict: 'pass', reviewedTaskId: 'r1', reviewedArtifacts: [artifact('src/a.ts')], findings: [resolved], findingHistory: [{ eventId: 'r2-e1', seq: 1, attempt: 1, at: 2, actor: 'checker', action: 'resolved', finding: resolved, revision: findingRevision(finding), resolvingReviewTaskId: 'r2', resolvingReviewAttempt: 1 }], ...extra })
  const team = tasks => ({ id: 'd', name: 'd', captainSessionId: 'captain', createdAt: 0, members: [{ ...member('checker'), status: 'active' }], tasks })
  const repair = { ...impl, id: 'p1', kind: 'repair', sourceTaskId: 'i1', dependencies: ['i1'], assignee: 'writerB', writeAuthors: ['writerB'], findingSourceTaskIds: ['r1'], sourceFindingIds: ['F1'] }
  const close = closing({ reviewedTaskId: 'p1', dependencies: ['p1'] })
  return { team: team([impl, sourceReview, repair, close]), sourceReview, repair, close, resolved }
}
function openResolution(fixture, audit = { artifacts: [artifact('src/a.ts')] }) {
  return findingRecords(fixture.team, (_source, review) => reviewCoverageIssue(fixture.team, review, audit) === undefined)
}
test('AC-4: exact finding provenance closes through a fully audited independent repair review', () => {
  const f = resolutionFixture()
  assert.equal(reviewCoverageIssue(f.team, f.close, { artifacts: [artifact('src/a.ts')] }), undefined)
  assert.equal(openResolution(f).length, 0)
  assert.equal(openResolution(f, {}).length, 1, 'without an audit the finding stays open')
  assert.equal(findingRecords(f.team).length, 1, 'no callback cannot establish a resolution')
  const direct = resolutionFixture(); direct.close.reviewedTaskId = 'i1'; direct.close.dependencies = ['i1']; assert.equal(openResolution(direct).length, 0)
  const multi = resolutionFixture(); const second = { ...multi.repair, id: 'p2', sourceTaskId: 'p1', dependencies: ['p1'], findingSourceTaskIds: [], sourceFindingIds: [] }; multi.team.tasks.splice(3,0,second); multi.close.reviewedTaskId='p2';multi.close.dependencies=['p2'];assert.equal(openResolution(multi).length,0)
})
test('AC-4: repair resolution rejects wrong references, unrelated chains, unsafe authors and stale bytes', () => {
  for (const [key,value] of [['taskId','other'],['attempt',2],['findingId','other'],['revision','wrong']]) {const f=resolutionFixture();f.close.findings=[{...f.resolved,resolves:{...f.resolved.resolves,[key]:value}}];assert.equal(openResolution(f).length,1,key)}
  const cases = [
    f=>{f.close.reviewedTaskId='r1';f.close.dependencies=['r1']},
    f=>{f.repair.sourceTaskId='missing'},
    f=>{f.repair.sourceTaskId='p1'},
    f=>{f.repair.sourceTaskId='r1'},
    f=>{delete f.repair.sourceTaskId;f.repair.dependencies=['i1']},
    f=>{f.repair.findingSourceTaskIds=['other']},
    f=>{f.repair.sourceFindingIds=['other']},
    f=>{f.repair.attempt=2},
    f=>{f.close.assignee='writerA'},
    f=>{f.close.assignee='writerB'},
    f=>{delete f.team.tasks[0].writeAuthors;delete f.team.tasks[0].writeAuthorsComplete},
    f=>{f.close.reviewedGaps=[{pattern:'src/',reason:'cap'}]},
    f=>{f.close.reviewedDuringDrift=['src/a.ts']},
    f=>{f.close.reviewedArtifacts=[{...artifact('src/a.ts'),sha256:'b'.repeat(64)}]},
    f=>{f.team.tasks[0].changedPaths.push('src/b.ts')},
  ]
  for (const mutate of cases) {const f=resolutionFixture();mutate(f);assert.equal(openResolution(f).length,1,String(mutate))}
  const different=resolutionFixture();different.team.tasks.push({...different.sourceReview,id:'r-other',findingHistory:different.sourceReview.findingHistory.map(e=>({...e,eventId:'other-'+e.eventId}))});assert.equal(openResolution(different).length,1,'same finding ID on another source remains open')
})
test('resolved-only review history survives immutable ledger write and read without synthetic observation', async () => {
  const root=await mkdtemp(join(tmpdir(),'resolution-ledger-'));try{const f=resolutionFixture();f.team.taskSeq=4;f.team.members=[{...member('checker'),role:'reviewer'}];await createTeamDir(root,f.team);await writeTeam(root,f.team);const restored=await readTeam(root,f.team.id);assert.equal(restored.findingLedgerError,undefined);assert.equal(openResolution({team:restored}).length,0);const source=restored.tasks.find(t=>t.id==='r1'),close=restored.tasks.find(t=>t.id==='r2');assert.deepEqual(source.findingHistory.map(e=>e.action),['observed']);assert.deepEqual(close.findingHistory.map(e=>e.action),['resolved']);const ledger=await readFile(join(root,f.team.id,'finding-dispositions.jsonl'),'utf8');assert.equal(ledger.trim().split('\n').length,2);assert.equal(restored.findingLedgerHead,2)}finally{await rm(root,{recursive:true,force:true})}
})

test('branched repair closure uses only the formally judged finding-linked branch', () => {
  const fixture=()=>{const f=resolutionFixture();const sibling={...f.repair,id:'p2',findingSourceTaskIds:[],sourceFindingIds:[]};const verified={id:'v1',subject:'verify p1',kind:'verification',status:'completed',attempt:1,dependencies:['p1'],createdAt:0,updatedAt:1};f.team.tasks.push(sibling,verified);f.close.reviewedTaskId='p2';f.close.dependencies=['p2','v1'];return f}
  assert.equal(openResolution(fixture()).length,0)
  for(const variant of ['no-dependency','unrelated','wrong-source','wrong-finding','old-attempt','future-baseline','incomplete','self-review','bytes']){const f=fixture();if(variant==='no-dependency')f.close.dependencies=['p2'];if(variant==='unrelated'){f.team.tasks.push({...f.team.tasks[0],id:'other'});f.repair.sourceTaskId='other';f.repair.dependencies=['other']}if(variant==='wrong-source')f.repair.findingSourceTaskIds=['other'];if(variant==='wrong-finding')f.repair.sourceFindingIds=['other'];if(variant==='old-attempt')f.repair.attempt=2;if(variant==='future-baseline')f.repair.writeBaseline={attempt:1,snapshot:{at:2,artifacts:[]}};if(variant==='incomplete')f.repair.status='in_progress';if(variant==='self-review')f.close.assignee='writerB';if(variant==='bytes')f.close.reviewedArtifacts=[{...artifact('src/a.ts'),sha256:'b'.repeat(64)}];assert.equal(openResolution(f).length,1,variant)}
})

test('AC-1: only audited-no-execution and residual-unknown are accepted for cancelled writes', () => {
  const started = [
    { seq: 1, event: 'created', at: 1 },
    { seq: 2, event: 'baseline', at: 2 },
    { seq: 3, event: 'capability-granted', at: 3, attemptId: 'a' },
    { seq: 4, event: 'capability-revoked', at: 4 },
    { seq: 5, event: 'cancelled', at: 5 },
  ]
  const neverStarted = [{ seq: 1, event: 'created', at: 1 }, { seq: 2, event: 'cancelled', at: 2 }]
  const task = (writeLifecycle, cancelledWriteAudit) => ({ id: 'i1', subject: 'i1', kind: 'implementation', status: 'cancelled', dependencies: [], attempt: 1, createdAt: 0, updatedAt: 1, writeLifecycle, cancelledWriteAudit })
  const team = cancelledWriteAudit => ({ id: 'd', name: 'd', captainSessionId: 'captain', createdAt: 0, members: [], tasks: [task(started, cancelledWriteAudit)] })
  const quiescent = { state: 'audited-no-delta', scope: ['src/a.ts'], baseline: { at: 2, artifacts: [artifact('src/a.ts')] }, final: { at: 4, artifacts: [artifact('src/a.ts')] } }
  const blocked = canDeclareDelivery(team(quiescent))
  assert.ok(blocked.blockers.some(item => /only audited-no-execution and residual-unknown are accepted/u.test(item)), blocked.blockers.join('; '))
  const unknown = canDeclareDelivery(team({ state: 'residual-unknown', reason: 'writer cohort not proven' }))
  assert.ok(unknown.blockers.some(item => /cancelled write evidence is not sufficient \(writer cohort not proven\)/u.test(item)), unknown.blockers.join('; '))
  const never = canDeclareDelivery({ id: 'd', name: 'd', captainSessionId: 'captain', createdAt: 0, members: [], tasks: [task(neverStarted, { state: 'audited-no-execution' })] })
  assert.ok(!never.blockers.some(item => /cancelled write evidence/u.test(item)), never.blockers.join('; '))
})

test('AC-4: withdraw and supersede leave audit markers and never fabricate a resolution', () => {
  const f1 = { id: 'F1', severity: 'high', problem: 'first wording', requiredFix: 'fix it' }
  const task = { id: 'r1', subject: 'r1', kind: 'review', status: 'in_progress', dependencies: [], attempt: 1, createdAt: 0, updatedAt: 1, findingHistory: [], findings: [f1] }
  recordFindingHistory(task, [f1], 'checker')
  const withdrawal = { ...f1, withdraws: { taskId: 'r1', attempt: 1, findingId: 'F1', revision: findingRevision(f1) } }
  recordFindingHistory(task, [withdrawal], 'checker')
  assert.deepEqual(task.findingHistory.map(event => event.action), ['observed', 'withdrawn'])
  assert.equal(task.findingHistory[1].supersedesEventId, task.findingHistory[0].eventId)
  const f2 = { ...f1, problem: 'second wording' }
  const replacement = { ...f2, supersedes: { taskId: 'r1', attempt: 1, findingId: 'F1', revision: findingRevision(f1) } }
  recordFindingHistory(task, [replacement], 'checker')
  assert.deepEqual(task.findingHistory.map(event => event.action), ['observed', 'withdrawn', 'superseded', 'observed'])
  assert.equal(task.findingHistory.some(event => event.action === 'resolved'), false)
  // The replaced/withdrawn revisions never stay open; only the newest revision does.
  const team = { id: 'r1', name: 'r1', captainSessionId: 'captain', createdAt: 0, members: [], tasks: [task] }
  const open = findingRecords(team)
  assert.equal(open.length, 1)
  assert.equal(open[0].revision, findingRevision(f2))
  // An unknown withdraw/supersede reference is refused instead of silently ignored.
  assert.throws(() => recordFindingHistory({ ...task, findingHistory: [] }, [withdrawal], 'checker'), /no matching observation/u)
})

test('verification findings resolve only through the unique real write frontier and linked audited repair',()=>{const fixture=()=>{const f=resolutionFixture();f.sourceReview.kind='verification';delete f.sourceReview.reviewedTaskId;f.sourceReview.dependencies=['i1'];return f};assert.equal(openResolution(fixture()).length,0);const indirect=fixture();indirect.team.tasks.push({id:'bridge',subject:'bridge',kind:'work',status:'completed',dependencies:['i1'],createdAt:0,updatedAt:1});indirect.sourceReview.dependencies=['bridge'];assert.equal(openResolution(indirect).length,0);for(const variant of ['ambiguous','missing','cycle','wrong-target','wrong-finding','wrong-attempt','wrong-bytes','self-review']){const f=fixture();if(variant==='ambiguous'){f.team.tasks.push({...f.team.tasks[0],id:'i2'});f.sourceReview.dependencies=['i1','i2']}if(variant==='missing')f.sourceReview.dependencies=['absent'];if(variant==='cycle'){f.team.tasks.push({id:'loop',subject:'loop',kind:'work',status:'completed',dependencies:['loop'],createdAt:0,updatedAt:1});f.sourceReview.dependencies=['loop']}if(variant==='wrong-target')f.sourceReview.reviewedTaskId='p1';if(variant==='wrong-finding')f.repair.sourceFindingIds=['OTHER'];if(variant==='wrong-attempt')f.repair.attempt=2;if(variant==='wrong-bytes')f.close.reviewedArtifacts=[{...artifact('src/a.ts'),sha256:'b'.repeat(64)}];if(variant==='self-review')f.close.assignee='writerB';assert.equal(openResolution(f).length,1,variant)}})

for(const originKind of ['verification','review']) test(`real tools: branched ${originKind} finding closes only after judged repair, independent audit and durable reload`,async()=>{const workspace=await mkdtemp(join(tmpdir(),'verify-finding-tools-')),root=join(workspace,'.agent-teams');try{await writeFile(join(workspace,'a.js'),'export const a=1;\n');const rt=runtime(workspace),impl={...writer(),inScope:['a.js'],verify:['node --check a.js'],commandsRun:[{command:'node --check a.js',status:'passed',exitCode:0}]},gate={id:'V',subject:'Verify',kind:originKind,...originKind==='review'?{reviewedTaskId:'A'}:{},status:'pending',dependencies:['A'],assignee:'checker',objective:'Verify a.js',acceptance:['done'],verify:['node --check a.js'],attempt:0,createdAt:2,updatedAt:2};const team=teamOf([impl,gate]);team.halted=true;await createTeamDir(root,team);const claim=await rt.call('claim_task',{task_id:'V'},rt.agents.get('checker'));await rt.call('update_task',{task_id:'V',attempt_id:claim.attempt_id,status:'in_progress'},rt.agents.get('checker'));const finding={id:'F-VERIFY',severity:'high',problem:'a.js requires correction',requiredFix:'Correct a.js',file:'a.js'};await rt.call('update_task',{task_id:'V',attempt_id:claim.attempt_id,status:'failed',...originKind==='review'?{verdict:'needs_revision'}:{},findings:[finding],acceptanceResults:[{criterion:'done',status:'failed'}],commandsRun:[{command:'node --check a.js',status:'failed',exitCode:1}]},rt.agents.get('checker'));let state=await readTeam(root,team.id),repair=state.tasks.find(t=>t.kind==='repair');assert.ok(repair);assert.equal(repair.sourceTaskId,'A');assert.deepEqual(repair.findingSourceTaskIds,['V']);assert.deepEqual(repair.sourceFindingIds,['F-VERIFY']);const repairClaim=await rt.call('claim_task',{task_id:repair.id},rt.agents.get('writerA'));await rt.call('update_task',{task_id:repair.id,attempt_id:repairClaim.attempt_id,status:'in_progress'},rt.agents.get('writerA'));await writeFile(join(workspace,'a.js'),'export const a=2;\n');await rt.call('update_task',{task_id:repair.id,attempt_id:repairClaim.attempt_id,status:'completed',changedPaths:['a.js'],acceptanceResults:repair.acceptance.map(criterion=>({criterion,status:'passed'})),commandsRun:repair.verify.map(command=>({command,status:'passed',exitCode:0}))},rt.agents.get('writerA'));state=await readTeam(root,team.id);const verify=state.tasks.find(t=>t.kind===originKind&&t.id!=='V');const vc=await rt.call('claim_task',{task_id:verify.id},rt.agents.get('checker'));await rt.call('update_task',{task_id:verify.id,attempt_id:vc.attempt_id,status:'in_progress'},rt.agents.get('checker'));await rt.call('update_task',{task_id:verify.id,attempt_id:vc.attempt_id,status:'completed',...originKind==='review'?{verdict:'pass'}:{},acceptanceResults:verify.acceptance.map(criterion=>({criterion,status:'passed'})),commandsRun:(verify.verify??[]).map(command=>({command,status:'passed',exitCode:0}))},rt.agents.get('checker'));state=await readTeam(root,team.id);state.halted=false;await writeTeam(root,state);await rt.call('create_task',{subject:'Sibling repair',kind:'repair',sourceTaskId:'A',sourceFindingIds:['F-SIBLING'],dependencies:['A'],assignee:'writerA',objective:'Repair another aspect of a.js',inScope:['a.js'],acceptance:['done'],verify:['node --check a.js']});state=await readTeam(root,team.id);state.halted=true;await writeTeam(root,state);const sibling=state.tasks.find(t=>t.subject==='Sibling repair');const sc=await rt.call('claim_task',{task_id:sibling.id},rt.agents.get('writerA'));await rt.call('update_task',{task_id:sibling.id,attempt_id:sc.attempt_id,status:'in_progress'},rt.agents.get('writerA'));await writeFile(join(workspace,'a.js'),'export const a=3;\n');await rt.call('update_task',{task_id:sibling.id,attempt_id:sc.attempt_id,status:'completed',changedPaths:['a.js'],acceptanceResults:[{criterion:'done',status:'passed'}],commandsRun:[{command:'node --check a.js',status:'passed',exitCode:0}]},rt.agents.get('writerA'));state=await readTeam(root,team.id);state.halted=false;await writeTeam(root,state);await rt.call('create_task',{subject:'Independent closure',kind:'review',reviewedTaskId:sibling.id,dependencies:[sibling.id,verify.id],assignee:'checker',objective:'Review both repaired branches of a.js',acceptance:['no blockers']});state=await readTeam(root,team.id);state.halted=true;await writeTeam(root,state);const closing=state.tasks.find(t=>t.subject==='Independent closure'),rc={attempt_id:closing.attemptId??(await rt.call('claim_task',{task_id:closing.id},rt.agents.get('checker'))).attempt_id};await rt.call('update_task',{task_id:closing.id,attempt_id:rc.attempt_id,status:'in_progress'},rt.agents.get('checker'));const source=state.tasks.find(t=>t.id==='V');await rt.call('update_task',{task_id:closing.id,attempt_id:rc.attempt_id,status:'completed',verdict:'pass',acceptanceResults:[{criterion:'no blockers',status:'passed'}],findings:[{...finding,resolved:true,resolves:{taskId:'V',attempt:source.attempt,findingId:finding.id,revision:findingRevision(finding)}}]},rt.agents.get('checker'));state=await readTeam(root,team.id);await writeTeam(root,state);state=await readTeam(root,team.id);assert.equal(state.findingLedgerError,undefined);state.halted=false;await writeTeam(root,state);state=await readTeam(root,team.id);const {snapshotWorkspacePaths}=await import('../lib/artifacts.js');const audit=snapshotWorkspacePaths(workspace,['a.js']);assert.equal(findingRecords(state,(_s,r)=>reviewCoverageIssue(state,r,audit)===undefined).length,0);assert.equal(canDeclareDelivery(state,audit).ok,true,JSON.stringify(canDeclareDelivery(state,audit)));const history=JSON.stringify(state.tasks.find(t=>t.id==='V').findingHistory);for(const variant of ['no-dependency','wrong-source','wrong-finding','stale-attempt','self-review','bytes','ambiguous-write']){const bad=structuredClone(state),br=bad.tasks.find(t=>t.id===repair.id),bc=bad.tasks.find(t=>t.id===closing.id),bs=bad.tasks.find(t=>t.id==='V');if(variant==='no-dependency')bc.dependencies=[sibling.id];if(variant==='wrong-source')br.findingSourceTaskIds=['other'];if(variant==='wrong-finding')br.sourceFindingIds=['other'];if(variant==='stale-attempt')br.attempt++;if(variant==='self-review')bc.assignee='writerA';if(variant==='bytes')bc.reviewedArtifacts=bc.reviewedArtifacts.map(a=>({...a,sha256:'b'.repeat(64)}));if(variant==='ambiguous-write'){bad.tasks.push({...bad.tasks.find(t=>t.id==='A'),id:'other-write'});if(originKind==='verification')bs.dependencies=['A','other-write'];else bs.reviewedTaskId='other-write'}assert.equal(findingRecords(bad,(_s,r)=>reviewCoverageIssue(bad,r,audit)===undefined).length,1,variant);assert.equal(canDeclareDelivery(bad,audit).ok,false,variant)}assert.equal(JSON.stringify(state.tasks.find(t=>t.id==='V').findingHistory),history);const ledger=await readFile(join(root,team.id,'finding-dispositions.jsonl'),'utf8');assert.ok(ledger.includes('F-VERIFY'));assert.equal(await readFile(join(workspace,'a.js'),'utf8'),'export const a=3;\n')}finally{await rm(workspace,{recursive:true,force:true})}})
