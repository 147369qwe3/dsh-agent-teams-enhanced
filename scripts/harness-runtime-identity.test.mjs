/**
 * Identity adaptation for the real-host runtime lab.
 *
 * A renamed fork (own package name, host row, state directory, route prefix)
 * must be drivable by the same scenarios, and the resulting profile must prove
 * it targets that fork rather than re-running the upstream plugin. Every
 * assertion here is offline: no host, no network, no installation.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { normalizePluginIdentity, UPSTREAM_IDENTITY, packageDirectory, profilePackageDirectory, pluginRoute, describeIdentity, readIdentityFile, yamlScalar, patchEntry, IDENTITY_FILE } from './harness-runtime-identity.mjs';
import { runRuntimeScenarios, resolveIdentity } from './harness-runtime-scenarios.mjs';
import { compareInstalled, readArtifact } from './harness-runtime-artifact.mjs';
import { deriveIdentity } from './plugin-identity.mjs';
import { fixtureIdentity, teamFile, archivedTeamFile, pluginRoute as fixturePluginRoute } from './fixtures/harness-runtime-identity.mjs';
import { packTarball } from './fixtures/tarball.mjs';

const ENHANCED = Object.freeze({
    packageName: '@local/dsh-agent-teams-enhanced',
    rowId: 'agent-teams-enhanced',
    stateDir: '.agent-teams-enhanced',
    routePrefix: 'dsh-agent-teams-enhanced',
    usageSection: 'agent-teams:usage',
    commandName: 'agent-teams',
});

/** The host ships `yaml`; resolving through it keeps this package dependency-free. */
function yamlParser() {
    const hostRequire = createRequire(createRequire(new URL('../package.json', import.meta.url)).resolve('@deepseek-ai/dsh/package.json'));
    return hostRequire('yaml');
}

function temp(t) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'runtime-identity-')));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    return root;
}

test('an omitted identity keeps the upstream release exactly', () => {
    assert.deepEqual(normalizePluginIdentity({}), UPSTREAM_IDENTITY);
    assert.equal(resolveIdentity(undefined), UPSTREAM_IDENTITY);
    assert.equal(packageDirectory('/rt', UPSTREAM_IDENTITY), join('/rt', 'node_modules', '@nanmicoder', 'dsh-agent-teams'));
    assert.equal(pluginRoute(UPSTREAM_IDENTITY, 'state'), '/plugins/dsh-agent-teams/state');
});

test('a renamed fork must move both the row id and the state directory away from upstream', () => {
    assert.deepEqual(normalizePluginIdentity(ENHANCED), ENHANCED);
    // Either upstream coordinate is unsafe on its own: the same row would mount
    // beside the original plugin, the same directory would read and rewrite the
    // original plugin's teams. Both are rejected, not just the combination.
    assert.throws(() => normalizePluginIdentity({ packageName: '@local/dsh-agent-teams-enhanced', rowId: 'agent-teams', stateDir: '.agent-teams-enhanced' }),
        /must change rowId/u);
    assert.throws(() => normalizePluginIdentity({ packageName: '@local/dsh-agent-teams-enhanced', rowId: 'agent-teams-enhanced', stateDir: '.agent-teams' }),
        /must change stateDir/u);
    assert.throws(() => normalizePluginIdentity({ packageName: '@local/dsh-agent-teams-enhanced', rowId: 'agent-teams', stateDir: '.agent-teams' }),
        /must change rowId/u);
});

