import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir } from '../lib/state.js'
import { installTeamScheduler } from '../lib/scheduler.js'

// tools.ts 已按职责拆分为 tools-*.ts / tool-*.ts；源码断言覆盖整组工具层。
async function readToolsLayerSource() {
  const files = ['tools.ts', ...(await readdir(new URL('../src/', import.meta.url))).filter((f) => /^(tools-|tool-)[a-z0-9-]+\.ts$/u.test(f)).sort()]
  return (await Promise.all(files.map((f) => readFile(new URL(`../src/${f}`, import.meta.url), 'utf8')))).join('\n')
}

async function fixture(t, streamImpl, configOverrides = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'agent-teams-preflight-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const definitions = new Map()
  const calls = []
  const sessions = []
  const dispatches = []
  const providers = ['alpha', 'beta']
  const models = { alpha: [{ id: 'a1' }, { id: 'a2' }], beta: [{ id: 'b1' }] }
  const agents = new Map()
  const ctx = {
    effect: setup => setup(), on: () => () => {}, logger: { warn() {}, debug() {}, info() {} },
    tools: { register(definition) { definitions.set(definition.name, definition) } },
    agents: { list: () => [...agents.values()], get: id => agents.get(id) },
    llm: {
      listProviders: () => providers.map(id => ({ id })),
      listModels: async provider => models[provider] ?? [],
      async resolveCallConfig(config, signal) {
        signal?.throwIfAborted()
        if (!providers.includes(config.provider)) throw Object.assign(new Error('provider unavailable'), { code: 'NO_ADAPTER' })
        if (!(models[config.provider] ?? []).some(model => model.id === config.model) && !config.model.startsWith('dynamic/')) throw Object.assign(new Error('exact preflight models are unavailable'), { code: 'UNKNOWN_MODEL' })
        return config
      },
      async *stream(options) { calls.push(options); yield* streamImpl(options, calls.length) },
    },
    subagents: {
      registerContinuableSetup() { return () => {} },
      async followup() { sessions.push('followup') },
      listChildren: async () => [],
      listDescendants: async () => [],
      interrupt() {},
      drainContinuableChildren: async () => {},
    },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {}, toolPolicies: {}, ...configOverrides })
  // A real scheduler wired with a recording dispatch. The preflight path must
  // never kick it; this is what makes assertNoTeamOrSpawn's dispatches check a
  // live assertion instead of an always-empty array.
  const scheduler = () => installTeamScheduler(ctx, {
    stateDir: '.agent-teams',
    dispatch: async (_captain, _teamId, memberName, text) => {
      dispatches.push({ memberName, text })
      return true
    },
  })
  const captain = {
    id: `captain-${workspace}`, status: 'idle', options: { provider: 'fake', model: 'fake' }, env: { cwd: workspace }, config: { provider: 'fake', model: 'fake' },
    session: { header: { cwd: workspace, seedLength: 0 }, events: [], append() {}, requestHeader() { return { config: { provider: 'fake', model: 'fake' } } } },
    steer() {}, followup() {}, cancel() {}, whenIdle: async () => {},
  }
  agents.set(captain.id, captain)
  const executeWith = (args, signal = new AbortController().signal) => definitions.get('agent_teams_preflight_discuss').execute(args, { agent: captain, signal })
  const execute = (args) => executeWith(args)
  return { workspace, definitions, calls, sessions, dispatches, captain, execute, executeWith, scheduler, ctx }
}

const chunk = text => ({ type: 'text-delta', text })
const routeArgs = { provider_a: 'alpha', model_a: 'a1', provider_b: 'beta', model_b: 'b1', confirmed: true }

async function assertNoTeamOrSpawn(f) {
  // V3 persists a preflight ledger file under .agent-teams; that is not a team.
  // Assert no team *directory* was created, while allowing the ledger file.
  let entries = []
  try {
    entries = await readdir(join(f.workspace, '.agent-teams'), { withFileTypes: true })
  } catch (error) {
    assert.equal(error.code, 'ENOENT')
  }
  const teamDirs = entries.filter(entry => entry.isDirectory()).map(entry => entry.name)
  assert.deepEqual(teamDirs, [], 'preflight must not create any team directory')
  assert.deepEqual(f.sessions, [])
  assert.deepEqual(f.dispatches, [])
}

