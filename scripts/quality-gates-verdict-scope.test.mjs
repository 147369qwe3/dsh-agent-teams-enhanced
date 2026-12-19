import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, mkdir, writeFile, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { auditTeamWorkspace } from '../lib/workspace-audit.js'
import { MAX_EXPANDED_ARTIFACTS } from '../lib/artifacts.js'
import { canDeclareDelivery } from '../lib/quality-gates.js'
import { startVerdictBinding } from '../lib/tools-guards.js'
import { registerClaimTaskTool } from '../lib/tool-claim-task.js'
import { installTeamScheduler } from '../lib/scheduler.js'
import { describeStalls } from '../lib/stall-report.js'
import { registerUpdateTaskTool } from '../lib/tool-update-task.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindReviewToRevision, evaluateQualityCompletion, qualityGateSummary, verdictScopePatterns } from '../lib/quality-gates.js'
import { createTeamDir, readTeam } from '../lib/state.js'
import { registerAgentTeamsTools } from '../lib/tools.js'

const verdicts = ['pass', 'needs_revision', 'reject']

function implementation(kind = 'implementation') {
  return {
    id: 'A', subject: 'A', kind, status: 'in_progress', dependencies: [], attempt: 1,
    createdAt: 0, updatedAt: 0, acceptance: ['A'], verify: ['node test/a'], inScope: ['src/'],
  }
}

/**
 * A verdict is the review gate's judgement. Before this rule, `update_task`
 * stored `args.verdict` on any task and the gate returned ok for kind=work
 * before it ever looked at the verdict, so a team could display
 * "verdict pass" on a task that bound no bytes and that no gate judged. Two
 * days of real usage left six such records across three teams.
 */
test('verdict scope: a verdict is refused on every kind that carries no judgement', () => {
  for (const kind of ['work', 'implementation', 'verification', 'repair', 'integration']) {
    const task = kind === 'work'
      ? { id: 'W', subject: 'W', kind, status: 'in_progress', dependencies: [], attempt: 1 }
      : implementation(kind)
    for (const verdict of verdicts) {
      const outcome = evaluateQualityCompletion(task, { status: 'completed', verdict })
      assert.equal(outcome.ok, false, `${kind} accepted verdict=${verdict}`)
      assert.match(outcome.error, /cannot record a verdict/u, kind)
      assert.match(outcome.error, /kind=review/u, kind)
    }
  }
})

test('verdict scope: implementation is refused before its evidence rules answer', () => {
  // The refusal must not depend on the evidence rules: a fully satisfiable
  // implementation completion with a verdict is still wrong.
  const outcome = evaluateQualityCompletion(implementation(), {
    status: 'completed',
    verdict: 'pass',
    acceptanceResults: [{ criterion: 'A', status: 'passed' }],
    commandsRun: [{ command: 'node test/a', status: 'passed', exitCode: 0 }],
    changedPaths: ['src/a'],
  })
  assert.equal(outcome.ok, false)
  assert.match(outcome.error, /cannot record a verdict/u)
  // The same completion without the verdict is exactly what the gate wants.
  assert.equal(evaluateQualityCompletion(implementation(), {
    status: 'completed',
    acceptanceResults: [{ criterion: 'A', status: 'passed' }],
    commandsRun: [{ command: 'node test/a', status: 'passed', exitCode: 0 }],
    changedPaths: ['src/a'],
  }).ok, true)
})

test('verdict scope: review and requirements keep their verdict gate', () => {
  const requirements = { id: 'R', subject: 'R', kind: 'requirements', status: 'in_progress', dependencies: [], attempt: 1, acceptance: ['A'] }
  assert.equal(evaluateQualityCompletion(requirements, { status: 'completed', verdict: 'pass' }).ok, true)
  assert.equal(evaluateQualityCompletion(requirements, { status: 'completed', verdict: 'needs_revision' }).ok, false)
  // A review fails on the missing team context, not on the verdict rule: the
  // refusal must stay inside the review/requirements lanes.
  const review = { id: 'V', subject: 'V', kind: 'review', status: 'in_progress', dependencies: [], attempt: 1, reviewedTaskId: 'A' }
  const outcome = evaluateQualityCompletion(review, { status: 'completed', verdict: 'pass' })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.error, 'review completion requires team context')
})

