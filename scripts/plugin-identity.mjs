#!/usr/bin/env node
/**
 * Derive this checkout's plugin identity from its own sources.
 *
 * The runtime verification used to be invoked with no identity at all, so a
 * renamed fork was either rejected or, worse, implicitly compared against the
 * upstream name. Hand-written `--plugin-*` flags in CI drift from the package
 * as soon as a release renames a row, and a stale flag hides exactly the
 * collision the flags exist to detect.
 *
 * Every field therefore comes from a file that ships in the package:
 *
 * - packageName: `package.json` `name`;
 * - rowId / stateDir: the exported constants in `scripts/cordis-patch.mjs`
 *   (the same values `cordis.patch.yml` is generated from);
 * - routePrefix: the `/plugins/<prefix>/state` route in `src/index.ts`;
 * - usageSection: the `…:usage` capabilities section in `src/capabilities.ts`;
 * - commandName: `AGENT_TEAMS_COMMAND` in `src/command.ts`.
 *
 * Each scan must find exactly one distinct value, otherwise the derivation
 * fails instead of guessing.
 *
 * CLI:
 *   node scripts/plugin-identity.mjs --json    # one JSON object
 *   node scripts/plugin-identity.mjs --lines   # alternating flag/value lines
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { FORK_ROW_ID, FORK_STATE_DIR } from './cordis-patch.mjs';
import { normalizePluginIdentity } from './harness-runtime-identity.mjs';

const FLAG_FIELDS = Object.freeze([
    ['--plugin-package-name', 'packageName'],
    ['--plugin-row-id', 'rowId'],
    ['--plugin-state-dir', 'stateDir'],
    ['--plugin-route-prefix', 'routePrefix'],
    ['--plugin-usage-section', 'usageSection'],
    ['--plugin-command-name', 'commandName'],
]);

const read = (root, path) => readFileSync(new URL(path, root), 'utf8');

/** Exactly one distinct match, or a failure that names the pattern. */
function only(text, pattern, label) {
    const values = new Set([...text.matchAll(pattern)].map(match => match[1]));
    if (values.size === 0) throw Error(`Cannot derive ${label}: ${pattern} did not match`);
    if (values.size > 1) throw Error(`Cannot derive ${label}: conflicting values ${[...values].join(', ')}`);
    return [...values][0];
}

/**
 * Identity of the package rooted at `root` (a directory URL with a trailing slash).
 * @returns {Readonly<{packageName: string, rowId: string, stateDir: string, routePrefix: string, usageSection: string, commandName: string}>}
 */
export function deriveIdentity(root) {
    const pkg = JSON.parse(read(root, 'package.json'));
    const index = read(root, 'src/index.ts');
    const capabilities = read(root, 'src/capabilities.ts');
    const command = read(root, 'src/command.ts');
    return normalizePluginIdentity({
        packageName: pkg.name,
        rowId: FORK_ROW_ID,
        stateDir: FORK_STATE_DIR,
        // The route is registered on the host as `/plugins/<prefix>/<action>`;
        // `state` is the route every client module already requests.
        routePrefix: only(index, /'\/plugins\/([A-Za-z0-9._-]+)\/state'/gu, 'the plugin route prefix'),
        usageSection: only(capabilities, /'([a-z0-9-]+:usage)'/gu, 'the capabilities section'),
        commandName: only(command, /AGENT_TEAMS_COMMAND\s*=\s*'([^']+)'/gu, 'the command name'),
    });
}

/** `['--plugin-package-name', '@acme/plugin', ...]`, ready to spread into argv. */
export function identityArguments(identity) {
    return FLAG_FIELDS.flatMap(([flag, field]) => {
        if (identity[field] === undefined) throw Error(`Identity is missing ${field}`);
        return [flag, identity[field]];
    });
}

/** Read the `--plugin-*` subset out of an argv (shared with the runners). */
export function parseIdentityArguments(argv) {
    const supplied = {};
    for (let index = 0; index < argv.length; index++) {
        const entry = FLAG_FIELDS.find(([flag]) => flag === argv[index]);
        if (!entry) continue;
        const value = argv[index + 1];
        if (value === undefined || value.startsWith('--')) throw Error(`Missing value for ${entry[0]}`);
        supplied[entry[1]] = value;
        index++;
    }
    return supplied;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const mode = process.argv[2] ?? '--json';
    const identity = deriveIdentity(new URL('../', import.meta.url));
    if (mode === '--json') console.log(JSON.stringify(identity, null, 2));
    else if (mode === '--lines') console.log(identityArguments(identity).join('\n'));
    else throw Error('Usage: node scripts/plugin-identity.mjs [--json|--lines]');
}