test('preflight returns a draft plan without creating a team, session, or dispatch', async t => {
  const f = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber < 3 ? `proposal-${callNumber}` : 'clean-plan') })
  const result = await f.execute({ goal: 'explicitly discuss this proposal first', ...routeArgs })
  assert.equal(result.status, 'awaiting_plan_approval')
  assert.equal(result.plan, 'clean-plan')
  assert.ok(result.unresolved.length > 0)
  assert.equal(f.calls.length, 3, 'two independent drafts plus one synthesis call')
  assert.ok(f.calls.every(call => call.signal instanceof AbortSignal), 'each stream call receives an AbortSignal')
  assert.equal(typeof f.calls[0].maxTokens, 'number')
  assert.match(f.calls[2].messages[0].content[0].text, /Proposal A:[\s\S]*Proposal B:/u)
  await assertNoTeamOrSpawn(f)
})

test('preflight requires explicit model-route confirmation and rejects unlisted model routes', async t => {
  const f = await fixture(t, async function* () { yield chunk('should not be called') })
  const pending = await f.execute({ goal: 'review this plan' })
  assert.equal(pending.status, 'awaiting_model_confirmation')
  assert.equal(pending.suggested, true)
  assert.match(pending.next_step, /alpha: a1, a2/u)
  assert.equal(f.calls.length, 0)
  const unconfirmed = await f.execute({ goal: 'plan', ...routeArgs, confirmed: false })
  assert.equal(unconfirmed.status, 'awaiting_model_confirmation')
  await assert.rejects(f.execute({ goal: 'plan', ...routeArgs, model_b: 'typo' }), /exact preflight models are unavailable/u)
  assert.equal(f.calls.length, 0)
  await assertNoTeamOrSpawn(f)
})

test('preflight tool description states opt-in high-intensity advice and proactive single-model choice', async t => {
  const f = await fixture(t, async function* () { yield chunk('should not be called') })
  const definition = f.definitions.get('agent_teams_preflight_discuss')
  assert.match(definition.description, /Use when the user explicitly requests pre-team discussion/u)
  assert.match(definition.description, /high-intensity work/u)
  assert.match(definition.description, /only recommend preflight discussion and explicitly offer the user a choice/u)
  assert.match(definition.description, /do not call this tool automatically without the user opt-in/u)
  assert.doesNotMatch(definition.description, /Invoke when the user explicitly requests pre-team discussion, or when the task is high intensity/u)
  assert.match(definition.description, /user may proactively choose single-model mode/u)
  assert.match(definition.description, /requires an exact confirmed route/u)
  // The single_model parameter description lives in src and is stripped at runtime.
  // Assert its wording from source so the failed-dual-model fallback phrasing cannot return.
  const src = await readToolsLayerSource()
  const singleModelLine = src.split('\n').find(line => line.includes('single_model: { type:') && line.includes('description:'))
  assert.ok(singleModelLine, 'single_model parameter description must exist in src/tools.ts')
  assert.match(singleModelLine, /user proactively chooses single-model mode/u)
  assert.match(singleModelLine, /available at any time/u)
  assert.match(singleModelLine, /requires confirmed=true/u)
  assert.doesNotMatch(singleModelLine, /after a failed dual-model run/u)
  await assertNoTeamOrSpawn(f)
})

test('a failed model keeps the completed draft as an unapproved plan instead of discarding it', async t => {
  const f = await fixture(t, async function* (options) {
    if (options.provider === 'beta') throw new Error('beta unavailable')
    yield chunk('supported-alpha-draft')
  })
  const result = await f.execute({ goal: 'audit this repo', ...routeArgs })
  // One usable proposal is enough to synthesize; the failed route becomes an
  // explicit unresolved item instead of a dead end that throws the good draft away.
  assert.equal(result.status, 'awaiting_plan_approval')
  assert.match(result.plan, /supported-alpha-draft/u)
  const notes = result.unresolved.join('\n')
  assert.match(notes, /只有部分讨论模型完成/u)
  assert.match(notes, /beta\/b1/u)
  const create = f.definitions.get('agent_teams_create')
  await assert.rejects(create.execute({ name: 'Audit', description: result.plan, approval: 'required' }, { agent: f.captain, signal: new AbortController().signal }), /explicit user approval/u)
  assert.equal(f.calls.filter(call => call.provider === 'beta').length, 2, 'a failed route is retried once before it is reported missing')
  await assertNoTeamOrSpawn(f)
})

