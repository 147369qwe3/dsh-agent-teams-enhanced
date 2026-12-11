#!/usr/bin/env node
/** Real published Harness product-entry verification. Only the model is a fixture.
 * Usage: node scripts/harness-runtime-verify.mjs --host-version <exact>
 *   --artifact <package.tgz> --report-dir <isolated-directory>
 * Optional: --runtime-dir <already prepared directory> --prepare-only
 *   --plugin-package-name <npm name> --plugin-row-id <row> --plugin-state-dir <dir>
 *   --plugin-route-prefix <segment> --plugin-usage-section <name> --plugin-command-name <name>
 *
 * Without any `--plugin-*` flag the run targets the upstream release and proves
 * nothing about a renamed fork. A renamed fork must pass all of them so the lab
 * never mounts, links, or reads state from the upstream plugin by accident.
 */
import { runRuntimeScenarios, runtimeScenarios, runPluginInstallation } from './harness-runtime-scenarios.mjs';
import { inspectRuntimeCohort } from './harness-runtime-cohort.mjs';
import { normalizePluginIdentity, packageDirectory, profilePackageDirectory, UPSTREAM_IDENTITY, describeIdentity } from './harness-runtime-identity.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const identityFlags = {
    '--plugin-package-name': 'packageName',
    '--plugin-row-id': 'rowId',
    '--plugin-state-dir': 'stateDir',
    '--plugin-route-prefix': 'routePrefix',
    '--plugin-usage-section': 'usageSection',
    '--plugin-command-name': 'commandName',
};
const allowedFlags = new Set(['--host-version', '--artifact', '--report-dir', '--runtime-dir', '--scenario', '--prepare-only', ...Object.keys(identityFlags)]);
const flags = new Map();
for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (!allowedFlags.has(arg) || flags.has(arg)) throw Error('Unknown or duplicate argument ' + arg);
    if (arg === '--prepare-only')
        flags.set(arg, true);
    else if (arg.startsWith('--') && process.argv[i + 1])
        flags.set(arg, process.argv[++i]);
    else
        throw Error('Invalid argument ' + arg);
}
const identity = normalizePluginIdentity(Object.fromEntries(Object.entries(identityFlags)
    .filter(([flag]) => flags.has(flag))
    .map(([flag, field]) => [field, flags.get(flag)])));
// A renamed package must state *every* coordinate: a defaulted row id or route
// would silently target the upstream plugin, and the run would then report
// evidence for a package it never exercised.
if (identity.packageName !== UPSTREAM_IDENTITY.packageName)
    for (const [flag, field] of Object.entries(identityFlags))
        if (!flags.has(flag))
            throw Error(`${flag} is required when --plugin-package-name is not ${UPSTREAM_IDENTITY.packageName} (${field} would otherwise default to the upstream value)`);
const scenarios = runtimeScenarios;
if (flags.has('--scenario') && !scenarios.includes(flags.get('--scenario'))) throw Error('Unknown scenario');
const version = flags.get('--host-version');
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version))
    throw Error('--host-version must be an exact version');
if (!flags.has('--report-dir'))
    throw Error('--report-dir required');
