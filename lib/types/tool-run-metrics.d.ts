import type { ToolEnv } from './tools-types.ts';
import type { installRunMetrics } from './run-metrics-runtime.ts';
export declare function registerRunMetricsTool(env: ToolEnv, metrics: ReturnType<typeof installRunMetrics>): void;