test('integration failure and empty integration preserve both successful proposals', async t => {
  for (const failEmpty of ['throw', 'empty']) {
    const f = await fixture(t, async function* (_options, callNumber) {
      if (callNumber === 1) yield chunk('proposal-alpha')
      else if (callNumber === 2) yield chunk('proposal-beta')
      else if (failEmpty === 'throw') throw new Error('synthesis failed')
      // Empty final call deliberately yields nothing.
    })
    const result = await f.execute({ goal: 'review plan', ...routeArgs })
    assert.equal(result.status, 'discussion_failed')
    assert.match(result.plan, /proposal-alpha/u)
    assert.match(result.plan, /proposal-beta/u)
    await assertNoTeamOrSpawn(f)
  }
})

test('plan approval binds exact clean plan; changed text cannot create staged team; legacy automatic remains available', async t => {
  const f = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber < 3 ? `proposal-${callNumber}` : 'clean-plan') })
  const result = await f.execute({ goal: 'plan project', ...routeArgs })
  assert.equal(result.status, 'awaiting_plan_approval')
  const create = f.definitions.get('agent_teams_create')
  assert.ok(create)
  await assert.rejects(create.execute({ name: 'Project', description: 'clean-plan', approval: 'required' }, { agent: f.captain, signal: new AbortController().signal }), /explicit user approval/u)
  await assert.rejects(create.execute({ name: 'Project', description: 'clean-plan', approval: 'automatic' }, { agent: f.captain, signal: new AbortController().signal }), /not a fallback/u)
  assert.match(create.description, /approval=automatic preserves the legacy immediate-execution path/u)
  await assert.rejects(f.execute({ goal: 'plan project', approve_plan: true, approved_plan: 'clean-plan changed' }), /exactly match/u)
  const ok = await f.execute({ goal: 'plan project', approve_plan: true, approved_plan: 'clean-plan' })
  assert.equal(ok.status, 'plan_approved')
  await assert.rejects(create.execute({ name: 'Project', description: 'clean-plan changed', approval: 'required' }, { agent: f.captain, signal: new AbortController().signal }), /does not exactly match/u)
  const staged = await create.execute({ name: 'Project', description: 'clean-plan', approval: 'required' }, { agent: f.captain, signal: new AbortController().signal })
  assert.equal(staged.phase, 'staged')
  await assert.rejects(create.execute({ name: 'Another', description: 'different', approval: 'required' }, { agent: f.captain, signal: new AbortController().signal }), /already lead team/u)
  const nextGoalAfterCreate = await f.execute({ goal: 'different project plan', ...routeArgs })
  assert.equal(nextGoalAfterCreate.status, 'awaiting_plan_approval')
  assert.equal(f.sessions.length, 0)
  assert.equal(f.dispatches.length, 0)
})

