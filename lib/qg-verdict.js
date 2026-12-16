/**
 * qg-verdict: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { MTIME_TOLERANCE_MS, gapDrift, splitArtifactDrift } from "./qg-drift.js";
import { VERDICT_KINDS, taskKindOf } from "./qg-kinds.js";
import { isDirectoryPattern, isDocumentationPath, isSemanticPath, normalizeWorkspacePath, pathMatchesScope } from "./qg-paths.js";
import { lineageRoot, reviewedLineage, reviewedTargetOf, supersedes } from "./qg-review-chain.js";
export function bindReviewToRevision(team, task, binding) {
    const target = reviewedTargetOf(team, task);
    if (target === undefined || binding.artifacts.length === 0)
        return task;
    const kind = taskKindOf(task);
    return {
        ...task,
        ...kind === 'review' || kind === 'requirements' ? { reviewedTaskId: task.reviewedTaskId ?? target.id } : {},
        reviewedAttempt: target.attempt ?? 0,
        reviewedArtifacts: binding.artifacts.map((item) => ({ ...item })),
        ...binding.semantic === undefined || binding.semantic.length === 0 ? {} : { reviewedSemanticArtifacts: binding.semantic.map((item) => ({ ...item })) },
        ...binding.gaps === undefined || binding.gaps.length === 0 ? {} : { reviewedGaps: binding.gaps.map((gap) => ({ ...gap })) },
        ...binding.scope === undefined || binding.scope.length === 0 ? {} : { reviewedScope: [...binding.scope] },
        ...binding.duringDrift === undefined || binding.duringDrift.length === 0 ? {} : { reviewedDuringDrift: [...binding.duringDrift] },
    };
}
/**
 * Which recorded bytes a later drift check compares against.
 *
 * When the reviewed group is nothing but documentation and version metadata the
 * whole tree is the subject, so every recorded byte must still match — a review
 * of docs-only work is not "code review" that a licence bump may ignore. In
 * every other group only the semantic subset (source, tests, configuration)
 * decides, so arriving README/version edits do not overturn a code verdict.
 * This is what kept a version bump from invalidating iteration-trial's t7.
 */
export function boundDigests(item) {
    const recorded = item.reviewedArtifacts;
    if (item.strictBinding === true)
        return recorded;
    const semantic = item.reviewedSemanticArtifacts;
    if (semantic === undefined || semantic.length === 0)
        return recorded;
    if (recorded === undefined || recorded.length === 0)
        return semantic;
    const documentationOnly = recorded.every((artifact) => isDocumentationPath(artifact.path));
    return documentationOnly ? recorded : semantic;
}
/**
 * Paths whose content change may invalidate this verdict, or `undefined` when
 * every recorded byte still counts. Existence/readability is never downgraded:
 * see {@link splitArtifactDrift}. The documentation-only group and
 * `strict_binding` keep the whole recorded set strict.
 */
export function boundPaths(item) {
    if (item.strictBinding === true)
        return undefined;
    const semantic = item.reviewedSemanticArtifacts;
    if (semantic === undefined || semantic.length === 0)
        return undefined;
    const recorded = item.reviewedArtifacts;
    if (recorded === undefined || recorded.length === 0)
        return undefined;
    if (recorded.every((artifact) => isDocumentationPath(artifact.path)))
        return undefined;
    return new Set(semantic.map((artifact) => artifact.path));
}
/**
 * Scope a verdict must bind, accumulated **per judged write** so that the
 * binding side and the checking side agree.
 *
 * An earlier version returned either every `changedPaths` in the lineage or,
 * when none existed, every `inScope`; per-write accumulation was missing. Once a
 * repair recorded `changedPaths`, an ancestor that failed without recording any
 * still owed its declared scope, and the coverage check demanded it — so a
 * directory or single-file `inScope` on a failed ancestor could never be
 * satisfied and the remedy the blocker suggested (re-review) could never
 * succeed (F1).
 *
 * Only `reviewedLineage` is walked. Ordering dependencies are not judged by
 * this review, so their bytes must not enter the binding: otherwise a review
 * that merely serialises behind another branch is invalidated the moment that
 * branch legitimately changes, and its own attempt is re-read against bytes it
 * never claimed to judge (F3).
 */
