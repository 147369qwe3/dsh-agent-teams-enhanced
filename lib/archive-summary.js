/**
 * Human-readable archive summary.
 *
 * Archiving a team moves its `team.json` (tasks, dependency graph, mailboxes)
 * under `<stateRoot>/archive/<teamId>/` and writes nothing else, so a month
 * later the only way to learn what the team did is to parse JSON by hand. This
 * module renders a bounded Markdown digest next to the archive: who was on the
 * team, which tasks carried a quality gate, which verdicts were recorded, what
 * the review findings were, and which files changed.
 *
 * The renderer is pure: it takes a `TeamState` and returns text. Writing it to
 * disk stays in `state.ts`, and a failure to write must never undo an archive
 * that already succeeded.
 */
import { taskKindOf } from "./quality-gates.js";
/** Task statuses that need no further work. */
const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'];
/** Marks written into the first line so a reader can tell what produced it. */
const SUMMARY_HEADER = '# Team archive summary';
/** Upper bound on the rendered document, in characters. */
const MAX_SUMMARY_CHARS = 24_000;
/** Cap on findings listed per review task. */
const MAX_FINDINGS_PER_TASK = 20;
/** Cap on verify commands listed per task. */
const MAX_COMMANDS_PER_TASK = 5;
/** Cap on changed paths listed in the delivery section. */
const MAX_CHANGED_PATHS = 20;
function iso(value) {
    if (value === undefined || !Number.isFinite(value))
        return 'unknown';
    try {
        return new Date(value).toISOString();
    }
    catch {
        return 'unknown';
    }
}
function orNone(value) {
    const trimmed = value?.trim();
    return trimmed === undefined || trimmed === '' ? '_not recorded_' : trimmed;
}
/** Markdown table cells cannot contain a raw pipe or newline. */
function cell(value) {
    if (value === undefined)
        return '—';
    return String(value).replace(/\|/gu, '\\|').replace(/[\r\n]+/gu, ' ');
}
function truncate(value, limit) {
    return value.length <= limit ? value : `${value.slice(0, limit)}… [truncated]`;
}
function countBy(items, key) {
    const counts = {};
    for (const item of items) {
        const name = key(item);
        counts[name] = (counts[name] ?? 0) + 1;
    }
    return counts;
}
function formatCounts(counts, order) {
    const parts = order.filter((name) => counts[name] !== undefined).map((name) => `${name} ${counts[name]}`);
    const extra = Object.keys(counts).filter((name) => !order.includes(name)).sort();
    for (const name of extra)
        parts.push(`${name} ${counts[name]}`);
    return parts.length === 0 ? 'none' : parts.join(', ');
}
/**
 * Mirror of the `status` tool's gate counters, so the archive states the same
 * thing the live view did: how many tasks carried a gate, how many did not, and
 * how many verdicts sit on tasks that never bound evidence.
 */