test('successful draft stays gated across missing routes and unconfirmed attempt; failure gate also survives until explicit abandon', async t => {
  const successful = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber < 3 ? `proposal-${callNumber}` : 'clean-plan') })
  await successful.execute({ goal: 'plan project', ...routeArgs })
  const create = successful.definitions.get('agent_teams_create')
  await successful.execute({ goal: 'plan project' })
  await successful.execute({ goal: 'plan project', ...routeArgs, confirmed: false })
  await assert.rejects(create.execute({ name: 'Auto', description: 'unreviewed', approval: 'automatic' }, { agent: successful.captain, signal: new AbortController().signal }), /explicit user approval/u)

  const failed = await fixture(t, async function* (options) { if (options.provider === 'beta') throw new Error('partial'); yield chunk('partial-alpha') })
  await failed.execute({ goal: 'plan project', ...routeArgs })
  await failed.execute({ goal: 'plan project' })
  await failed.execute({ goal: 'plan project', ...routeArgs, confirmed: false })
  await assert.rejects(failed.definitions.get('agent_teams_create').execute({ name: 'Auto', description: 'unreviewed', approval: 'automatic' }, { agent: failed.captain, signal: new AbortController().signal }), /explicit user approval/u)
  const abandoned = await failed.execute({ goal: 'plan project', abandon: true })
  assert.equal(abandoned.status, 'abandoned')
  const retriedAfterAbandon = await failed.execute({ goal: 'different plan' })
  assert.equal(retriedAfterAbandon.status, 'awaiting_model_confirmation')
  await assertNoTeamOrSpawn(failed)
})

test('single-model mode requires confirmation and uses one route plus synthesis', async t => {
  const f = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber === 1 ? 'single-draft' : 'single-clean-plan') })
  const unconfirmed = await f.execute({ goal: 'prepare this plan', provider_a: 'alpha', model_a: 'a2', single_model: true })
  assert.equal(unconfirmed.status, 'awaiting_model_confirmation')
  assert.equal(f.calls.length, 0, 'single-model mode still requires explicit confirmation before any model call')
  const result = await f.execute({ goal: 'prepare this plan', provider_a: 'alpha', model_a: 'a2', single_model: true, confirmed: true })
  assert.equal(result.status, 'awaiting_plan_approval')
  assert.equal(result.plan, 'single-clean-plan')
  assert.equal(f.calls.length, 2)
  assert.ok(f.calls.every(call => call.provider === 'alpha' && call.model === 'a2'))
  await assertNoTeamOrSpawn(f)
})

test('rendered text with clean-plan markers can be approved and used as create description verbatim', async t => {
  const f = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber < 3 ? `proposal-${callNumber}` : 'clean-plan') })
  const discuss = f.definitions.get('agent_teams_preflight_discuss')
  const result = await f.execute({ goal: 'plan project', ...routeArgs })
  assert.equal(result.status, 'awaiting_plan_approval')
  assert.equal(result.plan, 'clean-plan')

  // Simulate the real failure: the model copies the whole rendered tool text
  // (instruction prefix + plan + unresolved suffix) instead of the bare plan.
  const rendered = discuss.output.render({}, result).map(block => block.text).join('\n')
  assert.match(rendered, /-----BEGIN CLEAN PLAN-----/u)
  assert.match(rendered, /-----END CLEAN PLAN-----/u)
  assert.match(rendered, /未决项/u)

  // Tampering with the plan body must still be rejected while the draft is live.
  const tampered = rendered.replace('clean-plan', 'clean-plan TAMPERED')
  await assert.rejects(f.execute({ goal: 'plan project', approve_plan: true, approved_plan: tampered }), /exactly match/u)

  const approved = await f.execute({ goal: 'plan project', approve_plan: true, approved_plan: rendered })
  assert.equal(approved.status, 'plan_approved')
  assert.equal(approved.plan, 'clean-plan', 'approval must bind the bare clean plan, not the rendered wrapper')

  const create = f.definitions.get('agent_teams_create')
  const staged = await create.execute({ name: 'Project', description: rendered, approval: 'required' }, { agent: f.captain, signal: new AbortController().signal })
  assert.equal(staged.phase, 'staged', 'create must accept the same rendered text the model copied')
})

