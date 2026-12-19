import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
const [workspace, operation, boundary] = process.argv.slice(2), root = join(workspace, '.agent-teams')
const noop = () => {}, definitions = new Map(), events = []
// Keep the process alive at a paused boundary until the parent kills it.
process.on('message', noop)
let teamWrites = 0, mailWrites = 0, drains = 0
const originalRename = fs.rename
async function pause(point) {
  if (point !== boundary) return
  process.send({ boundary: point })
  await new Promise(() => {})
}
fs.rename = async (source, target) => {
  let point
  if (target === join(root, 't', 'team.json')) point = `team-${++teamWrites}`
  else if (target === join(root, 't', 'inbox', 'captain.jsonl')) point = `mail-${++mailWrites}`
  else if (target === join(root, 't', 'inbox', 'writer.jsonl')) point = 'discard'
  else if (target === join(root, 'retired-members.json')) point = 'retired'
  else if (source === join(root, 't') && String(target).includes('archive')) point = 'archive'
  if (point) await pause(`${point}:before`)
  const result = await originalRename(source, target)
  if (point) await pause(`${point}:after`)
  return result
}; syncBuiltinESMExports()
const originalWrite = fs.writeFile
fs.writeFile = async (file, ...args) => {
  const summary = file === join(root, 'archive', 't', 'summary.md')
  if (summary) await pause('summary:before')
  const result = await originalWrite(file, ...args)
  if (summary) await pause('summary:after')
  return result
}; syncBuiltinESMExports()
try {
  const { registerAgentTeamsTools } = await import('../../lib/tools.js')
  const agents = new Map(['captain', 'writer', 'successor'].map(id => [id, { id, status: 'running', steer: noop, inject: noop,
    session: { header: { cwd: workspace, ...id === 'captain' ? {} : { parentSession: 'captain' } }, requestHeader: () => ({ config: { provider: 'fake', model: 'fake' } }), events, append: noop } }]))
  const ctx = { on: () => noop, effect: fn => fn(), logger: { warn: noop, debug: noop },
    tools: { register: definition => definitions.set(definition.name, definition) },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    llm: { resolveCallConfig: async request => request, listModels: async () => [{ id: 'fake' }], listProviders: () => [{ id: 'fake' }] },
    subagents: { registerContinuableSetup: () => noop, followup: async () => 'accepted', async drainContinuableChildren() { drains++ } } }
  registerAgentTeamsTools(ctx, { stateDir: '.agent-teams', memberProvider: 'spawn', memberMaxDepth: 0, maxMembers: 8, profiles: {} })
  const commands = { approve: ['approve', { confirmation: 'test user approval' }], remove: ['remove_member', { name: 'writer' }],
    mail: ['send_message', { to: 'captain', content: 'retained report' }], archive: ['delete', {}] }
  const [name, args] = commands[operation]
  const value = await definitions.get(`agent_teams_${name}`).execute(args, { agent: agents.get(operation === 'mail' ? 'writer' : 'captain'), signal: new AbortController().signal })
  process.send({ result: value, drains })
} catch (error) { process.send({ error: error.message, drains }) }
finally { process.disconnect() }
