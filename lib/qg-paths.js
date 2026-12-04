/**
 * qg-paths: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
export function normalizeWorkspacePath(path) {
    if (typeof path !== 'string')
        return undefined;
    const trimmed = path.trim();
    if (trimmed === '')
        return undefined;
    if (trimmed.startsWith('~') || /^[A-Za-z]:/.test(trimmed))
        return undefined;
    const posix = trimmed.replaceAll('\\', '/');
    if (posix.startsWith('/'))
        return undefined;
    const parts = [];
    for (const part of posix.split('/')) {
        if (part === '' || part === '.')
            continue;
        if (part === '..')
            return undefined;
        parts.push(part);
    }
    return parts.join('/');
}
export function pathMatchesScope(path, pattern) {
    const normalizedPath = normalizeWorkspacePath(path);
    if (normalizedPath === undefined)
        return false;
    const rawPattern = pattern.trim().replaceAll('\\', '/');
    if (rawPattern.startsWith('~') || rawPattern.startsWith('/') || /^[A-Za-z]:/.test(rawPattern))
        return false;
    const directory = rawPattern.endsWith('/');
    const normalizedPattern = normalizeWorkspacePath(rawPattern);
    if (normalizedPattern === undefined) {
        if (directory && (rawPattern === './' || rawPattern === '/' || rawPattern === '.'))
            return true;
        return false;
    }
    if (directory || rawPattern === './' || rawPattern === '.') {
        if (normalizedPattern === '')
            return true;
        return normalizedPath === normalizedPattern || normalizedPath.startsWith(`${normalizedPattern}/`);
    }
    return normalizedPath === normalizedPattern;
}
/**
 * Paths no quality contract may claim: version control, harness/plugin state,
 * secrets and private keys. Exported because the completion gate and contract
 * generation (including the artifact reader that must not walk into
 * `.agent-teams/`, `secrets/` or `.env*`) have to share exactly one predicate.
 */
export function isDefaultExcludedPath(path) {
    const normalized = normalizeWorkspacePath(path);
    if (normalized === undefined)
        return false;
    const segments = normalized.split('/');
    const base = segments[segments.length - 1] ?? '';
    if (segments[0] === '.git' || segments[0] === '.dsh' || segments[0] === '.agent-teams')
        return true;
    if (base === '.env' || base.startsWith('.env.'))
        return true;
    if (segments.includes('secrets'))
        return true;
    if (base.startsWith('id_rsa'))
        return true;
    return false;
}
function isDefaultExcluded(path) {
    return isDefaultExcludedPath(path);
}
export function classifyChangedPath(path, inScope = [], outOfScope = []) {
    if (normalizeWorkspacePath(path) === undefined)
        return 'illegal';
    if (isDefaultExcluded(path))
        return 'out_of_scope';
    if (outOfScope.some((pattern) => pathMatchesScope(path, pattern)))
        return 'out_of_scope';
    if (inScope.some((pattern) => pathMatchesScope(path, pattern)))
        return 'in_scope';
    return 'undeclared';
}
export function collectChangedPaths(gitStatusText) {
    const paths = [];
    const seen = new Set();
    for (const rawLine of gitStatusText.split(/\r?\n/u)) {
        const line = rawLine.trimEnd();
        if (line.trim() === '')
            continue;
        let candidate = line;
        const rename = /->\s+(\S+)$/u.exec(line);
        if (/^[ MADRCU?!]{1,2}\s+/u.test(line)) {
            candidate = rename?.[1] ?? line.replace(/^[ MADRCU?!]{1,2}\s+/u, '');
        }
        const cleaned = candidate.replace(/^"|"$/gu, '').trim();
        const normalized = normalizeWorkspacePath(cleaned);
        if (normalized === undefined || seen.has(normalized))
            continue;
        seen.add(normalized);
        paths.push(normalized);
    }
    return paths;
}
export function inScopeOverlap(left, right) {
    if (left === undefined || right === undefined)
        return [];
    const hits = [];
    for (const a of left) {
        for (const b of right) {
            if (pathMatchesScope(a, b) || pathMatchesScope(b, a) || a === b) {
                if (!hits.includes(a))
                    hits.push(a);
            }
        }
    }
    return hits;
}
export function isDirectoryPattern(pattern) {
    const trimmed = pattern.trim();
    return trimmed.endsWith('/') || trimmed === '.' || trimmed === './';
}
/** Root of the artifact lineage a gate judges (the implementation/repair chain). */
