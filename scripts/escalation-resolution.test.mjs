import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Context} from '@deepseek-ai/cordis'
import {CommandRuntime} from '@deepseek-ai/dsh-commands'
import {SessionStore} from '@deepseek-ai/dsh-session'
import {createTeamDir,readTeam,writeTeam} from '../lib/state.js'
import {bindClosingVerdict,startVerdictBinding} from '../lib/tools-guards.js'
import {registerEscalationResolutionCommand,escalationPrecheck} from '../lib/escalation-resolution.js'
import {canDeclareDelivery} from '../lib/quality-gates.js'
import {auditTeamWorkspace} from '../lib/workspace-audit.js'

async function setup({persist=true}={}){
 const workspace=await mkdtemp(join(tmpdir(),'escalation-command-')),root=join(workspace,'.agent-teams'),host=new Context(),warnings=[]
 if(persist)host.on('session/flush',async session=>{await writeFile(join(workspace,'session-log.json'),JSON.stringify(session.snapshotEvents()))})
 const sessions=host.plugin(SessionStore);await sessions.await();const commands=host.plugin(CommandRuntime);await commands.await()
 const session=host.sessions.create('captain',{meta:{cwd:workspace}}),agent={id:session.id,session}
 const plugin=host.plugin({inject:['commands','sessions'],apply(ctx){registerEscalationResolutionCommand(ctx,'.agent-teams')}});await plugin.await()
 await writeFile(join(workspace,'a.js'),'export const a = 1\n')
 const implementation={id:'i',subject:'write',kind:'implementation',status:'completed',dependencies:[],assignee:'writer',writeAuthors:['writer'],writeAuthorsComplete:true,attempt:1,createdAt:1,updatedAt:2,objective:'write',acceptance:['done'],verify:['node --check a.js'],acceptanceResults:[{criterion:'done',status:'passed'}],commandsRun:[{command:'node --check a.js',status:'passed',exitCode:0}],scopeSyntax:'exact-v1',inScope:['a.js'],changedPaths:['a.js']}
 const review={id:'r',subject:'review',kind:'review',status:'completed',verdict:'pass',dependencies:['i'],assignee:'checker',attempt:1,createdAt:3,updatedAt:4,objective:'review',acceptance:['good'],acceptanceResults:[{criterion:'good',status:'passed'}],reviewedTaskId:'i',strictBinding:true,scopeSyntax:'exact-v1',inScope:['a.js']}
 const integration={id:'n',subject:'integrate',kind:'integration',status:'completed',dependencies:['r'],assignee:'captain',attempt:1,createdAt:5,updatedAt:6,objective:'integrate',acceptance:['done'],acceptanceResults:[{criterion:'done',status:'passed'}]}
 const team={id:'fixture',name:'fixture',captainSessionId:'captain',createdAt:1,taskSeq:3,members:[{id:'checker',name:'checker',joinedAt:1,status:'idle'},{id:'writer',name:'writer',joinedAt:1,status:'idle'}],tasks:[implementation,review,integration],escalated:true}
 startVerdictBinding(workspace,team,review);bindClosingVerdict(workspace,team,review);await createTeamDir(root,team)
 const execute=async args=>host.commands.execute(agent,'/agent-teams-resolve-escalation '+JSON.stringify(args),[],new AbortController().signal)
 const wait=async predicate=>{for(let i=0;i<100;i++){const current=await readTeam(root,'fixture');if(predicate(current))return current;await new Promise(resolve=>setTimeout(resolve,5))}throw Error('durable command commit timed out')}
 return {workspace,root,host,agent,team,execute,wait,dispose:async()=>{await plugin.dispose();await commands.dispose();await sessions.dispose();await rm(workspace,{recursive:true,force:true})}}
}

test('real command registry supplies run/done evidence; business flag and append-only audit survive reload',async()=>{
 const f=await setup();try{
  const command=f.host.commands.find(f.agent,'agent-teams-resolve-escalation')
  const forged=await command.handler({agent:f.agent,commandId:'model-forged',rawInput:JSON.stringify({action:'resolve',teamId:'fixture',expectedDecisionDigest:'a'.repeat(64),reason:'model says user approved'}),signal:new AbortController().signal,attachments:[]});assert.equal(forged.kind,'error');assert.match(forged.text,/command\/run/)
  const checked=await f.execute({action:'check',teamId:'fixture'});assert.equal(checked.result.kind,'success');const check=JSON.parse(checked.result.text);assert.equal(check.delivery.ok,true,JSON.stringify(check))
  const resolved=await f.execute({action:'resolve',teamId:'fixture',expectedDecisionDigest:check.decisionDigest,reason:'Independent review and integration accepted'});assert.equal(resolved.result.kind,'success',resolved.result.text)
  const saved=await f.wait(t=>t.escalated===false);assert.equal(saved.escalationResolutions.length,1);const record=saved.escalationResolutions[0];assert.equal(record.commandId,resolved.commandId);assert.equal(record.ownerSessionId,'captain');assert.equal(record.before,true);assert.equal(record.after,false);assert.ok(record.commandDoneSeq>record.commandRunSeq)
  const events=JSON.parse(await readFile(join(f.workspace,'session-log.json'),'utf8'));assert.ok(events.some(e=>e.type==='command/run'&&e.data.commandId===record.commandId));assert.ok(events.some(e=>e.type==='command/done'&&e.data.commandId===record.commandId&&e.data.kind==='success'))
  assert.equal(canDeclareDelivery(saved,auditTeamWorkspace(f.workspace,saved)).ok,true)
  await writeTeam(f.root,saved);assert.equal((await readTeam(f.root,'fixture')).escalationResolutions.length,1,'retrying persistence is idempotent')
  const retry=await command.handler({agent:f.agent,commandId:resolved.commandId,rawInput:f.agent.session.ownEvents().find(e=>e.type==='command/run'&&e.data.commandId===resolved.commandId).data.args,signal:new AbortController().signal,attachments:[]});assert.equal(retry.kind,'success',retry.text);assert.match(retry.text,/already committed/)
  const conflict=await command.handler({agent:f.agent,commandId:resolved.commandId,rawInput:JSON.stringify({action:'resolve',teamId:'fixture',expectedDecisionDigest:check.decisionDigest,reason:'different'}),signal:new AbortController().signal,attachments:[]});assert.equal(conflict.kind,'error')
  const altered=structuredClone(saved);altered.escalationResolutions[0].reason='rewrite';await assert.rejects(writeTeam(f.root,altered),/append-only/)
  const cleared=structuredClone(saved);delete cleared.escalationResolutions;await assert.rejects(writeTeam(f.root,cleared),/append-only/)
  const invalid=structuredClone(saved);invalid.escalationResolutions[0].commandDoneSeq=invalid.escalationResolutions[0].commandRunSeq;await assert.rejects(writeTeam(f.root,invalid),/invalid escalation/)
 }finally{await f.dispose()}
})

