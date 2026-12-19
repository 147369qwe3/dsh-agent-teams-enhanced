/**
 * qg-create-completion: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { TASK_KINDS, } from "./types.js";
import { OPEN_STATUSES, WRITE_KINDS, isQualityKind, taskKindOf } from "./qg-kinds.js";
import { classifyScopePath, defaultExclusionReason, inScopeOverlap, normalizeRerunDir, pathMatchesScope, } from "./qg-paths.js";
import { validateContractCoherence } from "./qg-contract.js";
import { reviewEligibilityError } from "./qg-review-chain.js";
import { contractKeyError, dependencyClosureContains, findingKey, nonemptyString, nonemptyStringList } from "./qg-shared.js";
import { findingRevision } from "./qg-findings.js";
import { environmentRecoveryContractError, hasEnvironmentRecovery } from "./environment-recovery.js";
/** 完成门禁文案里对默认排除规则的称呼（#177）。 */
const DEFAULT_RULE_LABEL = {
    'vcs-metadata': '.git',
    'harness-state': '.dsh',
    'plugin-state': '.agent-teams',
    'env-file': '.env*',
    'secrets-directory': 'secrets/',
    'private-key': 'id_rsa*',
};
export function validateCreateTask(team, input) {
    const kind = input.kind ?? 'work';
    if (!TASK_KINDS.includes(kind)) {
        return { ok: false, error: `unknown task kind "${String(kind)}"` };
    }
    if (team.halted === true) {
        const reason = input.resumeReason?.trim() ?? '';
        if (input.resume !== true || reason === '') {
            return { ok: false, error: 'team is halted; resume with a non-empty reason before create_task' };
        }
    }
    if (isQualityKind(kind)) {
        const duplicate = contractKeyError(input.acceptance, 'acceptance') ?? contractKeyError(input.verify, 'verify');
        if (duplicate !== undefined)
            return { ok: false, error: duplicate };
        const reviewError = reviewEligibilityError(team, input);
        if (reviewError !== undefined)
            return { ok: false, error: reviewError };
        if (!nonemptyString(input.objective)) {
            return { ok: false, error: `${kind} tasks require a non-empty objective` };
        }
        if (!nonemptyStringList(input.acceptance)) {
            return { ok: false, error: `${kind} tasks require at least one acceptance criterion` };
        }
    }
    if (WRITE_KINDS.includes(kind)) {
        if (!nonemptyStringList(input.inScope)) {
            return { ok: false, error: `${kind} tasks require a non-empty inScope` };
        }
        if (!nonemptyStringList(input.verify)) {
            return { ok: false, error: `${kind} tasks require a non-empty verify list` };
        }
    }
    // Zero-trust reruns bind completion evidence to the declared verify chain. A
    // task with an empty chain claims nothing to re-run, so on a rerun_checks team
    // it can be submitted but never completed: omitting commandsRun fails as
    // "missing evidence" and reporting them fails as "unknown evidence". Reject the
    // unverifiable contract up front instead of dead-locking the member at submission.
    if (team.rerunChecks === true && (kind === 'verification' || kind === 'integration') && !nonemptyStringList(input.verify)) {
        return { ok: false, error: `rerun_checks is enabled: ${kind} tasks require a non-empty verify list, otherwise completion has no command claims to re-run (keep verify to fast commands and report slow checks as acceptanceResults instead)` };
    }
    if (kind === 'review') {
        if (!nonemptyString(input.reviewedTaskId)) {
            return { ok: false, error: 'review tasks require reviewedTaskId' };
        }
        if (!team.tasks.some((item) => item.id === input.reviewedTaskId)) {
            return { ok: false, error: `reviewed task "${input.reviewedTaskId}" does not exist` };
        }
    }
    if (kind === 'repair') {
        const hasFindings = nonemptyStringList(input.sourceFindingIds);
        const hasGate = nonemptyString(input.sourceGateTaskId);
        // Repairs normally cite findings or a failed gate. A host-attested
        // pre-output environment failure is the only source-only exception. Both leave a
        // shell ("sourceTaskId only") unrepairable in the other's terms, so that
        // shape is refused here rather than discovered at completion.
        if (!nonemptyString(input.sourceTaskId)) {
            return { ok: false, error: 'repair tasks require sourceTaskId (the implementation/repair being fixed) together with at least one sourceFindingId or a sourceGateTaskId naming the failed verification/integration it takes over' };
        }
        const recoverySource = team.tasks.find(item => item.id === input.sourceTaskId);
        const environmentRecovery = recoverySource !== undefined && hasEnvironmentRecovery(recoverySource);
        if (!hasFindings && !hasGate && !environmentRecovery) {
            return { ok: false, error: 'repair tasks require at least one sourceFindingId, or a sourceGateTaskId naming the failed verification/integration it takes over; sourceTaskId alone fixes nothing' };
        }
        if (!team.tasks.some((item) => item.id === input.sourceTaskId)) {
            return { ok: false, error: `source task "${input.sourceTaskId}" does not exist` };
        }
        // Same predicate the causal walk uses (`authorLineage` -> `invalid source`):
        // a repair whose source is a review/verification creates a chain no review
        // can ever judge, and terminal records cannot be withdrawn afterwards (F5).
        const source = team.tasks.find((item) => item.id === input.sourceTaskId);
        if (source === undefined || !WRITE_KINDS.includes(taskKindOf(source))) {
            return { ok: false, error: `task ${input.sourceTaskId} has invalid source ${input.sourceTaskId} (a repair must fix an implementation or a repair, not a ${taskKindOf(source)} task)` };
        }
        if (environmentRecovery && recoverySource !== undefined) {
            const recoveryError = environmentRecoveryContractError(recoverySource, input);
            if (recoveryError !== undefined)
                return { ok: false, error: recoveryError };
        }
        if (hasGate) {
            const gate = team.tasks.find((item) => item.id === input.sourceGateTaskId);
            if (gate === undefined) {
                return { ok: false, error: `source gate task "${input.sourceGateTaskId}" does not exist` };
            }
            const gateKind = taskKindOf(gate);
            if (gateKind !== 'verification' && gateKind !== 'integration') {
                return { ok: false, error: `task ${input.sourceGateTaskId} is a ${gateKind} task; sourceGateTaskId must name a failed verification or integration gate` };
            }
            // The whole point is taking over a gate that is genuinely red. A passing,
            // still-running or cancelled gate has nothing to repair, so naming its
            // status is the only honest refusal.
            if (gate.status !== 'failed') {
                return { ok: false, error: `source gate task ${input.sourceGateTaskId} is ${gate.status}; sourceGateTaskId must name a failed gate (only a failed verification/integration needs a repair)` };
            }
        }
        const duplicate = team.tasks.find(item => taskKindOf(item) === 'repair'
            && OPEN_STATUSES.includes(item.status) && item.sourceTaskId === input.sourceTaskId
            && (item.sourceGateTaskId ?? null) === (input.sourceGateTaskId ?? null)
            && findingKey(item.sourceFindingIds ?? []) === findingKey(input.sourceFindingIds ?? []));
        if (duplicate !== undefined)
            return { ok: false, error: `repair task ${duplicate.id} already covers these findings; use that task instead of creating duplicate work` };
    }
    for (const replaced of input.supersedes ?? []) {
        const previous = team.tasks.find((item) => item.id === replaced);
        if (previous === undefined) {
            return { ok: false, error: `superseded task "${replaced}" does not exist` };
        }
        if (previous.status !== 'cancelled' && previous.status !== 'failed') {
            return {
                ok: false,
                error: `task ${replaced} is ${previous.status}; only a cancelled or failed task can be superseded — depend on it, or retry it, instead`,
            };
        }
    }
    const dependencies = input.dependencies ?? [];
    for (const dependency of dependencies) {
        const upstream = team.tasks.find((item) => item.id === dependency);
        if (upstream === undefined) {
            return { ok: false, error: `dependency "${dependency}" does not exist` };
        }
        if ((kind === 'repair' || kind === 'review') && (upstream.status === 'failed' || upstream.status === 'cancelled')) {
            return { ok: false, error: `${kind} must not depend on ${upstream.status} task "${dependency}"` };
        }
    }
    // A contract that contradicts itself produces a task nobody can complete: the
    // worker is held to a verify list whose commands may not touch the declared
    // out-of-scope paths. Check the whole shape at creation, for every kind — an
    // auto-generated work order is exactly as expensive to discover the conflict
    // in as a hand-written one (iteration-trial t5).
    const coherence = validateContractCoherence(team, { ...input, scopeSyntax: input.scopeSyntax ?? 'exact-v1' });
    if (coherence.conflicts.length > 0) {
        return { ok: false, error: `contract is internally inconsistent: ${coherence.conflicts.join('; ')}` };
    }
    let rerunCwd = input.rerunCwd;
    if (input.rerunCwd !== undefined) {
        const resolved = normalizeRerunDir(input.rerunCwd);
        if (!resolved.ok)
            return { ok: false, error: `rerun_cwd is invalid: ${resolved.reason}` };
        // '.' is the explicit root marker; keep it so a task can override an
        // inherited team rerun_cwd instead of silently falling back to it.
        rerunCwd = resolved.relative === '' ? '.' : resolved.relative;
    }
    if (WRITE_KINDS.includes(kind) && nonemptyStringList(input.inScope)) {
        for (const other of team.tasks) {
            if (!WRITE_KINDS.includes(taskKindOf(other)))
                continue;
            if (!OPEN_STATUSES.includes(other.status))
                continue;
            if (dependencies.includes(other.id) || other.dependencies.includes('pending-new'))
                continue;
            if (dependencies.includes(other.id))
                continue;
            const overlap = inScopeOverlap(input.inScope, other.inScope);
            if (overlap.length > 0) {
                return {
                    ok: false,
                    error: `inScope overlaps ${other.id} at ${overlap.join(', ')}; serialize these tasks or split the paths`,
                };
            }
        }
    }
    if (kind === 'implementation') {
        const requirements = team.tasks.filter((item) => taskKindOf(item) === 'requirements');
        const passed = requirements.some((item) => item.status === 'completed' && item.verdict === 'pass');
        const behindRequirements = requirements.some((item) => (dependencyClosureContains(team.tasks, dependencies, item.id)));
        // Planning an implementation is safe in either approval mode when its
        // dependency chain fences execution behind requirements. Scheduling and
        // claiming still wait for successful dependency completion.
        if (requirements.length > 0 && !passed && !behindRequirements) {
            return {
                ok: false,
                error: 'implementation must depend on a requirements task until requirements completes with verdict=pass',
            };
        }
    }
    const nextTeam = team.halted === true && input.resume === true
        ? { ...team, halted: false, haltedAt: undefined }
        : team;
    return {
        ok: true,
        kind,
        team: nextTeam,
        ...coherence.warnings.length === 0 ? {} : { warnings: coherence.warnings },
        task: {
            subject: input.subject,
            kind,
            ...input.description === undefined ? {} : { description: input.description },
            ...input.assignee === undefined ? {} : { assignee: input.assignee },
            dependencies,
            ...input.round === undefined ? {} : { round: input.round },
            ...input.objective === undefined ? {} : { objective: input.objective },
            ...input.inScope === undefined ? {} : { inScope: input.inScope },
            ...input.outOfScope === undefined ? {} : { outOfScope: input.outOfScope },
            ...input.acceptance === undefined ? {} : { acceptance: input.acceptance },
            ...input.verify === undefined ? {} : { verify: input.verify },
            ...input.verifyWrites === undefined ? {} : { verifyWrites: input.verifyWrites },
            ...rerunCwd === undefined ? {} : { rerunCwd },
            ...input.deliverables === undefined ? {} : { deliverables: input.deliverables },
            ...input.nonGoals === undefined ? {} : { nonGoals: input.nonGoals },
            ...input.reviewedTaskId === undefined ? {} : { reviewedTaskId: input.reviewedTaskId },
            ...input.sourceTaskId === undefined ? {} : { sourceTaskId: input.sourceTaskId },
            ...input.sourceFindingIds === undefined ? {} : { sourceFindingIds: input.sourceFindingIds },
            ...input.sourceGateTaskId === undefined ? {} : { sourceGateTaskId: input.sourceGateTaskId },
            ...input.supersedes === undefined ? {} : { supersedes: input.supersedes },
            ...input.coverageOf === undefined ? {} : { coverageOf: input.coverageOf },
        },
    };
}
const STATUS_TRANSITIONS = {
    pending: ['claimed', 'cancelled'],
    claimed: ['in_progress', 'failed', 'cancelled'],
    in_progress: ['completed', 'failed', 'cancelled'],
    completed: [],
    failed: [],
    cancelled: [],
};
function evidenceError(required, results, keyOf, label) {
    const invalid = contractKeyError(required, label);
    if (invalid !== undefined)
        return invalid;
    if (results === undefined)
        return `${label} missing evidence`;
    const expected = new Set((required ?? []).map(item => item.trim()));
    const seen = new Set();
    for (const item of results) {
        const key = keyOf(item).trim();
        if (seen.has(key))
            return `${label} duplicate evidence: ${key}`;
        if (!expected.has(key))
            return `${label} unknown evidence: ${key}`;
        if (item.status !== 'passed')
            return `${label} ${item.status} evidence: ${key}`;
        seen.add(key);
    }
    const missing = [...expected].filter(key => !seen.has(key));
    return missing.length === 0 ? undefined : `${label} missing evidence: ${missing.join(', ')}`;
}
/** Audits the effective, whole result, including persisted legacy results. */
export function taskEvidenceError(task, update = {}) {
    if (!['implementation', 'repair', 'verification', 'integration'].includes(taskKindOf(task)))
        return undefined;
    const acceptance = evidenceError(task.acceptance, update.acceptanceResults ?? task.acceptanceResults, item => item.criterion, 'acceptanceResults');
    if (acceptance !== undefined)
        return acceptance;
    const commands = update.commandsRun ?? task.commandsRun;
    // An empty verify chain claims no commands, so there is nothing to bind the
    // reported results to. Requiring matching evidence anyway made such a task
    // uncompletable: omitting the results failed as "missing evidence" and
    // reporting them failed as "unknown evidence". Teams that want a rerun-able
    // contract declare verify at creation time (enforced in validateCreateTask).
    const declared = (task.verify ?? []).filter(item => item.trim() !== '');
    const error = declared.length === 0 && !WRITE_KINDS.includes(taskKindOf(task))
        ? undefined
        : evidenceError(task.verify, commands, item => item.command, 'commandsRun');
    if (error !== undefined)
        return error;
    const contradictory = commands?.find(item => item.status === 'passed' && item.exitCode !== undefined && item.exitCode !== 0);
    return contradictory === undefined ? undefined : `commandsRun passed with nonzero exitCode: ${contradictory.command} (${contradictory.exitCode})`;
}
export function evaluateQualityCompletion(task, update, team) {
    const nextStatus = update.status;
    if (nextStatus !== undefined && nextStatus !== task.status) {
        if (!STATUS_TRANSITIONS[task.status].includes(nextStatus)) {
            return { ok: false, error: `task status cannot move from "${task.status}" to "${nextStatus}"` };
        }
    }
    const kind = taskKindOf(task);
    // A verdict is the review gate's judgement, not a general-purpose note. Until
    // now a kind=work task accepted one: `update_task` stored `args.verdict` and
    // this function returned ok before ever looking at the verdict, so a team
    // could show `verdict pass` on a task that bound no bytes and that no gate
    // judged. Two days of real usage left six such records. Refuse it here, where
    // every completion is judged, and name the way out instead of dropping it.
    if (update.verdict !== undefined && kind !== 'review' && kind !== 'requirements') {
        return {
            ok: false,
            error: `${kind} tasks cannot record a verdict: verdict belongs to the review gate. `
                + (kind === 'work'
                    ? 'This task has no quality kind, so nothing bound its evidence either. If it judges another task, cancel it and recreate it as kind=review with reviewedTaskId; a re-check of the change itself is kind=verification with acceptance + verify.'
                    : `Create a kind=review task with reviewedTaskId pointing at this ${kind} task instead.`),
        };
    }
    if (kind === 'work')
        return { ok: true };
    const verdict = update.verdict ?? task.verdict;
    const findings = update.findings ?? task.findings;
    if (kind === 'review' || kind === 'requirements') {
        if (nextStatus === 'completed') {
            if (kind === 'review') {
                const error = team === undefined ? 'review completion requires team context' : reviewEligibilityError(team, task, task.assignee, true);
                if (error !== undefined)
                    return { ok: false, error };
            }
            if (verdict === undefined)
                return { ok: false, error: `${kind} cannot complete without verdict=pass` };
            if (verdict !== 'pass')
                return { ok: false, error: `${kind} with verdict=${verdict} cannot complete` };
            if ((findings ?? []).some((finding) => finding.resolved !== true && finding.withdraws === undefined)) {
                return { ok: false, error: `${kind} pass cannot leave unresolved findings at any severity` };
            }
            if ((findings ?? []).some((finding) => finding.resolved === true && finding.resolves === undefined)) {
                return { ok: false, error: `${kind} cannot mark a finding resolved without an exact resolution binding` };
            }
            if (findings?.some(finding => finding.resolved === true) && team !== undefined) {
                for (const finding of findings.filter(item => item.resolved === true)) {
                    const binding = finding.resolves;
                    if (binding === undefined)
                        return { ok: false, error: `${kind} resolution must reference an exact unresolved finding revision and attempt` };
                    const target = team.tasks.find(item => item.id === binding.taskId);
                    const source = target?.findingHistory?.find(event => event.attempt === binding.attempt
                        && event.finding.id === binding.findingId && event.revision === binding.revision && event.action !== 'resolved')
                        ?? target?.findings?.filter(item => item.resolved !== true).find(item => item.id === binding.findingId && findingRevision(item) === binding.revision);
                    if (target === undefined || source === undefined || binding.attempt !== target.attempt) {
                        return { ok: false, error: `${kind} resolution must reference an exact unresolved finding revision and attempt` };
                    }
                }
            }
            // An explicit withdrawal/supersede is an audit action on this task's own
            // earlier revision. It never becomes `resolved`; a stale or invented
            // reference is refused instead of being recorded as a correction.
            for (const finding of findings ?? []) {
                const reference = finding.withdraws ?? finding.supersedes;
                if (reference === undefined)
                    continue;
                if (finding.withdraws !== undefined && finding.supersedes !== undefined) {
                    return { ok: false, error: `${kind} finding ${finding.id} cannot both withdraw and supersede` };
                }
                if (reference.taskId !== task.id) {
                    return { ok: false, error: `${kind} finding ${finding.id} references ${reference.taskId}; withdraw/supersede only apply to this task's own history — re-review the target to close its findings` };
                }
                const source = task.findingHistory?.find(event => event.attempt === reference.attempt
                    && event.finding.id === reference.findingId && event.revision === reference.revision
                    && event.action !== 'resolved' && event.action !== 'withdrawn');
                const legacy = task.findings?.find(item => item.id === reference.findingId && findingRevision(item) === reference.revision);
                if (source === undefined && legacy === undefined) {
                    return { ok: false, error: `${kind} finding ${finding.id} must reference an exact unresolved finding revision in this task's history` };
                }
                if (finding.supersedes !== undefined && findingRevision(finding) === reference.revision) {
                    return { ok: false, error: `${kind} finding ${finding.id} must change the finding content to supersede it; use withdraws to remove it` };
                }
            }
        }
        if (nextStatus === 'failed' && (verdict === 'needs_revision' || verdict === 'reject')) {
            if ((findings ?? []).length < 1) {
                return { ok: false, error: `${kind} ${verdict} requires at least one finding` };
            }
        }
        return { ok: true };
    }
    if (kind === 'implementation' || kind === 'repair' || kind === 'verification' || kind === 'integration') {
        const commands = update.commandsRun ?? task.commandsRun;
        if (commands?.some((item) => item.status === 'failed') === true) {
            if (nextStatus === 'completed') {
                return { ok: false, error: 'verify failure must fail the task', requiredStatus: 'failed' };
            }
        }
        if (nextStatus !== 'completed')
            return { ok: true };
        const evidence = taskEvidenceError(task, update);
        if (evidence !== undefined)
            return { ok: false, error: `${kind} completion requires exact passed evidence: ${evidence}` };
        if (kind === 'implementation' || kind === 'repair') {
            const changed = update.changedPaths ?? task.changedPaths;
            if (changed === undefined) {
                return { ok: false, error: `${kind} completion requires changedPaths` };
            }
            const inScope = task.inScope ?? [];
            const outOfScope = task.outOfScope ?? [];
            for (const path of changed) {
                const classification = classifyScopePath(path, { inScope, outOfScope, scopeSyntax: task.scopeSyntax }).classification;
                if (classification === 'in_scope')
                    continue;
                // #177: the refusals below are distinct on purpose. Which list the
                // author should touch — and whether they can touch it at all — differs
                // for a default-excluded path, a contradictory contract and an ordinary
                // scope violation. A single "is out_of_scope" line left implementers
                // guessing, so each case now names its own fix.
                if (classification === 'illegal') {
                    return {
                        ok: false,
                        error: `${kind} cannot complete: ${path} is illegal: changedPaths must be workspace-relative POSIX paths (no absolute paths, drive letters, "~" or "..")`,
                    };
                }
                const rule = defaultExclusionReason(path);
                if (rule !== undefined) {
                    return {
                        ok: false,
                        error: `${kind} cannot complete: ${path} is default-excluded (${DEFAULT_RULE_LABEL[rule]}); no scope can claim it, so remove it from changedPaths instead of narrowing a scope list`,
                    };
                }
                const inPattern = inScope.find((candidate) => pathMatchesScope(path, candidate));
                const outPattern = outOfScope.find((candidate) => pathMatchesScope(path, candidate));
                if (inPattern !== undefined && outPattern !== undefined) {
                    return {
                        ok: false,
                        error: `${kind} cannot complete: ${path} is listed in both inScope ("${inPattern}") and outOfScope ("${outPattern}") — the two lists contradict each other; narrow one of them before resubmitting`,
                    };
                }
                if (outPattern !== undefined) {
                    return {
                        ok: false,
                        error: `${kind} cannot complete: ${path} is out_of_scope: it matches outOfScope pattern "${outPattern}"; remove the path or narrow that pattern`,
                    };
                }
                return {
                    ok: false,
                    error: `${kind} cannot complete: ${path} is undeclared: it matches no inScope pattern; add the file or its directory to inScope`,
                };
            }
        }
    }
    return { ok: true };
}
