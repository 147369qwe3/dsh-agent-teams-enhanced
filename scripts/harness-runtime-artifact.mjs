/** Byte-level identity of a packed tarball, plus the same view of an installed tree.
 *
 * `runPluginInstallation` used to accept an installation on `exit 0` plus a
 * `package.json` that carried the right name and version. A leftover directory,
 * a market-place that reinstalled a published tarball, or a package that only
 * copied the manifest all satisfied that. The only thing that proves the CLI
 * installed *this* artifact is comparing the installed files with the bytes in
 * the `.tgz`, so this module reads the archive itself: no `tar` dependency is
 * added, and a packed package is small enough to read in memory.
 *
 * Supported entries are the ones `pnpm pack`/`npm pack` emit: regular files,
 * directories, pax extended headers and GNU long names. Links and devices are
 * skipped — they carry no content to compare.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { gunzipSync } from 'node:zlib';

const digest = buffer => createHash('sha256').update(buffer).digest('hex');

/** NUL-terminated field as text. */
function text(buffer) {
    const end = buffer.indexOf(0);
    return (end === -1 ? buffer : buffer.subarray(0, end)).toString('utf8');
}

/** Octal size/count field; blank fields mean zero. */
function octal(buffer) {
    const value = text(buffer).replaceAll(' ', '').replaceAll('\0', '');
    if (value === '') return 0;
    if (!/^[0-7]+$/.test(value)) throw Error(`Unreadable tar field ${JSON.stringify(value)}`);
    return Number.parseInt(value, 8);
}

/** `path=...` out of a pax extended header body. */
function paxPath(body) {
    for (const line of body.toString('utf8').split('\n')) {
        const match = /^\d+ path=([\s\S]*)$/.exec(line);
        if (match) return match[1];
    }
    return undefined;
}

/**
 * Entries of a packed package, keyed by their path inside the archive with the
 * `package/` prefix removed.
 * @returns {Map<string, {size: number, sha256: string}>}
 */
export function readArtifact(archive) {
    const tar = gunzipSync(readFileSync(archive));
    const entries = new Map();
    let offset = 0;
    let pendingPath;
    while (offset + 512 <= tar.length) {
        const header = tar.subarray(offset, offset + 512);
        if (header.every(byte => byte === 0)) break;
        const size = octal(header.subarray(124, 136));
        const type = String.fromCharCode(header[156] === 0 ? 0x30 : header[156]);
        const dataStart = offset + 512;
        const body = tar.subarray(dataStart, dataStart + size);
        offset = dataStart + Math.ceil(size / 512) * 512;
        if (type === 'x') { pendingPath = paxPath(body) ?? pendingPath; continue; }
        if (type === 'L') { pendingPath = text(body); continue; }
        if (type !== '0') continue;
        const headerPath = text(header.subarray(0, 100));
        const prefix = text(header.subarray(345, 500));
        const path = pendingPath ?? (prefix === '' ? headerPath : prefix + '/' + headerPath);
        pendingPath = undefined;
        if (!path.startsWith('package/'))
            throw Error(`Packed entry ${JSON.stringify(path)} is outside the package/ prefix`);
        const key = path.slice('package/'.length);
        if (key === '' || key.startsWith('/') || key.split('/').some(segment => segment === '..' || segment === ''))
            throw Error(`Packed entry ${JSON.stringify(path)} escapes the package directory`);
        entries.set(key, { size, sha256: digest(body) });
    }
    if (entries.size === 0) throw Error(`Packed archive ${archive} has no regular files`);
    return entries;
}

/**
 * The same view of an installed package directory. Symbolic links are followed
 * because the package manager may install the real directory elsewhere.
 * @returns {Map<string, {size: number, sha256: string}>}
 */
export function readInstalled(directory) {
    const entries = new Map();
    const walk = (absolute, prefix) => {
        for (const name of readdirSync(absolute).sort()) {
            const path = join(absolute, name);
            const key = prefix === '' ? name : prefix + '/' + name;
            const stats = statSync(path);
            if (stats.isDirectory()) walk(path, key);
            else if (stats.isFile()) entries.set(key, { size: stats.size, sha256: digest(readFileSync(path)) });
        }
    };
    walk(directory, '');
    return entries;
}

/**
 * Compare a packed archive with an installed package directory.
 * @returns {{passed: boolean, missing: string[], extra: string[], changed: string[]}}
 */
export function compareInstalled(archive, directory) {
    const packed = readArtifact(archive);
    const installed = readInstalled(directory);
    const missing = [...packed.keys()].filter(key => !installed.has(key));
    const extra = [...installed.keys()].filter(key => !packed.has(key));
    const changed = [...packed.keys()].filter(key => installed.has(key)
        && (installed.get(key).size !== packed.get(key).size || installed.get(key).sha256 !== packed.get(key).sha256));
    return { passed: missing.length === 0 && extra.length === 0 && changed.length === 0, missing, extra, changed };
}

/** Human-readable summary for a failed comparison; kept short for CI logs. */
export function describeDifference(result) {
    const list = values => values.slice(0, 5).join(', ') + (values.length > 5 ? ', …' : '');
    return [
        result.missing.length ? `missing: ${list(result.missing)}` : '',
        result.extra.length ? `unexpected: ${list(result.extra)}` : '',
        result.changed.length ? `different bytes: ${list(result.changed)}` : '',
    ].filter(Boolean).join('; ');
}

/** Archive-relative key in POSIX form (used by tests and messages). */
export const archiveKey = path => posix.normalize(path.replaceAll('\\', '/'));
