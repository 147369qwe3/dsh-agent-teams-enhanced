/** Scripted provider only. Native Agent, tool execution and FS are untouched. */
import assert from 'node:assert/strict';
import {LlmAdapter,ToolCallId} from '@deepseek-ai/dsh-llm';
import fs from 'node:fs';
import {join} from 'node:path';
const base=new URL('.',import.meta.resolve(process.env.LAB_PACKAGE));
const {findingRevision}=await import(new URL('qg-findings.js',base));
const defect={id:'F-SEMANTIC',severity:'high',problem:'one.js exports one=0 but acceptance requires one=1',requiredFix:'Export one = 1 from one.js',file:'one.js'};
const record=data=>fs.appendFileSync(process.env.LAB_TRACE,JSON.stringify({...data,time:Date.now()})+'\n');
const model={provider:'workflow-lab',id:'original',name:'Isolated fixture',context:{contextWindow:262144},defaultMaxTokens:8192};
let seq=0,decision=0;
function text(s){return[{type:'block-start',index:0,blockType:'text'},{type:'text-delta',index:0,text:s},{type:'block-end',index:0,block:{type:'text',text:s}},{type:'usage',usage:{inputTokens:10,outputTokens:3}},{type:'finish',reason:{kind:'stop'}}]}
function call(name,args){const id=ToolCallId('workflow-'+(++seq)),arguments_=JSON.stringify(args);return[{type:'block-start',index:0,blockType:'tool-call'},{type:'tool-call-delta',index:0,id,name,argumentsDelta:arguments_},{type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:arguments_}},{type:'usage',usage:{inputTokens:10,outputTokens:3}},{type:'finish',reason:{kind:'tool-calls'}}]}
class Adapter extends LlmAdapter{
 async listModels(){return['original','controller','executor','reviewer','repairer'].map(id=>({...model,id}))}
 async resolveModel(provider,id){if(provider!=='workflow-lab'||!['original','controller','executor','reviewer','repairer'].includes(id))throw Error('Unknown fixture route');return{...model,id,provider}}
 async *stream(options){
  record({event:'model-request',sessionId:options.sessionId,model:options.model,purpose:options.purpose});let chunks;
  if(options.purpose)chunks=text('Workflow fixture');
  else if(options.model==='controller'){const input=JSON.parse(options.messages[0].content[0].text);const finish=input.tasks.filter(t=>t.kind==='implementation').every(t=>t.status==='completed');chunks=text(JSON.stringify({action:finish?'finish':'continue',evidenceRefs:[],reason:'Fixture native round '+(++decision)}))}
  else if(options.model==='original')chunks=text('FIXTURE_IDLE');
  else{
   const team=JSON.parse(fs.readFileSync(join(process.cwd(),'.agent-teams-enhanced','workflow-lab','team.json'),'utf8'));
   const task=options.model==='executor'?team.tasks.find(t=>t.id===team.controlledRun.checkpoint.taskId):team.tasks.find(t=>t.assignee===options.model&&['claimed','in_progress'].includes(t.status));
   if(!task||['completed','failed','cancelled'].includes(task.status)){chunks=text('FIXTURE_READY')}
   else{
    const messages=options.messages,blocks=messages.flatMap(m=>m.role==='tool'?[{type:'tool-result',content:m.content,isError:m.isError}]:m.content??[]);const lastMessage=messages.findLastIndex(m=>m.role==='user');const current=messages.slice(lastMessage+1).flatMap(m=>m.content??[]);const calls=current.filter(b=>b.type==='tool-call');const called=name=>calls.some(b=>b.name===name);const failed=blocks.filter(b=>b.type==='tool-result'&&b.isError).at(-1);if(failed)throw Error('Native tool failed: '+JSON.stringify(failed));
    if(task.status==='claimed')chunks=call('agent_teams_update_task',{task_id:task.id,attempt_id:task.attemptId,status:'in_progress'});
    else if(['executor','repairer'].includes(options.model)&&!called('write')){const path=task.inScope[0];assert.ok(['one.js','two.js','three.js'].includes(path));const value=task.kind==='implementation'&&path==='one.js'?0:1;chunks=call('write',{file_path:path,content:'export const '+path.split('.')[0]+' = '+value+';\n'})}
    else if(options.model==='reviewer'&&task.kind==='review'&&!called('read')){const source=team.tasks.find(t=>t.id===task.reviewedTaskId);chunks=call('read',{file_path:source.inScope[0]})}
    else{
     const args={task_id:task.id,attempt_id:task.attemptId,status:'completed',output:'Native fixture completed '+task.id,acceptanceResults:task.acceptance.map(criterion=>({criterion,status:'passed'}))};if(['implementation','repair'].includes(task.kind)){args.changedPaths=[...task.inScope];args.commandsRun=task.verify.map(command=>({command,status:'passed',exitCode:0}))}if(task.kind==='verification')args.commandsRun=task.verify.map(command=>({command,status:'passed',exitCode:0}));if(task.kind==='review'){const source=team.tasks.find(t=>t.id===task.reviewedTaskId);if(source.id==='t2'){assert.match(fs.readFileSync('one.js','utf8'),/one = 0/);args.status='failed';args.verdict='needs_revision';args.acceptanceResults=task.acceptance.map(criterion=>({criterion,status:'failed'}));args.findings=[defect]}else{args.verdict='pass';if(source.kind==='repair'){assert.match(fs.readFileSync('one.js','utf8'),/one = 1/);const failed=team.tasks.find(t=>t.kind==='review'&&t.verdict==='needs_revision');args.findings=[{...defect,resolved:true,resolves:{taskId:failed.id,attempt:failed.attempt,findingId:defect.id,revision:findingRevision(defect)}}]}}}chunks=call('agent_teams_update_task',args)
    }
   }
  }
  for(const chunk of chunks){options.signal?.throwIfAborted();if(chunk.type==='block-end'&&chunk.block.type==='tool-call'){assert.ok(options.tools.some(t=>t.name===chunk.block.name),'Missing native tool '+chunk.block.name);record({event:'model-tool',sessionId:options.sessionId,model:options.model,name:chunk.block.name,args:JSON.parse(chunk.block.arguments)})}yield chunk}
 }
}
export const name='workflow-lab-llm';export const inject=['llm'];export function apply(ctx){ctx.llm.registerAdapter(['workflow-lab'],new Adapter());record({event:'fixture-activated'})}
