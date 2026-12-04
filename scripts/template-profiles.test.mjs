import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { resolveTeamProfile } from '../src/profiles.ts'
import { parseToolPolicies, requireToolPolicy, resolveMemberToolFilter } from '../src/tool-policies.ts'
import { validateCreateTask } from '../src/quality-gates.ts'

// TR-01 regression. The review checklist that ships with the fork asks for an
// adapter instead of an edit: `templates/validate.mjs` in the design directory
// pins `manifest.version === '0.1.30'` on purpose, because it validates the
// release it was written against. This file is that adapter. It runs the same
// assertions against the fork's own manifest and its own sources, so the pin
// stays untouched and a rebaseline of the templates still cannot pass silently.

const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')
const load = name => JSON.parse(read(`templates/${name}.json`))
const manifest = JSON.parse(read('package.json'))

const KNOWN_TOOLS = new Set(['read', 'glob', 'grep', 'web_search', 'web_fetch', 'pwsh'])
const COORDINATION_TOOLS = [
  'agent_teams_claim_task',
  'agent_teams_update_task',
  'agent_teams_send_message',
  'agent_teams_status'
]
// Fields that describe one machine or account rather than a reusable template.
const FORBIDDEN_FIELDS = new Set([
  'provider',
  'model',
  'reasoning_effort',
  'fallback',
  'sessionId',
  'session_id',
  'attemptId',
  'attempt_id',
  'apiKey',
  'api_key',
  'token',
  'password'
])

// file name, profile key, member count, seed task count, planning mode, the policy its members use
const TEMPLATES = [
  ['dev-general', 'dev-general', 4, 0, 'captain', 'at-local-read'],
  ['code-review', 'code-review', 3, 3, 'seed', 'at-local-read'],
  ['research', 'research', 3, 4, 'seed', 'at-web-research'],
  ['issue-triage', 'issue-triage', 5, 0, 'captain', 'at-local-read'],
  ['tiered-roles', 'tiered-triage', 3, 0, 'captain', 'at-verify-run']
]

function assertNoForbiddenFields(value, path = 'template') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenFields(item, `${path}[${index}]`))
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value)) {
    assert.ok(!FORBIDDEN_FIELDS.has(key), `${path} carries the machine-specific field "${key}"`)
    assertNoForbiddenFields(item, `${path}.${key}`)
  }
}

test('the fork validates its own manifest, not the release the design pin names', () => {
  assert.equal(manifest.name, '@local/dsh-agent-teams-enhanced')
  assert.notEqual(manifest.version, '0.1.30', 'the design pin is upstream-only; the fork version is a prerelease')
  assert.match(manifest.version, /^0\.1\.30-enhanced\.\d+$/u)
  assert.equal(manifest.private, true)
})

test('every template keeps the shape the mount path accepts', () => {
  for (const [name] of TEMPLATES) {
    const config = load(name)
    assert.deepEqual(Object.keys(config).sort(), ['memberMaxDepth', 'profiles', 'toolPolicies'], name)
    assert.equal(config.memberMaxDepth, 0, `${name} must not let a member spawn descendants by default`)
    assertNoForbiddenFields(config, name)
  }
})

test('each profile declares its documented roster, planning mode and seed tasks', () => {
  for (const [name, profileName, members, tasks, planning] of TEMPLATES) {
    const config = load(name)
    const profile = resolveTeamProfile(config.profiles, profileName, 8)
    assert.equal(profile.members.length, members, name)
    assert.equal(profile.tasks.length, tasks, name)
    assert.equal(profile.taskPlanning, planning, name)
    for (const member of profile.members) {
      assert.ok(member.role, `${name}.${member.name} has no role`)
      assert.ok(member.executionPrompt, `${name}.${member.name} has no execution prompt`)
    }
  }
})

test('seed tasks name a real owner, follow declaration order and stay acyclic', () => {
  for (const [name, profileName] of TEMPLATES) {
    const profile = resolveTeamProfile(load(name).profiles, profileName, 8)
    const owners = new Set(profile.members.map(member => member.name))
    const declared = new Set()
    for (const task of profile.tasks) {
      assert.ok(owners.has(task.assignee), `${name}.${task.id} assigns a non-member`)
      for (const dependency of task.dependencies) {
        assert.ok(declared.has(dependency), `${name}.${task.id} depends on ${dependency} before it is declared`)
      }
      declared.add(task.id)
    }
  }
})

test('the merged policy map keeps every member filter inside the documented tools', () => {
  for (const [name, , , , , policyId] of TEMPLATES) {
    const policies = parseToolPolicies(load(name).toolPolicies)
    for (const [id, policy] of Object.entries(policies)) {
      for (const tool of [...(policy.allow ?? []), ...(policy.deny ?? [])]) {
        assert.ok(KNOWN_TOOLS.has(tool), `${name}.${id} names the unknown tool "${tool}"`)
      }
    }
    const filter = resolveMemberToolFilter(requireToolPolicy(policies, policyId), { maxDepth: 0 })
    for (const tool of COORDINATION_TOOLS) {
      assert.ok(filter.allow.includes(tool), `${name}.${policyId} hides ${tool}`)
    }
    for (const tool of ['agent_teams_create', 'subagent', 'send_message']) {
      assert.ok(filter.deny.includes(tool), `${name}.${policyId} reopens ${tool}`)
    }
    if (policyId !== 'at-verify-run') assert.ok(!filter.allow.includes('pwsh'), `${name}.${policyId} hands a read-only member a shell`)
  }
})