export function verdictScopePatterns(team, task) {
    const writes = reviewedLineage(team, task).writes;
    const patterns = new Set();
    // `changedPaths` are concrete files and are normalized. A declared scope keeps
    // its raw shape: the trailing slash of `src/aa/` is what tells every reader
    // (and the coverage check) that it must be enumerated, not hashed as a file.
    const declare = (pattern) => {
        if (normalizeWorkspacePath(pattern) === undefined)
            return;
        patterns.add(pattern.trim().replaceAll('\\', '/'));
    };
    for (const write of writes) {
        for (const path of write.changedPaths ?? []) {
            const normalized = normalizeWorkspacePath(path);
            if (normalized !== undefined)
                patterns.add(normalized);
        }
    }
    // A write that never recorded changedPaths still owes the scope its own
    // contract declared; skipping it here made that requirement unsatisfiable.
    for (const write of writes) {
        if ((write.changedPaths ?? []).some((path) => normalizeWorkspacePath(path) !== undefined))
            continue;
        for (const pattern of write.inScope ?? write.deliverables ?? [])
            declare(pattern);
    }
    // An explicit verdict contract includes inherited, unchanged artifacts too.
    // It supplements judged writes; ordering dependencies never supply scope.
    for (const pattern of task.inScope ?? [])
        declare(pattern);
    if (patterns.size > 0)
        return [...patterns];
    return (reviewedTargetOf(team, task)?.deliverables ?? [])
        .map((path) => normalizeWorkspacePath(path))
        .filter((path) => path !== undefined);
}
export function verdictDriftDetails(team, item, audit) {
    const issues = [];
    const advisories = [];
    const target = reviewedTargetOf(team, item);
    if (target !== undefined && item.reviewedAttempt !== undefined && (target.attempt ?? 0) !== item.reviewedAttempt) {
        issues.push({ message: `${target.id} was re-attempted after this verdict (attempt ${item.reviewedAttempt} -> ${target.attempt ?? 0})` });
    }
    for (const gap of gapDrift(item.reviewedGaps))
        issues.push({ message: gap });
    for (const drift of item.reviewedDuringDrift ?? []) {
        issues.push({ message: `the workspace changed while this verdict was being formed (${drift}), so it does not bind a stable revision` });
    }
    const recorded = item.reviewedArtifacts;
    // A file that appeared under a bound directory scope after the verdict was
    // never reviewed: a broad scope must not quietly absorb new work. A new
    // documentation/version/generated file under such a scope is advisory (it is
    // not the behaviour the verdict judged); a new source file still blocks.
    const recordedPaths = new Set((recorded ?? []).map((artifact) => artifact.path));
    for (const pattern of item.reviewedScope ?? []) {
        if (!isDirectoryPattern(pattern))
            continue;
        for (const entry of audit.expandedScope ?? []) {
            if (entry.present !== true || recordedPaths.has(entry.path))
                continue;
            if (!pathMatchesScope(entry.path, pattern))
                continue;
            const message = `${entry.path} appeared under the reviewed scope ${pattern} after the verdict and was never reviewed`;
            if (isSemanticPath(entry.path))
                issues.push({ path: entry.path, message });
            else
                advisories.push({ path: entry.path, message });
        }
    }
    if (recorded !== undefined && recorded.length > 0) {
        const split = splitArtifactDrift(recorded, boundPaths(item), audit.artifacts);
        issues.push(...split.blockers);
        advisories.push(...split.advisories);
        return { blockers: issues, advisories };
    }
    // A record written before content-bound verdicts existed carries no digests,
    // but the revision it judged is still identifiable: the bytes the target
    // claimed to change cannot have been written after the verdict closed.
    for (const changed of target?.changedPaths ?? []) {
        const normalized = normalizeWorkspacePath(changed);
        if (normalized === undefined)
            continue;
        const current = audit.artifacts?.find((artifact) => artifact.path === normalized);
        if (current === undefined)
            continue;
        if (current.unreadable === true) {
            issues.push({ path: normalized, message: `${normalized} cannot be read now (${current.reason ?? 'unknown error'}), so the verdict cannot be confirmed` });
            continue;
        }
        if (current.present === true && current.mtimeMs !== undefined && current.mtimeMs > item.updatedAt + MTIME_TOLERANCE_MS) {
            issues.push({ path: normalized, message: `${normalized} was modified after this verdict closed (file mtime is later than the verdict)` });
            continue;
        }
        if (current.present !== true) {
            // No digest was recorded, so the plugin cannot date the disappearance:
            // the file the implementation changed is gone and the verdict cannot be
            // confirmed against it. A later sound verdict supersedes this one.
            issues.push({ path: normalized, message: `${normalized} is recorded as changed by ${target?.id ?? 'the judged task'} but no longer exists, and no digest was recorded to confirm the verdict` });
        }
    }
    return { blockers: issues, advisories };
}
/** Blocker-only view of {@link verdictDriftDetails}, kept for existing callers. */
export function verdictDrift(team, item, audit) {
    return verdictDriftDetails(team, item, audit).blockers;
}
/**
 * Advisory drift across every completed gate: recorded non-semantic bytes that
 * changed after the verdict but left the reviewed behaviour intact. Delivery
 * reports these as warnings (never blockers), so a release bump is visible
 * without overturning a code review.
 */
