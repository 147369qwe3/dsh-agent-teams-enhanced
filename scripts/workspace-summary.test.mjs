import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { en, zh } from '../lib/client/locales.js'

// Render the production component; only unrelated host UI and CSS imports are stubbed.
const hook = registerHooks({ resolve(specifier, context, next) {
  let source
  if (specifier.endsWith('.module.css')) source = 'export default new Proxy({}, {get: (_, key) => key})'
  if (context.parentURL?.endsWith('/client/ActivityPanel.js')) {
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives') source = 'export const Modal = () => null'
    if (specifier === './AgentTeamsCard.js') source = 'export const OPEN_PANEL_EVENT = "test-open"'
    if (specifier === './StagingPlanEditor.js') source = 'export const StagingPlanEditor = () => null'
  }
  return source === undefined ? next(specifier, context) : { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
} })
const { TeamSection } = await import('../lib/client/ActivityPanel.js')
hook.deregister()
const base = { workspace: '', teamId: 'summary', name: 'Summary', captainSessionId: 'captain', phase: 'running', members: [], tasks: [], messageCount: 0, captainInbox: [] }
const task = (id, status, state = status) => ({ id, subject: id, status, state, assignee: '', dependencies: [], depth: 0 })
const render = (team, dict, extra = {}) => renderToStaticMarkup(React.createElement(TeamSection, {
  team, workspace: true, onNavigate() {}, t: (key, values = {}) => dict[key].replace(/\{(\w+)\}/g, (_, name) => String(values[name])), ...extra,
}))

test('pending handoffs render blocked and explain why they cannot be claimed', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { assembleTeamSnapshot } = await import('../lib/snapshot.js')
  const { taskVisualState } = await import('../lib/state.js')
  const root = await mkdtemp(join(tmpdir(), 'handoff-ui-')); t.after(() => rm(root, { recursive: true, force: true }))
  const source = { id: 'summary', name: 'Summary', captainSessionId: 'captain', createdAt: 1, taskSeq: 1, members: [],
    tasks: [{ id: 't1', subject: 'handoff', kind: 'work', status: 'pending', dependencies: [], reassigning: true, createdAt: 1, updatedAt: 1 }] }
  const snapshot = await assembleTeamSnapshot({ logger: { warn() {} }, agents: { get() {} } }, root, '', source)
  assert.equal(snapshot.tasks[0].state, 'blocked'); assert.equal(snapshot.tasks[0].status, 'pending'); assert.equal(snapshot.tasks[0].reassigning, true)
  for (const dict of [en, zh]) {
    const output = render(snapshot, dict)
    assert.match(output, /data-state="blocked"/)
    assert.ok(output.includes(dict['task.status.handoff']))
    assert.ok(!output.includes(dict['task.detail.noPrerequisite']))
  }
  for (const terminal of ['completed', 'failed', 'cancelled']) assert.equal(taskVisualState(terminal, [], [], true), terminal)
})

test('archive selector exposes generation identity and uses authenticated RPC selection', async () => {
  const generation = '1790000000000-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const output = render({ ...base, archiveGeneration: generation, archiveGenerations: ['original', generation] }, zh, { historic: true })
  assert.ok(output.includes(`data-archive-generation="${generation}"`))
  assert.ok(output.includes('value="original"'))
  assert.ok(output.includes('归档代次'))
  const { createActivityRpcFetch } = await import('../lib/client/activity-rpc.js')
  let request
  const fetch = createActivityRpcFetch({ async call(...args) { request = args; return { ok: true, value: { teams: [] } } } })
  await fetch('/plugins/dsh-agent-teams/state?archived=1&session=captain&generation=original', { signal: new AbortController().signal, cache: 'no-store' })
  assert.equal(request[0], '/agent-teams'); assert.equal(request[1], 'activity')
  assert.equal(request[2].generation, 'original'); assert.equal(request[2].session, 'captain')
})

for (const dict of [en, zh]) test(`workspace completion preserves lifecycle and stale-verdict warnings (${dict === en ? 'en' : 'zh'})`, () => {
  const team = { ...base, tasks: [task('done', 'completed'), task('failed', 'failed'), task('cancelled', 'cancelled'), task('claimed', 'claimed'), task('running', 'in_progress', 'running')] }
  assert.match(render(team, dict), /data-completed="1" data-total="5"/)
  assert.match(render(base, dict), /stroke-dasharray="0 100"/)
  assert.match(render({ ...team, phase: 'staged' }, dict, { historic: true }), /data-completed="0" data-total="5"/)
  const stale = render({ ...base, tasks: [{ ...task('audit', 'completed'), verdict: 'pass', verdictStale: 'workspace content changed' }] }, dict)
  const summary = stale.slice(stale.indexOf('class="completionTasks"'), stale.indexOf('class="inboxCard"'))
  assert.match(summary, /data-verdict-stale="true"/)
  assert.match(summary, /workspace content changed/)
  assert.ok(summary.includes(dict['workspace.verdictStale']))
  assert.doesNotMatch(summary, />✓</)
  assert.match(stale, /data-completed="1" data-total="1"/, 'the warning must not rewrite durable task completion')
})

test('inbox renders unread snapshot content safely and keeps scroll regions keyboard reachable', () => {
  const html = render({ ...base, tasks: [task('t1', 'completed')], captainInbox: [{ from: '<script>sender</script>', content: '<img src=x onerror=alert(1)>\nreport' }] }, en)
  assert.match(html, /&lt;script&gt;sender&lt;\/script&gt;/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.match(html, /class="inboxMessages" tabindex="0" aria-label="Captain inbox"/)
  assert.match(html, /class="completionTasks" tabindex="0" aria-label="Task completion summary"/)
  assert.ok(html.includes(en['workspace.inboxHint']))
  assert.doesNotMatch(render(base, en, { workspace: false }), /class="workspaceSummary"/)
})