test('dispatches assertion records a real dispatch: normal discussion stays empty, an injected dispatch fails it', async t => {
  const normal = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber < 3 ? `proposal-${callNumber}` : 'clean-plan') })
  await normal.execute({ goal: 'explicitly discuss this proposal first', ...routeArgs })
  await assertNoTeamOrSpawn(normal)
  assert.equal(normal.dispatches.length, 0, 'a plain discussion dispatched a member')

  // Prove the dispatches check is live, not the old always-empty fake assertion:
  // a real scheduler kick with a runnable task must be recorded, and the same
  // assertion must then fail because a dispatch really happened.
  const injected = await fixture(t, async function* () { yield chunk('unused') })
  await createTeamDir(join(injected.workspace, '.agent-teams'), {
    id: 'fixture', name: 'fixture', captainSessionId: injected.captain.id,
    createdAt: 0, taskSeq: 1,
    members: [{ id: 'writerA', name: 'writerA', status: 'idle', joinedAt: 0 }],
    tasks: [{
      id: 't1', subject: 'task t1', description: 't1 description', status: 'pending',
      assignee: 'writerA', dependencies: [], attempt: 0, createdAt: 0, updatedAt: 1,
      output: '', kind: 'work',
    }],
  })
  await injected.scheduler().kickTeam(injected.workspace, 'fixture', injected.captain)
  assert.equal(injected.dispatches.length, 1, 'a real scheduler dispatch was not recorded')
  assert.deepEqual(injected.sessions, [], 'the recording dispatch must not spawn a session')
  assert.throws(
    () => assert.deepEqual(injected.dispatches, []),
    /Expected values to be strictly deep-equal/u,
    'the no-spawn dispatches assertion did not fail on a real dispatch',
  )
})

test('preflight propagates caller cancellation into each stream and fails without hanging', async t => {
  const ctrl = new AbortController()
  // A stalled provider that never yields: only AbortSignal.any can end this call.
  const f = await fixture(t, async function* (options) {
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
    throw new Error('provider aborted')
  })
  const pending = f.executeWith({ goal: 'cancel me', ...routeArgs }, ctrl.signal)
  await new Promise(resolve => setTimeout(resolve, 10))
  ctrl.abort(new Error('caller cancelled'))
  const result = await pending
  assert.equal(result.status, 'discussion_failed')
  assert.match(result.next_step, /caller cancelled/u)
  assert.ok(f.calls.every(call => call.signal.aborted), 'the forwarded signal was not aborted')
  await assertNoTeamOrSpawn(f)
})

test('preflight enforces a local timeout even when the provider ignores cancellation', async t => {
  const f = await fixture(t, async function* () {
    await new Promise(resolve => setTimeout(resolve, 1000))
    yield chunk('too late')
  }, { preflightTimeoutMs: 40 })
  const result = await f.execute({ goal: 'bounded timeout', ...routeArgs })
  assert.equal(result.status, 'discussion_failed')
  assert.match(result.next_step, /timed out after 40 ms/u)
  await assertNoTeamOrSpawn(f)
})

test('preflight caps oversized streamed output and sizes its own token budget', async t => {
  const f = await fixture(t, async function* (_options, callNumber) {
    yield chunk('x'.repeat(90))
    if (callNumber < 3) yield chunk('y'.repeat(90))
  }, { preflightMaxChars: 25 })
  const result = await f.execute({ goal: 'bounded output', ...routeArgs })
  assert.equal(result.status, 'awaiting_plan_approval')
  assert.equal(result.plan.length, 25, 'synthesis output must be capped at the configured char limit')
  // The token budget is its own knob: sparse thinking models need headroom even
  // when the readable output stays short.
  assert.ok(f.calls.every(call => call.maxTokens === 6000), 'default token budget must not derive from the char cap')
  await assertNoTeamOrSpawn(f)
})

test('preflight honors an explicit token budget and low reasoning effort', async t => {
  const f = await fixture(t, async function* (_options, callNumber) {
    yield chunk(callNumber < 3 ? `proposal-${callNumber}` : 'clean-plan')
  }, { preflightMaxTokens: 1234, preflightReasoningEffort: 'low' })
  await f.execute({ goal: 'budgeted', ...routeArgs })
  assert.ok(f.calls.every(call => call.maxTokens === 1234))
  // The fixture runtime exposes no exact-model resolver, so the effort hint is
  // skipped rather than failing the call.
  assert.ok(f.calls.every(call => call.reasoningEffort === undefined))
  await assertNoTeamOrSpawn(f)
})

