<p align="right">
  <strong>English</strong> · <a href="./README_ZH.md">简体中文</a>
</p>

<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="dsh-agent-teams turns one DeepSeek Harness session into a coordinated multi-agent team">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/distribution-private%20local%20build-B02A2A?style=flat-square" alt="Private local build, never published">
  <img src="https://img.shields.io/badge/version-0.1.30--enhanced.31-5B4CF0?style=flat-square" alt="Version 0.1.30-enhanced.31">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-0B7285?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <a href="./ENHANCED.md"><img src="https://img.shields.io/badge/fork%20notes-ENHANCED.md-5B4CF0?style=flat-square" alt="Fork notes"></a>
  <a href="./cordis.patch.yml"><img src="https://img.shields.io/badge/DSH-Web%20%2B%20Headless-5B4CF0?style=flat-square" alt="DSH Web and Headless"></a>
</p>

## One prompt. A working team.

`@local/dsh-agent-teams-enhanced` is a private local build derived from the upstream AgentTeams release [v0.1.30](./release-notes/v0.1.30.md) by NanmiCoder. It turns the current DeepSeek Harness session into a captain that can assemble durable sub-agents, split a goal into dependency-aware tasks, and coordinate work through direct messages.

Ask in natural language. The plugin provides the team protocol, 23 team tools, persistent state, an automatic shared-task scheduler, and a live Web UI—without requiring a separate workflow engine.

It is installed from a local tarball, never from a registry. Its host row is `agent-teams-enhanced` and its state lives in `.agent-teams-enhanced`, so it cannot share a process with the upstream `agent-teams` row. See [ENHANCED.md](./ENHANCED.md) for what the fork changes and how to install it.

<p align="center">
  <img src="./assets/readme/workspace.png" width="100%" alt="AgentTeams native workspace with members, task dependencies, and progress">
</p>

## Releases

This build is `0.1.30-enhanced.31` ([release notes](./release-notes/v0.1.30-enhanced.31.md)), labeling the execution guard that applies member tool policies to tools registered in the member's own scope, closing the allow-list bypass found with `cua_run_code`; the existing build stamp still makes `agent_teams_status` report which plugin version is actually loaded and when it was built: the local fork layer over the upstream [v0.1.30 release notes](./release-notes/v0.1.30.md), which restored plugin activation on Harness `0.2.2-rc.2`, adapted member creation and messaging, and stopped duplicate completion wakeups. The recommended host remains Harness `0.2.1-rc.2`, an RC. See the [tested matrix](./compatibility.json).

The fork adds an activation guard, a generated host patch that disables the upstream row, five merged team templates, and a wrapper identity that names this build. [ENHANCED.md](./ENHANCED.md) records each change and the evidence behind it. There is no upstream release channel for this version: it is distributed as a tarball, and its `dist-tag` is `next` if one is ever needed.

## Why AgentTeams?

| Capability | What it changes |
| --- | --- |
| **Captain-led delegation** | The current session creates the team, assigns roles, and consolidates the final result. |
| **Durable members** | Members are continuable DSH sub-agents that can be woken for focused follow-up turns. |
| **Dependency-aware tasks** | Tasks move through explicit states and cannot be claimed before their dependencies finish. |
| **Automatic reuse and safe takeover** | Idle members claim the next ready task; reassignment revokes stale attempts before new work starts, and cold recovery retries stranded open attempts. |
| **Direct messaging** | Members send durable mailbox messages directly to teammates or the captain—no relay required. |
| **Live activity panel** | The Web UI combines segmented progress, a collapsible roster, and an interactive task DAG; running tasks show the member's model, and completed archives retain their full member and task history. |
| **Plan before execution** | Normal `/agent-teams` runs stage an unspawned roster and DAG first. The Web panel uses the host model catalog for member routes. Returning to chat stops the planning turn, asks what should change, and revises the same draft; discarding archives the draft, aborts the turn, and explicitly prevents automatic recreation. Only **Approve & Run** enables scheduling; each member starts with its first ready task. |
| **Quality gates** | Opt-in quality tasks support requirements → implementation → verification → review → integration contracts, automatic repair/re-review, and explicit resume. Scope control is a completion-time audit, not host write interception. See [docs/quality-gates.md](./docs/quality-gates.md). |