test('verdict scope: a work task that already carries a legacy verdict still completes', () => {
  // Historical records stay readable: the rule refuses a new verdict, it does
  // not brick a task whose verdict is already on disk.
  const legacy = { id: 'W', subject: 'W', kind: 'work', status: 'in_progress', dependencies: [], attempt: 1, verdict: 'pass' }
  assert.equal(evaluateQualityCompletion(legacy, { status: 'completed' }).ok, true)
})

test('gate state: an all-work team reports the gate off and counts legacy verdicts', () => {
  assert.deepEqual(
    qualityGateSummary({ tasks: [{ id: 'a', kind: 'work', verdict: 'pass' }, { id: 'b' }] }),
    { gates: 'off', gated_tasks: 0, work_tasks: 2, verdicts_on_ungated_tasks: 1 },
  )
  assert.deepEqual(
    qualityGateSummary({ tasks: [{ id: 'a' }, { id: 'b', kind: 'implementation' }] }),
    { gates: 'on', gated_tasks: 1, work_tasks: 1 },
  )
  assert.deepEqual(qualityGateSummary({ tasks: [] }), { gates: 'off', gated_tasks: 0, work_tasks: 0 })
})

/** Minimal real tool host, the same shape the strict-evidence suite uses. */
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
  }
}

async function bareTeam(root, extra = {}) {
  const team = { id: 'd', name: 'd', captainSessionId: 'captain', createdAt: 0, taskSeq: 0, members: [], tasks: [], ...extra }
  await createTeamDir(root, team)
  return team
}

