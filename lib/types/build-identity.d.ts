/**
 * Runtime build identity: which version of this plugin is actually loaded, and
 * when those bytes were built.
 *
 * `pnpm build` writes the answer next to the compiled module (see
 * `scripts/git-artifacts.mjs`), so an installed copy can say what it is without
 * a `git` call, a network round trip, or a comparison against the workspace.
 * That is the gap this closes: a profile can resolve a stale copy through a
 * junction and every surface still looks healthy.
 */
export interface BuildIdentity {
    readonly version: string;
    readonly builtAt: string;
    readonly source: string;
    readonly output: string;
}
/**
 * Read the build stamp written next to this module.
 *
 * Never throws: a missing file, invalid JSON, a non-object payload, or any
 * missing/non-string field all return the four `unknown` fields. One call reads
 * the file once; there is no caching, no `git` invocation, and no network.
 */
export declare function readBuildIdentity(): BuildIdentity;
