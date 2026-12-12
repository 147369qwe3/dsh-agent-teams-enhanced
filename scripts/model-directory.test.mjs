import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readModelDirectory, resolveExactRoute, resolveConfiguredModelOwner } from '../lib/model-directory.js'
import { resolveMemberLlmSelection, validateMemberLlmSelections } from '../lib/members.js'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { readTeam } from '../lib/state.js'
import { modelDirectoryHarness } from './harness-model-directory.mjs'

function models() {
  const catalog = { workbuddy: ['hy4flash-free', 'hy4flash'], vision: ['hy4flash-free'], other: ['vendor/model'] }
  const errors = new Set()
  const rejected = new Set()
  const calls = []
  const llm = {
    listProviders: () => Object.keys(catalog).map(id => ({ id, name: id === 'workbuddy' ? 'Work Buddy' : id })),
    listModels: async provider => {
      if (errors.has(provider)) throw Object.assign(new Error('catalog offline'), { code: 'CATALOG_DOWN' })
      return (catalog[provider] ?? []).map(id => ({ provider, id, name: 'Hy4', ...(provider === 'other' ? {} : { inputModalities: provider === 'vision' ? ['text', 'image'] : ['text'] }) }))
    },
    resolveModelInfo: async (provider, model, signal) => {
      signal?.throwIfAborted()
      if (!(provider in catalog)) throw Object.assign(new Error('No registered adapter'), { code: 'NO_ADAPTER' })
      if (rejected.has(model) || model === 'Hy4') throw Object.assign(new Error('Unknown exact model'), { code: 'UNKNOWN_MODEL' })
      return { provider, id: model, name: 'Hy4', inputModalities: provider === 'vision' ? ['text', 'image'] : ['text'], reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } }
    },
    async resolveCallConfig(config, signal) {
      calls.push({ ...config }); await llm.resolveModelInfo(config.provider, config.model, signal)
      if (config.reasoningEffort !== undefined && !['low', 'high'].includes(config.reasoningEffort)) throw Object.assign(new Error('Bad effort'), { code: 'UNSUPPORTED_REASONING_EFFORT' })
      return { ...config, reasoningEffort: config.reasoningEffort ?? 'low' }
    },
    stream() { throw new Error('discovery must not stream') },
  }
  return { llm, catalog, errors, rejected, calls }
}

test('built discovery entry runs through real ToolRuntime schema/executor, preserving native-policy scope', async t => {
  const f = models(); const h = await modelDirectoryHarness(f.llm); t.after(h.dispose)
  const before = structuredClone(h.agent.session.events)
  let result = await h.execute()
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual(result.value.providers.map(p => p.provider), ['workbuddy', 'vision', 'other'])
  assert.equal(result.value.request_status, 'not_tested')
  assert.match(result.value.native_subagent_authorization, /unknown.*native tool only/u)
  assert.equal(f.calls.length, 0)
  result = await h.execute({ provider: 'workbuddy' })
  assert.deepEqual(result.value.providers[0].models.map(m => m.model), ['hy4flash-free', 'hy4flash'])
  assert.equal(result.value.providers[0].models[0].name, 'Hy4')
  result = await h.execute({ provider: 'workbuddy', model: 'hy4flash-free' })
  assert.equal(result.value.exact.model, 'hy4flash-free')
  assert.deepEqual(result.value.exact.input_modalities, ['text'])
  assert.equal(result.value.exact.default_effort, 'low')
  assert.deepEqual(result.value.exact.efforts.map(e => e.id), ['low', 'high'])
  result = await h.execute({ provider: 'other', model: 'vendor/model' })
  assert.equal(result.value.exact.model, 'vendor/model')
  result = await h.execute({ provider: 'workbuddy', model: 'Hy4' })
  assert.equal(result.value.exact.resolution, 'error')
  assert.match(result.value.exact.error, /UNKNOWN_MODEL/u)
  result = await h.execute({ model: 'workbuddy/hy4flash-free' })
  assert.equal(result.isError, true)
  assert.deepEqual(h.agent.session.events, before)
  await h.unload()
  assert.equal(h.host.tools.get('agent_teams_list_models', h.agent), undefined)
})

