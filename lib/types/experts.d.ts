/**
 * Expert lookup over the Agency index that the deployment owner already has on
 * disk (`agency-index/agency-index.json`, built by the agency-agents plugin).
 *
 * This module never writes anything and never calls a model: it reads one JSON
 * file, scores entries against a keyword query, and returns matches. The index
 * is external data, so every field is validated before use and a malformed or
 * missing index degrades to an explicit problem instead of a silent empty list.
 */
export interface ExpertRecord {
    slug: string;
    name: string;
    division: string;
    description: string;
    file: string;
}
export interface ExpertMatch extends ExpertRecord {
    score: number;
    matched: string[];
}
export interface ExpertIndex {
    path: string;
    experts: ExpertRecord[];
    /** Set when the index could not be read or failed validation. */
    problem?: string;
}
/**
 * Where the index lives. Explicit config wins, then the deployment home, then
 * the per-user default; the caller decides what to do when none of them exist.
 */
export declare function expertIndexPath(explicit?: string): string;
/**
 * Read and validate the index. Returns `problem` rather than throwing so a
 * missing optional index cannot take down team creation or the read-only tool.
 */
export declare function loadExpertIndex(explicitPath?: string): ExpertIndex;
/**
 * Rank experts against a free-text query. Scoring is deliberately simple and
 * deterministic: an exact name hit beats a name substring beats a slug hit
 * beats description overlap, and the returned order is stable.
 */
export declare function searchExperts(query: string, options?: {
    limit?: number;
    division?: string;
    index?: ExpertIndex;
}): ExpertMatch[];
/** Resolve one slug. Throws with a nearby suggestion so a typo is obvious. */
export declare function resolveExpert(slug: string, index?: ExpertIndex): ExpertRecord;
/**
 * Fail-closed roster check: every named slug must resolve before the team
 * directory is written. An empty list skips the index read entirely, so teams
 * that do not use experts keep working on hosts without an index.
 */
export declare function assertKnownExperts(slugs: readonly (string | undefined)[]): void;
/**
 * Pull a short, verbatim slice of the expert file: the bullets under the
 * identity / core-mission headings. No rewriting, no model call — if the file
 * does not use those headings, the description alone is used.
 */
export declare function expertBrief(record: ExpertRecord, maxChars?: number): string;
