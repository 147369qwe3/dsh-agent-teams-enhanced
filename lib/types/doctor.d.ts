/**
 * Runtime self-check (`agent_teams_doctor`): answer, from inside the running
 * process, which copy of this plugin is loaded, what build stamp it carries,
 * whether that stamp agrees with the installed `package.json`, whether member
 * routes drifted, and whether the team state directory is readable.
 *
 * Read-only by construction: file reads only — no writes, no `git`/child
 * processes, no network. Provenance limits are part of the answer: the stamp
 * `source`/`output` values are build-time digests, and `gitCommit` is read from
 * a workspace `.git` directory, so an installed copy without one says
 * `unknown` rather than guessing. `buildCommit` answers a different question:
 * it is the commit id the build recorded in `lib/source-commit.txt`, or `null`
 * when that sidecar is missing or invalid — never a value guessed from `.git`.
 */
import { type BuildIdentity } from './build-identity.ts';
import type { Context } from '@deepseek-ai/cordis';
/** One persisted member route, with the route the configuration expects. */
export interface DoctorRoute {
    readonly name: string;
    readonly provider: string;
    readonly model: string;
    readonly expectedProvider?: string;
}
/** Everything the report needs; the builder reads nothing itself. */
export interface DoctorInput {
    readonly modulePath: string;
    readonly moduleRealPath?: string;
    readonly packageVersion: string;
    readonly identity: BuildIdentity;
    readonly gitCommit: string;
    /**
     * The build-time commit sidecar value. Optional so a report can be built from
     * an older input shape; `undefined` is reported as `null`, never as itself.
     */
    readonly buildCommit?: string | null;
    readonly routes: readonly DoctorRoute[];
    readonly statePath: string;
    readonly stateReadable: boolean;
    readonly teamsRead?: number;
}
/** What `agent_teams_doctor` reports. */
export interface DoctorReport {
    readonly modulePath: string;
    readonly moduleRealPath: string;
    readonly stamp: {
        readonly version: string;
        readonly builtAt: string;
        readonly source: string;
        readonly output: string;
    };
    readonly gitCommit: string;
    /**
     * The commit id recorded next to the compiled module at build time, or
     * `null` when the sidecar is missing, unreadable, or not exactly one
     * 40-character lowercase commit id. Distinct from `gitCommit`: this value
     * never comes from `.git` and never degrades to `unknown`.
     */
    readonly buildCommit: string | null;
    readonly packageVersion: string;
    readonly versionMatch: boolean;
    /** Digest of the compiled output file set, as recorded by stamp.output. */
    readonly outputDigest: string;
    /**
     * The member routes actually found in stored team files. Reported even when
     * nothing drifted: "which provider are the members on" is the question, and
     * an empty drift list alone cannot answer it.
     */
    readonly memberRoutes: ReadonlyArray<{
        readonly name: string;
        readonly provider: string;
        readonly model: string;
    }>;
    readonly routeDrift: ReadonlyArray<{
        name: string;
        provider: string;
        expectedProvider: string;
    }>;
    readonly stateDirectory: {
        path: string;
        readable: boolean;
        teamsRead: number;
    };
}
/**
 * The sidecar file `scripts/git-artifacts.mjs` writes next to the compiled
 * module (so `lib/source-commit.txt` sits beside `lib/doctor.js`).
 */
export declare const BUILD_COMMIT_FILE = "source-commit.txt";
/**
 * Read the build-time commit recorded next to the compiled module. One file
 * read and nothing else: no `.git`, no child process, no network. `null` for a
 * missing/unreadable file or for content that is not exactly one commit id, so
 * a truncated write, a hand edit, or a stale placeholder cannot become a
 * reported commit.
 */
export declare function readBuildCommit(moduleDirectory: string): string | null;
/**
 * Build the report. Pure: callers pass every observation in, so tests can feed
 * the four required shapes (consistent, version mismatch, missing stamp,
 * unreadable directory) without a host or a real workspace.
 */
export declare function diagnoseRuntime(input: DoctorInput): DoctorReport;
/**
 * Resolve a loose-ref name to the exact file to read, or `undefined` when the
 * name is illegal, the file is absent, or the canonical path leaves `gitDir`.
 * Returning the canonical path means the caller never builds its own path from
 * an untrusted ref — the containment decision happens once, here.
 */
export declare function resolveLooseRef(gitDir: string, ref: string): string | undefined;
/** Read the workspace commit from `.git` without invoking git. */
export declare function readGitCommit(packageRoot: string): string;
/**
 * Member routes from `<stateRoot>/<teamId>/team.json`. A team whose file is
 * missing, unreadable, or malformed is skipped; `stateDirectory.readable`
 * already reports the directory itself, so one bad team cannot fail the call.
 */
export declare function readMemberRoutes(statePath: string): {
    routes: DoctorRoute[];
    teamsRead: number;
};
/** Options a host supplies; every default is derived from the module or cwd. */
export interface DoctorOptions {
    /** Module path override (defaults to this compiled module). */
    readonly modulePath?: string;
    /** State directory name or absolute path (defaults to the fork's `.agent-teams-enhanced`). */
    readonly stateDir?: string;
    /** Route the configuration expects every member to use, when it names one. */
    readonly expectedProvider?: string;
    /** Workspace root whose state directory is inspected (defaults to `process.cwd()`). */
    readonly workspace?: string;
}
/**
 * Collect and report. Every step is a bounded, read-only observation; a
 * missing stamp, `.git`, `package.json`, or state directory downgrades the
 * affected field and never throws.
 */
export declare function collectRuntimeDoctor(options?: DoctorOptions): DoctorReport;
/**
 * One-line-per-fact rendering for the model. JSON keeps every value exact and
 * machine-checkable, which is what a diagnosis has to be.
 */
export declare function formatDoctorReport(report: DoctorReport): string;
/** Register the read-only `agent_teams_doctor` tool. */
export declare function registerDoctorTool({ ctx, config }: {
    ctx: Context;
    config?: {
        stateDir?: string;
        memberLlmProvider?: string;
    };
}): void;
