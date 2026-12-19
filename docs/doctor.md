# Runtime Doctor

`agent_teams_doctor` inspects the AgentTeams instance that is currently running. It reads local files only; it does not write files, spawn processes, or access the network.

The JSON report contains:

- **modulePath / moduleRealPath** — the module URL path and its resolved filesystem path. Comparing them helps reveal a junction or a stale profile copy.
- **stamp** — the four original build-stamp fields: `version`, `builtAt`, `source`, and `output`.
- **gitCommit** — the full commit id read from a local `.git` directory when available; installed copies without Git metadata report `unknown`.
- **buildCommit** — the commit id written next to the compiled module at build time (`lib/source-commit.txt`, produced by `scripts/git-artifacts.mjs`). It is the HEAD recorded when the build ran; uncommitted changes in the working tree are not recorded, so a copy that was installed without `.git` can still report the commit the artifact was built from. The value is `null` when the sidecar is missing, unreadable, or does not hold exactly one 40-character lowercase commit id; it is never `unknown`, an empty string, or a value guessed from `.git`. This is a separate question from `gitCommit`: that field describes the workspace as it is now, this one describes the HEAD the build recorded, and the two can disagree without either being wrong.
- **packageVersion / versionMatch** — the nearby `package.json` version and an exact string comparison against `stamp.version`. A missing stamp never counts as a match.
- **outputDigest** — the exact `stamp.output` digest, meaning the digest of the compiled output file set (excluding the stamp file and the build-time commit sidecar `lib/source-commit.txt`), not a hash of the stamp file itself. The sidecar is bookkeeping, not compiled output: it separately records `buildCommit` and is deliberately not folded into this digest, which is what keeps the digest reproducible across commits.
- **memberRoutes** — every member route found in the stored team files (`name`, `provider`, `model`), reported even when nothing drifted: the drift list alone cannot say which provider a member is actually on.
- **routeDrift** — persisted member routes whose provider differs from the configured `memberLlmProvider`, when that expected provider is set. If no expected provider is configured, the report lists no drift rather than guessing.
- **stateDirectory** — the configured team-state directory, whether it can be listed, and the number of readable team records. The fork's default is `.agent-teams-enhanced`; this diagnosis follows the active configuration.

The doctor reports observed local values. It does not claim that a provider is currently registered or that persisted routes remain usable; it diagnoses stored routing against the configured expected provider.

## Where it lives

`registerDoctorTool` is called from `registerAgentTeamsTools` in `src/tools.ts`, next to the other team tools, so any host that mounts the team tool registry (the real plugin entry and every test harness that mounts the same registry) exposes the same tool set. The name is listed in `TEAM_TOOL_NAMES` and therefore covered by the activation guard that refuses to mount when another copy of the tool already exists.

It is a captain tool: `MEMBER_TOOL_NAMES` is unchanged, so a spawned member keeps its four coordination tools and cannot call the doctor.

The state directory is resolved against the calling session's workspace (`exec.agent.session.header.cwd`), not against the process working directory, so a doctor call reports the state tree the caller's own team uses. An absolute `stateDir` in the configuration is used as given.

`buildCommit` is read from the directory that holds the loaded module (`lib/`), not from the workspace, so the answer follows the copy that is actually running. `scripts/git-artifacts.mjs` writes that sidecar at the end of `pnpm build`: when the repository HEAD is resolvable it writes the 40-character commit id, and when it is not (no `.git`, an illegal ref, unreadable metadata) it writes an empty file so a stale id from an earlier build cannot survive. What it records is the HEAD at build time; uncommitted changes in the working tree are not recorded (there is no `-dirty` suffix). `lib/` is part of `package.json.files`, so `scripts/sync-candidate.mjs` copies the sidecar together with the rest of the build.

## Running it

- From a session: call `agent_teams_doctor` with no arguments and read the JSON report.
- From the repository: `pnpm verify:doctor` runs `scripts/doctor-runtime.test.mjs`, which exercises the report builder against synthetic stamps (match, version mismatch, missing stamp, unreadable directory, route drift), the three file readers against temporary trees (git commit, member routes, build-time commit sidecar), a self-check of the real compiled module, a before/after snapshot proving a run touches nothing it inspects, and one registration through the real tool runtime (execute, then unload removes the tool).

The self-check asserts only what the doctor itself can observe: the loaded module path ends in `lib/doctor.js`, the nearby `package.json` version equals `stamp.version`, the stamp digest is a 64-character sha256, and `buildCommit` equals the sidecar content (or is `null` when this build recorded no commit). Every value in the report is a local observation; a green test run does not establish that a provider, model, or persisted member route is usable.
