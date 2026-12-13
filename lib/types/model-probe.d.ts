/** Explicit, single-request diagnostics. Discovery never invokes this module. */
import type { Context } from '@deepseek-ai/cordis';
import type { ExactRoute } from './model-directory.ts';
import type { ToolsConfig } from './tools-types.ts';
export interface ProbeRequest extends ExactRoute {
    requestId: string;
    confirmed: true;
}
export interface ProbeUsage {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    reasoningTokens?: number;
}
export interface ModelProbeResult {
    schemaVersion: 1;
    requestId: string;
    route: ExactRoute;
    registration: {
        status: string;
        source: 'host_registry';
    };
    catalogMembership: {
        status: string;
        source: 'adapter_catalog';
    };
    resolution: {
        status: string;
        source: 'exact_resolver';
    };
    requestStatus: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'output_limited' | 'interrupted';
    startedAt: number;
    endedAt?: number;
    firstChunkAt?: number;
    firstTextAt?: number;
    usage?: ProbeUsage;
    finishReason?: string;
    error?: {
        code: string;
        status?: number;
        message: string;
    };
    limits: {
        wallMs: number;
        idleMs: number;
        maxTokens: number;
        maxChars: number;
    };
    cleanupStatus: 'not_needed' | 'confirmed' | 'unconfirmed';
}
export interface ProbeOwner {
    sessionId: string;
}
export declare function safeModelError(error: unknown): {
    code: string;
    status?: number;
    message: string;
};
export declare function normalizedUsage(value: unknown): ProbeUsage | undefined;
export declare function configureProbeAccounting(ctx: Context, config: ToolsConfig): void;
export declare function cancelModelProbe(ctx: Context, owner: ProbeOwner, requestId: string): ModelProbeResult;
export declare function probeModel(ctx: Context, owner: ProbeOwner, request: ProbeRequest, signal?: AbortSignal): Promise<ModelProbeResult>;
