/**
 * `cordis.patch.yml` is generated, so it is tested as generated output.
 *
 * Three things can go wrong and none of them show up as a crash:
 *
 * 1. the file stops matching its inputs (package name, templates) and a
 *    `dsh plugin add` mounts a row that points at the wrong specifier;
 * 2. a template pair disagrees about a policy or a profile and one silently
 *    wins, so a shipped team runs a policy nobody chose;
 * 3. a reference inside the merged config dangles â€?a member selects a policy
 *    that does not exist, a seed task names a member that does not exist â€?and
 *    the failure only appears when an operator creates the team.
 *
 * The YAML is parsed with the host's own `yaml` package rather than a
 * hand-written reader, so "the file parses" means the loader will parse it.
 * The dependency is reached through the installed host package; nothing is
 * added to this package's dependencies for a build-time script.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

import {
  FORK_ROW_ID,
  FORK_STATE_DIR,
  TEMPLATE_FILES,
  UPSTREAM_ROW,
  forkConfig,
  generatePatch,
  mergeTemplates,
  renderPatch,
} from './cordis-patch.mjs'
import { assertNoTeamToolConflict, findOccupiedTeamTools } from '../src/activation-guard.ts'
import { TEAM_TOOL_NAMES } from '../src/tool-names.ts'

const root = new URL('../', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
const checkedIn = readFileSync(new URL('cordis.patch.yml', root), 'utf8')
const templates = TEMPLATE_FILES.map(file => ({
  file,
  config: JSON.parse(readFileSync(new URL(`templates/${file}`, root), 'utf8')),
}))

/** The host ships `yaml`; resolving through it keeps this package dependency-free. */
function yamlParser() {
  const hostRequire = createRequire(createRequire(new URL('package.json', root)).resolve('@deepseek-ai/dsh/package.json'))
  try {
    return hostRequire('yaml')
  } catch (error) {
    throw new Error(
      `cordis.patch.yml cannot be parsed without the host's yaml package (${error.code ?? error.message}); `
      + 'install dev dependencies before running the patch tests',
    )
  }
}

const parse = text => yamlParser().parse(text)

/** Minimal valid template; each test overrides only the part it exercises. */
function template(overrides = {}) {
  return {
    memberMaxDepth: 0,
    toolPolicies: { 'at-local-read': { allow: ['read'] } },
    profiles: {
      demo: {
        description: 'demo profile',
        taskPlanning: 'captain',
        protocol: 'do the work',
        members: [{ name: 'worker', role: 'works', tool_policy: 'at-local-read' }],
      },
    },
    ...overrides,
  }
}

test('the checked-in patch is exactly what the generator renders from the current inputs', () => {
  // Pins the file to package.json + templates/: editing either without
  // regenerating fails here, and `node scripts/cordis-patch.mjs --check` fails
  // the same way outside the test runner.
  assert.equal(checkedIn, generatePatch())
  assert.ok(checkedIn.includes(pkg.name), 'the insert row must name this package')
})

test('the patch inserts only the fork row and never emits an upstream disable override', () => {
  const document = parse(checkedIn)
  assert.ok(Array.isArray(document), 'a bundle patch is a top-level sequence of layer operations')
  assert.equal(document.length, 1, 'the only layer operation is the insert; no upstream disable row')

  // Regression: an unmatched `disabled: true` override crashes cordis 4.2.x
  // hosts during patch application (the host reads ctx.root, which is
  // inject-only there), before this plugin's apply() ever runs. The patch must
  // not carry such an override.
  assert.equal(document[0].disabled, undefined)
  assert.doesNotMatch(checkedIn, /^\s*disabled:\s*true\s*$/mu, 'no disable override may ship')

  const insert = document[0].insert
  assert.ok(Array.isArray(insert))
  assert.equal(insert.length, 1, 'exactly one row is inserted; the fork must not add hidden rows')
  assert.equal(insert[0].id, FORK_ROW_ID)
  assert.notEqual(insert[0].id, UPSTREAM_ROW.id, 'the fork row needs its own id')
  assert.equal(insert[0].name, pkg.name)
})

test('with the upstream bundle installed the activation guard refuses the mount instead of a disable override', () => {
  // The bundle patch no longer disables the upstream row (that override crashes
  // cordis 4.2.x hosts). Mutual exclusion is now enforced at mount time: a
  // running upstream implementation already owns the agent_teams_* names, so the
  // fork's apply() throws before it registers anything. This is the replacement
  // for the removed disable override, so it is pinned here beside the patch shape.
  const upstreamRunning = { get: name => (TEAM_TOOL_NAMES.includes(name) ? { name } : undefined) }
  assert.deepEqual(findOccupiedTeamTools(upstreamRunning, TEAM_TOOL_NAMES), [...TEAM_TOOL_NAMES])
  assert.throws(
    () => assertNoTeamToolConflict(upstreamRunning, TEAM_TOOL_NAMES),
    (error) => error instanceof Error && error.message.includes(UPSTREAM_ROW.name),
  )
  // A clean profile (upstream not installed) mounts: nothing conflicts.
  assert.doesNotThrow(() => assertNoTeamToolConflict({ get: () => undefined }, TEAM_TOOL_NAMES))
})