The conversation card and activity panel use Harness's official locale service. They follow live language changes between English and Simplified Chinese—including status labels, dynamic summaries, controls, archive markers, and accessibility text—without a page reload or a separate plugin setting.

## Install and choose versions

**Recommended pair: DeepSeek Harness `0.2.1-rc.2` + `@local/dsh-agent-teams-enhanced@0.1.30-enhanced.31`. The host remains an RC.**

| Use case | DeepSeek Harness | AgentTeams enhanced build |
| --- | --- | --- |
| **Recommended** | **`0.2.1-rc.2`** | **`0.1.30-enhanced.31`** |
| Preview host | `0.2.2-rc.2`, `0.2.2-rc.1`, `0.2.1-rc.3` | `0.1.30-enhanced.31` |
| Previous recommended RC | `0.2.1-rc.1`, `0.2.0-rc.2`, `0.1.7-rc.2` | `0.1.30-enhanced.31` |
| Legacy RC | `0.1.5-rc.1`, `0.1.5-rc.2`, `0.1.5-rc.3` | `0.1.30-enhanced.31` |
| Retaining an older RC | `0.1.2-rc.1` | `0.1.30-enhanced.31` |
| Developer Alpha testing | `0.1.2-alpha.5` | `0.1.30-enhanced.31` |
| Retaining an older Alpha | `0.1.2-alpha.2` | `0.1.30-enhanced.31` |
| Other installable hosts | At or above `0.1.2-alpha.2` | `0.1.30-enhanced.31` |

CI verifies the exact hosts listed above the last row. The installer accepts other hosts at or above the minimum version. The fork layer is verified offline against those hosts only; no desktop installation has been run for this build.

### Install the tarball

The package is `private: true` and is not published to any registry. Build the tarball, then install that file into the profile you want to use:

```sh
pnpm build
pnpm pack
dsh plugin --profile web add ./local-dsh-agent-teams-enhanced-0.1.30-enhanced.31.tgz
```

Replace `web` with your active CLI profile. **Stop and restart that profile's Harness process, then refresh the browser.** Installing the plugin does not upgrade Harness; the host and plugin have independent `latest` channels.

The tarball carries the merged `cordis.patch.yml`, which disables the upstream `agent-teams` row and inserts `agent-teams-enhanced` in its place. If the upstream bundle is still enabled, the guard described in [ENHANCED.md](./ENHANCED.md) refuses to mount and names the conflicting row instead of starting a second copy of the same team tools.

### Install into a profile on this machine

A profile resolves the plugin through its own `package.json`, so there are two different routes depending on whether you are installing a release tarball or iterating on this checkout.

**Route 1: release tarball.**

```sh
pnpm build
pnpm pack
dsh plugin --profile desktop add ./local-dsh-agent-teams-enhanced-0.1.30-enhanced.31.tgz
```

- `--profile` is a profile name under `~/.dsh/profiles/` (`desktop`, `web`, `headless`, …), never a path.
- Copy the tarball name from the `pnpm pack` output instead of typing the version by hand. A stale number makes `dsh plugin add` fail with `ENOENT` on a file that `pnpm pack` never wrote.
- Restart that profile's Harness process (for the desktop app: quit it and start it again), then refresh the browser. Plugin code loads at process start, so a browser refresh on its own keeps running the old server bundle.
- The package is `private: true` with no registry entry, so `dsh plugin add` must receive the tarball path. A bare `@local/dsh-agent-teams-enhanced` fails.

**Route 2: linked candidate directory (what this machine uses).**

The desktop profile here does not install a tarball; it links to an unpacked package:

| Where | Value |
| --- | --- |
| Profile dependency | `"@local/dsh-agent-teams-enhanced": "link:D:/dsh-data/_agent-teams-candidate/pkg/package"` |
| `profiles/desktop/node_modules/@local/dsh-agent-teams-enhanced` | junction to `D:\dsh-data\_agent-teams-candidate\pkg\package` |

That route exists for iterating without packing: copy the rebuilt `lib/`, `assets/`, `templates/` and `release-notes/` over the candidate package, then trigger a plugin reload. Two things to watch:

