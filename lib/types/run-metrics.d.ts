/** Conservative accounting: adapter measurements and unknowns remain distinct. */
import type { ExactRoute } from './model-directory.ts';
import { type ProbeUsage } from './model-probe.ts';
export interface PriceSnapshot {
    sourceURL?: string;
    documentRef?: string;
    currency: string;
    effectiveAt: number;
    provider: string;
    model: string;
    perTokens: number;
    inputRate: number;
    outputRate: number;
    cacheRate?: number;
    cacheBilling: 'included' | 'separate' | 'unknown';
    reasoningBilling: 'included' | 'separate' | 'unknown';
    conditions: string;
}
export interface MetricsRecord {
    version: 1;
    id: string;
    source: 'session_event' | 'live_stream' | 'plugin_lifecycle' | 'price_snapshot';
    sourceRef: string;
    teamId: string;
    runId?: string;
    taskId?: string;
    attemptId?: string;
    sessionId?: string;
    seq?: number;
    requestId?: string;
    phase: 'controller' | 'executor' | 'reviewer' | 'probe' | 'unattributed';
    route?: ExactRoute;
    startedAt?: number;
    firstChunkAt?: number;
    firstTextAt?: number;
    endedAt?: number;
    usage?: ProbeUsage;
    coverage: 'available' | 'partial' | 'unknown';
    gaps: string[];
    price?: PriceSnapshot;
    estimate?: {
        status: 'available' | 'partial' | 'unknown';
        subtotal?: number;
        currency?: string;
        sourceRef?: string;
    };
    actualCharge?: {
        amount: number;
        currency: string;
        sourceRef: string;
    };
}
export interface MetricsCursor {
    sessionId: string;
    afterSeq: number;
    endSeq?: number;
    lastSeq: number;
    runId?: string;
    taskId?: string;
    attemptId?: string;
    phase: MetricsRecord['phase'];
    route?: ExactRoute;
    startedAt?: number;
    endedAt?: number;
}
export interface MetricsState {
    version: 1;
    records: MetricsRecord[];
    cursors: MetricsCursor[];
    gaps: string[];
    updatedAt: number;
}
export interface RunMetricsSnapshot {
    version: 1;
    teamId: string;
    runId?: string;
    status: 'available' | 'partial' | 'unknown';
    knownRequests: number;
    observedRequests: number;
    usage: {
        inputTokens: number | null;
        outputTokens: number | null;
        totalTokens: number | null;
        totalBasis: 'adapter' | 'derived' | 'mixed' | 'unknown';
        cacheReadTokens: number | null;
        cacheWriteTokens: number | null;
        reasoningTokens: number | null;
    };
    wallElapsedMs: number | null;
    activeElapsedMs: number | null;
    requestElapsedMs: number | null;
    queueElapsedMs: null;
    testElapsedMs: null;
    reviewElapsedMs: number | null;
    taskRetries: number;
    requestRetries: number | null;
    repairs: number;
    replans: number;
    priceStatus: 'unknown';
    actualCharge: null;
    gaps: string[];
    records?: MetricsRecord[];
    coverageIntervals: MetricsCursor[];
}
export declare const newMetricsState: () => MetricsState;
export declare function validMetricsState(v: unknown): v is MetricsState;
/** Close only a measured interval; an unknown boundary remains recoverable and visibly open. */
export declare function closeMetricsCursor(state: MetricsState, cursor: MetricsCursor, sequence: unknown): boolean;
export declare function intervalUnion(intervals: readonly (readonly [number, number])[]): number | null;
export declare function estimateCharge(usage: ProbeUsage | undefined, route: ExactRoute | undefined, price: PriceSnapshot | undefined): NonNullable<MetricsRecord['estimate']>;
/** Reads only final session records: live usage chunks inside a commit are never added again. */
export declare function sessionMetric(teamId: string, cursor: MetricsCursor, event: {
    seq: number;
    time: number;
    type: string;
    data: unknown;
}): MetricsRecord | undefined;
export declare function mergeMetric(state: MetricsState, record: MetricsRecord): void;
export declare function metricsSnapshot(team: {
    id: string;
    approvedAt?: number;
    controlledRun?: {
        runId: string;
        authorization: {
            approvedAt?: number;
        };
        endedAt?: number;
        replanCount: number;
    };
    metrics?: MetricsState;
    tasks: readonly {
        attempt?: number;
        kind?: string;
        sourceTaskId?: string;
        sourceFindingIds?: readonly string[];
    }[];
}, runId?: string, details?: boolean): RunMetricsSnapshot;
