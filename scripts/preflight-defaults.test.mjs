import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'

/**
 * Config-driven default routes for agent_teams_preflight_discuss: when the
 * deployment configures `preflightDefaultRoutes`, a caller that passes no
 * route must reuse them without a confirmation round trip. Explicitly passed
 * routes keep the old contract (complete + confirmed=true).
 */

async function fixture(t, streamImpl, configOverrides = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'agent-teams-preflight-defaults-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const definitions = new Map()
  const calls = []
  const providers = ['alpha', 'beta']
  const models = { alpha: [{ id: 'a1' }, { id: 'a2' }], beta: [{ id: 'b1' }] }
  const ctx = {
    effect: setup => setup(), on: () => () => {}, logger: { warn() {}, debug() {}, info() {} },
    tools: { register(definition) { definitions.set(definition.name, definition) } },
    agents: { list: () => [], get: () => undefined },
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
      async followup() {},
      listChildren: async () => [],
      listDescendants: async () => [],
      interrupt() {},
      drainContinuableChildren: async () => {},
    },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {}, toolPolicies: {}, ...configOverrides })
  const captain = {
    id: `captain-${workspace}`, status: 'idle',
    options: { provider: 'fake', model: 'fake' },
    env: { cwd: workspace }, config: { provider: 'fake', model: 'fake' },
    session: { header: { cwd: workspace, seedLength: 0 }, events: [], append() {}, requestHeader() { return { config: { provider: 'fake', model: 'fake' } } } },
    steer() {}, followup() {}, cancel() {}, whenIdle: async () => {},
  }
  const execute = async args => {
    const preflight = definitions.get('agent_teams_preflight_discuss')
    assert.ok(preflight, 'preflight tool must be registered')
    return preflight.execute(args, { agent: captain, signal: new AbortController().signal })
  }
  return { workspace, definitions, calls, captain, execute }
}

const defaults = [{ provider: 'alpha', model: 'a1' }, { provider: 'beta', model: 'b1' }]

test('configured default routes run without a confirmation round trip', async t => {
  const f = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber < 3 ? `proposal-${callNumber}` : 'clean-plan') }, {
    preflightDefaultRoutes: defaults,
  })
  const result = await f.execute({ goal: 'reuse configured default routes' })
  assert.equal(result.status, 'awaiting_plan_approval')
  assert.equal(result.plan, 'clean-plan')
  assert.deepEqual(result.routes, ['alpha/a1', 'beta/b1'])
  assert.equal(f.calls.length, 3, 'two default-route drafts plus one synthesis call')
  assert.equal(f.calls[0].provider, 'alpha')
  assert.equal(f.calls[0].model, 'a1')
  assert.equal(f.calls[1].provider, 'beta')
  assert.equal(f.calls[1].model, 'b1')
})

test('single-model mode uses the first configured default route', async t => {
  const f = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber < 2 ? `proposal-${callNumber}` : 'clean-plan') }, {
    preflightDefaultRoutes: defaults,
  })
  const result = await f.execute({ goal: 'single-model default route', single_model: true })
  assert.equal(result.status, 'awaiting_plan_approval')
  assert.deepEqual(result.routes, ['alpha/a1'])
  assert.equal(f.calls.length, 2, 'one draft plus one synthesis call')
})

test('defaults that no longer resolve fall back to the model-confirmation response', async t => {
  const f = await fixture(t, async function* (_options, callNumber) { yield chunk(callNumber < 3 ? `proposal-${callNumber}` : 'clean-plan') }, {
    preflightDefaultRoutes: [{ provider: 'gamma', model: 'g1' }, { provider: 'alpha', model: 'a1' }],
  })
  const result = await f.execute({ goal: 'stale configured defaults' })
  assert.equal(result.status, 'awaiting_model_confirmation')
  assert.match(result.next_step, /alpha: a1, a2/u)
  assert.match(result.next_step, /默认 preflight 路线当前不可用/u)
  assert.equal(f.calls.length, 0, 'an unusable default set must not call a model')
})

test('an explicit route still requires confirmation even when defaults exist', async t => {
  const f = await fixture(t, async function* (_options) { yield chunk('proposal') }, {
    preflightDefaultRoutes: defaults,
  })
  const unconfirmed = await f.execute({
    goal: 'explicit route without confirmation',
    provider_a: 'alpha', model_a: 'a2', provider_b: 'beta', model_b: 'b1',
  })
  assert.equal(unconfirmed.status, 'awaiting_model_confirmation')
  assert.equal(f.calls.length, 0)

  const incomplete = await f.execute({
    goal: 'explicit partial route',
    provider_a: 'alpha', model_a: 'a2', confirmed: true,
  })
  assert.equal(incomplete.status, 'awaiting_model_confirmation')
  assert.equal(f.calls.length, 0)

  const confirmed = await f.execute({
    goal: 'explicit confirmed route',
    provider_a: 'alpha', model_a: 'a2', provider_b: 'beta', model_b: 'b1', confirmed: true,
  })
  assert.equal(confirmed.status, 'awaiting_plan_approval')
  assert.deepEqual(confirmed.routes, ['alpha/a2', 'beta/b1'])
})

const chunk = text => ({ type: 'text-delta', text })