test('identity values that could escape the workspace, name another package or break YAML are rejected', () => {
    const cases = [
        [{ packageName: 'Agent Teams' }, /lowercase npm name/],
        [{ packageName: '@Local/pkg' }, /lowercase npm name/],
        [{ packageName: '@local/' }, /lowercase npm name/],
        [{ rowId: 'agent teams' }, /rowId/],
        [{ rowId: 'agent-teams\n- insert:' }, /rowId/],
        [{ rowId: 'a:b' }, /rowId/],
        [{ rowId: '' }, /rowId/],
        [{ stateDir: '/abs' }, /not absolute/],
        [{ stateDir: '\\\\server\\share' }, /not absolute/],
        [{ stateDir: 'C:/abs' }, /must not contain ':'/],
        [{ stateDir: 'a\\b' }, /forward slashes, not backslashes/],
        // A colon is rejected anywhere, not just as a drive prefix: Windows would
        // read `a:b.c` as an NTFS alternate data stream, and the drive test alone
        // let that through.
        [{ stateDir: 'a:b.c' }, /must not contain ':'/],
        [{ stateDir: '.hidden:stream' }, /must not contain ':'/],
        [{ stateDir: '../escape' }, /must not contain empty/],
        [{ stateDir: 'a//b' }, /must not contain empty/],
        [{ stateDir: 'a\n- insert: x' }, /must not contain ':'/],
        [{ stateDir: 'a :b' }, /must not contain ':'|stateDir segment/],
        [{ stateDir: '' }, /non-empty relative path/],
        [{ routePrefix: 'a/b' }, /routePrefix/],
        [{ usageSection: 'two words' }, /usageSection/],
        [{ unexpected: 'x' }, /unknown field/],
        [null, /expected an object/],
        [[] , /expected an object/],
    ];
    for (const [input, pattern] of cases)
        assert.throws(() => normalizePluginIdentity(input), pattern, JSON.stringify(input));
});

test('a case-variant of the upstream state directory is the same directory and is rejected', () => {
    // NTFS and APFS resolve `.AGENT-TEAMS` to the upstream `.agent-teams`, so an
    // exact-string comparison against upstream would accept a fork that reads and
    // rewrites the original plugin's teams. The grammar itself is lowercase-only.
    for (const stateDir of ['.AGENT-TEAMS', '.agEnt-teams', '.Agent-Teams', '.Agent-Teams/', '.agent-teams-EnhanceD', 'AgentTeams', '.agent-Teams/sub'])
        assert.throws(() => normalizePluginIdentity({ packageName: ENHANCED.packageName, rowId: ENHANCED.rowId, stateDir }),
            /stateDir segment must be lowercase/u, stateDir);
    // The same alias reaches the fork check through the grammar, not a case fold:
    // the error names the segment, so an uppercase upstream spelling never gets as
    // far as the comparison.
    assert.throws(() => normalizePluginIdentity({ packageName: ENHANCED.packageName, rowId: ENHANCED.rowId, stateDir: '.AGENT-TEAMS' }),
        /stateDir segment/u);
    // A legitimate lowercase sibling still passes, including nested segments.
    for (const stateDir of ['.agent-teams-enhanced', '.agent-teams-enhanced/nested', 'agent-teams-enhanced'])
        assert.equal(normalizePluginIdentity({ packageName: ENHANCED.packageName, rowId: ENHANCED.rowId, stateDir }).stateDir, stateDir);
    // Trailing-slash and dot-prefixed spellings of upstream are rejected too.
    for (const stateDir of ['./.agent-teams/', '.agent-teams/', '.agent-teams/./x'])
        assert.throws(() => normalizePluginIdentity({ packageName: ENHANCED.packageName, rowId: ENHANCED.rowId, stateDir }),
            /must not contain empty/u, stateDir);
});

test('route, package and state paths follow the identity', () => {
    assert.equal(pluginRoute(ENHANCED, '/state'), '/plugins/dsh-agent-teams-enhanced/state');
    assert.equal(packageDirectory('/rt', ENHANCED), join('/rt', 'node_modules', '@local', 'dsh-agent-teams-enhanced'));
    assert.equal(profilePackageDirectory('/home', 'headless', ENHANCED),
        join('/home', 'profiles', 'headless', 'node_modules', '@local', 'dsh-agent-teams-enhanced'));
    assert.equal(describeIdentity(ENHANCED), '@local/dsh-agent-teams-enhanced row=agent-teams-enhanced stateDir=.agent-teams-enhanced route=/plugins/dsh-agent-teams-enhanced');
});