const report = resolve(flags.get('--report-dir')), runtime = resolve(flags.get('--runtime-dir') ?? join(report, 'runtime'));
mkdirSync(report, { recursive: true });
mkdirSync(runtime, { recursive: true });
const registry = 'https://registry.npmjs.org';
const isDsh = name => /^@deepseek-ai\/dsh(?:-|$)/.test(name);
const json = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const userConfig = process.platform === 'win32' ? 'NUL' : '/dev/null';
// Native install scripts (koffi's cnoke, node-pty) need the Windows shell and
// profile directories. The fixture environment is deliberately minimal, so
// forward exactly the variables those builds read instead of the whole block.
const windowsEnvironment = process.platform === 'win32'
    ? Object.fromEntries(['LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'SYSTEMROOT', 'SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']
        .map(name => [name, process.env[name]]).filter(([, value]) => value !== undefined))
    : {};
// The DSH CLI installs plugins through an external pnpm. Pin the shim directory
// at the front of the fixture PATH so command lookups inside the spawned shell
// resolve the same package manager this runner already uses.
const packageManagerPath = process.platform === 'win32'
    ? [join(process.env.APPDATA ?? '', 'npm')].filter(existsSync).join(';')
    : dirname(process.execPath);
const fixturePath = packageManagerPath ? packageManagerPath + (process.platform === 'win32' ? ';' : ':') + process.env.PATH : process.env.PATH;
const environment = (extra = {}) => ({ PATH: fixturePath, LANG: process.env.LANG ?? 'en_US.UTF-8', HOME: join(report, 'user-home'), TMPDIR: join(report, 'tmp'), npm_config_userconfig: userConfig, npm_config_registry: registry, ...windowsEnvironment, ...extra });
mkdirSync(join(report, 'user-home'), { recursive: true });
mkdirSync(join(report, 'tmp'), { recursive: true });
/**
 * Windows resolves `npm` only through its `npm.cmd` shim: CreateProcess appends
 * `.exe` alone, and Node refuses to launch a batch file without a shell. Route
 * the package-manager invocation through the command interpreter so the runner
 * behaves the same on every host the matrix covers.
 */
function spawnTarget(argv) {
    if (process.platform !== 'win32' || !/^npm(?:\.cmd)?$/i.test(argv[0])) return [argv[0], argv.slice(1)];
    const quote = value => /[\s&|<>^()]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    const line = [argv[0], ...argv.slice(1)].map(quote).join(' ');
    return [process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', line], true];
}
async function command(argv, cwd, env, label, timeoutMs = 900000) {
    const [file, args, verbatim] = spawnTarget(argv);
    const child = spawn(file, args, {
        cwd, env, stdio: ['ignore', 'pipe', 'pipe'],
        ...verbatim === true ? { windowsVerbatimArguments: true } : {},
    });
    let stdout = '', stderr = '', timedOut = false;
    child.stdout.on('data', x => stdout += x);
    child.stderr.on('data', x => stderr += x);
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 5000).unref(); }, timeoutMs);
    const exit = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', (code, signal) => resolve({ code, signal })); });
    clearTimeout(timer);
    writeFileSync(join(report, label + '.stdout.log'), stdout);
    writeFileSync(join(report, label + '.stderr.log'), stderr);
    return { ...exit, timedOut, stdout, stderr };
}
const registryRetryDelaysMs = [2000, 8000, 20000];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
/**
 * A release run must report a product defect, not a registry hiccup. Retry
 * transport errors, 5xx and 429 with a short backoff; fail immediately on a
 * definitive answer (404, 401, identity mismatch), because retrying cannot make
 * a missing version appear. Every retry is logged so a shaky registry stays
 * visible in the job output instead of being silently smoothed over.
 */
async function exactMetadata(name) {
    const url = registry + '/' + encodeURIComponent(name) + '/' + version;
    for (let attempt = 0; ; attempt += 1) {
        const retryable = attempt < registryRetryDelaysMs.length;
        let response;
        try {
            response = await fetch(url, { signal: AbortSignal.timeout(60000) });
        }
        catch (error) {
            if (!retryable)
                throw error;
            console.error(`Registry request failed for ${name}@${version} (${error.message}); retry ${attempt + 1}/${registryRetryDelaysMs.length}`);
            await delay(registryRetryDelaysMs[attempt]);
            continue;
        }
        if (response.ok) {
            const pkg = await response.json();
            if (pkg.name !== name || pkg.version !== version)
                throw Error('Registry identity mismatch: ' + name);
            return pkg;
        }
        const transient = response.status >= 500 || response.status === 429;
        if (!transient || !retryable)
            throw Error(`Registry lacks coherent target ${name}@${version}: HTTP ${response.status}`);
        console.error(`Registry returned HTTP ${response.status} for ${name}@${version}; retry ${attempt + 1}/${registryRetryDelaysMs.length}`);
        await delay(registryRetryDelaysMs[attempt]);
    }
}
async function collectCohort() {
    const packages = new Map(), pending = new Set(['@deepseek-ai/dsh']);
    while (pending.size) {
        const batch = [...pending].filter(x => !packages.has(x)).slice(0, 16);
        if (!batch.length)
            break;
        for (const name of batch)
            pending.delete(name);
        const results = await Promise.all(batch.map(exactMetadata));
        for (const pkg of results) {
            packages.set(pkg.name, pkg);
            for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies }))
                if (isDsh(name) && !packages.has(name))
                    pending.add(name);
        }
    }
    return packages;
}
function verifyCohort() {
    const result = inspectRuntimeCohort(runtime, version);
    json(join(report, 'cohort.json'), result);
    return result;
}
const testFiles = Object.fromEntries(['compatibility.mjs', '../compatibility.json', 'harness-validation.mjs', 'harness-runtime-verify.mjs', 'harness-runtime-cohort.mjs', 'harness-runtime-scenarios.mjs', 'harness-runtime-identity.mjs', 'harness-runtime-artifact.mjs', 'plugin-identity.mjs', 'fixtures/harness-runtime-identity.mjs', 'fixtures/harness-runtime-llm.mjs', 'fixtures/harness-runtime-resume.mjs', 'fixtures/harness-runtime-idle.mjs', 'fixtures/harness-runtime-entry.mjs', 'fixtures/harness-runtime-web-approval.mjs', 'fixtures/harness-runtime-protocol.mjs', 'fixtures/harness-runtime-stability.mjs', 'fixtures/harness-runtime-tools.mjs', 'fixtures/tarball.mjs'].map(path => [path, hash(join(dirname(fileURLToPath(import.meta.url)), path))]));
let artifactSha;
const manifestPath = join(runtime, 'package.json');
let manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : undefined;
if (manifest && !['agentteams-harness-runtime-test', 'agentteams-harness-runtime-lab'].includes(manifest.name))
    throw Error('Runtime directory is not owned by this test; choose a fresh --runtime-dir');