test('update_task: a verdict on a work task is refused and the state file does not move', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'verdict-scope-update-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    const task = {
      id: 't1', subject: '整理日志并汇报', kind: 'work', status: 'in_progress',
      dependencies: [], attempt: 1, attemptId: 'attempt-1', createdAt: 0, updatedAt: 0,
    }
    await bareTeam(root, { tasks: [task], taskSeq: 1 })
    const file = join(root, 'd', 'team.json')
    const before = await readFile(file, 'utf8')
    await assert.rejects(
      rt.call('update_task', { task_id: 't1', attempt_id: 'attempt-1', status: 'completed', verdict: 'pass' }),
      /cannot record a verdict/u,
    )
    assert.equal(await readFile(file, 'utf8'), before, 'the rejected verdict reached the state file')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('create_task: a review subject created as kind=work is told once, at creation', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'verdict-scope-create-'))
  const root = join(workspace, '.agent-teams')
  try {
    const rt = runtime(workspace)
    await bareTeam(root)
    const hinted = await rt.call('create_task', { subject: '复核回滚脚本是否与文档一致' })
    assert.equal(hinted.kind, 'work')
    assert.match(hinted.quality_hint, /kind=work/u)
    assert.match(hinted.quality_hint, /kind=review with reviewedTaskId/u)
    assert.match(hinted.quality_hint, /kind=verification/u)
    // A subject that names no quality step stays quiet: the reminder must not
    // become noise on every task.
    const plain = await rt.call('create_task', { subject: '整理素材清单' })
    assert.equal(plain.quality_hint, undefined)
    // A real kind never carries the work reminder, even with the same subject.
    const gated = await rt.call('create_task', {
      subject: '复核回滚脚本是否与文档一致',
      kind: 'implementation',
      objective: '按复核结论改脚本',
      acceptance: ['脚本改动有测试'],
      inScope: ['teams-continuation-20261114/tools/'],
      verify: ['node --test teams-continuation-20261114/tools/rollback-rehearsal.test.mjs'],
    })
    assert.equal(gated.kind, 'implementation')
    assert.equal(gated.quality_hint, undefined)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('create and status: the gate state is reported where the captain reads it', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'verdict-scope-render-'))
  try {
    const rt = runtime(workspace)
    const created = await rt.call('create', { name: '空队', approval: 'automatic' })
    assert.match(created.quality_gates, /^off: /u)
    const createText = rt.definitions.get('agent_teams_create').output.render({}, created).map(part => part.text).join('\n')
    assert.match(createText, /Quality gates: off: this team has no profile/u)
    assert.match(createText, /kind=requirements\/implementation\/verification\/review\/repair\/integration/u)

    const status = rt.definitions.get('agent_teams_status')
    const renderStatus = (quality) => status.output.render({}, {
      team_name: 'd', viewer: 'captain', members: [],
      tasks: [{ id: 't1', subject: 's', status: 'pending', assignee: '', dependencies: [], attempt: 0, attempt_id: '', reassigning: false, kind: 'work' }],
      captain_inbox: [], member_inboxes: {}, mailbox_warnings: [], mailbox_warning_count: 0,
      quality,
    }).map(part => part.text).join('\n')
    const off = renderStatus({ gates: 'off', gated_tasks: 0, work_tasks: 1 })
    assert.match(off, /Quality gates: off —1 work task\(s\), 0 gated/u)
    assert.match(off, /kind=work never records a verdict/u)
    const on = renderStatus({ gates: 'on', gated_tasks: 2, work_tasks: 3, verdicts_on_ungated_tasks: 1 })
    assert.match(on, /Quality gates: on —2 gated, 3 work, 1 legacy verdict\(s\) on work tasks/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

const digest = (path, sha256) => ({ path, present: true, size: 1, mtimeMs: 1, sha256 })

/**
 * The verdict keeps everything it read, so the audit trail stays complete, and
 * stores the semantic subset next to it. Scope questions (which paths did this
 * review cover) still answer with the full record; drift questions compare the
 * semantic subset. Before hardening, both used the full record, so a later
 * version bump or docs edit overturned a code review it never invalidated.
 */
test('verdict binding: the full record stays intact while the semantic subset drives drift', () => {
  const artifacts = [digest('src/a.ts', 'aa'), digest('package.json', 'bb')]
  const team = {
    id: 'b', name: 'b', taskSeq: 2, members: [], createdAt: 0,
    tasks: [
      {
        id: 't1', subject: 'impl', kind: 'implementation', status: 'completed', dependencies: [],
        attempt: 1, createdAt: 0, updatedAt: 0, inScope: ['src/'], changedPaths: ['src/a.ts'],
      },
      {
        id: 't2', subject: 'review', kind: 'review', status: 'in_progress', dependencies: ['t1'],
        attempt: 1, reviewedTaskId: 't1', createdAt: 0, updatedAt: 0,
      },
    ],
  }
  const bound = bindReviewToRevision(team, team.tasks[1], { artifacts, semantic: [artifacts[0]] })
  assert.deepEqual(bound.reviewedArtifacts.map(item => item.path), ['src/a.ts', 'package.json'])
  assert.deepEqual(bound.reviewedSemanticArtifacts.map(item => item.path), ['src/a.ts'])
  assert.deepEqual(verdictScopePatterns(team, bound), ['src/a.ts'])

  // No semantic subset (a docs-only review group): the record is still kept and
  // the gate falls back to whole-tree strictness rather than tolerating drift.
  const strict = bindReviewToRevision(team, team.tasks[1], { artifacts, semantic: [] })
  assert.deepEqual(strict.reviewedArtifacts.map(item => item.path), ['src/a.ts', 'package.json'])
  assert.equal(strict.reviewedSemanticArtifacts, undefined)
})

const inheritedPaths = ['lib/client/activity-monitor.js', 'lib/types/qg-findings.d.ts', 'lib/types/qg-review-chain.d.ts']
const reqTools = createRequire(import.meta.resolve('@deepseek-ai/dsh-tools'))
const { createScope } = await import(pathToFileURL(reqTools.resolve('@deepseek-ai/dsh-scope')).href)

async function inheritedRuntime(reviewPatch = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'inherited-binding-')), root = join(workspace, '.agent-teams'), host = new Context()
  const prompt = host.plugin(SystemPrompt, { includeHarnessIdentity: false }); await prompt.await()
  const tools = host.plugin(ToolRuntime, { mode: 'native' }); await tools.await()
  for (const path of ['a.js', ...inheritedPaths]) { await mkdir(dirname(join(workspace, path)), { recursive: true }); await writeFile(join(workspace, path), 'export const fixture = 1\n') }
  const write = { id: 'i', subject: 'write', kind: 'implementation', status: 'completed', dependencies: [], assignee: 'writer', writeAuthors: ['writer'], writeAuthorsComplete: true, attempt: 1, createdAt: 1, updatedAt: 2, objective: 'write', acceptance: ['done'], verify: ['node --check a.js'], acceptanceResults: [{ criterion: 'done', status: 'passed' }], commandsRun: [{ command: 'node --check a.js', status: 'passed', exitCode: 0 }], inScope: ['a.js'], changedPaths: ['a.js'] }
  const repair = { ...write, id: 'p', kind: 'repair', sourceTaskId: 'i', dependencies: ['i'], createdAt: 3, updatedAt: 4, scopeSyntax: 'exact-v1', inScope: ['a.js', ...inheritedPaths] }
  const review = { id: 'r', subject: 'review inherited artifacts', kind: 'review', status: 'pending', dependencies: ['p'], reviewedTaskId: 'p', assignee: 'checker', attempt: 0, createdAt: 5, updatedAt: 5, objective: 'Review full explicit scope', acceptance: ['good'], strictBinding: true, scopeSyntax: 'exact-v1', inScope: ['a.js', ...inheritedPaths], ...reviewPatch }
  await createTeamDir(root, { id: 'd', name: 'd', captainSessionId: 'captain', createdAt: 1, taskSeq: 3, members: [{ id: 'checker', name: 'checker', status: 'idle', joinedAt: 1 }, { id: 'writer', name: 'writer', status: 'idle', joinedAt: 1 }], tasks: [write, repair, review] })
  let owner; const checker = { id: 'checker', session: { header: { cwd: workspace, version: 4, seedLength: 0 }, append() {}, requestHeader() { return { config: { provider: 'fake', model: 'fake' } } } } }
  const plugin = host.plugin({ inject: ['tools'], apply(ctx) { owner = ctx; const view = { tools: ctx.tools, effect: setup => ctx.effect(setup), on: () => () => {}, agents: { get: id => id === checker.id ? checker : undefined, list: () => [] }, logger: { debug() {}, warn() {} } }; const env = { ctx: view, config: { stateDir: '.agent-teams', profiles: {}, toolPolicies: {} }, scheduler: { kickTeam: async () => {} } }; registerClaimTaskTool(env); registerUpdateTaskTool(env) } }); await plugin.await()
  const scope = createScope(owner, checker); checker.ctx = scope.ctx
  const call = (name, args) => host.tools.execute({ name: 'agent_teams_' + name, arguments: args, callId: 'scope-' + Math.random(), agent: checker, signal: new AbortController().signal })
  return { workspace, root, call, read: () => readTeam(root, 'd'), close: async () => { scope.dispose(); await plugin.dispose(); await tools.dispose(); await prompt.dispose(); await rm(workspace, { recursive: true, force: true }) } }
}