test('partial catalogs retain healthy results, dynamic exact route survives catalogs, owner inference fails closed', async () => {
  const f = models(); f.errors.add('vision')
  const ctx = { llm: f.llm }
  const catalogs = await Promise.all(f.llm.listProviders().map(p => readModelDirectory(ctx, p.id)))
  assert.equal(catalogs[0][0].models[0].model, 'hy4flash-free')
  assert.equal(catalogs[1][0].catalog, 'error')
  assert.deepEqual(catalogs[2][0].models[0].input_modalities, [])
  assert.equal(catalogs[2][0].models[0].modalities_status, 'unknown')
  await validateMemberLlmSelections(ctx, [{ provider: 'workbuddy', model: 'dynamic/not-advertised' }])
  await assert.rejects(resolveConfiguredModelOwner(ctx, 'missing', 'vendor/model'), /catalog incomplete.*vision/u)
  assert.equal(await resolveConfiguredModelOwner(ctx, 'workbuddy', 'hy4flash-free'), 'workbuddy')
  f.errors.clear()
  await assert.rejects(resolveConfiguredModelOwner(ctx, 'missing', 'hy4flash-free'), /ambiguous/u)
  f.catalog.workbuddy = []
  assert.equal((await resolveExactRoute(ctx, { provider: 'workbuddy', model: 'dynamic/id' })).validation, 'resolved')
})

test('effort inheritance, explicit default and unsupported effort use exact route rules', async () => {
  const f = models(); const ctx = { llm: f.llm }
  const captain = { options: { provider: 'workbuddy', model: 'hy4flash' }, session: { requestHeader: () => ({ config: { provider: 'workbuddy', model: 'hy4flash', reasoningEffort: 'high' } }) } }
  assert.equal((await resolveMemberLlmSelection(ctx, captain, {})).reasoningEffort, 'high')
  assert.equal((await resolveMemberLlmSelection(ctx, captain, { model: 'hy4flash-free' })).reasoningEffort, 'low')
  assert.equal((await resolveMemberLlmSelection(ctx, captain, { reasoningEffort: 'default' })).reasoningEffort, 'low')
  await assert.rejects(resolveMemberLlmSelection(ctx, captain, { reasoningEffort: 'ultra' }), /workbuddy.*hy4flash.*UNSUPPORTED_REASONING_EFFORT/u)
  assert.equal((await resolveMemberLlmSelection(ctx, captain, { provider: 'workbuddy', model: 'vendor/model' })).model, 'vendor/model')
})

async function teamFixture(t, configOverrides = {}) {
  const f = models(); const workspace = await mkdtemp(join(tmpdir(), 'teams-model-directory-')); t.after(() => rm(workspace, { recursive: true, force: true }))
  const definitions = new Map(); const events = []; const children = []; const agents = new Map()
  const ctx = { llm: f.llm, on: () => () => {}, effect: setup => setup(), logger: { warn() {}, debug() {} },
    tools: { register: d => definitions.set(d.name, d) }, agents: { list: () => [], get: id => agents.get(id) },
    subagents: { getProvider: () => ({ prepareContinuable() {}, capabilities: { persona: true, toolFilter: true } }), registerContinuableSetup: () => () => {}, followup: async () => {}, listChildren: async () => [], listDescendants: async () => [], drainContinuableChildren: async () => {}, interrupt() {}, startContinuable: async spec => { children.push(spec); return { childId: 'new-child' } } },
  }
  const captain = { id: 'captain-models', status: 'idle', env: { cwd: workspace }, options: { provider: 'workbuddy', model: 'hy4flash' }, session: { header: { cwd: workspace, seedLength: 0 }, events,
    append(type, data) { events.push({ type, data }) }, requestHeader: () => ({ config: { provider: 'workbuddy', model: 'hy4flash', reasoningEffort: 'high' } }) }, cancel() {}, followup() {}, steer() {} }
  agents.set(captain.id, captain)
  const runtime = registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', maxMembers: 8, profiles: {}, toolPolicies: {}, ...configOverrides })
  const execute = (name, args, signal = new AbortController().signal) => definitions.get('agent_teams_' + name).execute(args, { agent: captain, signal })
  return { ...f, ctx, captain, workspace, children, runtime, execute, team: id => readTeam(join(workspace, '.agent-teams'), id) }
}