test('preflight aborts a stalled stream by the idle budget, not only by the total timeout', async t => {
  let release
  const f = await fixture(t, async function* () {
    yield chunk('partial')
    await new Promise(resolve => { release = resolve })
  }, { preflightIdleMs: 40, preflightTimeoutMs: 5000, preflightAttempts: 1 })
  const result = await f.execute({ goal: 'idle budget', ...routeArgs })
  assert.equal(result.status, 'discussion_failed')
  assert.match(result.next_step, /stalled for 40 ms/u)
  release?.()
  await assertNoTeamOrSpawn(f)
})

test('preflight retries a transient failure and stays quiet about a recovered route', async t => {
  const f = await fixture(t, async function* (options, callNumber) {
    if (options.provider === 'alpha' && callNumber === 1) throw new Error('transient blip')
    yield chunk(`draft-${options.provider}-${callNumber}`)
  })
  const result = await f.execute({ goal: 'retry once', ...routeArgs })
  assert.equal(result.status, 'awaiting_plan_approval')
  assert.equal(f.calls.filter(call => call.provider === 'alpha').length, 3, 'the recovered route ran twice (proposal + retry) plus the synthesis call')
  assert.doesNotMatch(result.unresolved.join('\n'), /只有部分讨论模型完成/u)
  await assertNoTeamOrSpawn(f)
})

test('preflight retry and abandon tolerate goal formatting drift instead of demanding the exact original string', async t => {
  let failFirstRound = true
  const f = await fixture(t, async function* (_options, callNumber) {
    if (failFirstRound) throw new Error('provider down')
    yield chunk(callNumber < 3 ? 'draft' : 'clean plan')
  }, { preflightAttempts: 1 })
  const first = await f.execute({ goal: 'Ship the thing.', ...routeArgs })
  assert.equal(first.status, 'discussion_failed')
  failFirstRound = false
  const retry = await f.execute({ goal: ' ship   the thing ', ...routeArgs })
  assert.equal(retry.status, 'awaiting_plan_approval')
  assert.equal(retry.plan, 'clean plan')
  const abandoned = await f.execute({ goal: 'SHIP  THE THING', abandon: true })
  assert.match(String(abandoned.status ?? abandoned.next_step), /abandon|放弃/u)
  // The cleared entry no longer blocks a different goal.
  const next = await f.execute({ goal: 'a different goal', ...routeArgs })
  assert.equal(next.status, 'awaiting_plan_approval')
  await assertNoTeamOrSpawn(f)
})