test('emitted YAML reparses to exactly the identity values', () => {
    // No identity field may contain a colon (see the grammar tests above), so the
    // quoting here is defence in depth rather than the only thing keeping `a:b`
    // parseable. `patchEntry` is still asserted to quote every scalar, because a
    // future field could widen the grammar and the YAML layer must not depend on
    // the character set staying narrow.
    const parsed = yamlParser().parse(patchEntry('agent-teams-enhanced', { stateDir: '.agent-teams-enhanced', nested: 'x' }));
    assert.deepEqual(parsed, [{ id: 'agent-teams-enhanced', config: { stateDir: '.agent-teams-enhanced', nested: 'x' } }]);
    assert.equal(yamlScalar('.agent-teams-enhanced'), '".agent-teams-enhanced"');
    assert.equal(yamlScalar('a:b.c'), '"a:b.c"');
    for (const unsafe of ['a\nb', 'a b', 'a\tb', 'a\u2028b', 'a\u0000b'])
        assert.throws(() => yamlScalar(unsafe), /refusing to serialize/u, JSON.stringify(unsafe));
    // A value that reaches `patchEntry` without passing the grammar still cannot
    // start a new YAML row, because the scalar is refused before it is emitted.
    assert.throws(() => patchEntry('ok', { stateDir: '.agent-teams\n- insert: x' }), /refusing to serialize/u);
});

test('fixtures fall back to upstream with no env, and only read the identity file beside them', (t) => {
    const root = temp(t);
    assert.deepEqual(fixtureIdentity({}), UPSTREAM_IDENTITY);
    assert.deepEqual(fixtureIdentity({ LAB_IDENTITY: '' }), UPSTREAM_IDENTITY);
    writeFileSync(join(root, IDENTITY_FILE), JSON.stringify(ENHANCED));
    assert.deepEqual(fixtureIdentity({ LAB_IDENTITY: IDENTITY_FILE }, root), ENHANCED);
    assert.deepEqual(fixtureIdentity({ LAB_IDENTITY: join(root, IDENTITY_FILE) }, root), ENHANCED);
    // The copied fixture merges over upstream defaults, so a partial file still
    // describes a complete identity instead of undefined paths.
    const partial = join(root, 'partial');
    mkdirSync(partial);
    writeFileSync(join(partial, IDENTITY_FILE), JSON.stringify({ stateDir: '.agent-teams-x' }));
    assert.deepEqual(fixtureIdentity({ LAB_IDENTITY: IDENTITY_FILE }, partial),
        { ...UPSTREAM_IDENTITY, stateDir: '.agent-teams-x' });
    assert.deepEqual(readIdentityFile(join(root, IDENTITY_FILE)), ENHANCED);
    // A profile that copies the fixture but not its identity file must not be
    // able to reach outside its own directory.
    for (const escape of ['../escape.json', '../../outside/lab-identity.json', join(root, 'elsewhere.json'), 'lab-identity.json/../x.json', '/etc/lab-identity.json'])
        assert.throws(() => fixtureIdentity({ LAB_IDENTITY: escape }, root), /beside the fixture/u, escape);
    writeFileSync(join(root, 'elsewhere.json'), JSON.stringify(ENHANCED));
    assert.throws(() => fixtureIdentity({ LAB_IDENTITY: 'elsewhere.json' }, root), /beside the fixture/u);
    assert.equal(teamFile('/w', ENHANCED, 'demo'), join('/w', '.agent-teams-enhanced', 'demo', 'team.json'));
    assert.equal(archivedTeamFile('/w', ENHANCED, 'demo'), join('/w', '.agent-teams-enhanced', 'archive', 'demo', 'team.json'));
    assert.equal(fixturePluginRoute(ENHANCED, 'plan'), '/plugins/dsh-agent-teams-enhanced/plan');
});

/** Build a prepared runtime directory whose plugin package is a stub manifest. */
function preparedRuntime(root, identity) {
    const runtime = join(root, 'runtime');
    const directory = packageDirectory(runtime, identity);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: identity.packageName, version: '0.1.30-enhanced.1' }));
    mkdirSync(join(runtime, 'node_modules/@deepseek-ai'), { recursive: true });
    return runtime;
}

