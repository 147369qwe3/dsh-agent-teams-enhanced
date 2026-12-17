# Runtime Doctor

`agent_teams_doctor` inspects the AgentTeams instance that is currently running. It reads local files only; it does not write files, spawn processes, or access the network.

The JSON report contains:

- **modulePath / moduleRealPath** — the module URL path and its resolved filesystem path. Comparing them helps reveal a junction or a stale profile copy.
- **stamp** — the four original build-stamp fields: `version`, `builtAt`, `source`, and `output`.
- **gitCommit** — the full commit id read from a local `.git` directory when available; installed copies without Git metadata report `unknown`.
- **packageVersion / versionMatch** — the nearby `package.json` version and an exact string comparison against `stamp.version`. A missing stamp never counts as a match.
- **outputDigest** — the exact `stamp.output` digest, meaning the digest of the compiled output file set (excluding the stamp file), not a hash of the stamp file itself.
- **memberRoutes** — every member route found in the stored team files (`name`, `provider`, `model`), reported even when nothing drifted: the drift list alone cannot say which provider a member is actually on.
- **routeDrift** — persisted member routes whose provider differs from the configured `memberLlmProvider`, when that expected provider is set. If no expected provider is configured, the report lists no drift rather than guessing.
- **stateDirectory** — the configured team-state directory, whether it can be listed, and the number of readable team records. The fork's default is `.agent-teams-enhanced`; this diagnosis follows the active configuration.

The doctor reports observed local values. It does not claim that a provider is currently registered or that persisted routes remain usable; it diagnoses stored routing against the configured expected provider.

## Where it lives

`registerDoctorTool` is called from `registerAgentTeamsTools` in `src/tools.ts`, next to the other team tools, so any host that mounts the team tool registry (the real plugin entry and every test harness that mounts the same registry) exposes the same tool set. The name is listed in `TEAM_TOOL_NAMES` and therefore covered by the activation guard that refuses to mount when another copy of the tool already exists.

It is a captain tool: `MEMBER_TOOL_NAMES` is unchanged, so a spawned member keeps its four coordination tools and cannot call the doctor.

The state directory is resolved against the calling session's workspace (`exec.agent.session.header.cwd`), not against the process working directory, so a doctor call reports the state tree the caller's own team uses. An absolute `stateDir` in the configuration is used as given.

## Running it

- From a session: call `agent_teams_doctor` with no arguments and read the JSON report.
- From the repository: `pnpm verify:doctor` runs `scripts/doctor-runtime.test.mjs`, which exercises the report builder against synthetic stamps (match, version mismatch, missing stamp, unreadable directory, route drift), the two file readers against temporary trees, a self-check of the real compiled module, a before/after snapshot proving a run touches nothing it inspects, and one registration through the real tool runtime (execute, then unload removes the tool).

The self-check asserts only what the doctor itself can observe: the loaded module path ends in `lib/doctor.js`, the nearby `package.json` version equals `stamp.version`, and the stamp digest is a 64-character sha256. Every value in the report is a local observation; a green test run does not establish that a provider, model, or persisted member route is usable.