- Overwriting a linked directory bypasses `dsh plugin add` completely, so nothing in the profile records that the code changed. Compare SHA-256 of the files you replaced against the checkout before claiming the install happened — a `robocopy` that silently copied zero files still exits 0.
- Reload logs land in `~/.dsh/unlag-reload.log` (`served N plugins at <build>` … `interface rebuilt`). A reload that reports the old plugin count means the copy did not reach the directory the profile resolves.

Neither route upgrades Harness. The host and the plugin have independent `latest` channels; see the [maintenance guide](./docs/maintenance-workflow.md) for host-side steps.

### Desktop app

In the app sidebar, open **Plugins → Add plugin** and point it at the same tarball path. The desktop app supplies its own Harness core and package manager, so an ordinary standalone CLI cannot manage its profile. Check the embedded core against the compatibility list before installing.

Install it, then choose **Enable now**. If the host asks for a restart, restart the desktop app. Do not disable compatibility checks to install the plugin.

Harness `0.2.1-rc.2` is the exact target of this build; its RC status is unchanged. The earlier source-only `0.2.0` prediction is no longer a support declaration. See the [release migration evidence](./docs/harness-0.2.1-rc.2/README.md).

### CLI / Web: 1. Install DeepSeek Harness

```sh
npm install --global @deepseek-ai/dsh
dsh --version
```

The command selects the host's npm `latest`; check `dsh --version` against the support matrix after upgrading. Alpha is opt-in: select an exact Alpha version from the table and lock all host dependencies as described in the [maintenance guide](./docs/maintenance-workflow.md).

### CLI / Web: 2. Install the enhanced AgentTeams build

