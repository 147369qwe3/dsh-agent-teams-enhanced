/** Teams model directory and exact-route validation. Catalogs are advisory. */
import type { Context } from '@deepseek-ai/cordis';
export interface ExactRoute {
    provider: string;
    model: string;
    reasoningEffort?: string;
}
interface ModelInfo {
    provider?: string;
    id: string;
    name?: string;
    inputModalities?: readonly string[];
    reasoning?: {
        efforts: readonly {
            id: unknown;
            name?: string;
        }[];
        defaultEffort?: unknown;
    };
}
export declare const MODEL_DIRECTORY_BOUNDARY = "Teams uses host-owned member configuration subject to user choice, staged Web approval and owner tool policies. Native list_subagent_models authorization applies only to that native tool/session; it does not filter this directory. Catalogs are advisory; resolution is not a network, credential or quota test. No authorization is granted and no model request is made.";
export declare function checkModelAbort(signal?: AbortSignal): void;
export declare function routeFailure(route: ExactRoute, phase: string, error: unknown): Error;
export interface ProviderCatalog {
    provider: string;
    name: string;
    registered: 'yes' | 'no' | 'unknown';
    catalog: 'not_requested' | 'available' | 'error' | 'unavailable';
    models: Array<{
        provider: string;
        model: string;
        name: string;
        input_modalities: string[];
        modalities_status: string;
    }>;
    error?: string;
}
export declare function readModelDirectory(ctx: Context, provider?: string, signal?: AbortSignal): Promise<ProviderCatalog[]>;
/** Keep exact identities; capability APIs are optional on older supported hosts. */
export declare function resolveExactRoute(ctx: Context, route: ExactRoute, signal?: AbortSignal): Promise<{
    route: ExactRoute;
    validation: 'resolved' | 'catalog_only';
    info?: ModelInfo;
}>;
export declare function inspectExactModel(ctx: Context, route: ExactRoute, signal?: AbortSignal): Promise<{
    resolved_effort?: string | undefined;
    default_effort?: string | undefined;
    provider: string;
    model: string;
    name: string;
    validation: "resolved" | "catalog_only";
    resolution: string;
    capability_status: string;
    input_modalities: string[];
    modalities_status: string;
    reasoning_status: string;
    efforts: {
        id: string;
        name: string;
    }[];
}>;
/** Only model-only deployment defaults use catalog owner discovery. */
export declare function resolveConfiguredModelOwner(ctx: Context, captainProvider: string, model: string, signal?: AbortSignal): Promise<string>;
export {};
