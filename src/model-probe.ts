import { assertStateWriter } from './state-writer.ts'
/** Explicit, single-request diagnostics. Discovery never invokes this module. */
import type { Context } from '@deepseek-ai/cordis'
import type { ExactRoute } from './model-directory.ts'
import { WorkflowError } from './workflow-types.ts'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { findTeamByParticipant, readTeam, stateLockKey, withTeamLock, writeTeam } from './state.ts'
import { stateRootOf, workspaceOf, teamLockKey } from './tools-guards.ts'
import type { ToolsConfig } from './tools-types.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'

export interface ProbeRequest extends ExactRoute { requestId: string; confirmed: true }
export interface ProbeUsage { inputTokens: number | null; outputTokens: number | null; totalTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number }
export interface ModelProbeResult {
  schemaVersion: 1; requestId: string; route: ExactRoute
  registration: { status: string; source: 'host_registry' }
  catalogMembership: { status: string; source: 'adapter_catalog' }
  resolution: { status: string; source: 'exact_resolver' }
  requestStatus: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'output_limited' | 'interrupted'
  startedAt: number; endedAt?: number; firstChunkAt?: number; firstTextAt?: number; usage?: ProbeUsage; finishReason?: string
  error?: { code: string; status?: number; message: string }; limits: { wallMs: number; idleMs: number; maxTokens: number; maxChars: number }; cleanupStatus: 'not_needed' | 'confirmed' | 'unconfirmed'
}
export interface ProbeOwner { sessionId: string }
interface Chunk { type: string; blockType?: string; text?: string; delta?: string; argumentsDelta?: string; arguments?: string; usage?: unknown; reason?: string | { kind: string; failure?: { code?: string; message?: string } }; error?: unknown; block?: { type?: string } }
interface Llm { listProviders?(): readonly { id: string }[]; listModels?(provider: string): Promise<readonly { id: string }[]>; resolveCallConfig?(route: ExactRoute, signal?: AbortSignal): Promise<ExactRoute>; prepareCall?(route: ExactRoute, signal?: AbortSignal): Promise<{ config?: ExactRoute; stream(options: object): AsyncIterable<Chunk> }>; stream?(options: object): AsyncIterable<Chunk> }
const codes = new Set(['NETWORK_ERROR','ECONNRESET','ETIMEDOUT','EAI_AGAIN','NO_ADAPTER','UNKNOWN_MODEL','AUTH','AUTHENTICATION_FAILED','UNAUTHORIZED','INVALID_API_KEY','QUOTA','QUOTA_EXCEEDED','RATE_LIMIT','RATE_LIMITED','UNSUPPORTED_REASONING_EFFORT','ROUTE_CHANGED','EMPTY_RESPONSE','MISSING_FINISH','UNEXPECTED_TOOL_CALL','PROBE_UNSUPPORTED'])
export function safeModelError(error: unknown): { code: string; status?: number; message: string } {
  const raw = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {}
  const code = typeof raw['code'] === 'string' && codes.has(raw['code']) ? raw['code'] : 'unknown'
  const status = typeof raw['status'] === 'number' && Number.isInteger(raw['status']) && raw['status'] >= 400 && raw['status'] <= 599 ? raw['status'] : undefined
  // Do not expose arbitrary adapter prose: even a truncated message may be a credential.
  return { code, ...(status === undefined ? {} : { status }), message: code === 'unknown' ? 'The adapter request failed; inspect the provider account without sharing credentials.' : `Model request failed (${code}).` }
}
export function normalizedUsage(value: unknown): ProbeUsage | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Record<string, unknown>
  const valid = (key: string): number | undefined => typeof raw[key] === 'number' && Number.isFinite(raw[key]) && (raw[key] as number) >= 0 ? raw[key] as number : undefined
  const inputTokens = valid('inputTokens') ?? null, outputTokens = valid('outputTokens') ?? null
  const result: ProbeUsage = { inputTokens, outputTokens }
  for (const key of ['totalTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens'] as const) { const n = valid(key); if (n !== undefined) result[key] = n }
  return result
}
const durableActive=new WeakMap<object,Map<string,{payload:string;promise:Promise<ModelProbeResult>;abort:AbortController}>>()
const probeConfigs=new WeakMap<object,ToolsConfig>()
export function configureProbeAccounting(ctx:Context,config:ToolsConfig):void{probeConfigs.set(ctx,config)}
interface DurableProbe {payload:string;result:ModelProbeResult;sessionId:string;teamId?:string;runId?:string;attribution:'team'|'unattributed'}
async function probeStore(ctx:Context,owner:ProbeOwner):Promise<{root:string;file:string}|undefined>{const config=probeConfigs.get(ctx),agent=config?ctx.agents.get(owner.sessionId as Agent['id']):undefined;if(!agent||!config)return undefined;const root=stateRootOf(workspaceOf(agent),config);return{root,file:join(root,'probe-ledger',createHash('sha256').update(owner.sessionId).digest('hex')+'.json')}}
async function saveProbes(file:string,rows:DurableProbe[]):Promise<void>{await mkdir(join(file,'..'),{recursive:true});const temporary=file+'.'+randomUUID()+'.tmp',handle=await open(temporary,'wx');try{await handle.writeFile(JSON.stringify({version:1,rows}),'utf8');await handle.sync()}finally{await handle.close()}await rename(temporary,file)}
async function accountProbe(ctx:Context,root:string,row:DurableProbe):Promise<void>{if(!row.teamId)return;await withTeamLock(teamLockKey(root,row.teamId),async()=>{const team=await readTeam(root,row.teamId!);if(!team)return;team.metrics??={version:1,records:[],cursors:[],gaps:[],updatedAt:Date.now()};const id=`probe:${row.sessionId}/${row.result.requestId}`;if(team.metrics.records.some(r=>r.id===id))return;const r=row.result;team.metrics.records.push({version:1,id,source:'live_stream',sourceRef:id,requestId:r.requestId,sessionId:row.sessionId,teamId:row.teamId!,runId:row.runId,phase:'probe',route:r.route,startedAt:r.startedAt,endedAt:r.endedAt,firstChunkAt:r.firstChunkAt,firstTextAt:r.firstTextAt,usage:r.usage,coverage:r.usage?'partial':'unknown',gaps:[`probe_status:${r.requestStatus}`,...r.usage?[]:['usage_not_reported']]});team.metrics.updatedAt=Date.now();await writeTeam(root,team)})}
interface ProbeRecord { payload: string; result: ModelProbeResult; promise: Promise<ModelProbeResult>; abort: AbortController }
const registries = new WeakMap<object, Map<string, ProbeRecord>>()
function registry(ctx: Context): Map<string, ProbeRecord> { let map = registries.get(ctx); if (!map) { map = new Map(); registries.set(ctx,map); ctx.effect(() => () => { for (const r of map!.values()) r.abort.abort('interrupted'); map!.clear() }) } return map }
export function cancelModelProbe(ctx: Context, owner: ProbeOwner, requestId: string): ModelProbeResult {
 const record = registry(ctx).get(`${owner.sessionId}\0${requestId}`)
 if (!record) throw new WorkflowError('PROBE_NOT_FOUND','No request owned by this session.',404)
 record.abort.abort('cancelled'); return record.result
}
export async function probeModel(ctx: Context, owner: ProbeOwner, request: ProbeRequest, signal?: AbortSignal): Promise<ModelProbeResult> {
 if(request.confirmed!==true)throw new WorkflowError('PROBE_CONFIRMATION_REQUIRED','An explicit user trigger is required.')
 let active=durableActive.get(ctx);if(!active){active=new Map();durableActive.set(ctx,active);ctx.effect(()=>()=>{for(const entry of active!.values())entry.abort.abort('interrupted')})}
 const key=owner.sessionId,payload=JSON.stringify([request.requestId,request.provider,request.model,request.reasoningEffort]),prior=active.get(key)
 if(prior){if(prior.payload===payload)return prior.promise;if(JSON.parse(prior.payload)[0]===request.requestId)throw new WorkflowError('REQUEST_ID_CONFLICT','Request ID already names another route.',409);throw new WorkflowError('PROBE_BUSY','This session already has a running probe.',409)}
 const abort=new AbortController(),combined=signal?AbortSignal.any([signal,abort.signal]):abort.signal
 const promise=durableProbe(ctx,owner,request,combined).finally(()=>{if(active!.get(key)?.promise===promise)active!.delete(key)});active.set(key,{payload,promise,abort});return promise
}
async function durableProbe(ctx: Context, owner: ProbeOwner, request: ProbeRequest, signal?: AbortSignal): Promise<ModelProbeResult> {
 const store=await probeStore(ctx,owner);if(!store)return memoryProbe(ctx,owner,request,signal)
 assertStateWriter(store.root)
  return withTeamLock(stateLockKey('probe',store.root,basename(store.file)),async()=>{let rows:DurableProbe[]=[];try{const data=JSON.parse(await readFile(store.file,'utf8')) as {version:number;rows:DurableProbe[]};if(data.version!==1||!Array.isArray(data.rows))throw new Error('Invalid probe ledger');rows=data.rows}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw new WorkflowError('PROBE_LEDGER_UNAVAILABLE','Probe accounting cannot be recovered.',409)}
 const payload=JSON.stringify([request.provider,request.model,request.reasoningEffort]),prior=rows.find(r=>r.result.requestId===request.requestId)
 if(prior){if(prior.payload!==payload)throw new WorkflowError('REQUEST_ID_CONFLICT','Request ID already names another route.',409);if(prior.result.requestStatus==='running'){prior.result.requestStatus='interrupted';prior.result.endedAt=Date.now();prior.result.cleanupStatus='unconfirmed';await saveProbes(store.file,rows)}await accountProbe(ctx,store.root,prior);return prior.result}
 if(request.confirmed!==true||!request.provider?.trim()||!request.model?.trim()||!/^[\w-]{1,128}$/u.test(request.requestId))throw new WorkflowError('PROBE_CONFIRMATION_REQUIRED','Explicit exact route required.')
 const team=await findTeamByParticipant(store.root,owner.sessionId),result:ModelProbeResult={schemaVersion:1,requestId:request.requestId,route:{provider:request.provider,model:request.model,...request.reasoningEffort===undefined?{}:{reasoningEffort:request.reasoningEffort}},registration:{status:'not_tested',source:'host_registry'},catalogMembership:{status:'not_tested',source:'adapter_catalog'},resolution:{status:'not_tested',source:'exact_resolver'},requestStatus:'running',startedAt:Date.now(),limits:{wallMs:15000,idleMs:5000,maxTokens:32,maxChars:1024},cleanupStatus:'not_needed'}
 const row:DurableProbe={payload,result,sessionId:owner.sessionId,teamId:team?.id,runId:team?.controlledRun?.runId,attribution:team?'team':'unattributed'};rows.push(row);await saveProbes(store.file,rows)
 try{row.result=await memoryProbe(ctx,owner,request,signal)}finally{if(row.result.requestStatus==='running'){row.result.requestStatus='interrupted';row.result.endedAt=Date.now();row.result.cleanupStatus='unconfirmed'}await saveProbes(store.file,rows);await accountProbe(ctx,store.root,row)}return row.result
 })
}
async function memoryProbe(ctx: Context, owner: ProbeOwner, request: ProbeRequest, signal?: AbortSignal): Promise<ModelProbeResult> {
 if (request.confirmed !== true || !request.provider?.trim() || !request.model?.trim() || !/^[\w-]{1,128}$/u.test(request.requestId)) throw new WorkflowError('PROBE_CONFIRMATION_REQUIRED','An explicit user trigger, exact route and request ID are required.')
 const map=registry(ctx), key=`${owner.sessionId}\0${request.requestId}`, payload=JSON.stringify([request.provider,request.model,request.reasoningEffort])
 const prior=map.get(key); if (prior) { if (prior.payload!==payload) throw new WorkflowError('REQUEST_ID_CONFLICT','Request ID already names another route.',409); return prior.promise }
 if ([...map.entries()].some(([k,r])=>k.startsWith(`${owner.sessionId}\0`) && r.result.requestStatus==='running')) throw new WorkflowError('PROBE_BUSY','This session already has a running probe.',409)
 const abort=new AbortController(), route:ExactRoute={provider:request.provider,model:request.model,...request.reasoningEffort===undefined?{}:{reasoningEffort:request.reasoningEffort}}
 const result:ModelProbeResult={schemaVersion:1,requestId:request.requestId,route,registration:{status:'unknown',source:'host_registry'},catalogMembership:{status:'not_tested',source:'adapter_catalog'},resolution:{status:'not_tested',source:'exact_resolver'},requestStatus:'running',startedAt:Date.now(),limits:{wallMs:15000,idleMs:5000,maxTokens:32,maxChars:1024},cleanupStatus:'not_needed'}
 const onAbort=()=>abort.abort(signal?.reason==='interrupted'?'interrupted':'cancelled'); signal?.addEventListener('abort',onAbort,{once:true}); if(signal?.aborted) onAbort()
 const promise=runProbe(ctx,owner,result,abort).finally(()=>signal?.removeEventListener('abort',onAbort))
 map.set(key,{payload,result,promise,abort}); if(map.size>100) { const old=[...map].find(([,r])=>r.result.requestStatus!=='running'); if(old)map.delete(old[0]) }
 return promise
}
async function runProbe(ctx:Context,owner:ProbeOwner,result:ModelProbeResult,abort:AbortController):Promise<ModelProbeResult>{
 const llm=ctx.llm as unknown as Llm
 const fail=(code:string):never=>{throw Object.assign(new Error(code),{code})}
 let timer:ReturnType<typeof setTimeout>|undefined, idle:ReturnType<typeof setTimeout>|undefined, iterator:AsyncIterator<Chunk>|undefined
 const resetIdle=()=>{ if(idle)clearTimeout(idle);idle=setTimeout(()=>abort.abort('timeout'),result.limits.idleMs) }
 const aborted=new Promise<never>((_,reject)=>{const stop=()=>reject(Object.assign(new Error('aborted'),{probeAbort:true}));if(abort.signal.aborted)stop();else abort.signal.addEventListener('abort',stop,{once:true})})
 const race=<T>(p:Promise<T>):Promise<T>=>Promise.race([p,aborted])
 timer=setTimeout(()=>abort.abort('timeout'),result.limits.wallMs); resetIdle()
 try{
  const providers=llm.listProviders?.(); result.registration.status=providers===undefined?'unknown':providers.some(p=>p.id===result.route.provider)?'registered':'missing'
  if(result.registration.status==='missing')fail('NO_ADAPTER')
  if(llm.listModels){try{const models=await race(llm.listModels(result.route.provider));result.catalogMembership.status=models.some(m=>m.id===result.route.model)?'listed':'not_listed'}catch(e){if(abort.signal.aborted)throw e;result.catalogMembership.status='unavailable'}}
  if(llm.resolveCallConfig){const route=await race(llm.resolveCallConfig(result.route,abort.signal));if(route.provider!==result.route.provider||route.model!==result.route.model)fail('ROUTE_CHANGED');result.resolution.status='resolved'}else result.resolution.status='unavailable'
  if(abort.signal.aborted)await aborted
  const options={...result.route,messages:[{role:'user',content:[{type:'text',text:'Reply with OK.'}]}],maxTokens:32,signal:abort.signal,sessionId:owner.sessionId,purpose:`agent-teams:model-probe:${result.requestId}`}
  const prepared=llm.prepareCall ? await race(llm.prepareCall({...result.route,maxTokens:32} as ExactRoute,abort.signal)) : undefined
  if(prepared?.config && (prepared.config.provider!==result.route.provider||prepared.config.model!==result.route.model))fail('ROUTE_CHANGED')
  const stream=prepared ? prepared.stream({...options,...prepared.config,maxTokens:32}) : llm.stream?.(options)
  if(!stream)fail('PROBE_UNSUPPORTED'); iterator=stream![Symbol.asyncIterator]()
  let count=0,text=false,finish=false
  for(;;){const next=await race(iterator.next());if(next.done)break;resetIdle();const c=next.value;result.firstChunkAt??=Date.now()
   if(c.type==='block-start'&&(c.blockType==='tool-call'||c.block?.type==='tool-call')||c.type==='tool-call-delta')fail('UNEXPECTED_TOOL_CALL')
   if(c.type==='usage'){result.usage=normalizedUsage(c.usage)??result.usage}
   const delta=c.text??c.delta??c.arguments??'';if(typeof delta==='string'){count+=delta.length;if(c.type==='text-delta'&&delta.length){text=true;result.firstTextAt??=Date.now()}}
   if(count>1024){abort.abort('output_limited');await aborted}
   if(c.type==='finish'){finish=true;const reason=typeof c.reason==='string'?{kind:c.reason as string}:c.reason??{kind:''};result.finishReason=reason.kind;if(reason.kind==='error')fail(reason.failure?.code??'unknown');if(reason.kind==='aborted'){abort.abort('cancelled');await aborted}if(reason.kind!=='stop')fail('MISSING_FINISH');break}
  }
  if(!finish)fail('MISSING_FINISH');if(!text)fail('EMPTY_RESPONSE');result.requestStatus='succeeded'
 }catch(error){if(abort.signal.aborted){result.requestStatus=abort.signal.reason==='timeout'?'timeout':abort.signal.reason==='output_limited'?'output_limited':abort.signal.reason==='interrupted'?'interrupted':'cancelled'}else{result.requestStatus='failed';result.error=safeModelError(error)}}finally{
  if(timer)clearTimeout(timer);if(idle)clearTimeout(idle)
  if(result.requestStatus!=='succeeded'){abort.abort();result.cleanupStatus='unconfirmed'}
  if(iterator?.return){let cleanupTimer:ReturnType<typeof setTimeout>|undefined;try{const confirmed=await Promise.race([Promise.resolve().then(()=>iterator!.return!()).then(()=>true,()=>false),new Promise<boolean>(resolve=>{cleanupTimer=setTimeout(()=>resolve(false),250)})]);if(confirmed)result.cleanupStatus='confirmed'}finally{if(cleanupTimer)clearTimeout(cleanupTimer)}}
  result.endedAt=Date.now()
 }
 return result
}
