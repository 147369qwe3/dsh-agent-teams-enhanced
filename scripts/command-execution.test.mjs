import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createTeamDir} from '../lib/state.js'
import {registerControllerTool} from '../lib/command-execution.js'
const requireTools=createRequire(import.meta.resolve('@deepseek-ai/dsh-tools'))
const {createScope}=await import(pathToFileURL(requireTools.resolve('@deepseek-ai/dsh-scope')).href)
test('public controller adapter accepts pause/status but schema prevents model approval',async()=>{
 const workspace=await mkdtemp(join(tmpdir(),'controller-tool-')),host=new Context(),prompt=host.plugin(SystemPrompt,{includeHarnessIdentity:false});await prompt.await();const tools=host.plugin(ToolRuntime,{mode:'native'});await tools.await();let owner;const received=[]
 await createTeamDir(join(workspace,'.agent-teams'),{id:'fixture',name:'fixture',captainSessionId:'controller-owner',createdAt:0,taskSeq:0,tasks:[],members:[],phase:'running'})
 const plugin=host.plugin({inject:['tools'],apply(ctx){owner=ctx;registerControllerTool({ctx,config:{stateDir:'.agent-teams'}},{async action(captain,id,input,human){received.push({id,input,human});return{status:'paused'}}})}});await plugin.await();const agent={id:'controller-owner',session:{header:{version:4,cwd:workspace,seedLength:0},events:[]}},scope=createScope(owner,agent);agent.ctx=scope.ctx
 const execute=args=>host.tools.execute({name:'agent_teams_controller',arguments:args,callId:'controller-call',agent,signal:new AbortController().signal})
 try{assert.equal((await execute({action:'start',requestId:'start'})).isError,true);assert.equal(received.length,0);const response=await execute({action:'pause',requestId:'pause',expectedRevision:1});assert.equal(response.isError,false,JSON.stringify(response));assert.equal(received[0].id,'fixture');assert.equal(received[0].human,undefined);assert.equal(JSON.parse(response.value.result).status,'paused')}finally{scope.dispose();await plugin.dispose();await tools.dispose();await prompt.dispose();await rm(workspace,{recursive:true,force:true})}
})
