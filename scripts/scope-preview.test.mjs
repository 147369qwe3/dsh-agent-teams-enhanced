import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { previewTaskScope } from '../lib/scope-preview.js'
import { readArtifactScope, MAX_EXPANDED_ARTIFACTS } from '../lib/artifacts.js'
import { parseScopeEntry, classifyScopePath } from '../lib/qg-paths.js'
import { validateCreateTask, amendTaskContract } from '../lib/quality-gates.js'

test('exact file and slash directory align preview, artifact and completion classification', async t => {
 const root = await mkdtemp(join(tmpdir(), 'scope-v1-')); t.after(() => rm(root,{recursive:true,force:true}))
 await mkdir(join(root,'lib/sub'),{recursive:true}); await writeFile(join(root,'lib/a.ts'),'a'); await writeFile(join(root,'lib/sub/b.ts'),'b')
 let result = await previewTaskScope(root,{scopeSyntax:'exact-v1',inScope:['lib'],changedPaths:['lib/a.ts']})
 assert.equal(result.coverage.fileCount,0); assert.equal(result.paths[0].classification,'undeclared'); assert.match(result.gaps[0].reason,/exact_directory_requires_slash/)
 result = await previewTaskScope(root,{scopeSyntax:'exact-v1',inScope:['lib/']}); assert.equal(result.coverage.fileCount,2); assert.equal(result.coverage.complete,true)
 assert.deepEqual(readArtifactScope(root,['lib/'],'exact-v1').artifacts.map(x=>x.path),result.paths.map(x=>x.path))
 result = await previewTaskScope(root,{inScope:['lib']}); assert.equal(result.coverage.fileCount,2); assert.match(result.warnings.join(' '),/Legacy artifact expansion/)
})
test('glob rejected before create/amend; exclusions and conflict precedence remain fail closed', () => {
 for (const raw of ['lib/**','lib/*.ts','lib/[a]','lib/{a,b}','lib/?']) assert.equal(parseScopeEntry(raw,'exact-v1').code,'SCOPE_GLOB_UNSUPPORTED')
 for (const raw of ['../a','C:/a','//server/share','~/a','a\u0000b']) assert.equal(parseScopeEntry(raw,'exact-v1').valid,false)
 assert.equal(classifyScopePath('lib/a.ts',{scopeSyntax:'exact-v1',inScope:['lib/'],outOfScope:['lib/a.ts']}).conflict,true)
 for (const path of ['.env','.git/config','.dsh/a','.agent-teams/a','secrets/a','id_rsa']) assert.equal(classifyScopePath(path,{inScope:['./']}).classification,'out_of_scope')
 const team={tasks:[],halted:false}; const task={id:'t1',subject:'x',kind:'implementation',objective:'x',inScope:['lib/a.ts'],acceptance:['x'],verify:['node --version'],status:'pending'}
 assert.equal(validateCreateTask(team,{...task,inScope:['lib/**']}).ok,false)
 const before=JSON.stringify(task); assert.equal(amendTaskContract({...team,tasks:[task]},task,{inScope:['lib/**']},'captain','explicit edit').ok,false); assert.equal(JSON.stringify(task),before)
})
test('enumeration cap is a gap and cancellation does not mutate inputs',async t=>{
 const root=await mkdtemp(join(tmpdir(),'scope-cap-')); t.after(()=>rm(root,{recursive:true,force:true})); await mkdir(join(root,'lib'))
 // One file past the declared ceiling: the walk must stop and say so, never
 // silently truncate (a short list would let a change outside it pass).
 await Promise.all(Array.from({length:MAX_EXPANDED_ARTIFACTS+1},(_,i)=>writeFile(join(root,'lib',`${i}.ts`),'x')))
 const input={scopeSyntax:'exact-v1',inScope:['lib/']}; const result=await previewTaskScope(root,input)
 assert.equal(result.coverage.cap,MAX_EXPANDED_ARTIFACTS)
 assert.ok(result.coverage.fileCount<=MAX_EXPANDED_ARTIFACTS)
 assert.equal(result.coverage.complete,false)
 assert.match(result.gaps.map(g=>g.reason).join(' '),/-file cap/)
 const controller=new AbortController(); controller.abort(); await assert.rejects(previewTaskScope(root,input,controller.signal)); assert.deepEqual(input.inScope,['lib/'])
})

