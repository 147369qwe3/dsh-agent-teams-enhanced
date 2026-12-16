// The fork's build identity, checked against the sources instead of the build
// output, so a rename cannot land in one place and stay stale in another.
//
// The message-source wrapper is the case that matters: a pre-v3 host stores
// plugin authored messages as `{ kind: 'plugin', plugin: <package> }`, and that
// string is the only authorship record the v3→v4 migration preserves. A fork
// that kept reporting the upstream package would attribute its own approvals,
// reports and command lines to a build it is not, and a reader that recognizes
// the local identity would not see them at all.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')
const pkg = JSON.parse(read('package.json'))

const compat = await import(new URL('../src/harness-compat.ts', import.meta.url).href)

await test('the manifest is a private local build of the fork', () => {
  assert.equal(pkg.name, '@local/dsh-agent-teams-enhanced')
  // Shape, not a pinned number: the invariant is that this manifest carries the
  // fork's own enhanced prerelease version, so a version bump must not fail the
  // identity check. Bumping has to stay a one-line change in package.json.
  assert.match(pkg.version, /^0\.1\.\d+-enhanced\.\d+$/)
  assert.equal(pkg.private, true)
  assert.notEqual(pkg.publishConfig?.access, 'public')
  assert.equal(pkg.publishConfig?.tag, 'next')
})

await test('the message wrapper names the package that writes it', () => {
  assert.equal(compat.AGENT_TEAMS_PLUGIN_NAME, pkg.name)
  assert.equal(compat.UPSTREAM_AGENT_TEAMS_PLUGIN_NAME, '@nanmicoder/dsh-agent-teams')
  assert.ok(compat.AGENT_TEAMS_WRAPPER_NAMES.includes(pkg.name))
  assert.ok(compat.AGENT_TEAMS_WRAPPER_NAMES.includes(compat.UPSTREAM_AGENT_TEAMS_PLUGIN_NAME))
})

await test('an old host stores this build under its own wrapper name', () => {
  assert.deepEqual(compat.agentTeamsSource({ kind: 'agent-teams' }, 2), {
    kind: 'plugin',
    plugin: pkg.name,
  })
  // A current host never sees the wrapper at all.
  assert.deepEqual(compat.agentTeamsSource({ kind: 'agent-teams' }, 4), { kind: 'agent-teams' })
})

await test('the shared reader separates this build, upstream history and other plugins', () => {
  const accepted = [
    { kind: 'agent-teams' },
    { kind: 'agent-teams-command', goal: 'audit', profile: 'dev-general' },
    { kind: 'plugin', plugin: pkg.name },
    { kind: 'plugin', plugin: compat.UPSTREAM_AGENT_TEAMS_PLUGIN_NAME },
  ]
  for (const source of accepted) assert.equal(compat.isAgentTeamsSource(source), true, JSON.stringify(source))

  const refused = [
    null,
    undefined,
    'agent-teams',
    [],
    {},
    { kind: 'plugin' },
    { kind: 'plugin', plugin: '' },
    { kind: 'plugin', plugin: 12 },
    { kind: 'plugin', plugin: 'other-plugin' },
    { kind: 'plugin', plugin: `${pkg.name}-extra` },
    { kind: 'agent-teams-legacy' },
    { kind: 'model' },
    { kind: 'user' },
  ]
  for (const source of refused) assert.equal(compat.isAgentTeamsSource(source), false, JSON.stringify(source))
})

await test('the plugin row and state directory are the fork values, not upstream defaults', () => {
  const index = read('src/index.ts')
  assert.match(index, /export const name = 'agent-teams-enhanced'/u)
  assert.match(index, /stateDir: z\.string\(\)\.default\('\.agent-teams-enhanced'\)/u)
  assert.match(index, /config\.stateDir \?\? '\.agent-teams-enhanced'/u)
  // The captain protocol must name the directory users can actually find.
  assert.match(index, /\.agent-teams-enhanced state files/u)
  assert.equal(index.includes('`.agent-teams state files`'), false)
  assert.equal(index.includes('Never inspect or edit .agent-teams state files'), false)
})

await test('the shared tool vocabulary is unchanged by the rename', () => {
  const toolNames = read('src/tool-names.ts')
  assert.match(toolNames, /'agent_teams_create'/u)
  assert.match(toolNames, /'agent_teams_update_task'/u)
  // A rename must not reach the tool names: profiles, prompts and stored
  // state all address these strings.
  assert.equal(pkg.name.includes('agent_teams'), false)
})