for (const path of inheritedPaths) for (const mutation of ['modify', 'delete']) for (const phase of ['during', 'after']) {
  test(`explicit inherited bytes: ${phase} ${mutation} ${path} blocks delivery through real ToolRuntime and reload`, async () => {
    const f = await inheritedRuntime()
    try {
      const claim = await f.call('claim_task', { task_id: 'r' }); assert.equal(claim.isError, false, JSON.stringify(claim))
      let team = await f.read(); const task = team.tasks[2], attempt = task.attemptId
      assert.deepEqual(task.verdictStartScope, ['a.js', ...inheritedPaths]); assert.deepEqual(task.verdictStartSnapshot.artifacts.map(x => x.path), ['a.js', ...inheritedPaths])
      const change = () => mutation === 'delete' ? unlink(join(f.workspace, path)) : writeFile(join(f.workspace, path), 'export const fixture = 2\n')
      assert.equal((await f.call('update_task', { task_id: 'r', attempt_id: attempt, status: 'in_progress' })).isError, false)
      if (phase === 'during') await change()
      const completed = await f.call('update_task', { task_id: 'r', attempt_id: attempt, status: 'completed', verdict: 'pass', acceptanceResults: [{ criterion: 'good', status: 'passed' }] })
      assert.equal(completed.isError, false, JSON.stringify(completed))
      team = await f.read(); assert.deepEqual(team.tasks[2].reviewedScope, ['a.js', ...inheritedPaths]); assert.ok(team.tasks[2].reviewedArtifacts.some(x => x.path === path))
      if (phase === 'after') { assert.equal(canDeclareDelivery(team, auditTeamWorkspace(f.workspace, team)).ok, true); await change() }
      const saved = await f.read(); const delivery = canDeclareDelivery(saved, auditTeamWorkspace(f.workspace, saved)); assert.equal(delivery.ok, false, JSON.stringify(delivery)); assert.match(delivery.blockers.join('\n'), new RegExp(path.replaceAll('.', '\\.')))
      assert.deepEqual(saved.tasks[1].changedPaths, ['a.js'], 'unchanged inherited files must not be fabricated as repair delta')
    } finally { await f.close() }
  })
}