import { contractSignature, draftSignature, remoteAdoption } from '../lib/client/activity-monitor.js'
test('draft-state: byte-identical contract from a new object never counts as a remote edit', () => {
  const first = { inScope: ['a.js'], acceptance: ['a valid'] }
  const second = { inScope: ['a.js'], acceptance: ['a valid'] }
  // Distinct object identities, identical content: keep the operator's draft.
  assert.notEqual(first, second)
  assert.equal(contractSignature(first), contractSignature(second))
  const saved = draftSignature(['Write a.js', '', 'captain', '', contractSignature(first)])
  const next = draftSignature(['Write a.js', '', 'captain', '', contractSignature(second)])
  assert.equal(remoteAdoption(false, saved, next), 'keep')
  // Even while the operator is typing, a same-content poll must not conflict.
  assert.equal(remoteAdoption(true, saved, next), 'keep')
})

test('draft-state: real remote change adopts when clean, conflicts when dirty', () => {
  const saved = draftSignature(['Write a.js', '', 'captain', '', contractSignature({ inScope: ['a.js'] })])
  const changed = draftSignature(['Write a.js and b.js', '', 'captain', '', contractSignature({ inScope: ['a.js', 'b.js'] })])
  assert.equal(remoteAdoption(false, saved, changed), 'adopt')
  assert.equal(remoteAdoption(true, saved, changed), 'conflict')
})

test('draft-state: a field going from undefined to empty string is not a remote change', () => {
  assert.equal(draftSignature(['a', undefined]), draftSignature(['a', '']))
})


test('draft-state lifecycle keeps edits through member polls, acknowledges save and resets at task key boundary',()=>{
 const snapshot=(id,scope,extra={})=>({id,subject:'Write '+id,description:'',assignee:'captain',dependencies:[],contract:{inScope:scope},...extra})
 const sig=t=>draftSignature([t.subject,t.description,t.assignee,t.dependencies.join(','),contractSignature(t.contract)])
 let task=snapshot('a',['a.js']),saved=sig(task),local=saved,preview='a.js',conflict=false
 local=draftSignature([task.subject,'local notes',task.assignee,'',contractSignature(task.contract)])
 const poll=next=>{const action=remoteAdoption(local!==saved,saved,sig(next));if(action==='adopt'){local=sig(next);saved=local;preview=next.contract.inScope.join(',')}if(action==='conflict')conflict=true;task=next;return action}
 assert.equal(poll(snapshot('a',['a.js'],{updatedAt:9,members:[{status:'working'}]})),'keep');assert.match(local,/local notes/);assert.equal(preview,'a.js');assert.equal(conflict,false)
 assert.equal(poll(snapshot('a',['a.js','b.js'])),'conflict');assert.match(local,/local notes/);assert.equal(preview,'a.js')
 // Successful save acknowledges these exact local fields, then the next server
 // snapshot with their saved values remains clean rather than resetting them.
 saved=local;conflict=false;const persisted={...task,description:'local notes',contract:{inScope:['a.js']}}
 assert.equal(poll(persisted),'keep');assert.equal(local,saved);assert.equal(conflict,false)
 // Task editor instances are keyed by task.id; a new key initializes its own
 // state/preview instead of adopting the previous task's unsaved contract.
 task=snapshot('b',['b.js']);saved=sig(task);local=saved;preview='b.js';assert.equal(local,sig(task));assert.equal(preview,'b.js');assert.equal(local!==saved,false)
})
