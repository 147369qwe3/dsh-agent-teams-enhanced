import { defineTool } from '@deepseek-ai/dsh-tools'
import { requireCaptain, requireCaptainTeam, workspaceOf } from './tools-guards.ts'
import type { ToolEnv } from './tools-types.ts'
import type { installRunMetrics } from './run-metrics-runtime.ts'
export function registerRunMetricsTool(env:ToolEnv,metrics:ReturnType<typeof installRunMetrics>):void{env.ctx.tools.register(defineTool({name:'agent_teams_run_metrics',description:'Read request accounting for the owned team/run. Unknown usage and prices remain unknown; estimates do not imply actual billing.',parameters:{runId:{type:'string'}},output:{schema:{type:'object',additionalProperties:false,properties:{result:{type:'string',required:true}}},render:(_a,r)=>[{type:'text',text:r.result}]},async execute(args,exec){const captain=requireCaptain(exec),team=await requireCaptainTeam(env.ctx,workspaceOf(captain),env.config,captain);return{result:JSON.stringify(await metrics.snapshot(captain,team.id,args.runId))}}}))}