test('explicit scope preserves no sibling inference and refuses exclusions, globs and the enumeration cap', async () => {
  const f = await inheritedRuntime()
  try {
    const team = await f.read(); const review = team.tasks[2]
    team.tasks.push({ ...team.tasks[0], id: 's', changedPaths: ['sibling.js'] }); review.dependencies.push('s')
    assert.equal(verdictScopePatterns(team, review).includes('sibling.js'), false)
    for (const forbidden of ['.env', 'secrets/', '../escape', 'lib/**']) assert.throws(() => startVerdictBinding(f.workspace, team, { ...review, inScope: [forbidden], outOfScope: [] }), /scope/)
    assert.throws(() => startVerdictBinding(f.workspace, team, { ...review, outOfScope: [inheritedPaths[0]] }), /conflicting/)
  // One file past the declared ceiling: a scope the audit cannot capture whole
  // must refuse, not bind a verdict to a partial list.
  await mkdir(join(f.workspace, 'many')); for (let i = 0; i < MAX_EXPANDED_ARTIFACTS + 1; i++) await writeFile(join(f.workspace, 'many', `${i}.js`), 'x')
    assert.throws(() => startVerdictBinding(f.workspace, team, { ...review, inScope: ['many/'] }), /completely captured/)
  } finally { await f.close() }
})

// A scheduler dispatch that cannot build a capability used to vanish into a log
// line: the task stayed pending and the captain saw an idle member. The refusal
// is now a durable member record that status/stall can name. This drives the
// scheduler's own recorder, the same one kickMember's catch calls.
test('scheduler dispatch refusal is recorded durably and reported as a stall', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'dispatch-refusal-'))
  const root = join(workspace, '.agent-teams')
  try {
    await createTeamDir(root, {
      id: 'd', name: 'd', captainSessionId: 'captain', createdAt: 0, taskSeq: 1,
      members: [{ id: 's1', name: 'w', status: 'idle', joinedAt: 1 }],
      tasks: [{ id: 't1', subject: 't1', status: 'pending', dependencies: [], attempt: 0, assignee: 'w', createdAt: 0, updatedAt: 0 }],
    })
    const scheduler = installTeamScheduler({ logger: { warn() {}, debug() {} }, on: () => () => {} }, { stateDir: '.agent-teams' })
    await scheduler.recordDispatchFailure(root, 'd', 'w', new Error('verdict scope cannot be completely captured before claim: scripts/git-artifacts.mjs'))
    const team = await readTeam(root, 'd')
    const member = team.members.find(candidate => candidate.name === 'w')
    assert.ok(member.lastDispatchFailure, 'the refusal must be persisted on the member row')
    assert.equal(typeof member.lastDispatchFailure.at, 'number')
    assert.match(member.lastDispatchFailure.reason, /completely captured[^]*git-artifacts\.mjs/u)
    const stall = describeStalls(team)
    assert.equal(stall.stalled, true)
    assert.equal(stall.diagnostics[0].kind, 'stalled')
    assert.match(stall.diagnostics[0].reason, /could not be dispatched/u)
    assert.match(stall.diagnostics[0].reason, /git-artifacts\.mjs/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

// A member claiming its own task can be refused where a scheduler dispatch is:
// a verdict whose scope cannot be bound. The rejection must reach the caller AND
// leave the same durable member record, or the captain cannot tell the failed
// claim from a normal dependency wait.
test('member self-claim refusal is recorded durably and stays discoverable', async () => {
  const f = await inheritedRuntime({ inScope: ['a.js', 'lib/**'] })
  try {
    let claim
    try {
      claim = await f.call('claim_task', { task_id: 'r' })
    } catch (error) {
      claim = { isError: true, error: String(error) }
    }
    assert.equal(claim.isError, true, JSON.stringify(claim))
    assert.match(JSON.stringify(claim), /verdict scope invalid/u)
    const team = await f.read()
    const checker = team.members.find(candidate => candidate.name === 'checker')
    assert.ok(checker.lastDispatchFailure, 'the refused claim must be recorded on the member row')
    assert.match(checker.lastDispatchFailure.reason, /verdict scope invalid: lib\/\*\*/u)
    // The valid claim behaviour is unchanged: the task is still pending and no
    // attempt was opened by the refused claim.
    assert.equal(team.tasks[2].status, 'pending')
    assert.equal(team.tasks[2].attemptId, undefined)
    const stall = describeStalls(team)
    assert.equal(stall.stalled, true)
    assert.match(stall.diagnostics[0].reason, /could not be dispatched/u)
    assert.match(stall.diagnostics[0].reason, /verdict scope invalid: lib\/\*\*/u)
  } finally {
    await f.close()
  }
})
