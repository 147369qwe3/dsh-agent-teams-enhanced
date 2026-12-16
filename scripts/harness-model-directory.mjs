/** Built-artifact consumer using the real Cordis tool runtime and scope. No network. */
import { Context } from '@deepseek-ai/cordis'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { registerListModelsTool } from '../lib/tool-list-models.js'
const requireTools = createRequire(import.meta.resolve('@deepseek-ai/dsh-tools'))
const { createScope } = await import(pathToFileURL(requireTools.resolve('@deepseek-ai/dsh-scope')).href)
export async function modelDirectoryHarness(llm) {
  const host = new Context()
  const prompt = host.plugin(SystemPrompt, { includeHarnessIdentity: false })
  await prompt.await()
  const tools = host.plugin(ToolRuntime, { mode: 'native' })
  await tools.await()
  let owner
  const plugin = host.plugin({ inject: ['tools'], apply(ctx) {
    owner = ctx
    ctx.provide('llm', llm)
    registerListModelsTool({ ctx })
  } })
  await plugin.await()
  const agent = { id: 'directory-old-session', session: { header: { version: 4 }, events: [
    { type: 'subagent/model-selection-policy', data: { providers: ['old-provider'] } },
  ] } }
  const scope = createScope(owner, agent)
  agent.ctx = scope.ctx
  return { host, agent,
    execute: (args = {}, signal = new AbortController().signal) => host.tools.execute({ name: 'agent_teams_list_models', arguments: args, callId: 'directory-test', agent, signal }),
    dispose: async () => { scope.dispose(); await plugin.dispose(); await tools.dispose(); await prompt.dispose() },
    unload: () => plugin.dispose(),
  }
}