/** Capture what the scenario builder hands to the host command. */
function recordingCommand() {
    const calls = [];
    return {
        calls,
        async command(argv, cwd, env, label) {
            calls.push({ argv, cwd, env, label });
            return { code: 0, signal: null, timedOut: false, stdout: '', stderr: '' };
        },
    };
}

test('a renamed fork scenario targets its own package, row, state directory and identity file', async (t) => {
    const root = temp(t);
    const runtime = preparedRuntime(root, ENHANCED);
    const report = join(root, 'report');
    const recorder = recordingCommand();
    const runs = await runRuntimeScenarios({
        report, runtime, command: recorder.command,
        environment: extra => extra,
        selectedScenarios: ['fallback'], identity: ENHANCED,
    });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].scenario, 'fallback');
    assert.equal(runs[0].passed, false, 'an unexecuted fixture cannot be reported as passed');

    const profile = join(report, 'fallback/home/profiles/headless');
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'));
    assert.deepEqual(manifest.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', ENHANCED.packageName]);

    // The written patch must parse as YAML and resolve to the fork's row and
    // state directory: an identity that only *looks* interpolated is the failure
    // mode that let a fork silently mount the upstream row.
    const patch = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8');
    const entries = yamlParser().parse(patch);
    const row = entries.find(entry => entry?.id === ENHANCED.rowId);
    assert.deepEqual(row?.config?.stateDir, '.agent-teams-enhanced');
    assert.equal(entries.some(entry => entry?.id === UPSTREAM_IDENTITY.rowId), false, 'the upstream row must not be configured');
    assert.equal(entries.some(entry => entry?.config?.stateDir === '.agent-teams'), false, 'the upstream state directory must not be configured');
    // Exactly the inserts this scenario asks for: an injected `- insert:` line
    // would show up as an extra plugin row the host would mount.
    const inserted = entries.flatMap(entry => entry?.insert ?? []).map(entry => entry.id);
    assert.deepEqual(inserted, ['runtime-lab-fixture', 'runtime-lab-fallback'].filter(id => inserted.includes(id)));
    assert.ok(inserted.length <= 2, 'no unexpected plugin row may be inserted');

    const identityPath = join(profile, IDENTITY_FILE);
    assert.deepEqual(JSON.parse(readFileSync(identityPath, 'utf8')), ENHANCED);
    assert.equal(recorder.calls.length, 1);
    assert.equal(recorder.calls[0].env.LAB_IDENTITY, identityPath);
    assert.equal(existsSync(join(profile, 'fixture-identity.mjs')), true, 'fixtures need the identity helper beside them');

    // The linked package is the fork, and nothing links the upstream one.
    const linked = join(profile, 'node_modules/@local/dsh-agent-teams-enhanced/package.json');
    assert.equal(JSON.parse(readFileSync(linked, 'utf8')).name, ENHANCED.packageName);
    assert.equal(existsSync(join(profile, 'node_modules/@nanmicoder')), false);
});