test('real built lifecycle entries create/add/edit/approve dynamic exact IDs; invalid approval stays atomic', async t => {
  const f = await teamFixture(t)
  await f.execute('create', { name: 'Dynamic', approval: 'required' })
  await f.execute('add_member', { name: 'writer', provider: 'workbuddy', model: 'hy4flash-free', reasoning_effort: 'high' })
  await f.execute('edit_plan', { operations: [{ action: 'update_member', member_name: 'writer', role: 'new-role' }] })
  assert.equal((await f.team('dynamic')).members[0].reasoningEffort, 'high')
  await f.execute('edit_plan', { operations: [{ action: 'update_member', member_name: 'writer', model: 'dynamic/not-listed' }] })
  assert.equal((await f.team('dynamic')).members[0].reasoningEffort, 'low')
  assert.equal(f.children.length, 0)
  await f.execute('create_task', { subject: 'pool work remains unassigned' })
  const file = join(f.workspace, '.agent-teams/dynamic/team.json'); const before = await readFile(file, 'utf8')
  f.rejected.add('dynamic/not-listed')
  await assert.rejects(f.runtime.approveStagedTeam(f.captain, 'dynamic'), /UNKNOWN_MODEL/u)
  assert.equal(await readFile(file, 'utf8'), before)
  assert.equal(f.children.length, 0)
  f.rejected.clear()
  await f.runtime.approveStagedTeam(f.captain, 'dynamic')
  assert.equal((await f.team('dynamic')).phase, 'running')
  await f.execute('send_message', { to: 'writer', content: 'start on exact route' })
  assert.equal(f.children.length, 1)
  assert.equal(f.children[0].request.agentOptions.provider, 'workbuddy')
  assert.equal(f.children[0].request.agentOptions.model, 'dynamic/not-listed')
})

test('cancellation propagates before directory/exact and staged writes; legacy capability absence is explicit', async t => {
  const f = await teamFixture(t); const controller = new AbortController(); controller.abort(new Error('cancelled by caller'))
  await assert.rejects(readModelDirectory(f.ctx, 'workbuddy', controller.signal), /cancelled by caller/u)
  await assert.rejects(resolveExactRoute(f.ctx, { provider: 'workbuddy', model: 'hy4flash-free' }, controller.signal), /cancelled by caller/u)
  assert.equal(f.calls.length, 0)
  await f.execute('create', { name: 'Cancelled', approval: 'required' })
  await assert.rejects(f.execute('add_member', { name: 'writer', provider: 'workbuddy', model: 'hy4flash-free' }, controller.signal), /cancelled by caller/u)
  assert.equal((await f.team('cancelled')).members.length, 0)
  const legacy = { llm: { listProviders: f.llm.listProviders, listModels: f.llm.listModels } }
  assert.equal((await resolveExactRoute(legacy, { provider: 'workbuddy', model: 'hy4flash-free' })).validation, 'catalog_only')
  await assert.rejects(resolveExactRoute(legacy, { provider: 'workbuddy', model: 'dynamic/id' }), /VALIDATION_UNAVAILABLE/u)
})


test('inline and profile create use the same resolver before writing any roster', async t => {
  const profiles = { dynamic: { members: [{ name: 'worker', provider: 'workbuddy', model: 'dynamic/profile' }], tasks: [{ id: 'work', subject: 'profile work', assignee: 'worker' }] } }
  const profile = await teamFixture(t, { profiles })
  await profile.execute('create', { name: 'Profile', profile: 'dynamic', approval: 'required' })
  assert.equal((await profile.team('profile')).members[0].model, 'dynamic/profile')
  const inline = await teamFixture(t)
  const plan = { members: [{ name: 'worker', provider: 'workbuddy', model: 'dynamic/inline' }], tasks: [{ id: 'work', subject: 'inline work', assignee: 'worker' }] }
  inline.rejected.add('dynamic/inline')
  await assert.rejects(inline.execute('create', { name: 'Inline', plan, approval: 'required' }), /UNKNOWN_MODEL/u)
  assert.equal(await inline.team('inline'), undefined)
  assert.equal(inline.children.length, 0)
  inline.rejected.clear()
  await inline.execute('create', { name: 'Inline', plan, approval: 'required' })
  assert.equal((await inline.team('inline')).members[0].model, 'dynamic/inline')
})

