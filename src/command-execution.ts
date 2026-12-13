/** Stable public application adapter for continuous command/execution. */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { requireCaptain, requireCaptainTeam, workspaceOf } from './tools-guards.ts'
import type { ToolEnv } from './tools-types.ts'
import type { installGoalController } from './goal-controller.ts'
export { configureController, approveController, parseControllerDecision, controllerBudgetReason } from './goal-controller.ts'
export function registerControllerTool(env:ToolEnv,controller:ReturnType<typeof installGoalController>):void{
 env.ctx.tools.register(defineTool({name:'agent_teams_controller',description:'Configure a continuous goal on a staged plan, inspect its status, pause or stop it. Starting/resuming requires a user Web action. The model cannot approve its own plan. config_json contains the exact scoped authorization and budgets.',parameters:{action:{type:'string',required:true,enum:['configure','status','pause','stop']},requestId:{type:'string',required:true},expectedRevision:{type:'number'},config_json:{type:'string'}},output:{schema:{type:'object',additionalProperties:false,properties:{result:{type:'string',required:true}}},render:(_a,v)=>[{type:'text',text:v.result}]},async execute(args,exec){const captain=requireCaptain(exec),team=await requireCaptainTeam(env.ctx,workspaceOf(captain),env.config,captain);return{result:JSON.stringify(await controller.action(captain,team.id,{...args,action:args.action as 'configure'|'status'|'pause'|'stop',config:args.config_json===undefined?undefined:JSON.parse(args.config_json)}))}}}))
}
