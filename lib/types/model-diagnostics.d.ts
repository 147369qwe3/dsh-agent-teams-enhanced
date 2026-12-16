import type { ToolEnv } from './tools-types.ts';
export { probeModel, cancelModelProbe, safeModelError } from './model-probe.ts';
export declare function registerModelDiagnostics({ ctx, config }: ToolEnv): void;
