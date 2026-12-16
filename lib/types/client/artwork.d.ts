/**
 * Shared whale artwork lookup for the activity panel and the conversation
 * card: role keywords map to the packaged role images; the captain always
 * uses the lead whale.
 *
 * These are static, non-sensitive package images, so the host serves them
 * from a dedicated public route (see `ART_BASE`). They deliberately do not go
 * through the authenticated route wrapper: an `<img src>` cannot carry the
 * Connection token, so a fenced route resolves every avatar to 401.
 * @module dsh-agent-teams/client/artwork
 */
/** Public artwork route prefix served by the plugin host half. */
export declare const ART_BASE = "/plugins/dsh-agent-teams/assets/";
/** Captain artwork (always the lead whale). */
export declare const LEAD_ART = "/plugins/dsh-agent-teams/assets/team-lead-v2.png";
/** Status action artwork per member activity. */
export declare const ACTION_ART: Record<'working' | 'idle' | 'unknown', string>;
/**
 * Member artwork URL, or null when no role matches (initial-letter fallback).
 * @param name - the member's display name.
 * @param role - the member's role text.
 * @returns the artwork URL, or null when unmatched.
 */
export declare function memberArtUrl(name: string, role: string): string | null;
