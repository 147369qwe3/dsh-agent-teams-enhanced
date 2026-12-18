/** Native product driver; only model responses are replaced by the sibling adapter. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {ToolCallId} from '@deepseek-ai/dsh-llm';
const pkg=process.env.LAB_PACKAGE,base=new URL('.',import.meta.resolve(pkg)),memberTarget=process.env.LAB_EXECUTOR_TARGET==='executor';
const {readTeam,writeTeam}=await import(new URL('state.js',base));
const {workspaceAuditor}=await import(new URL('workspace-audit-service.js',base));
const {canDeclareDelivery}=await import(new URL('quality-gates.js',base));
const {findingRecords}=await import(new URL('qg-findings.js',base));
export const name='workflow-lab-driver';
export const inject=['agents','sessions','tools','commands','webServer','connection','workspaceRegistry',...(process.env.LAB_HOST_VERSION?.startsWith('0.3.')?['connection.authentication']:[])];
const record=data=>fs.appendFileSync(process.env.LAB_TRACE,JSON.stringify({...data,time:Date.now()})+'\n');
export function apply(ctx){
 ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/',handler(req,res){if(!ctx.connection.authorizeIndex(req,res))return;res.writeHead(200);res.end('Workflow fixture')}}));
 void(async()=>{
  await ctx.get('loader').await();await ctx.workspaceRegistry.create(process.cwd(),'Isolated workflow');
  const require=createRequire(new URL('../package.json',base));const graph=[];
  for(const id of ['@deepseek-ai/dsh-agent','@deepseek-ai/dsh-session','@deepseek-ai/dsh-llm','@deepseek-ai/dsh-tools','@deepseek-ai/cordis']){const path=require.resolve(id+'/package.json'),manifest=JSON.parse(fs.readFileSync(path,'utf8'));assert.ok(fs.realpathSync(path).includes('runtime'));if(id.includes('/dsh'))assert.equal(manifest.version,process.env.LAB_HOST_VERSION??'0.2.2-rc.5');graph.push({name:id,version:manifest.version,path,sha256:createHash('sha256').update(fs.readFileSync(path)).digest('hex')})}record({event:'resolved-graph',graph});
  const handle=await ctx.agents.create({sessionId:'session-'+randomUUID(),meta:{cwd:process.cwd()},agentOptions:{provider:'workflow-lab',model:'original'}});ctx.effect(()=>()=>handle.dispose());const captain=handle.agent;await captain.whenIdle();
  let sequence=0;async function tool(name,args){const {results}=await ctx.tools.execute({calls:[{type:'tool-call',id:ToolCallId('driver-'+(++sequence)),name,arguments:JSON.stringify(args)}],agent:captain,signal:AbortSignal.timeout(20000)});assert.equal(results.length,1);assert.ok(!results[0].result.isError,JSON.stringify(results[0].result));record({event:'driver-tool',name});return results[0].result}
  await tool('agent_teams_create',{name:'workflow-lab',description:'Three native controller rounds',approval:'required',rerun_checks:true});
  if(memberTarget)await tool('agent_teams_add_member',{name:'executor',role:'WORKFLOW_IMPLEMENTER',provider:'workflow-lab',model:'executor',executionPrompt:'Execute assigned writes and repairs with exact attempt, no review.'});
   await tool('agent_teams_add_member',{name:'repairer',role:'WORKFLOW_REPAIRER',provider:'workflow-lab',model:'repairer',executionPrompt:'Repair only assigned findings, use actual file tools and exact attempt.'});
   await tool('agent_teams_add_member',{name:'reviewer',role:'WORKFLOW_REVIEWER',provider:'workflow-lab',model:'reviewer',executionPrompt:'WORKFLOW_REVIEWER: independently verify and review actual files, complete assigned task with exact attempt.'});
  await tool('agent_teams_create_task',{subject:'Freeze requirements',kind:'requirements',objective:'Approve bounded fixture requirements',acceptance:['three valid JS files'],assignee:'captain'});
  await tool('agent_teams_reassign_task',{task_id:'t1',assignee:'captain',reason:'Freeze isolated fixture contract'});
  await tool('agent_teams_update_task',{task_id:'t1',status:'in_progress'});
  await tool('agent_teams_update_task',{task_id:'t1',status:'completed',verdict:'pass',acceptanceResults:[{criterion:'three valid JS files',status:'passed'}],output:'Fixture contract frozen'});
  const scope=['one.js','two.js','three.js'],verify=scope.map(p=>'node --check '+p);let previous='t1';
  for(let i=0;i<3;i++){const n=2+i*3,id='t'+n,v='t'+(n+1),r='t'+(n+2);await tool('agent_teams_create_task',{subject:'Write '+scope[i],kind:'implementation',objective:'Write valid '+scope[i],inScope:[scope[i]],acceptance:[scope[i]+' valid'],verify:[verify[i]],dependencies:[previous],assignee:memberTarget?'executor':'captain'});await tool('agent_teams_create_task',{subject:'Verify '+scope[i],kind:'verification',objective:'Run syntax check '+scope[i],acceptance:[scope[i]+' valid'],verify:[verify[i]],dependencies:[id],assignee:'reviewer'});await tool('agent_teams_create_task',{subject:'Review '+scope[i],kind:'review',objective:'Independently inspect '+scope[i],acceptance:['No blocking findings'],dependencies:[id,v],reviewedTaskId:id,assignee:'reviewer'});previous=r}
  const root=join(process.cwd(),'.agent-teams-enhanced'),read=()=>readTeam(root,'workflow-lab');
  const baseUrl='http://127.0.0.1:'+ctx.webServer.port;
  let authHeaders;
  if(process.env.LAB_HOST_VERSION?.startsWith('0.3.')){
    const token=randomUUID();
    ctx['connection.authentication'].register({authenticate(request){return request.headers?.authorization===`Bearer ${token}`?ctx.connection.browserPeer:undefined}});
    authHeaders={authorization:`Bearer ${token}`};
    const denied=await fetch(baseUrl+'/plugins/dsh-agent-teams/controller',{method:'POST',headers:{origin:baseUrl,'content-type':'application/json'},body:'{}'});
    assert.equal(denied.status,401,'unauthenticated controller mutation must be denied');
  }else{
    const auth=await fetch(ctx.connection.authenticatedUrl(baseUrl),{redirect:'manual'});assert.equal(auth.status,303);const cookie=auth.headers.get('set-cookie')?.split(';',1)[0];assert.ok(cookie);
    authHeaders={cookie};
  }
  async function post(path,body){const response=await fetch(baseUrl+'/plugins/dsh-agent-teams/'+path,{method:'POST',headers:{...authHeaders,origin:baseUrl,'content-type':'application/json'},body:JSON.stringify({sessionId:captain.id,teamId:'workflow-lab',...body}),signal:AbortSignal.timeout(20000)});const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result}
  const route=model=>({provider:'workflow-lab',model});await post('controller',{action:'configure',requestId:'configure',config:{goal:'Write and independently verify three valid JavaScript files',scope,acceptance:['three valid JS files'],verify,nonGoals:['No network or credential access'],routeAllowlist:[route('controller'),route('executor'),route('repairer')],controllerRoute:route('controller'),executorRoute:route('executor'),executorTarget:memberTarget?'executor':'current_session',reviewer:'reviewer',limits:{maxRounds:8,maxRepairs:2,maxReplans:1,transientRetries:0,deadlineMs:Date.now()+90000}}});assert.equal((await read()).controlledRun.armed,false);await post('plan',{action:'approve'});
  const deadline=Date.now()+100000;let team;
  while(Date.now()<deadline){team=await read();if(['succeeded','blocked','failed','exhausted','cancelled'].includes(team.controlledRun.status))break;await new Promise(r=>setTimeout(r,50))}
  const currentAudit=await workspaceAuditor(ctx).audit(process.cwd(),team,root);const currentDelivery=canDeclareDelivery(team,currentAudit);record({event:'delivery-check',audit:currentAudit,delivery:currentDelivery});assert.equal(team.controlledRun.status,'succeeded',JSON.stringify({run:team.controlledRun,delivery:currentDelivery}));assert.equal(team.controlledRun.round,memberTarget?4:3);assert.equal(team.tasks.filter(t=>t.kind==='implementation'&&t.status==='completed').length,3);assert.equal(team.tasks.filter(t=>t.kind==='review'&&t.verdict==='pass').length,3);assert.ok(team.tasks.filter(t=>t.kind==='verification').every(t=>t.rerun?.results.every(r=>r.ok)));const rejected=team.tasks.find(t=>t.kind==='review'&&t.verdict==='needs_revision');assert.ok(rejected&&rejected.status==='failed');const repair=team.tasks.find(t=>t.kind==='repair');assert.ok(repair&&repair.status==='completed'&&repair.sourceTaskId==='t2'&&repair.findingSourceTaskIds.includes(rejected.id)&&repair.sourceFindingIds.includes('F-SEMANTIC'));if(memberTarget)assert.equal(repair.assignee,'executor');const recheck=team.tasks.find(t=>t.kind==='review'&&t.reviewedTaskId===repair.id);assert.ok(recheck&&recheck.verdict==='pass'&&recheck.assignee!==repair.assignee);assert.equal(findingRecords(team,(_source,review)=>review.id===recheck.id).length,0);assert.ok(team.tasks.find(t=>t.id==='t5').createdAt<repair.updatedAt&&team.tasks.find(t=>t.id==='t5').writeBaseline.snapshot.at>recheck.updatedAt);assert.match(fs.readFileSync('one.js','utf8'),/one = 1/);
  const auditor=workspaceAuditor(ctx),audit=await auditor.audit(process.cwd(),team,root);assert.equal(canDeclareDelivery(team,audit).ok,true);const before=fs.readFileSync(join(process.cwd(),'three.js'));fs.writeFileSync(join(process.cwd(),'three.js'),'export const corrupted = ;\n');const drift=await auditor.audit(process.cwd(),team,root);assert.equal(canDeclareDelivery(team,drift).ok,false,'Current changed bytes must revoke earlier review');fs.writeFileSync(join(process.cwd(),'three.js'),before);
  // Exercise real rc.5 command identity and persistence only in this isolated team.
  await tool('agent_teams_create_task',{subject:'Technical integration',kind:'integration',objective:'Integrate reviewed fixture',acceptance:['All reviewed files accepted'],verify,dependencies:[previous],assignee:'captain'});
  team=await read();const integration=team.tasks.at(-1);team.escalated=true;await writeTeam(root,team);
  const command=async args=>ctx.commands.execute(captain,'/agent-teams-resolve-escalation '+JSON.stringify(args),[],AbortSignal.timeout(20000));
  let checked=await command({action:'check',teamId:team.id});assert.equal(checked.result.kind,'success',JSON.stringify(checked));assert.equal(JSON.parse(checked.result.text).delivery.ok,false,'pending integration remains blocked');
  await tool('agent_teams_reassign_task',{task_id:integration.id,assignee:'captain',reason:'Complete technical integration while escalation remains recorded'});await tool('agent_teams_update_task',{task_id:integration.id,status:'in_progress'});await tool('agent_teams_update_task',{task_id:integration.id,status:'completed',acceptanceResults:[{criterion:'All reviewed files accepted',status:'passed'}],commandsRun:verify.map(command=>({command,status:'passed',exitCode:0})),output:'Technical integration completed'});
  checked=await command({action:'check',teamId:team.id});assert.equal(checked.result.kind,'success',JSON.stringify(checked));const decision=JSON.parse(checked.result.text);assert.equal(decision.delivery.ok,true,JSON.stringify(decision));
  const resolved=await command({action:'resolve',teamId:team.id,expectedDecisionDigest:decision.decisionDigest,reason:'Isolated command entry accepts completed technical integration'});assert.equal(resolved.result.kind,'success',JSON.stringify(resolved));
  const commitDeadline=Date.now()+10000;while(Date.now()<commitDeadline){team=await read();if(team.escalated===false)break;await new Promise(r=>setTimeout(r,25))}assert.equal(team.escalated,false,'host-flushed command must commit resolution');assert.equal(team.escalationResolutions.length,1);const resolution=team.escalationResolutions[0];assert.equal(resolution.commandId,resolved.commandId);const own=captain.session.ownEvents();assert.ok(own.some(e=>e.type==='command/run'&&e.seq===resolution.commandRunSeq&&e.data.commandId===resolved.commandId&&e.data.source.kind==='user'));assert.ok(own.some(e=>e.type==='command/done'&&e.seq===resolution.commandDoneSeq&&e.data.kind==='success'));assert.equal(canDeclareDelivery(team,await auditor.audit(process.cwd(),team,root)).ok,true);record({event:'escalation-command-passed',commandId:resolution.commandId,commandRunSeq:resolution.commandRunSeq,commandDoneSeq:resolution.commandDoneSeq,durable:true,boundary:'Script invoked real host command registry in isolated runtime; no claim of an interactive human click.'});
  for(const a of ctx.agents.list()){await a.whenIdle();try{await ctx.sessions.flush(a.session)}catch(e){if(e.name!=='SessionHandleClosedError')throw e}}
  record({event:'workflow-passed',rounds:team.controlledRun.round,currentBytesAccepted:true,modifiedBytesRejected:true,nativeSelection:captain.model.current(),tasks:team.tasks.map(t=>({id:t.id,kind:t.kind,status:t.status,attemptId:t.attemptId,verdict:t.verdict})),artifacts:scope.map(path=>({path,sha256:createHash('sha256').update(fs.readFileSync(path)).digest('hex')}))});process.stdout.write('WORKFLOW_PRODUCT_OK\n');ctx.get('appExit')(0);
 })().catch(error=>{record({event:'workflow-failed',error:String(error),stack:error.stack});process.stderr.write(String(error)+'\n');ctx.get('appExit')(1)})
}