export function verdictAdvisories(team, audit) {
    const messages = [];
    for (const item of team.tasks) {
        if (item.status !== 'completed')
            continue;
        const kind = taskKindOf(item);
        if (!VERDICT_KINDS.includes(kind))
            continue;
        if (kind === 'review' || kind === 'requirements') {
            if (item.verdict !== 'pass')
                continue;
        }
        const split = verdictDriftDetails(team, item, audit);
        for (const advisory of split.advisories) {
            messages.push(`advisory drift: ${item.id} (${kind}) recorded ${advisory.message}; the reviewed semantic bytes still match, so this does not block delivery`);
        }
    }
    return messages;
}
/** A verdict whose evidence is absent altogether cannot be audited at all. */
function unboundVerdict(item) {
    return (item.reviewedArtifacts?.length ?? 0) === 0
        && (item.reviewedSemanticArtifacts?.length ?? 0) === 0
        && (item.reviewedGaps?.length ?? 0) === 0
        && item.reviewedAttempt === undefined;
}
/**
 * Audit every completed verdict against the current revision (issue #161).
 *
 * A drifted review/requirements pass is the delivery evidence itself, so it
 * blocks — unless a later sound verdict covers the same lineage, which is the
 * normal shape of `pass → repair → new pass` and must converge instead of
 * blocking forever behind an old snapshot. A drifted `verification` or a
 * superseded pass is reported as a warning: a later repair legitimately
 * supersedes it, but never silently. A verdict that predates content binding
 * is reported as an unauditable gap rather than being read as a pass over the
 * current bytes.
 */
