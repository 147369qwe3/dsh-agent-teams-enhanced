import type { ScopePreviewInput, ScopePreviewResult } from './workflow-types.ts';
export declare function previewTaskScope(workspace: string, input: ScopePreviewInput, signal?: AbortSignal): Promise<ScopePreviewResult>;