test('the fork row carries an explicit config instead of relying on plugin defaults', () => {
  const config = parse(checkedIn)[0].insert[0].config
  assert.equal(config.stateDir, FORK_STATE_DIR)
  assert.notEqual(config.stateDir, '.agent-teams', 'the fork must never read upstream team state')
  assert.equal(config.memberProvider, 'spawn')
  assert.equal(config.memberMaxDepth, 0, 'template members must not delegate further')
  assert.equal(config.maxMembers, 8)
  assert.equal(config.slashCommand, true)

  // Every shipped template becomes a profile the captain can invoke by name.
  const expectedProfiles = templates.flatMap(entry => Object.keys(entry.config.profiles ?? {})).sort()
  assert.deepEqual(Object.keys(config.profiles).sort(), expectedProfiles)
  for (const file of TEMPLATE_FILES) {
    const source = templates.find(entry => entry.file === file).config
    for (const name of Object.keys(source.profiles)) {
      assert.deepEqual(config.profiles[name], source.profiles[name], `${name} must survive the merge unchanged`)
    }
  }
})

test('the merged tool policies are the union of the templates, with no stray entries', () => {
  const declared = new Set()
  for (const { config } of templates) {
    for (const name of Object.keys(config.toolPolicies ?? {})) declared.add(name)
  }
  const merged = parse(checkedIn)[0].insert[0].config.toolPolicies
  assert.deepEqual(Object.keys(merged).sort(), [...declared].sort())
  // The read-only policy is the load-bearing one: reviewers and analysts must
  // not gain write or shell tools from a merge accident.
  assert.deepEqual(merged['at-local-read'], { allow: ['read', 'glob', 'grep'] })
})

test('identical values from several templates collapse to one entry instead of conflicting', () => {
  // dev-general and code-review both declare at-local-read; that is the case
  // the merge has to accept, because the templates are maintained separately.
  const merged = mergeTemplates([
    { file: 'a.json', config: template() },
    { file: 'b.json', config: template({ profiles: {} }) },
  ])
  assert.deepEqual(merged.toolPolicies, { 'at-local-read': { allow: ['read'] } })
})

test('a conflicting policy or profile aborts the build instead of letting one template win', () => {
  // Regression for TR-03: two templates disagreeing about one key must be a
  // build failure with the key named, never a silent last-one-wins merge.
  assert.throws(
    () => mergeTemplates([
      { file: 'a.json', config: template() },
      {
        file: 'b.json',
        config: template({ toolPolicies: { 'at-local-read': { allow: ['read', 'bash'] } }, profiles: {} }),
      },
    ]),
    /tool policy "at-local-read" is declared differently by b\.json/u,
  )
  const otherProfile = template()
  otherProfile.profiles.demo = { ...otherProfile.profiles.demo, protocol: 'do other work' }
  assert.throws(
    () => mergeTemplates([
      { file: 'a.json', config: template() },
      { file: 'b.json', config: otherProfile },
    ]),
    /profile "demo" is declared differently by b\.json/u,
  )
})

test('a member selecting an undeclared tool policy is rejected before it ships', () => {
  const broken = template()
  broken.profiles.demo.members = [{ name: 'worker', role: 'works', tool_policy: 'at-missing' }]
  assert.throws(
    () => mergeTemplates([{ file: 'broken.json', config: broken }]),
    /member "worker" selects undeclared tool policy "at-missing"/u,
  )
})

test('seed tasks must name a member of their own profile and only earlier tasks', () => {
  const unknownAssignee = template()
  unknownAssignee.profiles.demo.tasks = [
    { id: 't1', subject: 'work', assignee: 'nobody', dependencies: [] },
  ]
  assert.throws(
    () => mergeTemplates([{ file: 'broken.json', config: unknownAssignee }]),
    /task "t1" names unknown assignee "nobody"/u,
  )

  const forwardDependency = template()
  forwardDependency.profiles.demo.tasks = [
    { id: 't1', subject: 'first', assignee: 'worker', dependencies: ['t2'] },
    { id: 't2', subject: 'second', assignee: 'worker', dependencies: [] },
  ]
  assert.throws(
    () => mergeTemplates([{ file: 'broken.json', config: forwardDependency }]),
    /task "t1" depends on "t2" which is not an earlier task of this profile/u,
  )

  const missingSubject = template()
  missingSubject.profiles.demo.tasks = [{ id: 't1', assignee: 'worker', dependencies: [] }]
  assert.throws(
    () => mergeTemplates([{ file: 'broken.json', config: missingSubject }]),
    /task "t1" has no subject/u,
  )
})

