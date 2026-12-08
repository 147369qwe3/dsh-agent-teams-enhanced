// precheck-before-commit.test.mjs
// 回归测试：rerun_timeout_ms 越界必须在任何目录/状态写入之前被拒。
// 断言「报错后目录不存在」，而不是只断言抛错。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTeamsTools } from '../lib/tools.js'

const noop = () => {}

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'agent-teams-precheck-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function tools(t) {
  const root = await workspace(t)
  const definitions = new Map()
  const captain = {
    id: 'captain-precheck',
    status: 'idle',
    session: { header: { cwd: root }, events: [], append: noop },
  }
  captain.options = { provider: 'mock-provider', model: 'mock-model' }
  captain.session.requestHeader = () => ({ config: { provider: 'mock-provider', model: 'mock-model' } })
  const ctx = {
    on: () => noop,
    effect: (setup) => setup(),
    logger: { warn: noop, debug: noop },
    tools: { register: (definition) => definitions.set(definition.name, definition) },
    agents: { get: (id) => (id === captain.id ? captain : undefined), list: () => [captain] },
    llm: {
      resolveCallConfig: async (request) => request,
      listModels: async () => [{ id: 'mock-model' }],
      listProviders: () => [{ id: 'mock-provider' }],
    },
    subagents: { followup: async () => {}, registerContinuableSetup: () => noop },
  }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 1, maxMembers: 8, profiles: {} })
  const stateRoot = join(root, '.agent-teams')
  const call = (name, args) => definitions.get(name).execute(args, { agent: captain, signal: new AbortController().signal })
  return { root, stateRoot, call, definitions }
}

async function teamDirs(stateRoot) {
  let entries = []
  try {
    entries = await readdir(stateRoot, { withFileTypes: true })
  } catch {
    // stateRoot 不存在也是「没有目录」的一种，算通过。
    return []
  }
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

test('rerun_timeout_ms 越界时 create 拒绝，且不留下团队目录', async (t) => {
  const { stateRoot, call } = await tools(t)
  await assert.rejects(
    call('agent_teams_create', { name: 'timeout-bad', rerun_timeout_ms: 1_000 }),
    /rerun_timeout_ms is out of range/,
  )
  assert.deepEqual(await teamDirs(stateRoot), [], '越界拒绝后不得留下团队目录')
})

test('rerun_timeout_ms 合法边界值纳入预算并落盘', async (t) => {
  const { stateRoot, call } = await tools(t)
  const created = await call('agent_teams_create', { name: 'timeout-min', rerun_timeout_ms: 5_000 })
  assert.equal(created.rerun_timeout_ms, 5_000)
  assert.ok((await teamDirs(stateRoot)).includes('timeout-min'))
})