test('discovery reports catalog error independently from exact resolution and real request status', async t => {
  const f = models(); f.errors.add('workbuddy')
  const h = await modelDirectoryHarness(f.llm); t.after(h.dispose)
  const response = await h.execute({ provider: 'workbuddy', model: 'dynamic/id' })
  assert.equal(response.value.providers[0].catalog, 'error')
  assert.equal(response.value.exact.catalog_membership, 'unknown')
  assert.equal(response.value.exact.resolution, 'resolved')
  assert.equal(response.value.request_status, 'not_tested')
  const llm = { listProviders: f.llm.listProviders, listModels: f.llm.listModels, resolveCallConfig: f.llm.resolveCallConfig }
  const old = await modelDirectoryHarness(llm); t.after(old.dispose)
  const limited = await old.execute({ provider: 'other', model: 'vendor/model' })
  assert.equal(limited.value.exact.capability_status, 'unknown')
  assert.equal(limited.value.exact.reasoning_status, 'unknown')
})

test('cancellation while catalog or resolver awaits is never converted into a directory failure', async () => {
  for (const phase of ['catalog', 'exact']) {
    const f = models(); const controller = new AbortController()
    if (phase === 'catalog') f.llm.listModels = async () => { controller.abort(new Error('cancel catalog')); return [] }
    else f.llm.resolveCallConfig = async route => { controller.abort(new Error('cancel exact')); return route }
    await assert.rejects(phase === 'catalog' ? readModelDirectory({ llm: f.llm }, 'workbuddy', controller.signal)
      : resolveExactRoute({ llm: f.llm }, { provider: 'workbuddy', model: 'hy4flash-free' }, controller.signal), /cancel (catalog|exact)/u)
  }
})


test('exact resolver cannot alias a free route; native denial keeps its actual error scope', async () => {
  const f = models()
  f.llm.resolveCallConfig = async route => ({ ...route, model: 'hy4flash' })
  await assert.rejects(resolveExactRoute({ llm: f.llm }, { provider: 'workbuddy', model: 'hy4flash-free' }), /ROUTE_CHANGED/u)
  f.llm.resolveCallConfig = async () => { throw new Error('Provider workbuddy is not allowed for this Session') }
  await assert.rejects(resolveExactRoute({ llm: f.llm }, { provider: 'workbuddy', model: 'hy4flash-free' }), error => {
    assert.match(error.message, /not allowed for this Session/u)
    assert.doesNotMatch(error.message, /NO_ADAPTER/u)
    return true
  })
})

test('cancelled approval and failed edit preserve staged bytes and spawn nothing', async t => {
  const f = await teamFixture(t)
  await f.execute('create', { name: 'Guarded', approval: 'required', plan: { members: [{ name: 'writer', provider: 'workbuddy', model: 'hy4flash-free' }], tasks: [{ id: 'work', subject: 'work', assignee: 'writer' }] } })
  const file = join(f.workspace, '.agent-teams/guarded/team.json'); const before = await readFile(file, 'utf8')
  f.rejected.add('bad/model')
  await assert.rejects(f.execute('edit_plan', { operations: [{ action: 'update_member', member_name: 'writer', model: 'bad/model' }] }), /UNKNOWN_MODEL/u)
  assert.equal(await readFile(file, 'utf8'), before)
  const controller = new AbortController()
  const resolver = f.llm.resolveCallConfig
  f.llm.resolveCallConfig = async route => { const result = await resolver(route); controller.abort(new Error('approval cancelled')); return result }
  await assert.rejects(f.runtime.approveStagedTeam(f.captain, 'guarded', controller.signal), /approval cancelled/u)
  assert.equal(await readFile(file, 'utf8'), before)
  assert.equal(f.children.length, 0)
})
