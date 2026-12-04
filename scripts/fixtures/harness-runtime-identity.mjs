/** Canonical plugin identity: field grammar, normalization, path and YAML helpers.
 *
 * This file is the single source of truth. `scripts/harness-runtime-identity.mjs`
 * re-exports it, and the runtime runner copies this file verbatim into every
 * fixture profile as `fixture-identity.mjs`, so a fixture validates the lab
 * identity with exactly the same rules the runner used. It therefore imports
 * nothing but Node builtins: a copied fixture must resolve on its own.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const UPSTREAM_IDENTITY = Object.freeze({
    packageName: '@nanmicoder/dsh-agent-teams',
    rowId: 'agent-teams',
    stateDir: '.agent-teams',
    routePrefix: 'dsh-agent-teams',
    usageSection: 'agent-teams:usage',
    commandName: 'agent-teams',
});

export const IDENTITY_FIELDS = Object.freeze(Object.keys(UPSTREAM_IDENTITY));

/** File the runtime runner writes beside each fixture profile. */
export const IDENTITY_FILE = 'lab-identity.json';

// Deliberately narrow: every value is interpolated into YAML and used as a path
// segment, so punctuation that YAML, a shell or the filesystem treats specially
// is rejected instead of escaped.
const packageNamePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const segmentPattern = /^[a-z0-9][a-z0-9._-]*$/;
const usagePattern = /^[a-z0-9][a-z0-9._:-]*$/;
// A leading dot is allowed so the upstream `.agent-teams` and any hidden
// sibling keep working; `.` and `..` are rejected separately below.
//
// Lowercase only, deliberately. NTFS and APFS resolve `.AGENT-TEAMS` to the
// same directory as `.agent-teams`, so an uppercase spelling would pass an
// exact-string comparison against upstream and still let the fork read and
// rewrite the upstream teams. Rejecting uppercase closes that alias at the
// grammar instead of relying on a case-folded comparison somewhere else.
const stateSegmentPattern = /^[a-z0-9_.][a-z0-9._-]*$/;
// Control characters, line/paragraph separators and every space-like run would
// let a value end the current YAML scalar and start a new `- insert:` line.
// eslint-disable-next-line no-control-regex
const unsafeTextPattern = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]/u;

function identityError(message) {
    throw new Error('plugin identity: ' + message);
}

function exactSegment(value, label) {
    if (typeof value !== 'string' || value.trim() !== value || !segmentPattern.test(value))
        identityError(`${label} must be a lowercase path segment without spaces (got ${JSON.stringify(value)})`);
    return value;
}

/** A relative directory below the workspace: no leading "/", no drive, no "..". */
function relativeStateDir(value) {
    if (typeof value !== 'string' || value === '' || value.trim() !== value)
        identityError('stateDir must be a non-empty relative path');
    if (value.startsWith('/') || value.startsWith('\\'))
        identityError(`stateDir must be relative to the workspace, not absolute (got ${JSON.stringify(value)})`);
    // A colon is rejected on its own, not only as a drive prefix: Windows reads
    // `C:` as a drive and NTFS alternate data streams accept `name:stream`, so
    // `a:b.c` is not a harmless filename. This is why the message names the
    // colon instead of blaming the path separator.
    if (value.includes(':'))
        identityError(`stateDir must not contain ':' — Windows reads it as a drive prefix or an alternate data stream (got ${JSON.stringify(value)})`);
    if (value.includes('\\'))
        identityError(`stateDir must use forward slashes, not backslashes (got ${JSON.stringify(value)})`);
    const segments = value.split('/');
    if (segments.length > 8) identityError('stateDir must have at most 8 segments');
    for (const segment of segments) {
        if (segment === '' || segment === '.' || segment === '..')
            identityError(`stateDir must not contain empty, "." or ".." segments (got ${JSON.stringify(value)})`);
        if (!stateSegmentPattern.test(segment))
            identityError(`stateDir segment must be lowercase and match [a-z0-9_.][a-z0-9._-]* (got ${JSON.stringify(segment)}); NTFS and APFS treat an uppercase spelling as the same directory as its lowercase form`);
    }
    return value;
}

/** True when the identity describes a package that is not the upstream release. */
export function isRenamedPackage(identity) {
    return identity.packageName !== UPSTREAM_IDENTITY.packageName;
}