test('the two local-read templates share one policy instead of drifting apart', () => {
  // TR-03: a cross-file toolPolicies conflict must fail the build. The generator
  // rejects `at-local-read` declared two ways, so the templates have to agree.
  const dev = load('dev-general').toolPolicies['at-local-read']
  const review = load('code-review').toolPolicies['at-local-read']
  assert.deepEqual(dev, review)
  assert.deepEqual(dev.allow, ['read', 'glob', 'grep'])
})

test('the review templates describe the gate the host actually enforces', () => {
  // TR-02: the original text promised a discipline, not a gate. The fork inherits
  // C2, so the protocol must say the host rejects an ineligible review.
  const general = load('dev-general').profiles['dev-general'].protocol
  assert.match(general, /reviewedTaskId/u)
  assert.match(general, /review是kind=review的正式任务/u)
  assert.ok(!general.includes('不提供完整身份硬门禁'), 'dev-general still disclaims the gate it now has')
  assert.match(general, /宿主当场拒绝/u)

  const review = load('code-review').profiles['code-review'].protocol
  assert.match(review, /reviewedTaskId/u)
  assert.ok(!review.includes('不是正式review质量门禁'), 'code-review still calls its own quality task informal')
})

test('the dev-general five-stage contract survives creation validation', () => {
  // The same shape the design's manual example uses, rebuilt here so the check
  // does not depend on a fixture file staying in sync.
  const profile = resolveTeamProfile(load('dev-general').profiles, 'dev-general', 8)
  const team = { tasks: [], members: profile.members }
  const owner = name => assert.ok(profile.members.some(member => member.name === name), name)

  const calls = [
    { kind: 'requirements', assignee: 'analyst', objective: 'collect requirements' },
    { kind: 'implementation', assignee: 'implementer', objective: 'implement' },
    { kind: 'verification', assignee: 'verifier', objective: 'verify' },
    { kind: 'review', assignee: 'reviewer', objective: 'review', reviewedIndex: 1 },
    { kind: 'integration', assignee: 'reviewer', objective: 'summarize evidence' }
  ]

  const ids = []
  for (const [index, call] of calls.entries()) {
    owner(call.assignee)
    const input = {
      subject: call.objective,
      kind: call.kind,
      assignee: call.assignee,
      objective: call.objective,
      acceptance: [`${call.objective} is recorded`],
      dependencies: index === 0 ? [] : [ids[index - 1]]
    }
    if (call.kind === 'review') input.reviewedTaskId = ids[call.reviewedIndex]
    if (call.kind === 'implementation') {
      input.inScope = ['src/']
      input.verify = ['node --test']
    }
    const result = validateCreateTask(team, input)
    assert.equal(result.ok, true, `${call.kind}: ${result.error}`)
    const id = `staged-${index + 1}`
    team.tasks.push({ ...result.task, id, status: 'pending' })
    ids.push(id)
  }

  assert.equal(team.tasks.length, 5)
  assert.notEqual(team.tasks[1].assignee, team.tasks[3].assignee, 'the reviewer must not be the implementer')
  assert.equal(team.tasks[3].reviewedTaskId, team.tasks[1].id)
})

test('an ineligible contract is refused the way the protocol text warns', () => {
  const profile = resolveTeamProfile(load('dev-general').profiles, 'dev-general', 8)
  const team = { tasks: [], members: profile.members }

  // A review whose target does not exist, created by the implementer itself.
  const selfReview = validateCreateTask(team, {
    subject: 'review my own work',
    kind: 'review',
    assignee: 'implementer',
    objective: 'review',
    acceptance: ['reviewed'],
    reviewedTaskId: 'missing-task'
  })
  assert.equal(selfReview.ok, false)
  assert.match(String(selfReview.error), /reviewed task missing-task must be an existing implementation\/repair/u)

  // A review that names a real target but builds no dependency edge to it.
  team.tasks.push({ id: 'work-1', subject: 'work', kind: 'implementation', status: 'completed', assignee: 'implementer', inScope: ['src/'] })
  const edgeless = validateCreateTask(team, {
    subject: 'review the work',
    kind: 'review',
    assignee: 'reviewer',
    objective: 'review',
    acceptance: ['reviewed'],
    reviewedTaskId: 'work-1'
  })
  assert.equal(edgeless.ok, false, 'a review must depend on what it reviews')
  assert.match(String(edgeless.error), /depend/u)

  // A write task without a declared scope cannot be scheduled either.
  const scopeless = validateCreateTask(team, {
    subject: 'implement',
    kind: 'implementation',
    assignee: 'implementer',
    objective: 'implement',
    acceptance: ['implemented'],
    verify: ['node --test']
  })
  assert.equal(scopeless.ok, false)
  assert.match(String(scopeless.error), /inScope/u)
})
