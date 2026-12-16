import type { ToolEnv } from './tools-types.ts';
import type { installGoalController } from './goal-controller.ts';
export { configureController, approveController, parseControllerDecision, controllerBudgetReason } from './goal-controller.ts';
export declare function registerControllerTool(env: ToolEnv, controller: ReturnType<typeof installGoalController>): void;