export function verdictAuditNotes(team, audit = {}) {
    const notes = [];
    const verdicts = team.tasks.filter((item) => {
        const kind = taskKindOf(item);
        if (!VERDICT_KINDS.includes(kind))
            return false;
        if (item.status !== 'completed')
            return false;
        return !((kind === 'review' || kind === 'requirements') && item.verdict !== 'pass');
    });
    const issues = new Map();
    const advisories = new Map();
    for (const item of verdicts) {
        const split = verdictDriftDetails(team, item, audit);
        if (split.blockers.length > 0)
            issues.set(item.id, split.blockers);
        if (split.advisories.length > 0)
            advisories.set(item.id, split.advisories);
    }
    // Only a verdict that actually recorded the bytes it judged, over a complete
    // scope, and that still matches the workspace may supersede an older one. An
    // unbound (pre-fix) pass records no identity at all: it cannot "bind the
    // current bytes" and must never clear another verdict's drift.
    const sound = verdicts.filter((item) => !issues.has(item.id) && bindsRecordedRevision(team, item, audit));
    for (const item of verdicts) {
        const kind = taskKindOf(item);
        const found = issues.get(item.id);
        if (found === undefined) {
            const advisory = advisories.get(item.id);
            if (advisory !== undefined) {
                // Non-behavioural bytes moved on after this verdict: the reviewed
                // behaviour still matches, so delivery stays allowed, but never
                // silently (REVIEW-BINDING F3).
                notes.push({
                    taskId: item.id,
                    level: 'warning',
                    message: `advisory drift: ${item.id} (${kind}) recorded ${advisory.map((entry) => entry.message).join('; ')} — the reviewed semantic bytes still match, so this does not block delivery`,
                });
            }
            if (unboundVerdict(item) && audit.artifacts !== undefined) {
                notes.push({
                    taskId: item.id,
                    level: 'warning',
                    message: `${item.id} (${kind}) predates content-bound verdicts and recorded no artifact identity; delivery cannot confirm the current bytes are the revision it judged — re-review to bind them`,
                });
            }
            continue;
        }
        const detail = `${item.id} (${kind}) verdict covers a revision that no longer exists: ${found.map((entry) => entry.message).join('; ')}`;
        // Superseding needs the same lineage AND coverage of every drifted path or
        // gap: a narrower new review over path A must not clear an unreviewed
        // change to path B.
        const covering = sound.find((candidate) => (supersedes(team, candidate, item) && coversDrift(team, candidate, item, found)));
        if (covering !== undefined) {
            notes.push({ taskId: item.id, level: 'warning', message: `${detail} — superseded by ${covering.id}, which binds the current bytes` });
            continue;
        }
        // A drifted gate without a sound covering verdict leaves the current bytes
        // with no valid evidence, whether it is a review or a verification: the
        // only difference is what the captain has to do next.
        if (kind === 'verification') {
            notes.push({ taskId: item.id, level: 'blocker', message: `${detail} — re-verify the current bytes; no later sound verdict bound them` });
            continue;
        }
        notes.push({ taskId: item.id, level: 'blocker', message: `${detail} — re-review the current bytes; do not report this revision as verified` });
    }
    return notes;
}
/**
 * Does this verdict hold a real, complete, still-matching record of the bytes
 * it judged? Attempt drift, an incomplete scope, or a workspace that moved
 * while the gate was open all disqualify it.
 */
export function bindsRecordedRevision(team, item, audit) {
    const recorded = item.reviewedArtifacts;
    if (recorded === undefined || recorded.length === 0)
        return false;
    if ((item.reviewedGaps?.length ?? 0) > 0)
        return false;
    if ((item.reviewedDuringDrift?.length ?? 0) > 0)
        return false;
    const target = reviewedTargetOf(team, item);
    if (target !== undefined && item.reviewedAttempt !== undefined && (target.attempt ?? 0) !== item.reviewedAttempt)
        return false;
    if (audit.artifacts === undefined)
        return false;
    // The full recorded set decides existence and readability; only a changed
    // non-semantic digest is downgraded to advisory drift, so a deleted file can
    // never be waved through by the semantic subset (REVIEW-BINDING F2).
    return splitArtifactDrift(recorded, boundPaths(item), audit.artifacts).blockers.length === 0;
}
/**
 * A later verdict clears an older one only when it covers what actually
 * drifted: every implicated path must be among the bytes it bound. Reasons
 * that name no path (an incomplete scope, a re-attempted target, a workspace
 * that moved mid-review) are cleared only by a sound verdict about the same
 * target's current attempt.
 */
function coversDrift(team, candidate, prior, drifted) {
    if (drifted.length === 0)
        return false;
    const bound = new Set([
        ...(candidate.reviewedArtifacts ?? []).map((artifact) => artifact.path),
        ...(candidate.reviewedSemanticArtifacts ?? []).map((artifact) => artifact.path),
    ]);
    for (const issue of drifted) {
        if (issue.path !== undefined) {
            if (!bound.has(issue.path))
                return false;
            continue;
        }
        const candidateTarget = reviewedTargetOf(team, candidate);
        const priorTarget = reviewedTargetOf(team, prior);
        if (candidateTarget === undefined || priorTarget === undefined || candidateTarget.id !== priorTarget.id)
            return false;
        if (candidate.reviewedAttempt !== (candidateTarget.attempt ?? 0))
            return false;
        if (lineageRoot(team, candidate) === undefined || lineageRoot(team, candidate) !== lineageRoot(team, prior))
            return false;
    }
    return true;
}
export function verdictBindingIssues(team, audit) {
    const blockers = [];
    const warnings = [];
    for (const note of verdictAuditNotes(team, audit)) {
        if (note.level === 'blocker')
            blockers.push(note.message);
        else
            warnings.push(note.message);
    }
    return { blockers, warnings };
}
/** Staleness of one auto-generated work order against the current workspace. */