test('the upstream identity still produces the historical profile untouched', async (t) => {
    const root = temp(t);
    const runtime = preparedRuntime(root, UPSTREAM_IDENTITY);
    const recorder = recordingCommand();
    await runRuntimeScenarios({
        report: join(root, 'report'), runtime, command: recorder.command,
        environment: extra => extra, selectedScenarios: ['fallback'], identity: undefined,
    });
    const profile = join(root, 'report/fallback/home/profiles/headless');
    const entries = yamlParser().parse(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8'));
    assert.deepEqual(entries.find(entry => entry?.id === UPSTREAM_IDENTITY.rowId)?.config?.stateDir, '.agent-teams');
    assert.equal(JSON.parse(readFileSync(join(profile, IDENTITY_FILE), 'utf8')).packageName, '@nanmicoder/dsh-agent-teams');
});

test('a fork run refuses a runtime that only contains the upstream package', async (t) => {
    const root = temp(t);
    const runtime = preparedRuntime(root, UPSTREAM_IDENTITY);
    const recorder = recordingCommand();
    await assert.rejects(runRuntimeScenarios({
        report: join(root, 'report'), runtime, command: recorder.command,
        environment: extra => extra, selectedScenarios: ['fallback'], identity: ENHANCED,
    }), /has no @local\/dsh-agent-teams-enhanced/u);
    assert.equal(recorder.calls.length, 0, 'nothing may be executed before the package is linked');
});

test('an invalid identity fails before any fixture runs', async (t) => {
    const root = temp(t);
    const runtime = preparedRuntime(root, ENHANCED);
    const recorder = recordingCommand();
    await assert.rejects(runRuntimeScenarios({
        report: join(root, 'report'), runtime, command: recorder.command,
        environment: extra => extra, selectedScenarios: ['fallback'],
        identity: { ...ENHANCED, stateDir: '../outside' },
    }), /must not contain empty/);
    assert.equal(recorder.calls.length, 0);
});

/** Run the real CLI entry; these cases must all fail before any npm access. */
function cli(args) {
    const script = fileURLToPath(new URL('./harness-runtime-verify.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 60000 });
    return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

const completeFork = [
    '--plugin-package-name', ENHANCED.packageName, '--plugin-row-id', ENHANCED.rowId,
    '--plugin-state-dir', ENHANCED.stateDir, '--plugin-route-prefix', ENHANCED.routePrefix,
    '--plugin-usage-section', ENHANCED.usageSection, '--plugin-command-name', ENHANCED.commandName,
];

test('new identity flags are parsed and validated before anything is installed', (t) => {
    const root = temp(t);
    const report = join(root, 'report');
    const base = ['--host-version', '0.2.2-rc.1', '--report-dir', report];
    // Every case below stops in argument/identity validation: no registry call
    // can run because that only happens after --prepare-only/--artifact parsing.
    const cases = [
        [['--plugin-package-name'], /Invalid argument/u],
        [['--plugin-package-name', '@Local/Pkg', ...base], /lowercase npm name/u],
        [['--plugin-package-name', '@local/x', '--plugin-row-id', 'agent-teams', '--plugin-state-dir', '.agent-teams', ...base],
            /must change rowId/u],
        [['--plugin-state-dir', '../escape', ...base], /must not contain empty/u],
        [['--plugin-usage-section', 'a b', ...base], /usageSection/u],
        [['--plugin-unknown', 'x', ...base], /Unknown or duplicate argument/u],
        [['--plugin-row-id', 'agent-teams-enhanced', '--plugin-row-id', 'agent-teams-enhanced', ...base], /Unknown or duplicate/u],
        // A renamed package must state every coordinate: a defaulted row id,
        // state directory, route, usage section or command would silently
        // target the upstream plugin and report evidence for a package that was
        // never exercised.
        [['--plugin-package-name', ENHANCED.packageName, '--plugin-row-id', ENHANCED.rowId, '--plugin-state-dir', ENHANCED.stateDir, ...base],
            /--plugin-route-prefix is required/u],
        [['--plugin-package-name', ENHANCED.packageName, '--plugin-row-id', ENHANCED.rowId, '--plugin-state-dir', ENHANCED.stateDir, '--plugin-route-prefix', ENHANCED.routePrefix, ...base],
            /--plugin-usage-section is required/u],
        [['--plugin-package-name', ENHANCED.packageName, '--plugin-row-id', ENHANCED.rowId, '--plugin-state-dir', ENHANCED.stateDir, '--plugin-route-prefix', ENHANCED.routePrefix, '--plugin-usage-section', ENHANCED.usageSection, ...base],
            /--plugin-command-name is required/u],
        // Valid identity, missing host version: the exact-version gate still runs.
        [[...completeFork, '--report-dir', report], /--host-version must be an exact version/u],
        [[...completeFork, '--host-version', 'latest', '--report-dir', report], /--host-version must be an exact version/u],
    ];
    for (const [args, pattern] of cases) {
        const result = cli(args);
        assert.notEqual(result.status, 0, `expected failure for ${args.join(' ')}`);
        assert.match(result.output, pattern, `${args.join(' ')}: ${result.output.slice(0, 400)}`);
    }
    assert.equal(existsSync(report), false, 'a rejected invocation must not create the report directory');
});

test('a runtime prepared for another plugin is refused instead of reused', (t) => {
    const root = temp(t);
    const runtime = join(root, 'runtime');
    mkdirSync(runtime, { recursive: true });
    // A complete dependency state means the runner skips the registry query and
    // reaches the ownership check below without any network access.
    writeFileSync(join(runtime, 'package.json'), JSON.stringify({
        name: 'agentteams-harness-runtime-test', version: '0.0.0', private: true, type: 'module',
        dependencies: { '@deepseek-ai/dsh': '0.2.2-rc.1', '@nanmicoder/dsh-agent-teams': 'file:upstream.tgz' },
    }));
    const result = cli(['--host-version', '0.2.2-rc.1', '--report-dir', join(root, 'report'), '--runtime-dir', runtime, ...completeFork]);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /was prepared for @nanmicoder\/dsh-agent-teams; use a new --runtime-dir/u);
    assert.equal(existsSync(join(runtime, 'node_modules')), false, 'the refused run must not install anything');
});

test('the identity of this checkout is derived from its own sources', () => {
    const identity = deriveIdentity(new URL('../', import.meta.url));
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(identity.packageName, pkg.name);
    // The route the client modules request and the row the patch mounts must
    // agree with what the derivation found; a release that renames either one
    // changes this test instead of leaving CI on a stale flag.
    assert.match(readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8'),
        new RegExp(`'/plugins/${identity.routePrefix}/state'`, 'u'));
    assert.match(readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8'),
        new RegExp(`stateDir: z\\.string\\(\\)\\.default\\('${identity.stateDir.replaceAll('.', '\\.')}'\\)`, 'u'));
    assert.match(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'),
        new RegExp(`- id: "${identity.rowId}"`, 'u'));
    assert.equal(identity.commandName, 'agent-teams');
    assert.equal(identity.usageSection, 'agent-teams:usage');
});

test('a packed candidate is compared with the installed tree by bytes, not by manifest fields', (t) => {
    const root = temp(t);
    const archive = join(root, 'candidate.tgz');
    const files = [
        { path: 'package.json', content: JSON.stringify({ name: ENHANCED.packageName, version: '0.1.30-enhanced.1' }) },
        { path: 'lib/index.js', content: 'export const name = "agent-teams-enhanced"\n' },
        { path: 'README.md', content: '# enhanced\n' },
    ];
    writeFileSync(archive, packTarball(files));
    assert.deepEqual([...readArtifact(archive).keys()].sort(), ['README.md', 'lib/index.js', 'package.json']);

    const installed = join(root, 'installed');
    for (const file of files) {
        const path = join(installed, file.path);
        mkdirSync(join(path, '..'), { recursive: true });
        writeFileSync(path, file.content);
    }
    assert.equal(compareInstalled(archive, installed).passed, true);

    // A same-name, same-version package from another build must fail.
    writeFileSync(join(installed, 'lib/index.js'), 'export const name = "agent-teams"\n');
    const changed = compareInstalled(archive, installed);
    assert.equal(changed.passed, false);
    assert.deepEqual(changed.changed, ['lib/index.js']);

    writeFileSync(join(installed, 'lib/index.js'), files[1].content);
    writeFileSync(join(installed, 'lib/extra.js'), '// not in the archive\n');
    assert.deepEqual(compareInstalled(archive, installed).extra, ['lib/extra.js']);

    rmSync(join(installed, 'README.md'));
    assert.deepEqual(compareInstalled(archive, installed).missing, ['README.md']);

    // An archive that smuggles a path outside `package/` is not a valid candidate.
    writeFileSync(join(root, 'escaping.tgz'), packTarball([{ path: '../escape.js', content: 'x' }]));
    assert.throws(() => readArtifact(join(root, 'escaping.tgz')), /escapes the package directory/u);
});
