import type { ScopePreviewInput, ScopePreviewResult } from './workflow-types.ts';
/**
 * A write capability snapshots its inScope before work starts, and a directory
 * entry without a trailing slash cannot be snapshotted (`exact_directory_requires_slash`).
 * The failure used to surface only when the member was already claimed, which
 * reads as "the team is stuck". Catch it where the contract is written instead.
 */
export declare function directoryEntryWithoutSlash(workspace: string, entries: readonly string[]): string | undefined;
export declare function previewTaskScope(workspace: string, input: ScopePreviewInput, signal?: AbortSignal): Promise<ScopePreviewResult>;