// A runtime prepared for one plugin identity must not be reused for another:
// the previous dependency would stay installed and could be exercised instead.
const preparedPlugins = Object.keys(manifest?.dependencies ?? {}).filter(name => name !== '@deepseek-ai/dsh');
if (manifest && preparedPlugins.length > 0 && preparedPlugins.some(name => name !== identity.packageName))
    throw Error(`Runtime directory was prepared for ${preparedPlugins.join(', ')}; use a new --runtime-dir for ${identity.packageName}`);
if (manifest?.dependencies?.['@deepseek-ai/dsh'] !== version) {
    if (manifest)
        throw Error('Runtime directory belongs to a different dependency state; use a new directory');
    const cohort = await collectCohort();
    json(join(report, 'registry-cohort.json'), { capturedAt: new Date().toISOString(), registry, version, packages: [...cohort.values()].map(p => ({ name: p.name, version: p.version, gitHead: p.gitHead, dist: p.dist })) });
    manifest = { name: 'agentteams-harness-runtime-test', version: '0.0.0', private: true, type: 'module', dependencies: { '@deepseek-ai/dsh': version }, overrides: Object.fromEntries([...cohort.keys()].map(name => [name, version])) };
}
if (flags.has('--artifact')) {
    const artifact = resolve(flags.get('--artifact'));
    artifactSha = hash(artifact);
    const ownArtifact = join(report, 'artifact-' + artifactSha + '.tgz');
    copyFileSync(artifact, ownArtifact);
    manifest.dependencies[identity.packageName] = 'file:' + ownArtifact;
}
else if (!flags.has('--prepare-only'))
    throw Error('--artifact required unless --prepare-only');
json(manifestPath, manifest);
const install = await command(['npm', 'install', '--prefer-online', '--no-audit', '--no-fund', '--registry=' + registry, '--userconfig=' + userConfig], runtime, environment({ 'npm_config_cache': process.env.npm_config_cache ?? join(report, 'npm-cache') }), 'install');
if (install.code !== 0)
    throw Error('npm installation failed; see ' + join(report, 'install.stderr.log'));
const cohort = verifyCohort();
if (flags.has('--prepare-only')) {
    json(join(report, 'result.json'), { prepared: true, version, runtime, cohortCount: cohort.count, pluginIdentity: identity });
    console.log('Prepared ' + version + ' with ' + cohort.count + ' exact DSH packages for ' + describeIdentity(identity));
    process.exit(0);
}
const pluginPath = join(packageDirectory(runtime, identity), 'package.json');
if (!existsSync(pluginPath)) throw Error(`The prepared runtime has no ${identity.packageName}; a renamed fork must be installed under its own name (got ${identity.packageName})`);
const plugin = JSON.parse(readFileSync(pluginPath, 'utf8'));
if (plugin.name !== identity.packageName) throw Error(`Artifact package identity ${String(plugin.name)} does not match the requested ${identity.packageName}`);
const runs = await runRuntimeScenarios({ report, runtime, command, environment, selectedScenarios: flags.has('--scenario') ? [flags.get('--scenario')] : scenarios, identity });
// Exercise the same compatibility gate used by the plugin settings UI. Runtime
// fixtures alone link the package directly and cannot prove installation works.
runs.push(...await runPluginInstallation({ version, pluginVersion: plugin.version, artifact: flags.get('--artifact'), runtime, report, command, environment, identity }));
const passed = runs.every(x => x.passed);
json(join(report, 'result.json'), { passed, version, artifactSha256: artifactSha, pluginVersion: plugin.version, pluginIdentity: identity, renamedFork: identity.packageName !== UPSTREAM_IDENTITY.packageName, testFiles, node: process.version, platform: process.platform, arch: process.arch, cohortCount: cohort.count, runs, unverified: ['real provider APIs and credentials', 'browser interaction', 'other operating systems', 'native terminal execution', 'live user-data migration'] });
console.log(JSON.stringify({ passed, version, report, identity: describeIdentity(identity), runs }, null, 2));
process.exitCode = passed ? 0 : 1;