test('a machine-bound or credential-shaped field is rejected anywhere in a template', () => {
  // Templates are shipped data: one pinned provider would reroute every team
  // created from it on another machine, and a token must never travel in a tgz.
  for (const field of ['provider', 'model', 'reasoning_effort', 'fallback', 'apiKey', 'token', 'password']) {
    const broken = template()
    broken.profiles.demo.members = [{ name: 'worker', role: 'works', [field]: 'x' }]
    assert.throws(
      () => mergeTemplates([{ file: 'broken.json', config: broken }]),
      new RegExp(`"${field}" is machine- or account-specific`, 'u'),
      `${field} must be rejected`,
    )
  }
})

test('structural mistakes in a template are refused with the file named', () => {
  assert.throws(() => mergeTemplates([]), /no templates were supplied/u)
  assert.throws(
    () => mergeTemplates([{ file: 'a.json', config: template({ memberMaxDepth: 1 }) }]),
    /memberMaxDepth must be 0/u,
  )
  assert.throws(
    () => mergeTemplates([{ file: 'a.json', config: template({ taskPlanning: 'seed' }) }]),
    /unsupported top-level key "taskPlanning"/u,
  )
  assert.throws(
    () => mergeTemplates([{ file: 'a.json', config: template({ profiles: {} }) }]),
    /declare no profiles/u,
  )
  const duplicateMember = template()
  duplicateMember.profiles.demo.members = [
    { name: 'worker', role: 'one' },
    { name: 'worker', role: 'two' },
  ]
  assert.throws(
    () => mergeTemplates([{ file: 'a.json', config: duplicateMember }]),
    /lists member "worker" twice/u,
  )
})

test('the rendered patch is byte-stable and free of machine-specific text', () => {
  const first = generatePatch()
  const second = generatePatch()
  assert.equal(first, second, 'a rebuild of unchanged inputs must be identical')

  // Key order comes from sorting, not from object insertion order or locale.
  const reordered = mergeTemplates([
    { file: 'b.json', config: template({ profiles: {}, toolPolicies: { 'z-policy': { allow: ['read'] } } }) },
    { file: 'a.json', config: template() },
  ])
  assert.deepEqual(Object.keys(reordered.toolPolicies), ['at-local-read', 'z-policy'])
  assert.equal(
    renderPatch({ packageName: pkg.name, merged: reordered }),
    renderPatch({
      packageName: pkg.name,
      merged: mergeTemplates([
        { file: 'a.json', config: template() },
        { file: 'b.json', config: template({ profiles: {}, toolPolicies: { 'z-policy': { allow: ['read'] } } }) },
      ]),
    }),
    'template input order must not change the output',
  )

  // No timestamps, no absolute paths, no home directories: the file is shipped.
  assert.doesNotMatch(first, /\d{4}-\d{2}-\d{2}T\d{2}:/u, 'no generated timestamp')
  assert.doesNotMatch(first, /[A-Za-z]:\\|\/Users\/|\/home\//u, 'no absolute path')
})

test('the insert row follows the package name, so a rename cannot ship a stale specifier', () => {
  const merged = mergeTemplates(templates)
  const renamed = parse(renderPatch({ packageName: '@example/other-fork', merged }))
  assert.equal(renamed.length, 1, 'a rename does not reintroduce a disable row')
  assert.equal(renamed[0].insert[0].name, '@example/other-fork')
})

test('forkConfig sets every field the templates cannot supply', () => {
  const merged = mergeTemplates(templates)
  const config = forkConfig(merged)
  assert.deepEqual(Object.keys(config), [
    'stateDir',
    'memberProvider',
    'memberMaxDepth',
    'maxMembers',
    'slashCommand',
    'toolPolicies',
    'profiles',
  ])
  assert.equal(config.memberMaxDepth, merged.memberMaxDepth)
  assert.deepEqual(config.profiles, merged.profiles)
})

test('tiered policies are merged without write or captain-only tools', () => {
  const merged = parse(checkedIn)[0].insert[0].config.toolPolicies
  assert.deepEqual(merged['at-plan-only'], { allow: ['read', 'glob', 'grep'] })
  assert.deepEqual(merged['at-verify-run'], { allow: ['read', 'glob', 'grep', 'pwsh'] })
  for (const tool of ['write', 'edit', 'agent_teams_create', 'subagent', 'send_message']) {
    assert.ok(!merged['at-plan-only'].allow.includes(tool), `at-plan-only exposes ${tool}`)
    assert.ok(!merged['at-verify-run'].allow.includes(tool), `at-verify-run exposes ${tool}`)
  }
})