function gateSummary(tasks) {
    let gated = 0;
    let work = 0;
    let legacyVerdicts = 0;
    for (const task of tasks) {
        const kind = taskKindOf(task);
        if (kind === 'work') {
            work += 1;
            if (task.verdict !== undefined)
                legacyVerdicts += 1;
        }
        else {
            gated += 1;
        }
    }
    return { gated, work, legacyVerdicts };
}
function gateLine(gates) {
    if (gates.gated === 0) {
        return `off — ${gates.work} work task(s), 0 gated. No gate bound evidence for this work.`;
    }
    const legacy = gates.legacyVerdicts === 0 ? '' : `, ${gates.legacyVerdicts} legacy verdict(s) on work tasks`;
    return `on — ${gates.gated} gated, ${gates.work} work${legacy}`;
}
function memberLine(member) {
    const role = member.role === undefined ? '' : ` — ${cell(member.role)}`;
    const expert = member.expert === undefined ? '' : ` — expert: \`${cell(member.expert)}\``;
    return `- **${cell(member.name)}** (${cell(member.status)})${role}${expert}`;
}
function acceptanceLine(results) {
    const passed = results.filter((result) => result.status === 'passed').length;
    const failed = results.length - passed;
    const failedNames = results
        .filter((result) => result.status !== 'passed')
        .map((result) => truncate(cell(result.criterion), 80));
    const tail = failed === 0 ? '' : ` — failed: ${failedNames.join('; ')}`;
    return `acceptance ${passed}/${results.length} passed${tail}`;
}
function commandLine(results) {
    const shown = results.slice(0, MAX_COMMANDS_PER_TASK).map((result) => {
        const code = result.exitCode === undefined ? '' : ` (exit ${result.exitCode})`;
        return `\`${truncate(cell(result.command), 120)}\` ${cell(result.status)}${code}`;
    });
    const more = results.length > shown.length ? ` … +${results.length - shown.length} more` : '';
    return `commands: ${shown.join('; ')}${more}`;
}
function findingLine(finding) {
    const where = finding.file === undefined
        ? ''
        : ` (${cell(finding.file)}${finding.line === undefined ? '' : `:${finding.line}`})`;
    const resolved = finding.resolved === true ? 'resolved' : 'open';
    return `- [${cell(finding.severity)}] ${cell(finding.id)} ${resolved}${where}: ${truncate(cell(finding.problem), 160)}`;
}
function taskLine(task) {
    const kind = taskKindOf(task);
    const flags = [];
    if (task.verdict !== undefined)
        flags.push(`verdict ${task.verdict}`);
    if (task.round !== undefined)
        flags.push(`round ${task.round}`);
    if (task.supersedes !== undefined && task.supersedes.length > 0)
        flags.push(`replaces ${task.supersedes.join(',')}`);
    if (task.reviewedTaskId !== undefined)
        flags.push(`reviewed ${task.reviewedTaskId}`);
    return `| ${cell(task.id)} | ${cell(kind)} | ${cell(task.status)} | ${cell(task.assignee ?? 'unassigned')} | ${flags.join(', ')} |`;
}
function taskEvidenceLines(task) {
    const lines = [];
    if (task.acceptanceResults !== undefined && task.acceptanceResults.length > 0) {
        lines.push(`- \`${cell(task.id)}\` ${acceptanceLine(task.acceptanceResults)}`);
    }
    if (task.commandsRun !== undefined && task.commandsRun.length > 0) {
        lines.push(`- \`${cell(task.id)}\` ${commandLine(task.commandsRun)}`);
    }
    if (task.verify !== undefined && task.verify.length > 0 && task.commandsRun === undefined) {
        lines.push(`- \`${cell(task.id)}\` declared verify: ${task.verify.map((command) => `\`${truncate(cell(command), 120)}\``).join(', ')} (never run)`);
    }
    return lines;
}
/**
 * Render the archive digest for one team.
 * @param team - the team record as it was archived.
 * @param archivedAt - archive timestamp, defaults to now.
 * @returns Markdown text, bounded to `MAX_SUMMARY_CHARS`.
 */
export function archiveSummaryMarkdown(team, archivedAt = new Date(), archive) {
    const gates = gateSummary(team.tasks);
    const statuses = countBy(team.tasks, (task) => task.status);
    const kinds = countBy(team.tasks, (task) => taskKindOf(task));
    const verdicts = countBy(team.tasks.filter((task) => task.verdict !== undefined), (task) => task.verdict ?? 'unknown');
    const open = team.tasks.filter((task) => !TERMINAL_STATUSES.includes(task.status));
    const changedPaths = [...new Set(team.tasks.flatMap((task) => task.changedPaths ?? []))].sort();
    const lines = [];
    lines.push(SUMMARY_HEADER, '');
    lines.push(`**${cell(team.name)}** (\`${cell(team.id)}\`), archived ${archivedAt.toISOString()}.`, '');
    // This file is bounded and derived; the two records next to it are the
    // evidence. Name them explicitly so an archive reader never mistakes the
    // digest for the authoritative history.
    lines.push(`- archive id: \`${cell(team.id)}\``);
    if (archive)
        lines.push(`- archive generation: \`${cell(archive.generation)}\``);
    const archivePath = archive?.path ?? `archive/${team.id}`;
    lines.push(`- canonical team record: \`${cell(archivePath)}/team.json\` (next to this summary; authoritative)`);
    // A ledger is named only when events were actually committed to it:
    // `findingLedgerHead` is set exactly when `finding-dispositions.jsonl` exists at
    // archive time. Claiming one unconditionally sent readers to a file that is not
    // there — `stage4-t8-formal-close` recorded no findings at all and still promised one.
    if (team.findingLedgerHead !== undefined) {
        lines.push(`- canonical finding ledger: \`${cell(archivePath)}/finding-dispositions.jsonl\` (next to this summary; authoritative)`);
    }
    lines.push('- this summary is bounded and derived — the canonical records above decide what happened');
    lines.push('');
    lines.push('## Overview', '');
    lines.push(`- created: ${iso(team.createdAt)}`);
    lines.push(`- captain session: \`${cell(team.captainSessionId) || 'unknown'}\``);
    lines.push(`- profile: ${team.profile === undefined ? '_none (ad-hoc team)_' : `\`${cell(team.profile.name)}\``}`);
    lines.push(`- quality gates: ${gateLine(gates)}`);
    lines.push(`- purpose: ${orNone(team.description)}`);
    if (team.halted === true)
        lines.push(`- halted: yes (at ${iso(team.haltedAt)})`);
    if (team.escalated === true)
        lines.push('- escalated: yes (the review/repair loop hit its ceiling)');
    lines.push('', '## Delivery', '');
    lines.push(`- tasks: ${team.tasks.length} — ${formatCounts(statuses, ['completed', 'failed', 'cancelled'])}`);
    lines.push(`- kinds: ${formatCounts(kinds, ['requirements', 'implementation', 'verification', 'review', 'repair', 'integration', 'work'])}`);
    lines.push(`- verdicts: ${formatCounts(verdicts, ['pass', 'needs_revision', 'reject'])}`);
    // Deliberately no "open work: none" here. This section holds counts the
    // record actually proves; whether a team may declare delivery is decided by
    // `canDeclareDelivery`, which this digest never evaluates. Task closure is
    // reported under `## Tasks` instead, worded as task state.
    if (changedPaths.length === 0) {
        lines.push('- changed paths: none recorded');
    }
    else {
        const shown = changedPaths.slice(0, MAX_CHANGED_PATHS).map((path) => `\`${cell(path)}\``);
        const more = changedPaths.length > shown.length ? ` … +${changedPaths.length - shown.length} more` : '';
        lines.push(`- changed paths (${changedPaths.length}): ${shown.join(', ')}${more}`);
    }
    lines.push('', `## Members (${team.members.length})`, '');
    if (team.members.length === 0)
        lines.push('_no teammates; the captain worked alone_');
    else
        lines.push(...team.members.map(memberLine));
    lines.push('', `## Tasks (${team.tasks.length})`, '');
    if (team.tasks.length === 0)
        lines.push('_no tasks_');
    else {
        lines.push('| task | kind | status | assignee | flags |');
        lines.push('| --- | --- | --- | --- | --- |');
        lines.push(...team.tasks.map(taskLine));
    }
    // Task closure belongs to task state, not to delivery. A team can have every
    // task terminal (1 failed, 5 cancelled, escalated) and still be blocked by
    // open quality gates and unproven cancelled writes, so the neutral wording
    // says out loud what a terminal status does not claim.
    if (team.tasks.length > 0) {
        if (open.length === 0) {
            lines.push('', '- task status: every task reached a terminal status (completed, failed or cancelled); a terminal status is not a delivery verdict');
        }
        else {
            lines.push('', `- open work: ${open.map((task) => `${cell(task.id)} (${cell(task.status)})`).join(', ')}`);
        }
    }
    const withFindings = team.tasks.filter((task) => (task.findings ?? []).length > 0);
    if (withFindings.length > 0) {
        lines.push('', '## Review findings', '');
        for (const task of withFindings) {
            const findings = task.findings ?? [];
            lines.push(`### ${cell(task.id)} — ${cell(task.verdict ?? 'no verdict')} (${findings.length} finding(s))`, '');
            lines.push(...findings.slice(0, MAX_FINDINGS_PER_TASK).map(findingLine));
            if (findings.length > MAX_FINDINGS_PER_TASK) {
                lines.push(`- … +${findings.length - MAX_FINDINGS_PER_TASK} more`);
            }
            lines.push('');
        }
    }
    // Resolved, withdrawn and superseded revisions are the only durable record of
    // how a finding was closed. They are not in `task.findings` (which holds the
    // current set), so a digest that lists only current findings loses the very
    // audit trail an archive exists to preserve.
    const dispositionEvents = team.tasks.flatMap((task) => (task.findingHistory ?? [])
        .filter((event) => event.action === 'resolved' || event.action === 'withdrawn' || event.action === 'superseded')
        .map((event) => ({ owner: task, event })));
    if (dispositionEvents.length > 0 || team.findingLedgerHead !== undefined) {
        lines.push('', '## Finding disposition history', '');
        lines.push(`- ledger head: ${team.findingLedgerHead === undefined ? 'unknown' : `${team.findingLedgerHead} committed event(s)`}`);
        const counts = countBy(dispositionEvents, (item) => item.event.action);
        lines.push(`- recorded dispositions: ${formatCounts(counts, ['resolved', 'withdrawn', 'superseded'])}`);
        for (const { owner, event } of dispositionEvents.slice(0, 50)) {
            const revision = event.revision.length > 12 ? `${event.revision.slice(0, 12)}…` : event.revision;
            const review = event.resolvingReviewTaskId === undefined
                ? ''
                : ` — resolved by ${cell(event.resolvingReviewTaskId)} attempt ${cell(event.resolvingReviewAttempt ?? 'unknown')}`;
            lines.push(`- ${cell(event.action)} \`${cell(owner.id)}\` attempt ${cell(event.attempt ?? owner.attempt)} ${cell(event.finding.id)}@${cell(revision)} (${cell(event.finding.severity)}): ${truncate(cell(event.finding.problem), 120)}${review}`);
        }
        if (dispositionEvents.length > 50)
            lines.push(`- … +${dispositionEvents.length - 50} more`);
    }
    const evidence = team.tasks.flatMap(taskEvidenceLines);
    if (evidence.length > 0) {
        lines.push('', '## Evidence recorded', '');
        lines.push(...evidence);
    }
    const render = lines.join('\n').replace(/\n{3,}/gu, '\n\n');
    if (render.length <= MAX_SUMMARY_CHARS)
        return render;
    // Leave room for the truncation marker so the bound is a real bound.
    return `${render.slice(0, MAX_SUMMARY_CHARS - 40).trimEnd()}\n… [truncated]\n`;
}