test('read-only precheck ignores only escalation, preserving pending integration, halt, ledger and byte blockers',async()=>{
 const f=await setup();try{
  const before=await readFile(join(f.root,'fixture','team.json'),'utf8');assert.equal(escalationPrecheck(f.workspace,f.team).delivery.ok,true);assert.equal(await readFile(join(f.root,'fixture','team.json'),'utf8'),before)
  for(const change of [t=>t.halted=true,t=>t.tasks[2].status='pending',t=>t.findingLedgerError='broken',t=>t.tasks[1].reviewedAttempt=0,t=>t.tasks[1].assignee='writer']){const changed=structuredClone(f.team);change(changed);assert.equal(escalationPrecheck(f.workspace,changed).delivery.ok,false)}
  const checked=JSON.parse((await f.execute({action:'check',teamId:'fixture'})).result.text)
  await writeFile(join(f.workspace,'a.js'),'export const a = 2\n');assert.equal(escalationPrecheck(f.workspace,f.team).delivery.ok,false)
  const stale=await f.execute({action:'resolve',teamId:'fixture',expectedDecisionDigest:checked.decisionDigest,reason:'accept'});assert.equal(stale.result.kind,'error');assert.match(stale.result.text,/stale/);assert.equal((await readTeam(f.root,'fixture')).escalated,true)
  for(const extra of [{confirmed:true},{user:true},{by:'user'}]){assert.equal((await f.execute({action:'check',teamId:'fixture',...extra})).result.kind,'error')}
 }finally{await f.dispose()}
})

test('member commands and raw flag-only writes fail closed',async()=>{
 const f=await setup();try{
  const checked=JSON.parse((await f.execute({action:'check',teamId:'fixture'})).result.text)
  const memberSession=f.host.sessions.create('checker',{meta:{cwd:f.workspace,origin:'subagent',delegationDepth:1}})
  const memberResult=await f.host.commands.execute({id:'checker',session:memberSession},'/agent-teams-resolve-escalation '+JSON.stringify({action:'check',teamId:'fixture'}),[],new AbortController().signal);assert.equal(memberResult.result.kind,'error')
  const raw=await readTeam(f.root,'fixture');raw.escalated=false;await assert.rejects(writeTeam(f.root,raw),/atomically/)
  const command=f.host.commands.find(f.agent,'agent-teams-resolve-escalation');assert.equal((await command.handler({agent:f.agent,commandId:'no-host',rawInput:JSON.stringify({action:'resolve',teamId:'fixture',expectedDecisionDigest:checked.decisionDigest,reason:'accept'}),signal:new AbortController().signal,attachments:[]})).kind,'error')
 }finally{await f.dispose()}
})

test('missing persistence, changed evidence during flush and concurrent resolutions fail closed',async()=>{
 for(const mode of ['missing','drift','concurrent']){
  const f=await setup({persist:mode!=='missing'});try{
   let release,entered;const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve)
   if(mode!=='missing')f.host.on('session/flush',async()=>{entered();await gate})
   const checked=JSON.parse((await f.execute({action:'check',teamId:'fixture'})).result.text)
   const pending=f.execute({action:'resolve',teamId:'fixture',expectedDecisionDigest:checked.decisionDigest,reason:'accept'})
   const first=await pending;assert.equal(first.result.kind,'success')
   if(mode!=='missing'){
    await started
    assert.equal((await readTeam(f.root,'fixture')).escalated,true,'no flag change before durable flush')
    if(mode==='drift')await writeFile(join(f.workspace,'a.js'),'export const a = 99\n')
    const second=mode==='concurrent'?await f.execute({action:'resolve',teamId:'fixture',expectedDecisionDigest:checked.decisionDigest,reason:'concurrent'}):undefined
    release()
    if(second){const saved=await f.wait(t=>t.escalated===false);assert.equal(saved.escalationResolutions.length,1)}
   }
   // Join the team lock after flushing settles; failed admission never commits.
   await new Promise(resolve=>setTimeout(resolve,30))
   const saved=await readTeam(f.root,'fixture');if(mode!=='concurrent'){assert.equal(saved.escalated,true);assert.equal(saved.escalationResolutions,undefined)}
  }finally{await f.dispose()}
 }
})