See [Install the tarball](#install-the-tarball) above. A bare package name is never correct here: `@local/dsh-agent-teams-enhanced` has no registry entry, so `dsh plugin add` must receive the tarball path.

The checkout still ships the verified server, client, and type build outputs in `lib/` so an installation does not need a `prepare` hook or build-script approval. Source maintainers must run `pnpm build` (and then `node scripts/cordis-patch.mjs` when the templates or manifest change) and commit the updated outputs and patch. For a manually cloned checkout, run `pnpm install --frozen-lockfile` and `pnpm build` after pulling, then restart the corresponding Harness process. See the [maintenance guide](./docs/maintenance-workflow.md).

> For `0.1.0-*` / `0.1.1-*` hosts older than `0.1.2-alpha.2`, keep a working pair and follow the [older-version and diagnostic guide](./docs/maintenance-workflow.md).

See the full [compatibility matrix](./compatibility.json), [source installation and Alpha testing guide](./docs/maintenance-workflow.md), and [verification coverage and platform limits](./docs/maintenance-2026-09-06/release/README.md).

Then ask for a team directly:

> Use AgentTeams to review the commits after v0.5.3 from performance, security, and product perspectives. Return one consolidated report.

## View teams in the workspace

Click **View team** in the current chat header or the team card below a reply to open the native **Team collaboration** tab. The entry belongs to its chat, rather than the general workspace start page.

Team and task content starts immediately: wide panes use columns and narrow panes stack them. Select a task to locate its owner; member icons open their conversations. Closing the tab does not stop the team, and its chat can reopen it. Completed teams retain their archives. Older hosts keep the activity panel.

## How it works

1. For a request to use AgentTeams, the captain follows the core protocol already in its system instructions. It continues an existing team and uses `agent_teams_status` when current state needs checking. When no team exists, the goal becomes a staged plan for review.
2. The captain adds role-specific members backed by continuable sub-agents.
3. The goal becomes tasks with owners and explicit dependencies.
4. The shared scheduler uses real `running / idle / ready` state to atomically claim one ready task per idle member and wake it. An interrupted resident attempt stays parked and can resume through a direct message without losing its capability; after a cold process restart, the scheduler retries stranded open work with a fresh attempt.
5. Members update with the current `attempt_id`; reassignment or captain takeover revokes the old attempt and waits for the old worker to quiesce before a new attempt starts.
6. The captain presents the combined result, then archives the complete team record.

Team state is stored under `<workspace>/.agent-teams-enhanced/`; the Web panel reads that disk truth and combines it with live sub-agent activity. The fork never reads or writes the upstream `.agent-teams/` directory.

Member creation is zero-interaction by default: a member on the captain's current LLM route snapshots that provider, model, and reasoning effort, while a member on a requested alternative route snapshots the target model's default effort; later continuations restore the resolved snapshot. Only an explicit heterogeneous-team request (for example, “backend on provider A/model X, frontend on provider B/model Y”) supplies a member-specific `provider` + `model`; there is no per-member model or reasoning prompt.

Captain sessions keep the concise core protocol and 23 team tools from their first request. All business tools are directly available; no loading tool or extra activation call is needed. Configured profiles retain their bounded directory in the fixed system prompt. Creating, approving, continuing or ending a team does not rewrite the system prompt or tool schemas. Core rules remain available after history compaction or discarded code-mode tool results. Members receive four team tools, fixed member instructions, and their ordinary coding/research tools. Web approval wakes the captain with a control message; later member reports wake it again. See the [fixed protocol and benchmark contract](./docs/progressive-loading.md).

## Slash command

No “use AgentTeams” phrasing required. The plugin registers the
closed-namespace `/agent-teams` host command, so the Web GUI slash menu shows
an `agent-teams` placeholder with an input hint: pick it (or type the
command), describe the goal, and press Enter.

```
/agent-teams research the pricing pages of three competitors
```

The command pipeline claims the line, then preserves that exact input as an
ordinary user follow-up so it remains visible in the main chat. The gesture
boundary adds the deterministic activation directive at pre-step, so the
first model request follows the staged planning protocol without a mandatory helper call. The invocation is also durably
logged (`command/run` / `command/done`).

Surfaces without command adjudication (for example the headless CLI) get the
same deterministic activation through a gesture boundary: any genuine user
message starting with `/agent-teams` activates the protocol for the rest of
the text. Mid-sentence mentions stay ordinary prose.

Historical panels require saved team state or archives. Sessions from early versions that deleted teams without retaining archives do not yet support reconstructing the full panel from logs.

## Configuration

Defaults work without extra setup; the generated patch already supplies the fork's own row and the five merged profiles. A trusted profile can override member behavior:

```yaml
- id: agent-teams-enhanced
  config:
    stateDir: .agent-teams-enhanced
    memberProvider: spawn
    memberModel: deepseek-v4
    memberMaxDepth: 0
    maxMembers: 8
    toolPolicies:
      researcher:
        allow: [read, glob, grep]
      implementer:
        deny: [web_search]
```

`memberMaxDepth` defaults to `0`: team members cannot create nested subagents. Set `1` to explicitly permit one descendant level; the limit also covers runtime/code-tool calls. Default members report through team messages only, avoiding duplicate native parent reports. Idle roster members make no model requests. Task assignments start distinct turns; coordination joins the nearest model step. Acceptance and consumption are tracked separately. Removal/archive drains the selected branch and its pending input before reporting success.

`toolPolicies` is owner configuration: reusable per-member tool policies keyed by id. A member *selects* one by id — `tool_policy` on `agent_teams_add_member`, a member row of an inline `plan`, or a profile member row. The Captain model can select a declared policy but can never submit raw allow/deny lists or invent one at runtime.

- `deny` hides the named global tools from that member's schemas and rejects their invocation. The execution guard applies the same deny name to tools registered in the member's own layer.
- `allow` keeps only the named global tools and permits them through the execution guard. The four coordination tools (`agent_teams_claim_task`, `agent_teams_update_task`, `agent_teams_send_message`, `agent_teams_status`) are always added to an allow list. Other tools registered in the member's own layer are denied at execution; the reserved `run_code` PTC transport remains usable because its nested tool calls pass through the same guard.
- The captain-only tool list is always denied and cannot be reopened by a policy; a policy may not deny a required coordination tool.
- Unknown ids, empty policies, and empty lists fail at mount or before a member is persisted.
- `agent_teams_status` shows the selected policy id per member; the complete resolved filter is kept in `team.json` for audit, and the child's durable descriptor reapplies it after a restart.
- An allow-list member fails setup on a host that does not provide `tools.guard`; inheriting a policy through a legacy member descriptor does not bypass the guard.
- Teams and members created without a policy keep their previous tool set and record shape. An empty `tool_policy` on `agent_teams_edit_plan` clears a staged member's policy.

This is tool visibility and invocation policy for the member session, including plugin-scoped tools. It is not an OS sandbox or an authorization boundary.

`memberProvider` is the sub-agent runtime backend (`spawn` / `fork`), not an LLM provider. Cross-LLM-provider routing uses the optional `provider` + `model` fields of `agent_teams_add_member`; `memberModel` is only a model default for all members. A member on the captain's current provider/model inherits the captain's reasoning effort, while a changed provider or model automatically uses the target model's default. To request a particular effort, pass the optional `reasoning_effort` field — one of the target model's supported effort ids, or `"default"` to force the model's own default.

`slashCommand: false` disables the deterministic `/agent-teams` activation surfaces (slash command and gesture boundary), leaving the natural-language trigger as the only entry point.

## Boundaries

- One captain leads one active team at a time.
- Idle members with no open task are automatically reused for ready work. An idle member that still owns an open attempt is parked until messaged or explicitly reassigned; messages that cannot be delivered live remain durable and are retried at a later status boundary.
- State is file-backed and serialized within one DSH process; concurrent processes editing the same team are not coordinated.
- The activity panel reports persisted state as-is. Models may occasionally finish work without performing the expected task-state update.

See [docs/usage.md](./docs/usage.md) for the full tool reference, state model, Web UI behavior, configuration, and known limits.

## Plugin development Skill

Community upgrade, audit, benchmark, testing and release skills are vendored with a pinned source revision. See [skills/README.md](./skills/README.md) for local rules and [CONTRIBUTING.md](./CONTRIBUTING.md) for the contribution workflow.

The repository also ships the open Agent Skills package [`dsh-plugin-development`](./skills/dsh-plugin-development/SKILL.md):

```sh
npx skills add NanmiCoder/dsh-agent-teams --skill dsh-plugin-development
```

## Documentation

| Guide | Covers |
| --- | --- |
| [Fork notes](./ENHANCED.md) | What this build changes, how to install it, and the evidence behind each claim |
| [Usage](./docs/usage.md) | Architecture, UI behavior, tools, configuration, limits, and validation |
| [Verification](./docs/verification-guide.md) | Offline, composition, real e2e, and GUI verification |
| [Plugin development](./docs/developing-dsh-plugins.md) | Human-readable guide built from this plugin |
| [README writing](./docs/readme-writing-guide.md) | Repository documentation conventions |

## Development

```sh
pnpm install
pnpm build
pnpm verify
```

## Named multi-role profiles

Configure one or more complete team profiles in `cordis.patch.yml`. A profile always supplies the roster (independent provider/model/role/reasoning effort). Set `taskPlanning: captain` when the Captain should derive the DAG from the user's goal; omit it or set `taskPlanning: seed` to keep a fixed template workflow:

```yaml
profiles:
  demo-delivery:
    description: Ship a small feature
    protocol: Discuss requirements, review, test, then prepare release; do not deploy automatically.
    members:
      - name: analyst
        model: gpt-5.6-sol
        role: Analyze requirements
      - name: implementer
        model: gpt-5.6-terra
        role: Implement the approved solution
    tasks:
      - id: requirements
        subject: Requirements discussion
        assignee: analyst
      - id: implementation
        subject: Implement solution
        assignee: implementer
        dependencies: [requirements]
```

Use an explicit profile flag: `/agent-teams --profile demo-delivery implement the feature`. The first ordinary token is never treated as an implicit profile. Normal command runs call `agent_teams_create({ profile, approval: "required" })`: the roster and seed/Captain-designed DAG remain staged, no child session is created, and no task is claimed. Edit the plan in the activity panel using the host model catalog, return to chat so the Captain asks what to revise and then atomically updates the same draft, discard it, or click **Approve & Run**. Return/discard actions cancel any planning turn still running; discard also parks model-facing context that forbids silently creating a replacement team. Approval resolves the final provider/model/reasoning choices, commits the roster, and creates each member session only when its first task is ready. A running team is stopped from its own panel header through a confirmation dialog rather than from the composer. Direct tool clients may pass `approval: "automatic"` for the legacy immediate path. Failed review/test tasks do not unlock downstream work; automatic repair/review tasks do not depend on the failed review.

## License

[MIT](./LICENSE)