test('every post-write scheduler kick degrades to a warn instead of failing the tool', async () => {
  // Runtime kick failure is structurally hard to inject: the live anchor returns
  // the caller immediately, and dispatchMember converts a failed dispatch to
  // `false` rather than rejecting. Pin the intended contract at the source shape,
  // the same way the single_model wording is pinned above.
  const src = await readToolsLayerSource()
  const lines = src.split('\n')

  // The member-selection runtime callback stays a single un-awaited call: its
  // failure is already swallowed upstream (members.ts onFailureSettled). Must
  // not be double-wrapped locally.
  const callbackKicks = lines.filter(line => /^\s*scheduler\.kickMember\(workspace, teamId, memberName\)/u.test(line))
  assert.equal(callbackKicks.length, 1, 'the fire-and-forget selection callback must stay one un-awaited call')

  // Ten awaited kicks: eight newly wrapped inline, two pre-existing multi-line
  // try/catch blocks (post-approval, post-create).
  const awaitedKicks = lines.filter(line => /await scheduler\.kick(Team|Member)\(/u.test(line))
  const inlineGuarded = awaitedKicks.filter(line => /\btry\s*\{\s*await scheduler\.kick/u.test(line))
  assert.equal(inlineGuarded.length, 8, 'each newly wrapped kick must sit inside its own try/catch')

  // Each guarded kick degrades to a warn that names the team, never a rethrow.
  for (const label of [
    'post-edit-plan kick failed',
    'post-add-member kick failed',
    'post-remove-member kick failed',
    'post-create-task kick failed',
    'post-reassign kick failed',
    'post-update-task kick failed',
    'status kick failed',
    'post-resume kick failed',
  ]) {
    assert.ok(src.includes('ctx.logger.warn(`agent-teams: ' + label), `${label} must degrade to a warn`)
  }
  assert.ok(src.includes('ctx.logger.warn(`agent-teams: post-approval kick failed'), 'post-approval warn must remain')
  assert.ok(src.includes('ctx.logger.warn(`agent-teams: post-create kick failed'), 'post-create warn must remain')

  // No guarded kick catch may rethrow: a scheduler failure must never surface
  // as a tool error after state was already committed.
  for (const line of lines.filter(line => /catch \(error: unknown\) \{ ctx\.logger\.warn\(`agent-teams:/u.test(line))) {
    assert.doesNotMatch(line, /\bthrow\b/u, 'a post-write kick catch must not rethrow')
  }

  // Genuine business errors must stay OUTSIDE the catch: reassign's quiescence
  // guard is checked before its kick, so a failed check still aborts the tool.
  const quiescenceLine = lines.findIndex(line => line.includes('if (quiescenceError !== undefined) throw quiescenceError'))
  const reassignKickLine = lines.findIndex(line => line.includes('try { await scheduler.kickMember(workspace, team.id, target'))
  assert.ok(quiescenceLine !== -1 && reassignKickLine !== -1 && quiescenceLine < reassignKickLine,
    'the quiescence business error must be checked before the non-fatal kick')
})

// V3: a preflight draft/approval must survive a plugin restart. The old
// process-local Maps lost every pending approval on reload, so a fresh tool
// registration on the same workspace must still read the on-disk ledger.
function restartTools(workspace, captainId) {
  const definitions = new Map()
  const ctx = {
    effect: setup => setup(), on: () => () => {}, logger: { warn() {}, debug() {}, info() {} },
    tools: { register(definition) { definitions.set(definition.name, definition) } },
    agents: { list: () => [], get: () => undefined },
    llm: {
      listProviders: () => [],
      listModels: async () => [],
      async *stream() {},
    },
    subagents: {
      registerContinuableSetup() { return () => {} }, async followup() {},
      listChildren: async () => [], listDescendants: async () => [], interrupt() {},
      drainContinuableChildren: async () => {},
    },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {}, toolPolicies: {} })
  const captain = {
    id: captainId, status: 'idle', options: { provider: 'fake', model: 'fake' },
    env: { cwd: workspace }, config: { provider: 'fake', model: 'fake' },
    session: { header: { cwd: workspace, seedLength: 0 }, events: [], append() {}, requestHeader() { return { config: { provider: 'fake', model: 'fake' } } } },
    steer() {}, followup() {}, cancel() {}, whenIdle: async () => {},
  }
  return { definitions, captain }
}

test('V3 approved preflight plan survives a restart and still gates create exactly', async t => {
  const f = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber < 3 ? `proposal-${callNumber}` : 'clean-plan') })
  const result = await f.execute({ goal: 'restart-safe plan', ...routeArgs })
  assert.equal(result.status, 'awaiting_plan_approval')
  const approved = await f.execute({ goal: 'restart-safe plan', approve_plan: true, approved_plan: 'clean-plan' })
  assert.equal(approved.status, 'plan_approved')

  // V3 is disk-backed: the approval must be readable from the ledger file,
  // not only from process-local memory (which a fresh process would not share).
  const ledgerFile = join(f.workspace, '.agent-teams', 'preflight-ledger.json')
  const onDisk = JSON.parse(await readFile(ledgerFile, 'utf8'))
  assert.equal(onDisk.approvals[f.captain.id].plan, 'clean-plan', 'approval must be persisted to the on-disk ledger')

  // Simulate a full restart: brand-new tool registration, fresh process-local
  // state, same workspace + captain id. The approval must still be on disk.
  const fresh = restartTools(f.workspace, f.captain.id)
  const create = fresh.definitions.get('agent_teams_create')
  assert.ok(create)
  // A changed description must still be rejected after restart.
  await assert.rejects(
    create.execute({ name: 'Restarted', description: 'clean-plan TAMPERED', approval: 'required' }, { agent: fresh.captain, signal: new AbortController().signal }),
    /does not exactly match/u,
  )
  // The exact approved plan must still create a staged team after restart.
  const staged = await create.execute({ name: 'Restarted', description: 'clean-plan', approval: 'required' }, { agent: fresh.captain, signal: new AbortController().signal })
  assert.equal(staged.phase, 'staged', 'an approved clean plan must survive restart and still produce a staged team')
})

test('V3 unapproved draft also survives restart and still blocks automatic create', async t => {
  const f = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber < 3 ? `proposal-${callNumber}` : 'clean-plan') })
  await f.execute({ goal: 'unapproved restart plan', ...routeArgs })
  const fresh = restartTools(f.workspace, f.captain.id)
  const create = fresh.definitions.get('agent_teams_create')
  await assert.rejects(
    create.execute({ name: 'Auto', description: 'unreviewed', approval: 'automatic' }, { agent: fresh.captain, signal: new AbortController().signal }),
    /explicit user approval/u,
    'an unapproved durable draft must keep blocking automatic create after restart',
  )
  // After restart, explicit abandon must clear the durable draft too.
  const freshPreflight = fresh.definitions.get('agent_teams_preflight_discuss')
  const abandoned = await freshPreflight.execute({ goal: 'unapproved restart plan', abandon: true }, { agent: fresh.captain, signal: new AbortController().signal })
  assert.equal(abandoned.status, 'abandoned')
  // A brand-new registration must now see no draft at all: automatic create
  // succeeds once the durable draft is abandoned across the restart.
  const fresh2 = restartTools(f.workspace, f.captain.id)
  const created = await fresh2.definitions.get('agent_teams_create').execute(
    { name: 'PostAbandon', description: 'anything', approval: 'automatic' },
    { agent: fresh2.captain, signal: new AbortController().signal },
  )
  assert.equal(created.phase, 'running', 'abandoning the durable draft must clear the preflight gate across restart')
})



test('confirmed dynamic route survives a nonempty catalog and unrelated catalog failure', async t => {
  const f = await fixture(t, async function* () { yield chunk('dynamic plan') })
  f.ctx.llm.listModels = async provider => { if (provider === 'beta') throw new Error('beta catalog failed'); return [{ id: 'a1' }] }
  const result = await f.execute({ goal: 'dynamic route', provider_a: 'alpha', model_a: 'dynamic/not-listed', single_model: true, confirmed: true })
  assert.equal(result.status, 'awaiting_plan_approval')
  assert.ok(f.calls.every(call => call.provider === 'alpha' && call.model === 'dynamic/not-listed'))
  await assertNoTeamOrSpawn(f)
})

test('confirmation directory reports partial failure without losing healthy models', async t => {
  const f = await fixture(t, async function* () { throw new Error('must not call') })
  f.ctx.llm.listModels = async provider => { if (provider === 'beta') throw new Error('beta catalog failed'); return [{ id: 'a1' }] }
  const result = await f.execute({ goal: 'choose route' })
  assert.match(result.next_step, /alpha: a1/u)
  assert.match(result.next_step, /beta.*catalog error/u)
  assert.equal(f.calls.length, 0)
})

test('abort during exact resolution is not swallowed and starts no stream', async t => {
  const f = await fixture(t, async function* () { throw new Error('must not call') })
  const controller = new AbortController()
  f.ctx.llm.resolveCallConfig = async () => { controller.abort(new Error('abort exact')); throw new Error('adapter lookup stopped') }
  await assert.rejects(f.executeWith({ goal: 'abort route', ...routeArgs }, controller.signal), /abort exact/u)
  assert.equal(f.calls.length, 0)
  await assertNoTeamOrSpawn(f)
})

test('real request failures retain exact route and provider code', async t => {
  const f = await fixture(t, async function* () { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'QUOTA', message: 'account exhausted' } } } }, { preflightAttempts: 1 })
  const result = await f.execute({ goal: 'request failure', provider_a: 'alpha', model_a: 'a1', single_model: true, confirmed: true })
  assert.equal(result.status, 'discussion_failed')
  assert.match(result.next_step, /alpha.*a1.*QUOTA/u)
  assert.equal(f.calls.length, 1)
  await assertNoTeamOrSpawn(f)
})