/** Fill omitted fields with the upstream values and reject anything unsafe. */
export function normalizePluginIdentity(input = {}) {
    if (input === null || typeof input !== 'object' || Array.isArray(input))
        identityError('expected an object of plugin identity fields');
    const unknown = Object.keys(input).filter(field => !IDENTITY_FIELDS.includes(field));
    if (unknown.length > 0) identityError('unknown field(s): ' + unknown.join(', '));
    const pick = (field) => input[field] === undefined ? UPSTREAM_IDENTITY[field] : input[field];
    const packageName = pick('packageName');
    if (typeof packageName !== 'string' || packageName.length > 214 || !packageNamePattern.test(packageName))
        identityError(`packageName must be a lowercase npm name (got ${JSON.stringify(packageName)})`);
    const usageSection = pick('usageSection');
    if (typeof usageSection !== 'string' || !usagePattern.test(usageSection))
        identityError(`usageSection must be a single section name (got ${JSON.stringify(usageSection)})`);
    const identity = {
        packageName,
        rowId: exactSegment(pick('rowId'), 'rowId'),
        stateDir: relativeStateDir(pick('stateDir')),
        routePrefix: exactSegment(pick('routePrefix'), 'routePrefix'),
        usageSection,
        commandName: exactSegment(pick('commandName'), 'commandName'),
    };
    // Sharing *either* upstream coordinate is unsafe on its own: the same row id
    // would mount beside the original plugin, and the same state directory would
    // read and rewrite the original plugin's teams. Both are rejected, not just
    // the combination.
    if (isRenamedPackage(identity) && identity.rowId === UPSTREAM_IDENTITY.rowId)
        identityError(`a renamed package must change rowId (upstream uses ${UPSTREAM_IDENTITY.rowId}) so it cannot mount beside the original plugin`);
    if (isRenamedPackage(identity) && identity.stateDir === UPSTREAM_IDENTITY.stateDir)
        identityError(`a renamed package must change stateDir (upstream uses ${UPSTREAM_IDENTITY.stateDir}) so it cannot read or rewrite the original plugin's teams`);
    return Object.freeze(identity);
}

/** `<root>/node_modules/<packageName>` */
export function packageDirectory(root, identity = UPSTREAM_IDENTITY) {
    return join(root, 'node_modules', identity.packageName);
}

/** `<home>/profiles/<profile>/node_modules/<packageName>` */
export function profilePackageDirectory(home, profileName, identity = UPSTREAM_IDENTITY) {
    return packageDirectory(join(home, 'profiles', profileName), identity);
}

/** Web route owned by the plugin, e.g. `/plugins/dsh-agent-teams/state`. */
export function pluginRoute(identity, suffix) {
    const tail = String(suffix).replace(/^\/+/u, '');
    if (tail === '') identityError('route suffix is required');
    return `/plugins/${identity.routePrefix}/${tail}`;
}

/** Double-quoted YAML scalar. Values are charset-checked anyway; quoting keeps
 *  the emitted block valid even if a future field widens the grammar. */
export function yamlScalar(value) {
    const text = String(value);
    if (unsafeTextPattern.test(text))
        identityError(`refusing to serialize ${JSON.stringify(text)} into YAML: control characters and whitespace are not allowed`);
    return '"' + text.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
}

/** One `- id:` / `config:` block, with every interpolated scalar quoted. */
export function patchEntry(rowId, config = {}) {
    const lines = ['- id: ' + yamlScalar(rowId)];
    const entries = Object.entries(config);
    if (entries.length > 0) {
        lines.push('  config:');
        for (const [key, value] of entries) {
            // Config keys are the host's own camelCase names, so this pattern is
            // wider than a path segment; values go through `yamlScalar`.
            if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) identityError('invalid config key ' + JSON.stringify(key));
            lines.push(`    ${key}: ` + (typeof value === 'string' ? yamlScalar(value) : String(value)));
        }
    }
    return lines.join('\n') + '\n';
}

/** Parse an identity document read from disk. */
export function parseIdentity(text) {
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        identityError('identity file is not valid JSON');
    }
    return normalizePluginIdentity(value);
}

export function readIdentityFile(path) {
    return parseIdentity(readFileSync(path, 'utf8'));
}

/** Fixture-side resolution, confined to the directory holding this file.
 *
 * The runner copies this module into the fixture profile and writes
 * `lab-identity.json` beside it, so the only accepted path is that sibling
 * file. A `LAB_IDENTITY` pointing anywhere else (a relative `../../` escape, an
 * absolute path, another profile) is rejected instead of followed.
 */
export function fixtureIdentity(env = process.env, baseDirectory = dirname(fileURLToPath(import.meta.url))) {
    const base = resolve(baseDirectory);
    const requested = env?.LAB_IDENTITY;
    if (requested === undefined || requested === '') return UPSTREAM_IDENTITY;
    if (typeof requested !== 'string') identityError('LAB_IDENTITY must be a path');
    const path = resolve(base, requested);
    if (dirname(path) !== base || path.slice(base.length + 1) !== IDENTITY_FILE)
        identityError(`LAB_IDENTITY must name ${IDENTITY_FILE} beside the fixture (got ${JSON.stringify(requested)})`);
    return readIdentityFile(path);
}

/** `<workspace>/<stateDir>/<team>/team.json` */
export function teamFile(cwd, identity, teamId = 'runtime-lab') {
    return join(cwd, identity.stateDir, teamId, 'team.json');
}

/** `<workspace>/<stateDir>/archive/<team>/team.json` */
export function archivedTeamFile(cwd, identity, teamId) {
    return join(cwd, identity.stateDir, 'archive', teamId, 'team.json');
}

export function describeIdentity(identity) {
    return `${identity.packageName} row=${identity.rowId} stateDir=${identity.stateDir} route=/plugins/${identity.routePrefix}`;
}
