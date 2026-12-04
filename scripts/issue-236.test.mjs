// Issue #236 regression: the stored session format must be observed on the
// running host, not read back from a nested `@deepseek-ai/dsh-session` copy.
//
// A profile can resolve the plugin's own DSH package line while the process
// loading it runs another generation (pinned lockfile, Desktop shell with an
// embedded core, duplicated store). That copy reported SESSION_FORMAT_VERSION 0
// on a v4 host, so `agentTeamsSource()` selected the retired `plugin` wrapper
// and the host's writer rejected every durable AgentTeams message:
//
//     format v4 message requires a producer-owned source kind
//
// These cases pin the contract in both directions: a live v4 header outranks
// the resolved module, a pre-v3 header still gets the released wrapper, and a
// host that exposes no header version keeps the old fallback.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AGENT_TEAMS_PLUGIN_NAME,
  agentTeamsSource,
  hostSessionFormatVersion,
  isAgentTeamsSource,
  observedSessionFormatVersion,
  UPSTREAM_AGENT_TEAMS_PLUGIN_NAME,
} from '../lib/harness-compat.js'
import { steerCaptainReport } from '../lib/members.js'

// The wrapper names the build that wrote the message, so it is read from the
// module instead of pinned to a literal: a fork that misreported the upstream
// package would attribute its own messages to a build it is not.
const releasedWrapper = { kind: 'plugin', plugin: AGENT_TEAMS_PLUGIN_NAME }
const upstreamWrapper = { kind: 'plugin', plugin: UPSTREAM_AGENT_TEAMS_PLUGIN_NAME }
const modern = { kind: 'agent-teams' }
const command = { kind: 'agent-teams-command', goal: 'report on the plugin' }
const captain = version => ({ session: { header: { version } }, steer() {} })

await test('a live v4 session outranks a stale resolved module constant', () => {
  const agent = captain(4)
  assert.equal(observedSessionFormatVersion(agent), 4)
  assert.equal(hostSessionFormatVersion(observedSessionFormatVersion(agent)), 4)
  assert.deepEqual(agentTeamsSource(modern, observedSessionFormatVersion(agent)), modern)
  assert.deepEqual(agentTeamsSource(command, observedSessionFormatVersion(agent)), command)
})

await test('a pre-v3 session keeps the released plugin wrapper', () => {
  assert.deepEqual(agentTeamsSource(modern, observedSessionFormatVersion(captain(2))), releasedWrapper)
})

await test('an absent observation falls back to the resolved module, unchanged', () => {
  assert.equal(observedSessionFormatVersion(undefined), undefined)
  assert.equal(observedSessionFormatVersion({}), undefined)
  assert.equal(observedSessionFormatVersion({ session: {} }), undefined)
  assert.equal(observedSessionFormatVersion({ session: { header: {} } }), undefined)
  assert.equal(observedSessionFormatVersion({ session: { header: { version: 'v4' } } }), undefined)
  const fallback = hostSessionFormatVersion()
  assert.deepEqual(
    agentTeamsSource(modern, undefined),
    fallback >= 3 ? modern : releasedWrapper,
  )
})

await test('a captain report through a real call site uses the live header', () => {
  const steered = []
  const live = {
    session: { header: { version: 4 } },
    steer(message) { steered.push(message) },
  }
  assert.equal(steerCaptainReport(live, 'member-1', 'done'), true)
  assert.equal(steered.length, 1)
  assert.deepEqual(steered[0].source, modern)
})

await test('the wrapper names the build that wrote it, not the upstream release', () => {
  assert.equal(AGENT_TEAMS_PLUGIN_NAME, '@local/dsh-agent-teams-enhanced')
  assert.notEqual(AGENT_TEAMS_PLUGIN_NAME, UPSTREAM_AGENT_TEAMS_PLUGIN_NAME)
  assert.deepEqual(agentTeamsSource(modern, 2), releasedWrapper)
})

await test('a reader recognizes this fork first and upstream history second', () => {
  assert.equal(isAgentTeamsSource(modern), true)
  assert.equal(isAgentTeamsSource(command), true)
  assert.equal(isAgentTeamsSource(releasedWrapper), true)
  // Sessions written by the released bundle stay AgentTeams history, so an
  // upgraded profile can still resume its own mailbox and reports.
  assert.equal(isAgentTeamsSource(upstreamWrapper), true)
})

await test('an unrelated plugin wrapper is not AgentTeams traffic', () => {
  for (const source of [
    undefined,
    null,
    'agent-teams',
    {},
    { kind: 'plugin' },
    { kind: 'plugin', plugin: '' },
    { kind: 'plugin', plugin: 7 },
    { kind: 'plugin', plugin: 'some-other-plugin' },
    // The kind alone is shared by every pre-v3 plugin, so it must never decide.
    { kind: 'plugin', plugin: '@local/dsh-agent-teams-enhanced-extra' },
    { kind: 'agent-teams-imposter' },
    { kind: 'user' },
    { kind: 'tool', callId: '1' },
  ]) assert.equal(isAgentTeamsSource(source), false, JSON.stringify(source))
})
