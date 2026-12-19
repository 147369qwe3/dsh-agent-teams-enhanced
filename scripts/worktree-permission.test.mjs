/** Inject the observed Windows error at host activation; never changes filesystem ACLs. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { registerAgentTeamsTools } from '../lib/tools.js'
import { createTeamDir, readTeam } from '../lib/state.js'
import { worktreeBranch } from '../lib/worktree.js'
const run = promisify(execFile), noop = () => {}
const git = async (root, ...args) => (await run('git', ['-C', root, ...args])).stdout.trim()

test('activation access denial preserves pending task, branch and Git HEAD with actionable diagnosis', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-permission-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await git(root, 'init', '-b', 'main')
  await git(root, 'config', 'user.name', 'Test')
  await git(root, 'config', 'user.email', 'test@example.com')
  await writeFile(join(root, '.gitignore'), '.agent-teams/\n')
  await writeFile(join(root, 'app.txt'), 'base')
  await git(root, 'add', '.'); await git(root, 'commit', '-m', 'base')
  const before = await git(root, 'rev-parse', 'HEAD'), definitions = new Map()
  let starts = 0
  const captain = { id: 'captain', status: 'idle', options: { provider: 'fake', model: 'fake' },
    session: { header: { cwd: root }, events: [], append: noop, requestHeader: () => ({ config: { provider: 'fake', model: 'fake' } }) } }
  const ctx = { on: () => noop, effect: fn => fn(), logger: { warn: noop, debug: noop },
    agents: { get: id => id === 'captain' ? captain : undefined, list: () => [captain] },
    tools: { register: tool => definitions.set(tool.name, tool) },
    llm: { resolveCallConfig: async request => request, listModels: async () => [{ id: 'fake' }], listProviders: () => [{ id: 'fake' }] },
    subagents: { registerContinuableSetup: () => noop, followup: async () => 'accepted',
      getProvider: () => ({ prepareContinuable() {}, capabilities: { persona: true, toolFilter: true } }),
      async startContinuable() { starts++; throw new Error('SetNamedSecurityInfoW failed (Win32 5): access denied') } } }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {} })
  const stateRoot = join(root, '.agent-teams')
  await createTeamDir(stateRoot, { id: 'permission', name: 'permission', captainSessionId: 'captain', createdAt: 1,
    phase: 'running', isolation: 'worktree', taskSeq: 0, tasks: [],
    members: [{ id: '', name: 'writer', provider: 'fake', model: 'fake', status: 'idle', joinedAt: 1 }] })
  const call = (name, args) => definitions.get(`agent_teams_${name}`).execute(args, { agent: captain, signal: new AbortController().signal })
  await call('create_task', { subject: 'write', kind: 'implementation', objective: 'write app', assignee: 'writer',
    inScope: ['app.txt'], acceptance: ['ready'], verify: ['node --version'] })
  const team = await readTeam(stateRoot, 'permission')
  assert.equal(starts, 1)
  assert.equal(team.tasks[0].status, 'pending')
  assert.equal(team.tasks[0].attempt, 1) // generations remain monotonic even when delivery fails
  assert.equal(team.tasks[0].attemptId, undefined)
  assert.equal(team.tasks[0].environmentFailure, undefined)
  assert.equal(team.members[0].id, '')
  assert.match(team.members[0].spawnError, /SetNamedSecurityInfoW/)
  assert.match(team.members[0].spawnError, /diagnose-worktree-access/)
  assert.match(team.members[0].spawnError, /Git metadata/)
  assert.equal(await git(root, 'rev-parse', 'HEAD'), before)
  assert.equal(await git(root, 'status', '--porcelain'), '')
  assert.ok(await git(root, 'branch', '--list', worktreeBranch('permission', 'writer')))
})
