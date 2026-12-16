/** Atomic metrics persistence shares the team lock; no model-written sidecars. */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type MetricsCursor, type MetricsRecord } from './run-metrics.ts';
import type { ToolsConfig } from './tools-types.ts';
export declare function installRunMetrics(ctx: Context, config: ToolsConfig): {
    collect: (captain: Agent, teamId: string) => Promise<void>;
    boundary: (captain: Agent, teamId: string, cursor: Omit<MetricsCursor, "lastSeq">) => Promise<void>;
    record: (captain: Agent, teamId: string, record: MetricsRecord) => Promise<void>;
    snapshot: (captain: Agent, teamId: string, runId?: string) => Promise<import("./run-metrics.ts").RunMetricsSnapshot>;
};
