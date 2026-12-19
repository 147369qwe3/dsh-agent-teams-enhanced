import { assertStateWriter } from "./state-writer.js";
/**
 * Team state persistence and pure team-logic rules.
 *
 * State lives on disk under `<workspace>/<stateDir>/<teamId>/`:
 * - `team.json` — the durable {@link TeamState} record
 * - `inbox/<agentKey>.jsonl` — one JSONL mailbox per agent (`captain` or a
 *   member name), mirroring the Claude Code AgentTeams mailbox layout
 *
 * All mutations run through an in-process per-team queue so read-modify-write
 * stays serial; `fs/promises` is used directly because the plugin owns this
 * bookkeeping (host-plane state, like session persistence) and the abstract
 * `fs` service offers no directory deletion.
 * @module dsh-agent-teams/state
 */
import { createHash, randomUUID } from 'node:crypto';
import { validateControlledRun } from "./workflow-types.js";
import { validMetricsState } from "./run-metrics.js";
import { readFileSync, realpathSync, renameSync } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FINDING_SEVERITIES, REVIEW_VERDICTS, TASK_KINDS, TERMINAL_TASK_STATUSES } from "./types.js";
import { hasValidQualityTaskFields, isReviewPolicy, isValidFindingLine, normalizeBlankOptionalTaskFields } from "./quality-gates.js";
import { teamLeadMatch } from "./lineage.js";
import { RERUN_TIMEOUT_MAX_MS, RERUN_TIMEOUT_MIN_MS } from "./rerun.js";
export { amendTaskContract, buildCoverageMatrix, canDeclareDelivery, classifyChangedPath, collectChangedPaths, defaultQualityDeliveryGraph, describeQualityLoop, evaluateQualityCompletion, hasValidQualityTaskFields, isQualityKind, isTaskRevision, isValidFindingLine, normalizeBlankOptionalTaskFields, normalizeSentinelNumericTaskFields, pathMatchesScope, planQualityFollowUp, qualityPlanningPrompt, resumeTeamState, sanitizeReviewAcceptance, sanitizeReviewObjective, taskKindOf, validateCreateTask, } from "./quality-gates.js";
/** Mailbox key of the captain. */
export const CAPTAIN_KEY = 'captain';
/** A crashed live-delivery attempt becomes retryable after this interval. */
const MAILBOX_DELIVERY_LEASE_MS = 60_000;
/** Single message length limit, in bytes of the serialized JSONL line. */
export const MAILBOX_MAX_MESSAGE_BYTES = 64 * 1024;
/**
 * Per-recipient inbox total message count limit. Count (not bytes) is the
 * cheaper bound here: it is computed by counting newline-delimited records in
 * the already-read existing text, without re-serializing every message. The
 * count is also stable under message edits that only change a flag.
 */
export const MAILBOX_MAX_MESSAGES = 100;
/** Durable deny-list for AgentTeams members that must never be resumed. */
const RETIRED_MEMBERS_FILE = 'retired-members.json';
/**
 * Per-team append-only audit of refused task-level tool policies.
 *
 * A refusal is thrown before `writeTeam`, so `team.json` must stay byte-for-byte
 * unchanged and the in-memory `task.toolPolicyRejections` trace dies with the
 * stack unwind. A separate line-delimited file inside the team directory keeps
 * that trace without writing team state, and it archives with the team.
 */
export const TOOL_POLICY_REJECTIONS_FILE = 'tool-policy-rejections.jsonl';
/**
 * Per-team append-only consult trace (contract §5).
 *
 * Written as a file, not a session event: this host's
 * `KNOWN_SESSION_EVENT_TYPES` registers no `agent-teams/*` type, so
 * `appendTeamEvent` silently drops those appends.
 */
export const CONSULT_TRACE_FILE = 'consult-trace.jsonl';
/**
 * Size at which a per-team JSONL audit file rotates to `<file>.1`.
 *
 * Both audit files are append-only and never read back to completion by the
 * running plugin, so an unbounded file only ever costs disk and an ever-slower
 * `status` read. One previous generation is enough to answer "what happened
 * just before this", which is the question these files exist for.
 */
export const AUDIT_FILE_ROTATE_BYTES = 512 * 1024;
/** In-process per-team mutation queues (promise chains). */
const locks = new Map();
const STATE_LOCK_PREFIX = '@agent-teams-state-lock:';
/**
 * Mark a queue as belonging to a state root. The JSON frame avoids guessing a
 * root boundary from ':' delimiters: session ids and paths may both contain
 * colons (notably Windows drive letters). An opaque string without this exact
 * frame remains an ordinary process-local lock key.
 */
export function stateLockKey(scope, stateRoot, suffix = '') {
    return STATE_LOCK_PREFIX + JSON.stringify([scope, stateRoot, suffix]);
}
function parseStateLockKey(key) {
    if (!key.startsWith(STATE_LOCK_PREFIX))
        return undefined;
    try {
        const value = JSON.parse(key.slice(STATE_LOCK_PREFIX.length));
        if (!Array.isArray(value) || value.length !== 3 || value.some(item => typeof item !== 'string'))
            return undefined;
        const [scope, root, suffix] = value;
        if (!['team', 'archive', 'captain', 'probe', 'preflight', 'retired-members'].includes(scope) || root === '')
            return undefined;
        return { scope, root, suffix };
    }
    catch {
        return undefined;
    }
}
/**
 * Serialize mutations of one team across the whole process.
 * @param key - the team id (or any mutation scope).
 * @param fn - the mutation to run exclusively.
 * @returns the mutation's result.
 */
export async function withTeamLock(key, fn) {
    // Structured mutation scopes carry a state root. Canonicalize that root
    // before using the key as a process-local queue name: otherwise two aliases
    // (for example a junction and its target) share ownership but run their
    // read-modify-write callbacks concurrently. Arbitrary queue names remain
    // opaque process-local keys and never create or claim a state directory.
    let queueKey = key;
    const structured = parseStateLockKey(key);
    if (structured !== undefined) {
        assertStateWriter(structured.root);
        queueKey = stateLockKey(structured.scope, realpathSync(structured.root), structured.suffix);
    }
    const previous = locks.get(queueKey) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    locks.set(queueKey, tail);
    await previous;
    try {
        if (structured !== undefined)
            assertStateWriter(structured.root);
        return await fn();
    }
    finally {
        release();
        // Drop this key's queue entry once we are still its tail, so settled
        // teams do not leave one resolved promise chained forever (the same
        // cleanup discipline as the scheduler's serializeMember). A successor
        // that already appended itself owns the map slot; keep its entry.
        if (locks.get(queueKey) === tail)
            locks.delete(queueKey);
    }
}
/**
 * Keys with an in-process lock queue (held or waiting), snapshot for
 * diagnostics and leak checks. The queue promises themselves stay private.
 */
export function teamLockQueueKeys() {
    return [...locks.keys()];
}
/** Longest key emitted before truncating and appending a digest. */
const MAX_KEY_LENGTH = 48;
/** Short stable digest, used to keep otherwise-colliding keys distinct. */
function keyDigest(name) {
    return createHash('sha256').update(name).digest('hex').slice(0, 8);
}
/**
 * Fold a free-form name into a safe path/key segment.
 *
 * Unicode letters and digits survive, so CJK/Cyrillic/Greek names stay
 * distinct and readable; everything else — spaces, punctuation, path
 * separators, control characters — folds to `-`. An ASCII-only whitelist
 * mapped *every* non-Latin name onto one shared fallback, which silently
 * merged their mailboxes and rejected the second such member as a duplicate.
 *
 * A name with no letters or digits at all (pure emoji or punctuation) cannot
 * yield a readable key, so it gets a digest rather than a shared constant.
 * Over-long names are truncated with a digest appended, so names sharing a
 * long prefix stay distinct and the result stays within filesystem limits
 * (CJK costs 3 bytes per character in UTF-8).
 *
 * @param name - any user-supplied name.
 * @returns a non-empty key safe as a single path segment.
 */
export function sanitizeKey(name) {
    const cleaned = name.normalize('NFC').trim().toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '');
    if (cleaned === '')
        return `k-${keyDigest(name)}`;
    const points = [...cleaned];
    if (points.length > MAX_KEY_LENGTH) {
        return `${points.slice(0, MAX_KEY_LENGTH).join('')}-${keyDigest(name)}`;
    }
    return cleaned;
}
/**
 * Whether `dependencies` are all satisfied (every named task exists and
 * completed) for the given task list.
 * @param tasks - the team's tasks.
 * @param dependencies - task ids the candidate depends on.
 * @returns the ids that are still unsatisfied, empty when claimable.
 */
export function unsatisfiedDependencies(tasks, dependencies) {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    return dependencies.filter((id) => byId.get(id)?.status !== 'completed');
}
/**
 * The allowed task status transitions, keyed by current status.
 * Terminal statuses have no outgoing transitions.
 */
export const TASK_TRANSITIONS = {
    pending: ['claimed', 'cancelled'],
    claimed: ['in_progress', 'failed', 'cancelled'],
    in_progress: ['completed', 'failed', 'cancelled'],
    completed: [],
    failed: [],
    cancelled: [],
};
/**
 * Validate one task status transition.
 * @param current - the task's current status.
 * @param next - the requested status.
 * @returns the transition error, or undefined when allowed.
 */
export function transitionError(current, next) {
    if (current === next)
        return undefined;
    if (!TASK_TRANSITIONS[current].includes(next)) {
        return `task status cannot move from "${current}" to "${next}"`;
    }
    return undefined;
}
/** Execution results belong to one attempt; a retry must produce its own evidence. */
function clearAttemptResult(task) {
    task.output = undefined;
    task.verdict = undefined;
    task.findings = undefined;
    task.changedPaths = undefined;
    task.acceptanceResults = undefined;
    task.commandsRun = undefined;
    task.environmentFailure = undefined;
}
/** Conservatively retain every identity that could have written this task. */
function recordWriteAuthor(task, assignee) {
    if (task.kind !== 'implementation' && task.kind !== 'repair')
        return;
    task.writeAuthorsComplete ??= (task.attempt ?? 0) === 0;
    task.writeAuthors = [...new Set([...(task.writeAuthors ?? []),
            ...((task.attempt ?? 0) > 0 && task.assignee !== undefined ? [task.assignee] : []),
            ...(assignee === undefined ? [] : [assignee])])];
}
/** Activate the task's current generation for one owner and return its capability id. */
export function appendWriteLifecycle(task, event, details = {}) {
    const lifecycle = task.writeLifecycle ?? [];
    lifecycle.push({ seq: lifecycle.length + 1, event, at: Date.now(), ...details });
    task.writeLifecycle = lifecycle;
}
export function setWriteBaseline(task, snapshot, scope, owner, workspace) {
    const attempt = (task.attempt ?? 0) + 1;
    task.writeBaseline = { attempt, scope: [...scope], snapshot, owner, ...(workspace === undefined ? {} : { workspace }) };
    appendWriteLifecycle(task, 'baseline', { attempt, owner, scope: [...scope], snapshot });
}
export function activateTaskAttempt(task, assignee) {
    recordWriteAuthor(task, assignee);
    const attemptId = randomUUID();
    if (task.kind === 'implementation' || task.kind === 'repair') {
        if (task.writeBaseline?.attempt !== (task.attempt ?? 0) || task.writeBaseline.owner !== assignee
            || task.writeBaseline.snapshot.gaps?.length || task.writeBaseline.snapshot.artifacts.some(item => item.unreadable || item.present && !item.sha256)) {
            throw new Error(`task ${task.id} cannot receive a write capability without a complete pre-write baseline`);
        }
        task.writeBaseline.attemptId = attemptId;
        appendWriteLifecycle(task, 'capability-granted', { attempt: task.attempt, attemptId, owner: assignee });
    }
    task.status = 'claimed';
    task.assignee = assignee;
    task.attemptId = attemptId;
    delete task.handoffPreparation;
    task.handoffId = undefined;
    task.reassigning = false;
    clearAttemptResult(task);
    task.updatedAt = Date.now();
    return attemptId;
}
/** Start a fresh task generation for one owner. */
export function beginTaskAttempt(task, assignee) {
    recordWriteAuthor(task, assignee);
    task.attempt = (task.attempt ?? 0) + 1;
    return activateTaskAttempt(task, assignee);
}
/**
 * Revoke the current worker immediately. Clearing its capability makes old
 * updates stale; a separate handoff generation serializes async quiescence.
 */
/** Cancel one unfinished task without returning it to the ready pool. */
export function cancelUnfinishedTask(task, output) {
    if (TERMINAL_TASK_STATUSES.includes(task.status))
        return;
    task.status = 'cancelled';
    if (task.kind === 'implementation' || task.kind === 'repair') {
        const lifecycle = task.writeLifecycle ?? [];
        const granted = task.attemptId !== undefined || lifecycle.some(event => event.event === 'capability-granted');
        if (granted && !lifecycle.some(event => event.event === 'capability-revoked' && event.attemptId === task.attemptId)) {
            appendWriteLifecycle(task, 'capability-revoked', { attempt: task.attempt, attemptId: task.attemptId, owner: task.assignee });
        }
        appendWriteLifecycle(task, 'cancelled', { attempt: task.attempt, attemptId: task.attemptId, owner: task.assignee });
        const neverStarted = task.attempt === 0 && !granted && task.writeBaseline === undefined
            && lifecycle.filter(event => event.event === 'created').length === 1
            && !lifecycle.some(event => event.event === 'baseline' || event.event === 'writer-quiescent');
        task.cancelledWriteAudit = neverStarted
            ? { state: 'audited-no-execution', scope: task.inScope }
            : { state: 'residual-unknown', scope: task.writeBaseline?.scope, baseline: task.writeBaseline?.snapshot, reason: 'Cancellation has not proved the complete writer cohort quiescent and captured a stable final snapshot.' };
    }
    task.attemptId = undefined;
    delete task.handoffPreparation;
    task.handoffId = undefined;
    task.reassigning = false;
    if (output !== undefined)
        task.output = output;
    task.updatedAt = Date.now();
}
export function invalidateTaskAttempt(task, nextAssignee, reassigning = false) {
    if (TERMINAL_TASK_STATUSES.includes(task.status)) {
        // A terminal task is immutable: revoke any outstanding attempt id so stale
        // reports from that generation cannot land, but never revive it or discard
        // the verdict/evidence it finished with. Retries open a new task round.
        task.attemptId = undefined;
        delete task.handoffPreparation;
        task.handoffId = undefined;
        task.reassigning = false;
        task.updatedAt = Date.now();
        return;
    }
    recordWriteAuthor(task);
    delete task.handoffPreparation;
    task.attemptId = undefined;
    task.handoffId = randomUUID();
    task.status = 'pending';
    task.assignee = nextAssignee;
    task.reassigning = reassigning;
    clearAttemptResult(task);
    task.updatedAt = Date.now();
}
/** Upper bound for one member progress note (matches the handoff brief budget). */
export const PROGRESS_NOTE_MAX_CHARS = 2048;
/**
 * Upper bound for one task's progress-note trail.
 *
 * Notes are append-only and never cleared by reassignment, so without a cap a
 * long-running task grows `team.json` forever: twenty notes is already ~45 KB of
 * worst-case durable state per task, enough for a successor to read the trail
 * while keeping the file bounded. The cap is enforced on both sides: the writer
 * refuses the append (the caller sees why instead of losing the oldest note),
 * and the reader treats an over-long trail as corrupt state.
 */
export const PROGRESS_NOTE_MAX_COUNT = 20;
/** Whether one persisted value is a well-formed progress note. */
export function isTaskProgressNote(value) {
    if (!isRecord(value))
        return false;
    const note = value['note'];
    if (!nonemptyString(note) || !nonemptyString(value['author']))
        return false;
    // The write path caps the length before it persists; a hand-edited team.json
    // must not smuggle an over-long note past the durable reader either.
    if (note.length > PROGRESS_NOTE_MAX_CHARS)
        return false;
    const at = value['at'];
    if (!(typeof at === 'number' && Number.isSafeInteger(at) && at >= 0))
        return false;
    const attempt = value['attempt'];
    if (attempt !== undefined && !(typeof attempt === 'number' && Number.isSafeInteger(attempt) && attempt >= 0))
        return false;
    if (value['attemptId'] !== undefined && !nonemptyString(value['attemptId']))
        return false;
    return true;
}
/**
 * Validate one optional progress note supplied to a tool call.
 *
 * Omitting the parameter is how a caller says "this update carries no note";
 * `null` is not a second spelling of omission: the tool schema already refuses
 * it, and this function refuses it too, so no caller can quietly drop a note it
 * meant to send. A blank or over-long string is a mistake worth surfacing
 * instead of silently dropping, so it is rejected rather than trimmed away.
 * @param value - raw `progress_note` argument.
 * @returns the trimmed note, or undefined when the argument was omitted.
 */
export function parseProgressNote(value) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string') {
        throw new Error('progress_note must be a string; omit the parameter when this update has no note');
    }
    const note = value.trim();
    if (note === '') {
        throw new Error('progress_note must not be blank; omit the parameter when this update has no note');
    }
    if (note.length > PROGRESS_NOTE_MAX_CHARS) {
        throw new Error(`progress_note is ${note.length} characters; keep one progress note within ${PROGRESS_NOTE_MAX_CHARS}`);
    }
    return note;
}
/**
 * Append one progress note to the task's current generation.
 *
 * Notes are append-only: a later attempt adds to the trail instead of replacing
 * it, and reassignment never clears them, so a successor can read both the
 * current picture and how the work got there.
 *
 * The trail is capped at {@link PROGRESS_NOTE_MAX_COUNT}. At the cap this
 * refuses the append instead of dropping or overwriting the oldest note: a
 * silent eviction would lose the earliest handover picture while telling the
 * caller everything was recorded.
 * @param task - task the note belongs to (mutated in place).
 * @param note - trimmed note body.
 * @param author - member name or {@link CAPTAIN_KEY}, decided by the caller's identity.
 * @returns the recorded entry.
 */
export function appendTaskProgressNote(task, note, author) {
    const existing = task.progressNotes ?? [];
    if (existing.length >= PROGRESS_NOTE_MAX_COUNT) {
        throw new Error(`task ${task.id} already holds ${existing.length} progress notes; the trail is capped at ${PROGRESS_NOTE_MAX_COUNT}, so this note was refused`);
    }
    const entry = {
        note,
        author,
        at: Date.now(),
        attempt: task.attempt ?? 0,
        ...task.attemptId === undefined ? {} : { attemptId: task.attemptId },
    };
    if (!isTaskProgressNote(entry))
        throw new Error('invalid progress note');
    task.progressNotes = [...existing, entry];
    return entry;
}
/**
 * The newest progress note recorded on a task, if any.
 * @param task - task to read.
 * @returns the latest note, or undefined when none was recorded.
 */
export function latestProgressNote(task) {
    const notes = task.progressNotes;
    if (notes === undefined || notes.length === 0)
        return undefined;
    return notes[notes.length - 1];
}
/**
 * Create the team directory structure and the initial team record.
 * @param stateRoot - resolved absolute state root directory.
 * @param state - the initial team record.
 */
/**
 * Create one team directory, refusing a record the durable reader would reject.
 *
 * The write is not the place to discover that, say, two tasks share an id: the
 * directory would already exist and every later `readTeam` would throw on a
 * record this function itself produced. The tool paths build the record, so they
 * are checked here before the first byte lands (`writeTeam` deliberately keeps
 * its raw-write contract, see `issue-188.test.mjs`).
 * @param stateRoot - resolved absolute state root directory.
 * @param state - the record to create.
 */
export async function createTeamDir(stateRoot, state) {
    assertStateWriter(stateRoot);
    assertWritableTeam(state);
    const dir = join(stateRoot, state.id);
    await mkdir(join(dir, 'inbox'), { recursive: true });
    await atomicWriteText(join(dir, 'team.json'), JSON.stringify(state, null, 2));
}
/**
 * Read one team record; `undefined` when absent.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team's sanitized id.
 */
export function findingLedgerPath(stateRoot, teamId) {
    return join(stateRoot, teamId, 'finding-dispositions.jsonl');
}
export function findingEventKey(event) {
    return `${event.eventId}\0${event.taskId ?? ''}\0${event.revision}`;
}
export async function reconcileFindingLedger(stateRoot, team, append) {
    if (append)
        assertStateWriter(stateRoot);
    const path = findingLedgerPath(stateRoot, team.id);
    let lines = [];
    let ledgerMissing = false;
    try {
        lines = (await readFile(path, 'utf8')).split(/\r?\n/u).filter(Boolean);
    }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            // A missing ledger only proves corruption when the committed state says one
            // already existed. On the write path the in-memory `findingHistory` also
            // holds the events this very update is about to append, so treating it as
            // evidence of a prior ledger made the first findings submission fail
            // forever: the file was written only after this check passed. Fall through
            // with an empty ledger so this write creates it and records its head.
            if (team.findingLedgerHead !== undefined)
                return 'finding ledger is missing despite recorded finding history';
            if (!append && team.tasks.some(task => (task.findingHistory?.length ?? 0) > 0))
                return 'finding ledger is missing despite recorded finding history';
            ledgerMissing = true;
        }
        else {
            return `finding ledger unreadable: ${String(error)}`;
        }
    }
    const ledger = [];
    const ids = new Set();
    for (let index = 0; index < lines.length; index += 1) {
        try {
            const value = JSON.parse(lines[index]);
            if (!isFindingHistoryEvent(value) || value.ledgerSeq !== index + 1 || value.teamId !== team.id || ids.has(value.eventId))
                return `finding ledger invalid at sequence ${index + 1}`;
            ids.add(value.eventId);
            ledger.push(value);
        }
        catch {
            return `finding ledger contains malformed JSON at line ${index + 1}`;
        }
    }
    if (team.findingLedgerHead !== undefined && team.findingLedgerHead !== ledger.length)
        return `finding ledger head mismatch: state=${team.findingLedgerHead}, ledger=${ledger.length}`;
    if (!append) {
        if (ledger.length > 0 && team.findingLedgerHead === undefined)
            return 'finding ledger exists without a committed state head';
        for (const task of team.tasks)
            for (const event of task.findingHistory ?? []) {
                const found = ledger.find(item => item.eventId === event.eventId);
                if (found === undefined || findingEventKey(found) !== findingEventKey({ ...event, taskId: task.id }))
                    return `finding ledger is missing or mismatches event ${event.eventId}`;
            }
        return undefined;
    }
    const serializedById = new Map(ledger.map(event => [event.eventId, JSON.stringify(event)]));
    const newEvents = [];
    for (const task of team.tasks) {
        const history = task.findingHistory ?? (task.findingHistory = []);
        if (task.findings?.length && !history.some(event => (event.action === 'observed' || event.action === 'withdrawn' || event.action === 'superseded' || event.action === 'resolved') && event.attempt === task.attempt)) {
            return `finding task ${task.id} has current findings without a recorded immutable observation; refusing to synthesize legacy provenance`;
        }
        for (const finding of task.findings ?? []) {
            const revision = createHash('sha256').update(JSON.stringify({ id: finding.id, severity: finding.severity, file: finding.file, line: finding.line, problem: finding.problem, requiredFix: finding.requiredFix })).digest('hex');
            if (!history.some(event => event.revision === revision && event.finding.id === finding.id && event.attempt === task.attempt))
                return `finding task ${task.id} current finding ${finding.id} is absent from immutable history`;
        }
        for (const event of history) {
            const enriched = { ...event, teamId: team.id, taskId: task.id };
            const existing = serializedById.get(enriched.eventId);
            if (existing !== undefined) {
                const prior = JSON.parse(existing);
                if (findingEventKey(prior) !== findingEventKey(enriched) || prior.revision !== enriched.revision)
                    return `finding ledger event mismatch: ${event.eventId}`;
                event.ledgerSeq = prior.ledgerSeq;
                continue;
            }
            enriched.ledgerSeq = ledger.length + newEvents.length + 1;
            event.teamId = team.id;
            event.taskId = task.id;
            event.ledgerSeq = enriched.ledgerSeq;
            newEvents.push(enriched);
        }
    }
    if (!append)
        return undefined;
    if (newEvents.length > 0)
        await appendFile(path, `${newEvents.map(event => JSON.stringify(event)).join('\n')}\n`, { encoding: 'utf8', flag: 'a' });
    // A team whose ledger never existed and that records no findings keeps
    // `findingLedgerHead` unset: claiming a head without a file would turn every
    // later read into "finding ledger is missing despite recorded finding history".
    if (!ledgerMissing || newEvents.length > 0)
        team.findingLedgerHead = ledger.length + newEvents.length;
    return undefined;
}
export function isFindingHistoryEvent(value) {
    if (!isRecord(value))
        return false;
    const finding = value['finding'];
    return typeof value['eventId'] === 'string' && value['eventId'] !== ''
        && Number.isSafeInteger(value['ledgerSeq']) && Number.isSafeInteger(value['seq'])
        && typeof value['teamId'] === 'string' && typeof value['taskId'] === 'string'
        && (value['attempt'] === undefined || Number.isSafeInteger(value['attempt']))
        && isFiniteNumber(value['at']) && typeof value['actor'] === 'string'
        && ['observed', 'defer-note', 'risk-acceptance-note', 'resolved', 'withdrawn', 'superseded'].includes(value['action'])
        && (value['supersedesEventId'] === undefined || typeof value['supersedesEventId'] === 'string')
        && describeFindingDefect(finding) === undefined && typeof value['revision'] === 'string';
}
export async function readTeam(stateRoot, teamId) {
    try {
        const raw = await readFile(join(stateRoot, teamId, 'team.json'), 'utf8');
        const value = JSON.parse(stripLeadingBom(raw));
        const team = coerceTeamState(value, teamId);
        if (team === undefined) {
            throw new Error(`invalid AgentTeams state in team "${teamId}": ${describeTeamStateDefect(value, teamId)}`);
        }
        team.findingLedgerError = await reconcileFindingLedger(stateRoot, team, false);
        return team;
    }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return undefined;
        }
        throw error;
    }
}
/**
 * Synchronously read one team record while a continuable child is being
 * composed. Harness requires child setup contributions to be synchronous;
 * this narrow boundary lets a cold-resumed member restore its durable model
 * selection before its first request can be published.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team's sanitized id.
 * @returns the team record, or `undefined` when absent.
 */
export function readTeamSync(stateRoot, teamId) {
    try {
        const raw = readFileSync(join(stateRoot, teamId, 'team.json'), 'utf8');
        const value = JSON.parse(stripLeadingBom(raw));
        const team = coerceTeamState(value, teamId);
        if (team === undefined) {
            throw new Error(`invalid AgentTeams state in team "${teamId}": ${describeTeamStateDefect(value, teamId)}`);
        }
        return team;
    }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return undefined;
        }
        throw error;
    }
}
/**
 * Persist one team record (inside the caller's lock).
 * @param stateRoot - resolved absolute state root directory.
 * @param state - the record to persist.
 * @param commit - gate and synchronous effect for a cancellation-sensitive replacement.
 */
export async function writeTeam(stateRoot, state, commit) {
    assertStateWriter(stateRoot);
    if (state.findingLedgerError !== undefined)
        throw new Error(`finding ledger integrity error: ${state.findingLedgerError}`);
    if (!validEscalationResolutions(state.escalationResolutions))
        throw new Error('invalid escalation resolution audit');
    let priorState;
    try {
        priorState = JSON.parse(await readFile(join(stateRoot, state.id, 'team.json'), 'utf8'));
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    const priorResolutions = priorState?.escalationResolutions ?? [];
    const nextResolutions = state.escalationResolutions ?? [];
    if (nextResolutions.length < priorResolutions.length || JSON.stringify(nextResolutions.slice(0, priorResolutions.length)) !== JSON.stringify(priorResolutions))
        throw new Error('escalation resolution audit is append-only');
    const additions = nextResolutions.slice(priorResolutions.length);
    if (additions.length > 1 || additions.length === 1 && (priorState?.escalated !== true || state.escalated !== false) || priorState?.escalated === true && state.escalated === false && additions.length !== 1)
        throw new Error('escalation resolution and flag must commit atomically');
    const ledgerError = await reconcileFindingLedger(stateRoot, state, true);
    if (ledgerError !== undefined)
        throw new Error(`finding ledger integrity error: ${ledgerError}`);
    await atomicWriteText(join(stateRoot, state.id, 'team.json'), JSON.stringify(state, null, 2), commit);
}
/**
 * Refuse to persist a record the durable reader would reject.
 *
 * The parser is still the primary guard (see `issue-188.test.mjs`: the raw
 * writer promises no validation), but a single unvalidated field reaching disk
 * takes down every AgentTeams tool for that team on the next read — the write
 * succeeds and the read throws forever. Callers that derive task fields from
 * tool input use this immediately before `writeTeam`, so an invalid value fails
 * the call instead of corrupting the record.
 *
 * Legacy corruption already on disk is unaffected: the reader keeps
 * diagnosing it, and nothing here rewrites or migrates it.
 * @param state - the record about to be persisted.
 */
export function assertWritableTeam(state) {
    // Widen first: the predicate would otherwise narrow `TeamState` to `never`
    // in the false branch and hide the very fields the diagnostic reads.
    const record = state;
    if (isTeamState(record, state.id))
        return;
    throw new Error(`refusing to persist an invalid AgentTeams record in team "${state.id}": ${describeTeamStateDefect(record, state.id)}`);
}
/** Read the durable set of member session ids retired by remove/delete. */
function parseRetiredMemberIds(raw) {
    const parsed = JSON.parse(stripLeadingBom(raw));
    if (!Array.isArray(parsed) || parsed.some(value => typeof value !== 'string' || value === '')) {
        throw new Error('invalid AgentTeams retired member index');
    }
    return new Set(parsed);
}
/** Synchronous role hydration before the host's first prompt assembly. */
export function readRetiredMemberIdsSync(stateRoot) {
    try {
        return parseRetiredMemberIds(readFileSync(join(stateRoot, RETIRED_MEMBERS_FILE), 'utf8'));
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return new Set();
        throw error;
    }
}
export async function readRetiredMemberIds(stateRoot) {
    try {
        return parseRetiredMemberIds(await readFile(join(stateRoot, RETIRED_MEMBERS_FILE), 'utf8'));
    }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return new Set();
        }
        throw error;
    }
}
/** Atomically add session ids to the durable retired-member deny-list. */
export async function recordRetiredMemberIds(stateRoot, memberIds) {
    const additions = memberIds.filter(id => id !== '');
    if (additions.length === 0)
        return;
    await withTeamLock(stateLockKey('retired-members', stateRoot), async () => {
        const retired = await readRetiredMemberIds(stateRoot);
        for (const id of additions)
            retired.add(id);
        await mkdir(stateRoot, { recursive: true });
        await atomicWriteText(join(stateRoot, RETIRED_MEMBERS_FILE), `${JSON.stringify([...retired].sort(), null, 2)}\n`);
    });
}
function isTaskToolPolicyRejectionRecord(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return false;
    const record = value;
    return record['event'] === 'task-tool-policy-rejected'
        && typeof record['teamId'] === 'string'
        && typeof record['taskId'] === 'string'
        && typeof record['reasonCode'] === 'string'
        && record['reasonCode'] !== ''
        && typeof record['operation'] === 'string'
        && typeof record['taskPolicy'] === 'string'
        && typeof record['at'] === 'number'
        && Number.isSafeInteger(record['at'])
        && Array.isArray(record['requestedExtraTools']);
}
/**
 * Append lines to a per-team audit file, rotating it first when the next write
 * would cross {@link AUDIT_FILE_ROTATE_BYTES}.
 *
 * Rotation replaces the previous generation (`<file>.1`) instead of chaining
 * forever: the plugin never reads these files to decide anything, so two
 * generations bound disk while still keeping the recent past. A rotation that
 * fails (missing file, locked file) is not fatal — the append still happens and
 * the file simply grows past the limit.
 * @param dir - the team directory.
 * @param file - the audit file name inside `dir`.
 * @param lines - pre-serialized JSONL text, newline-terminated.
 */
async function appendRotatedLines(dir, file, lines) {
    const path = join(dir, file);
    try {
        const info = await stat(path);
        if (info.size + Buffer.byteLength(lines, 'utf8') > AUDIT_FILE_ROTATE_BYTES) {
            await rename(path, `${path}.1`).catch(() => undefined);
        }
    }
    catch {
        // ENOENT on the first write, or an unreadable file: appending still works.
    }
    await appendFile(path, lines, 'utf8');
}
/**
 * Append refused task-level tool policies to the team's durable audit file.
 *
 * The refusal itself must never write team state, so this writes a separate
 * line-delimited file inside the team directory: `team.json` stays unchanged
 * and the trace still survives the thrown error. Callers hold the team lock,
 * which is what keeps appends ordered.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team whose task was refused.
 * @param taskId - the task the refusal was about.
 * @param rejections - the refusals collected during validation.
 */
export async function appendTaskToolPolicyRejections(stateRoot, teamId, taskId, rejections) {
    assertStateWriter(stateRoot);
    if (rejections.length === 0)
        return;
    const lines = rejections.map((rejection) => `${JSON.stringify({
        event: 'task-tool-policy-rejected',
        teamId,
        taskId,
        at: rejection.at,
        operation: rejection.operation,
        reasonCode: rejection.reasonCode,
        message: rejection.message,
        member: rejection.member ?? null,
        memberPolicy: rejection.memberPolicy ?? null,
        taskPolicy: rejection.taskPolicy,
        requestedExtraTools: rejection.requestedExtraTools,
    })}\n`).join('');
    const dir = join(stateRoot, teamId);
    await mkdir(dir, { recursive: true });
    await appendRotatedLines(dir, TOOL_POLICY_REJECTIONS_FILE, lines);
}
/**
 * Read one team's durable refusals in append order (oldest first).
 *
 * A malformed or foreign line is skipped rather than thrown: a torn audit line
 * must not break `status`, which is the surface that reports these refusals.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team to read.
 */
export async function readTaskToolPolicyRejections(stateRoot, teamId) {
    let raw;
    try {
        raw = await readFile(join(stateRoot, teamId, TOOL_POLICY_REJECTIONS_FILE), 'utf8');
    }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
            return [];
        throw error;
    }
    const records = [];
    for (const line of raw.split('\n')) {
        if (line.trim() === '')
            continue;
        try {
            const parsed = JSON.parse(line);
            if (isTaskToolPolicyRejectionRecord(parsed))
                records.push(parsed);
        }
        catch {
            // A torn trailing line after a crash is not a reason to lose the rest.
        }
    }
    return records;
}
function isConsultTraceRecord(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return false;
    const record = value;
    return record['event'] === 'consult-trace'
        && typeof record['teamId'] === 'string'
        && typeof record['taskId'] === 'string'
        && typeof record['attempt'] === 'number'
        && Number.isSafeInteger(record['attempt'])
        && typeof record['reasonCode'] === 'string'
        && record['reasonCode'] !== ''
        && typeof record['at'] === 'number'
        && Number.isSafeInteger(record['at'])
        && (record['detail'] === undefined || typeof record['detail'] === 'string');
}
/**
 * Append consult-trace lines to the team's durable trace file.
 *
 * Traces go to a file rather than a session event because this host's
 * `KNOWN_SESSION_EVENT_TYPES` does not register any `agent-teams/*` type, so an
 * event append is dropped without notice. One JSON object per line keeps a torn
 * write recoverable.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team the consult belongs to.
 * @param records - trace lines in append order.
 */
export async function appendConsultTrace(stateRoot, teamId, records) {
    assertStateWriter(stateRoot);
    if (records.length === 0)
        return;
    const lines = records.map((record) => `${JSON.stringify({ event: 'consult-trace', teamId, ...record })}\n`).join('');
    const dir = join(stateRoot, teamId);
    await mkdir(dir, { recursive: true });
    await appendRotatedLines(dir, CONSULT_TRACE_FILE, lines);
}
/**
 * Read one team's consult traces in append order (oldest first). A malformed
 * line is skipped so a torn write cannot break the reader.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team to read.
 */
export async function readConsultTrace(stateRoot, teamId) {
    let raw;
    try {
        raw = await readFile(join(stateRoot, teamId, CONSULT_TRACE_FILE), 'utf8');
    }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
            return [];
        throw error;
    }
    const records = [];
    for (const line of raw.split('\n')) {
        if (line.trim() === '')
            continue;
        try {
            const parsed = JSON.parse(line);
            if (isConsultTraceRecord(parsed))
                records.push(parsed);
        }
        catch {
            // A torn trailing line after a crash is not a reason to lose the rest.
        }
    }
    return records;
}
/**
 * Find the team owned by one captain session (at most one per captain).
 * @param stateRoot - resolved absolute state root directory.
 * @param captainSessionId - the owning session id.
 * @param lead - durable lead identity of the calling session, when it may lead
 *   through a fork chain; omitted keeps the exact-id contract.
 * @returns the team record, or undefined when the captain leads no team.
 */
export async function findTeamByCaptain(stateRoot, captainSessionId, lead) {
    let entries;
    try {
        entries = await readdir(stateRoot, { withFileTypes: true });
    }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return undefined;
        }
        throw error;
    }
    let found;
    for (const entry of entries) {
        if (!entry.isDirectory())
            continue;
        const team = await readTeam(stateRoot, entry.name);
        if (team !== undefined && (team.captainSessionId === captainSessionId
            || (lead !== undefined && teamLeadMatch(team, lead)))) {
            if (found !== undefined && found.id !== team.id) {
                throw new Error(`captain session leads multiple active teams ("${found.id}", "${team.id}"); archive one before continuing`);
            }
            found = team;
        }
    }
    return found;
}
/**
 * Find the team in which one session is an active participant.
 * Captains match `captainSessionId` — including a lead session that inherited
 * it through a fork — and members match their durable child session id.
 * Removed members no longer have access to team-scoped tools.
 * @param stateRoot - resolved absolute state root directory.
 * @param agentSessionId - calling captain/member session id.
 * @param lead - durable lead identity of the calling session, when available.
 * @returns the team record, or undefined when the caller belongs to no team.
 */
export async function findTeamByParticipant(stateRoot, agentSessionId, lead) {
    let entries;
    try {
        entries = await readdir(stateRoot, { withFileTypes: true });
    }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return undefined;
        }
        throw error;
    }
    let found;
    for (const entry of entries) {
        if (!entry.isDirectory())
            continue;
        const team = await readTeam(stateRoot, entry.name);
        const participates = team !== undefined && (team.captainSessionId === agentSessionId
            || (lead !== undefined && teamLeadMatch(team, lead))
            || team.members.some((member) => member.id === agentSessionId && member.status !== 'removed'));
        if (participates && team !== undefined) {
            if (found !== undefined && found.id !== team.id) {
                throw new Error(`agent session belongs to multiple active teams ("${found.id}", "${team.id}"); the target team is ambiguous`);
            }
            found = team;
        }
    }
    return found;
}
/** Build a fresh message record. */
export function createMessage(from, to, content) {
    return { id: randomUUID(), from, to, content, ts: Date.now() };
}
/**
 * Append one message to an agent's mailbox (JSONL).
 *
 * The caller must already hold the team lock: this appends to a file another
 * writer can interleave with, and a bare `appendFile` under concurrent writers
 * loses one record (measured). Every current caller goes through
 * `withTeamLock`, so the bare function stays lock-free instead of taking a
 * second lock it would only ever re-enter.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team id.
 * @param agentKey - `captain` or a member name.
 * @param message - the message to append.
 */
export async function appendMailbox(stateRoot, teamId, agentKey, message) {
    assertStateWriter(stateRoot);
    const file = join(stateRoot, teamId, 'inbox', `${sanitizeKey(agentKey)}.jsonl`);
    const serialized = JSON.stringify(message);
    const payloadBytes = Buffer.byteLength(serialized, 'utf8');
    if (payloadBytes > MAILBOX_MAX_MESSAGE_BYTES) {
        throw new Error(`message is too long: ${payloadBytes} bytes; the limit is ${MAILBOX_MAX_MESSAGE_BYTES} bytes per message`);
    }
    await mkdir(join(stateRoot, teamId, 'inbox'), { recursive: true });
    let existing = '';
    try {
        existing = await readFile(file, 'utf8');
    }
    catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
            throw error;
        }
    }
    const count = existing.split('\n').filter((line) => line.trim() !== '').length;
    if (count >= MAILBOX_MAX_MESSAGES) {
        throw new Error(`mailbox for "${agentKey}" already holds ${count} messages; the limit is ${MAILBOX_MAX_MESSAGES}`);
    }
    const separator = existing !== '' && !existing.endsWith('\n') ? '\n' : '';
    await atomicWriteText(file, `${existing}${separator}${serialized}\n`);
}
/**
 * Read one agent's whole mailbox, oldest first.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team id.
 * @param agentKey - `captain` or a member name.
 * @param onMalformedLine - optional diagnostic hook; malformed records are
 * skipped so one manually damaged line cannot make the whole team unreadable.
 * @returns the messages, empty when the mailbox does not exist yet.
 */
export async function readMailbox(stateRoot, teamId, agentKey, onMalformedLine) {
    const file = join(stateRoot, teamId, 'inbox', `${sanitizeKey(agentKey)}.jsonl`);
    try {
        const raw = await readFile(file, 'utf8');
        const messages = [];
        for (const [index, rawLine] of raw.split('\n').entries()) {
            const line = stripLeadingBom(rawLine);
            if (line.trim() === '')
                continue;
            let value;
            try {
                value = JSON.parse(line);
            }
            catch {
                onMalformedLine?.(index + 1, new Error('invalid JSON'));
                continue;
            }
            if (!isTeamMessage(value)) {
                onMalformedLine?.(index + 1, new Error('invalid message shape'));
                continue;
            }
            messages.push(value);
        }
        return messages;
    }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return [];
        }
        throw error;
    }
}
/** Read only messages that have not been acknowledged by their recipient. */
export async function readUnreadMailbox(stateRoot, teamId, agentKey, onMalformedLine) {
    return (await readMailbox(stateRoot, teamId, agentKey, onMalformedLine))
        .filter(message => message.readAt === undefined && message.discardedAt === undefined);
}
/** Pending delivery is distinct from delivered-but-not-yet-read input. */
export async function readPendingMailbox(stateRoot, teamId, agentKey) {
    const now = Date.now();
    return (await readUnreadMailbox(stateRoot, teamId, agentKey))
        .filter(message => message.deliveredAt === undefined
        && (message.deliveryClaimedAt === undefined
            || now - message.deliveryClaimedAt >= MAILBOX_DELIVERY_LEASE_MS));
}
async function mutateMailbox(stateRoot, teamId, agentKey, messageIds, mutate) {
    assertStateWriter(stateRoot);
    if (messageIds.length === 0)
        return;
    const file = join(stateRoot, teamId, 'inbox', `${sanitizeKey(agentKey)}.jsonl`);
    let raw;
    try {
        raw = await readFile(file, 'utf8');
    }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
            return;
        throw error;
    }
    const selected = new Set(messageIds);
    const lines = raw.split('\n').map((rawLine) => {
        const line = stripLeadingBom(rawLine);
        if (line.trim() === '')
            return rawLine;
        try {
            const value = JSON.parse(line);
            if (!isTeamMessage(value) || !selected.has(value.id))
                return rawLine;
            return JSON.stringify(mutate(value));
        }
        catch {
            return rawLine;
        }
    });
    await atomicWriteText(file, lines.join('\n'));
}
/** Lease selected fallback messages to one delivery path. */
export async function claimMailboxDelivery(stateRoot, teamId, agentKey, messageIds) {
    const now = Date.now();
    await mutateMailbox(stateRoot, teamId, agentKey, messageIds, message => ({
        ...message,
        deliveryClaimedAt: now,
    }));
}
/** Release a failed delivery lease so the scheduler can retry it later. */
export async function releaseMailboxDelivery(stateRoot, teamId, agentKey, messageIds) {
    await mutateMailbox(stateRoot, teamId, agentKey, messageIds, (message) => {
        const { deliveryClaimedAt: _claimed, ...released } = message;
        return released;
    });
}
/**
 * Mark selected durable mailbox records delivered/read while preserving
 * malformed lines for diagnostics. Callers serialize this with the team lock.
 */
export async function acknowledgeMailbox(stateRoot, teamId, agentKey, messageIds) {
    const now = Date.now();
    await mutateMailbox(stateRoot, teamId, agentKey, messageIds, (message) => {
        const { deliveryClaimedAt: _claimed, ...rest } = message;
        return {
            ...rest,
            deliveredAt: message.deliveredAt ?? now,
            readAt: message.readAt ?? now,
        };
    });
}
/** Acceptance by Harness is not evidence that a model step consumed input. */
export async function markMailboxDelivered(stateRoot, teamId, agentKey, ids) {
    await mutateMailbox(stateRoot, teamId, agentKey, ids, (message) => {
        const { deliveryClaimedAt: _claimed, ...rest } = message;
        return { ...rest, deliveredAt: message.deliveredAt ?? Date.now() };
    });
}
export async function discardMailboxMessages(stateRoot, teamId, agentKey, ids) {
    await mutateMailbox(stateRoot, teamId, agentKey, ids, message => ({ ...message, discardedAt: message.discardedAt ?? Date.now() }));
}
/** Remove the optional UTF-8 BOM some editors prepend to JSON text. */
function stripLeadingBom(value) {
    return value.charCodeAt(0) === 0xFEFF ? value.slice(1) : value;
}
/** Rename retries before failing the state write. */
const ATOMIC_RENAME_RETRIES = 20;
/** Initial pause between rename attempts, giving a briefly-locking owner time to finish. */
const ATOMIC_RENAME_RETRY_DELAY_MS = 25;
/** Ceiling for the growing pause; a persistently held target still fails closed promptly. */
const ATOMIC_RENAME_MAX_RETRY_DELAY_MS = 250;
/**
 * Rename error codes worth retrying before failing the write. On
 * Windows, replacing an existing file whose target is momentarily held open
 * without FILE_SHARE_DELETE surfaces as EPERM (or EACCES/EBUSY variants);
 * EEXIST/ENOTEMPTY cover other "target busy" edge shapes.
 */
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'EEXIST', 'ENOTEMPTY']);
function isRetryableRenameError(error) {
    return error instanceof Error
        && 'code' in error
        && RETRYABLE_RENAME_CODES.has(error.code ?? '');
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
/**
 * Replace `file` with an already-written same-directory temp file, without
 * ever exposing a partially overwritten target.
 *
 * On Windows, `rename(tmp, file)` over an existing target throws EPERM while
 * any other process keeps the target open without FILE_SHARE_DELETE (editors,
 * indexers, antivirus scans, preview panes, or another team's state reader).
 * Retry with a bounded growing pause so a transient lock can clear without
 * holding the team lock through an unbounded wait. If the target remains
 * locked, fail the operation and remove the temp file. Writing over the live
 * target would expose a torn JSON file to the next reader, so there is
 * deliberately no direct-overwrite fallback.
 *
 * @returns nothing once the target has been atomically replaced.
 */
export async function replaceFileAtomic(temporary, file, primitives, options = {}) {
    const retries = options.retries ?? ATOMIC_RENAME_RETRIES;
    const retryDelayMs = options.retryDelayMs ?? ATOMIC_RENAME_RETRY_DELAY_MS;
    for (let attempt = 0;; attempt += 1) {
        try {
            await primitives.rename(temporary, file);
            return;
        }
        catch (error) {
            if (isRetryableRenameError(error) && attempt < retries) {
                await sleep(Math.min(retryDelayMs * (attempt + 1), ATOMIC_RENAME_MAX_RETRY_DELAY_MS));
                continue;
            }
            await primitives.remove(temporary).catch(() => undefined);
            throw error;
        }
    }
}
/**
 * Atomically replace one UTF-8 state file from a same-directory temp file.
 * A target held open without delete sharing fails closed with the original
 * filesystem error; its previous complete bytes remain in place.
 */
async function atomicWriteText(file, content, commit) {
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
    }
    catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
    }
    // Stage bytes asynchronously. Guarded callers install the file and apply
    // its live effect in the same JS turn, so abort can never leave a canceled
    // route visible to a synchronous cold read while the rename is pending.
    const remove = (path) => rm(path, { force: true });
    let effectFailure;
    const commitIfActive = (replace) => {
        if (commit?.signal.aborted)
            return false;
        replace();
        // An effect failure is not a filesystem failure. Do not let a rename
        // retry run the effect again.
        try {
            commit?.onCommit();
        }
        catch (error) {
            effectFailure = { error };
        }
        return true;
    };
    await replaceFileAtomic(temporary, file, {
        rename: commit === undefined ? (from, to) => rename(from, to) : async (from, to) => {
            if (!commitIfActive(() => renameSync(from, to)))
                await remove(from).catch(() => undefined);
        },
        remove,
    });
    if (effectFailure !== undefined)
        throw effectFailure.error;
}
function isPreflightRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function preflightLedgerPath(stateRoot) {
    return join(stateRoot, 'preflight-ledger.json');
}
/** Read the durable preflight ledger, treating a missing file as empty. */
export async function readPreflightLedger(stateRoot) {
    try {
        const parsed = JSON.parse(await readFile(preflightLedgerPath(stateRoot), 'utf8'));
        if (!isPreflightRecord(parsed))
            return { drafts: {}, approvals: {} };
        return {
            drafts: isPreflightRecord(parsed.drafts) ? parsed.drafts : {},
            approvals: isPreflightRecord(parsed.approvals) ? parsed.approvals : {},
        };
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return { drafts: {}, approvals: {} };
        throw error;
    }
}
/** Atomically replace the durable preflight ledger (Windows-safe rename). */
export async function writePreflightLedger(stateRoot, ledger) {
    assertStateWriter(stateRoot);
    await mkdir(stateRoot, { recursive: true });
    await atomicWriteText(preflightLedgerPath(stateRoot), `${JSON.stringify(ledger, null, 2)}\n`);
}
/** Serialize a read-modify-write of one owner's preflight records. */
export async function withPreflightLedger(stateRoot, ownerId, mutate) {
    // One ledger file is shared by every captain in a workspace, so serialize
    // all writes to it (not just one owner's) to avoid lost updates.
    return withTeamLock(stateLockKey('preflight', stateRoot), async () => {
        const ledger = await readPreflightLedger(stateRoot);
        const result = await mutate(ledger);
        await writePreflightLedger(stateRoot, ledger);
        return result;
    });
}
/** Whether a parsed JSON value is a plain record. */
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Whether a value is an optional string. */
function isOptionalString(value) {
    return value === undefined || typeof value === 'string';
}
/** Whether a value is a non-empty (non-blank) string. */
function nonemptyString(value) {
    return typeof value === 'string' && value.trim() !== '';
}
/** Whether a value is an absent or non-blank string (a persisted id/name). */
function isOptionalNonBlankString(value) {
    return value === undefined || (typeof value === 'string' && value.trim() !== '');
}
/** Whether a value is a non-empty list of non-blank tool names. */
function isToolNameList(value) {
    return Array.isArray(value)
        && value.length > 0
        && value.every(name => typeof name === 'string' && name.trim() !== '');
}
/**
 * Validate one persisted effective tool filter (#59). `deny` is part of the
 * contract and never empty (the captain-only deny list is always included); an
 * `allow` list, when present, is non-empty for the same reason. A wrong-typed
 * or empty list is rejected instead of being silently accepted at the durable
 * boundary — the same class of drift #188 fixed for team records.
 */
function isMemberToolFilter(value) {
    if (!isRecord(value))
        return false;
    const allow = value['allow'];
    const deny = value['deny'];
    if (allow !== undefined && !isToolNameList(allow))
        return false;
    return isToolNameList(deny);
}
/** Whether a value is a finite timestamp/counter number. */
function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}
/**
 * Validate persisted land cohorts: each pairs a non-blank merge commit with a
 * non-empty list of task ids. A malformed cohort would make the land classifier
 * trust the wrong task set, so it is rejected at the durable boundary instead.
 */
function validHandoffPreparation(value) {
    return value === undefined || (isRecord(value) && value['version'] === 1
        && nonemptyString(value['handoffId']) && nonemptyString(value['assignee']));
}
function validLandCohorts(value) {
    return value === undefined
        || (Array.isArray(value) && value.every((entry) => {
            if (!isRecord(entry))
                return false;
            return nonemptyString(entry['commit'])
                && Array.isArray(entry['taskIds'])
                && entry['taskIds'].length > 0
                && entry['taskIds'].every(id => typeof id === 'string' && id !== '');
        }));
}
/**
 * Whether a persisted `rerunTimeoutMs` is inside the range the rerun accepts.
 * Out-of-range values are rejected at load instead of being silently clamped, so
 * a hand-edited team file cannot quietly widen or disable the rerun budget.
 */
function isRerunTimeout(value) {
    return isFiniteNumber(value)
        && Number.isSafeInteger(value)
        && value >= RERUN_TIMEOUT_MIN_MS
        && value <= RERUN_TIMEOUT_MAX_MS;
}
/** Whether a value is a valid ConsultEnvelope (Slice C). */
export function isConsultEnvelope(value) {
    if (!isRecord(value))
        return false;
    if (value['version'] !== '0.1.0')
        return false;
    if (!Array.isArray(value['references']) || !value['references'].every((reference) => typeof reference === 'string' && reference.trim() !== ''))
        return false;
    if (!isRecord(value['outputSchema']))
        return false;
    const allowedTools = value['allowedTools'];
    if (allowedTools !== undefined && (!Array.isArray(allowedTools)
        || !allowedTools.every((name) => typeof name === 'string' && name.trim() !== '')))
        return false;
    const budget = value['budget'];
    if (!isRecord(budget))
        return false;
    if (!Number.isSafeInteger(budget['maxTurns']) || budget['maxTurns'] < 0)
        return false;
    if (budget['deadline'] !== undefined && (typeof budget['deadline'] !== 'string' || budget['deadline'].trim() === ''))
        return false;
    if (budget['tokenBudget'] !== undefined && (typeof budget['tokenBudget'] !== 'number' || !Number.isFinite(budget['tokenBudget'])))
        return false;
    if (budget['costBudget'] !== undefined && (typeof budget['costBudget'] !== 'number' || !Number.isFinite(budget['costBudget'])))
        return false;
    const cancel = value['cancel'];
    if (cancel !== undefined) {
        if (!isRecord(cancel))
            return false;
        if (typeof cancel['reason'] !== 'string' || cancel['reason'].trim() === '')
            return false;
        if (typeof cancel['predicate'] !== 'string' || cancel['predicate'].trim() === '')
            return false;
    }
    const trace = value['trace'];
    if (!isRecord(trace))
        return false;
    if (typeof trace['reasonCode'] !== 'string' || trace['reasonCode'].trim() === '')
        return false;
    if (trace['parentSession'] !== undefined && (typeof trace['parentSession'] !== 'string' || trace['parentSession'].trim() === ''))
        return false;
    if (trace['childAttempt'] !== undefined && (typeof trace['childAttempt'] !== 'string' || trace['childAttempt'].trim() === ''))
        return false;
    if (trace['profileDigest'] !== undefined && (typeof trace['profileDigest'] !== 'string' || trace['profileDigest'].trim() === ''))
        return false;
    if (trace['toolDigest'] !== undefined && (typeof trace['toolDigest'] !== 'string' || trace['toolDigest'].trim() === ''))
        return false;
    return true;
}
/** Validate one member record at the durable JSON boundary. */
function isTeamMember(value) {
    if (!isRecord(value))
        return false;
    return typeof value['id'] === 'string'
        && typeof value['name'] === 'string'
        && value['name'].trim() !== ''
        && isOptionalString(value['role'])
        && (value['stopping'] === undefined || typeof value['stopping'] === 'boolean')
        && isOptionalString(value['provider'])
        && isOptionalString(value['model'])
        && isOptionalString(value['reasoningEffort'])
        && isOptionalString(value['activeProvider'])
        && isOptionalString(value['activeModel'])
        && isOptionalString(value['spawnError'])
        && (value['executionPrompt'] === undefined || typeof value['executionPrompt'] === 'string')
        && (value['fallback'] === undefined || (isRecord(value['fallback']) && typeof value['fallback']['provider'] === 'string' && typeof value['fallback']['model'] === 'string'))
        && (value['fallbackActive'] === undefined || typeof value['fallbackActive'] === 'boolean')
        // A member without a policy keeps the legacy shape: both fields stay absent.
        && isOptionalNonBlankString(value['toolPolicy'])
        && (value['worktree'] === undefined || typeof value['worktree'] === 'boolean')
        && (value['toolFilter'] === undefined || isMemberToolFilter(value['toolFilter']))
        && (value['runtimeSetup'] === undefined || (isRecord(value['runtimeSetup'])
            && typeof value['runtimeSetup']['persona'] === 'string'
            && isMemberToolFilter(value['runtimeSetup']['toolFilter'])))
        // Snapshot contents are diagnosed by the read-only drift comparator. Keep
        // partial/legacy evidence readable instead of rejecting the whole team.
        && (value['capabilitySnapshot'] === undefined || isRecord(value['capabilitySnapshot']))
        && isFiniteNumber(value['joinedAt'])
        && (value['status'] === 'idle' || value['status'] === 'working' || value['status'] === 'removed');
}
/** Validate one task record at the durable JSON boundary. */
function isTeamProfileSnapshot(value) {
    return isRecord(value)
        && typeof value['name'] === 'string'
        && value['name'].trim() !== ''
        && isOptionalString(value['description'])
        && isOptionalString(value['protocol'])
        && (value['executionPrompt'] === undefined || typeof value['executionPrompt'] === 'string')
        && (value['fallback'] === undefined || (isRecord(value['fallback']) && typeof value['fallback']['provider'] === 'string' && typeof value['fallback']['model'] === 'string'))
        && (value['taskPlanning'] === undefined || value['taskPlanning'] === 'captain' || value['taskPlanning'] === 'seed')
        && (value['reviewPolicy'] === undefined || isReviewPolicy(value['reviewPolicy']));
}
function coerceProfileSnapshot(value) {
    if (typeof value === 'string') {
        const name = value.trim();
        return name === '' ? undefined : { name };
    }
    if (!isRecord(value))
        return undefined;
    if (!isTeamProfileSnapshot(value))
        return undefined;
    return {
        name: value.name.trim(),
        ...value.description === undefined ? {} : { description: value.description },
        ...value.protocol === undefined ? {} : { protocol: value.protocol },
        ...value.taskPlanning === undefined ? {} : { taskPlanning: value.taskPlanning },
    };
}
function coerceTeamState(value, expectedId) {
    if (!isRecord(value))
        return undefined;
    if (value['profile'] !== undefined && !isTeamProfileSnapshot(value['profile']) && typeof value['profile'] !== 'string') {
        const next = { ...value };
        delete next['profile'];
        value = next;
    }
    else if (typeof value['profile'] === 'string') {
        const upgraded = coerceProfileSnapshot(value['profile']);
        value = upgraded === undefined
            ? (() => {
                const next = { ...value };
                delete next['profile'];
                return next;
            })()
            : { ...value, profile: upgraded };
    }
    if (!isRecord(value) || !Array.isArray(value['tasks'])) {
        return isTeamState(value, expectedId) ? value : undefined;
    }
    const tasks = value['tasks'].map((task) => {
        if (!isRecord(task))
            return task;
        // Tolerate legacy dirty records instead of bricking the whole team on
        // reload: blank optional fields written by older builds (or by models that
        // materialize optionals as "") are normalized to omitted, matching the
        // profileSeedId handling below and the tool-input normalization. The same
        // pass drops out-of-contract numeric sentinels such as `line: -1`
        // (issue #188), so an already-written bad record self-heals on read.
        const cleaned = normalizeBlankOptionalTaskFields(task);
        if (cleaned['profileSeedId'] !== undefined && (typeof cleaned['profileSeedId'] !== 'string' || cleaned['profileSeedId'].trim() === '')) {
            const next = { ...cleaned };
            delete next['profileSeedId'];
            return next;
        }
        return cleaned;
    });
    const coerced = { ...value, tasks };
    return isTeamState(coerced, expectedId) ? coerced : undefined;
}
/**
 * Name the first durable defect in a record `coerceTeamState` rejected. Before
 * this, a rejected `team.json` surfaced only as
 * `invalid AgentTeams state in team "x"` — no task, no field, no value — while
 * every AgentTeams tool (read *and* write) failed at once, leaving an operator
 * to bisect the file by hand (issue #188). The detail is computed only on the
 * failure path, so the happy path keeps its existing cost.
 * @param raw - the parsed record as read from disk, before coercion.
 * @param expectedId - the team id the record was read for.
 * @returns a `task "t2": findings[0].line -1 must be ...` style detail.
 */
export function describeTeamStateDefect(raw, expectedId) {
    if (!isRecord(raw))
        return 'record must be a JSON object';
    if (!Array.isArray(raw['tasks'])) {
        return raw['tasks'] === undefined ? 'tasks is missing' : `tasks must be an array (got ${typeof raw['tasks']})`;
    }
    const tasks = raw['tasks'].map((task) => isRecord(task) ? normalizeBlankOptionalTaskFields(task) : task);
    for (const [index, task] of tasks.entries()) {
        if (!isRecord(task))
            return `tasks[${index}] must be an object`;
        const label = typeof task['id'] === 'string' && task['id'] !== '' ? `task "${task['id']}"` : `tasks[${index}]`;
        const detail = describeTaskDefect(task);
        if (detail === undefined)
            continue;
        return `${label}: ${detail}`;
    }
    const ids = tasks.filter(isRecord).map((task) => task['id']);
    if (ids.some((id) => typeof id !== 'string' || id === ''))
        return 'a task id must be a non-empty string';
    const seen = new Set();
    for (const id of ids) {
        if (seen.has(id))
            return `task "${id}": duplicated task id`;
        seen.add(id);
    }
    if (raw['id'] !== expectedId)
        return `id ${JSON.stringify(raw['id'])} must equal "${expectedId}"`;
    if (typeof raw['name'] !== 'string' || raw['name'].trim() === '')
        return 'name must be a non-empty string';
    if (!isOptionalString(raw['description']))
        return 'description must be a string';
    if (raw['profile'] !== undefined && !isTeamProfileSnapshot(raw['profile']))
        return 'profile is not a valid profile snapshot';
    if (typeof raw['captainSessionId'] !== 'string' || raw['captainSessionId'] === '')
        return 'captainSessionId must be a non-empty string';
    if (!isFiniteNumber(raw['createdAt']))
        return 'createdAt must be a finite number';
    if (!Array.isArray(raw['members']))
        return 'members must be an array';
    const memberKeys = new Set();
    const memberIds = new Set();
    for (const [index, member] of raw['members'].entries()) {
        if (!isTeamMember(member))
            return `members[${index}] is not a valid member record`;
        const key = sanitizeKey(member.name);
        if (key === CAPTAIN_KEY)
            return `members[${index}]: name "${member.name}" is reserved for the captain`;
        if (memberKeys.has(key))
            return `members[${index}]: name "${member.name}" is already used by another member`;
        memberKeys.add(key);
        if (member.id === '')
            continue;
        if (memberIds.has(member.id))
            return `members[${index}]: id "${member.id}" is duplicated`;
        memberIds.add(member.id);
    }
    if (!Number.isSafeInteger(raw['taskSeq']) || raw['taskSeq'] < 0)
        return 'taskSeq must be an integer >= 0';
    if (raw['phase'] !== undefined && raw['phase'] !== 'staged' && raw['phase'] !== 'running') {
        return `phase ${JSON.stringify(raw['phase'])} must be "staged" or "running"`;
    }
    if (raw['planReviewState'] !== undefined
        && raw['planReviewState'] !== 'awaiting_review'
        && raw['planReviewState'] !== 'awaiting_feedback') {
        return `planReviewState ${JSON.stringify(raw['planReviewState'])} is invalid`;
    }
    for (const key of ['approvedAt', 'haltedAt']) {
        if (raw[key] !== undefined && !isFiniteNumber(raw[key]))
            return `${key} must be a finite number`;
    }
    if (raw['halted'] !== undefined && typeof raw['halted'] !== 'boolean')
        return 'halted must be a boolean';
    if (raw['reviewPolicy'] !== undefined && !isReviewPolicy(raw['reviewPolicy']))
        return 'reviewPolicy is invalid';
    if (raw['escalated'] !== undefined && typeof raw['escalated'] !== 'boolean')
        return 'escalated must be a boolean';
    if (!validLandCohorts(raw['landCohorts'])) {
        return 'landCohorts must be an array of { commit: non-empty string, taskIds: non-empty string[] }';
    }
    return 'record does not satisfy the durable team contract';
}
/** The first task-contract violation, or `undefined` when the task is valid. */
function describeTaskDefect(task) {
    if (typeof task['id'] !== 'string')
        return 'id must be a string';
    if (!isOptionalString(task['profileSeedId']))
        return 'profileSeedId must be a string';
    if (typeof task['profileSeedId'] === 'string' && task['profileSeedId'].trim() === '')
        return 'profileSeedId must not be blank';
    if (typeof task['subject'] !== 'string')
        return 'subject must be a string';
    if (!isOptionalString(task['description']))
        return 'description must be a string';
    const statuses = ['pending', 'claimed', 'in_progress', 'completed', 'failed', 'cancelled'];
    if (!statuses.includes(task['status']))
        return `status ${JSON.stringify(task['status'])} is invalid`;
    if (!isOptionalString(task['assignee']))
        return 'assignee must be a string';
    if (!Array.isArray(task['dependencies']))
        return 'dependencies must be an array';
    if (!task['dependencies'].every((dependency) => typeof dependency === 'string'))
        return 'dependencies must contain only strings';
    if (!isOptionalString(task['output']))
        return 'output must be a string';
    if (task['attempt'] !== undefined && !(Number.isSafeInteger(task['attempt']) && task['attempt'] >= 0)) {
        return `attempt ${JSON.stringify(task['attempt'])} must be an integer >= 0`;
    }
    if (!isOptionalString(task['attemptId']))
        return 'attemptId must be a string';
    if (!isOptionalString(task['handoffId']))
        return 'handoffId must be a string';
    if (!validHandoffPreparation(task['handoffPreparation']))
        return 'handoffPreparation must be a version-1 bound preparation journal';
    if (!isOptionalString(task['handoffFromMemberId']))
        return 'handoffFromMemberId must be a string';
    if (task['reassigning'] !== undefined && typeof task['reassigning'] !== 'boolean')
        return 'reassigning must be a boolean';
    if (!isFiniteNumber(task['createdAt']))
        return 'createdAt must be a finite number';
    if (!isFiniteNumber(task['updatedAt']))
        return 'updatedAt must be a finite number';
    return describeQualityTaskDefect(task);
}
/** Mirror of `hasValidQualityTaskFields`, reporting the first failing field. */
function describeQualityTaskDefect(task) {
    if (task['kind'] !== undefined && !TASK_KINDS.includes(task['kind'])) {
        return `kind ${JSON.stringify(task['kind'])} is invalid`;
    }
    if (task['verdict'] !== undefined && !REVIEW_VERDICTS.includes(task['verdict'])) {
        return `verdict ${JSON.stringify(task['verdict'])} is invalid`;
    }
    if (task['round'] !== undefined && !(Number.isSafeInteger(task['round']) && task['round'] >= 1)) {
        return `round ${JSON.stringify(task['round'])} must be an integer >= 1`;
    }
    for (const key of ['objective', 'reviewedTaskId', 'sourceTaskId', 'sourceGateTaskId']) {
        if (task[key] !== undefined && !nonemptyString(task[key]))
            return `${key} must be a non-empty string`;
    }
    if (task['reviewedAttempt'] !== undefined
        && !(Number.isSafeInteger(task['reviewedAttempt']) && task['reviewedAttempt'] >= 0)) {
        return `reviewedAttempt ${JSON.stringify(task['reviewedAttempt'])} must be an integer >= 0`;
    }
    const stringLists = ['inScope', 'outOfScope', 'acceptance', 'verify', 'deliverables', 'nonGoals', 'changedPaths', 'sourceFindingIds', 'coverageOf'];
    for (const key of stringLists) {
        const value = task[key];
        if (value === undefined)
            continue;
        if (!Array.isArray(value))
            return `${key} must be an array`;
        const badIndex = value.findIndex((item) => !nonemptyString(item));
        if (badIndex >= 0)
            return `${key}[${badIndex}] must be a non-empty string`;
    }
    if (task['findings'] !== undefined) {
        const findings = task['findings'];
        if (!Array.isArray(findings))
            return 'findings must be an array';
        for (const [index, finding] of findings.entries()) {
            const detail = describeFindingDefect(finding);
            if (detail !== undefined)
                return `findings[${index}].${detail}`;
        }
        const ids = findings.map((finding) => finding.id);
        if (new Set(ids).size !== ids.length)
            return 'findings ids must be unique';
    }
    if (task['acceptanceResults'] !== undefined) {
        const results = task['acceptanceResults'];
        if (!Array.isArray(results))
            return 'acceptanceResults must be an array';
        for (const [index, result] of results.entries()) {
            if (!isRecord(result))
                return `acceptanceResults[${index}] must be an object`;
            if (!nonemptyString(result['criterion']))
                return `acceptanceResults[${index}].criterion must be a non-empty string`;
            if (result['status'] !== 'passed' && result['status'] !== 'failed')
                return `acceptanceResults[${index}].status must be "passed" or "failed"`;
            if (result['evidence'] !== undefined && typeof result['evidence'] !== 'string')
                return `acceptanceResults[${index}].evidence must be a string`;
        }
    }
    if (task['commandsRun'] !== undefined) {
        const commands = task['commandsRun'];
        if (!Array.isArray(commands))
            return 'commandsRun must be an array';
        for (const [index, command] of commands.entries()) {
            if (!isRecord(command))
                return `commandsRun[${index}] must be an object`;
            if (!nonemptyString(command['command']))
                return `commandsRun[${index}].command must be a non-empty string`;
            if (!['passed', 'failed', 'not_run', 'blocked'].includes(command['status']))
                return `commandsRun[${index}].status must be passed, failed, not_run or blocked`;
        }
    }
    if (task['progressNotes'] !== undefined) {
        const notes = task['progressNotes'];
        if (!Array.isArray(notes))
            return 'progressNotes must be an array';
        if (notes.length > PROGRESS_NOTE_MAX_COUNT) {
            return `progressNotes holds ${notes.length} notes; the trail is capped at ${PROGRESS_NOTE_MAX_COUNT}`;
        }
        for (const [index, note] of notes.entries()) {
            if (isTaskProgressNote(note))
                continue;
            // A hand-edited team.json is the only way to reach this: the write path
            // refuses both cases before they persist, so name the failing field
            // instead of falling through to the generic "does not satisfy" line.
            const body = isRecord(note) ? note['note'] : undefined;
            return typeof body === 'string' && body.length > PROGRESS_NOTE_MAX_CHARS
                ? `progressNotes[${index}].note is ${body.length} characters; the cap is ${PROGRESS_NOTE_MAX_CHARS}`
                : `progressNotes[${index}] is not a valid progress note`;
        }
    }
    return undefined;
}
function describeFindingDefect(finding) {
    if (!isRecord(finding))
        return 'must be an object';
    if (!nonemptyString(finding['id']))
        return 'id must be a non-empty string';
    if (!FINDING_SEVERITIES.includes(finding['severity'])) {
        return `severity ${JSON.stringify(finding['severity'])} is invalid`;
    }
    if (!nonemptyString(finding['problem']))
        return 'problem must be a non-empty string';
    if (!nonemptyString(finding['requiredFix']))
        return 'requiredFix must be a non-empty string';
    if (finding['file'] !== undefined && !nonemptyString(finding['file']))
        return 'file must be a non-empty string';
    if (finding['line'] !== undefined && !isValidFindingLine(finding['line'])) {
        return `line ${JSON.stringify(finding['line'])} must be an integer >= 0 (omit it when there is no line number)`;
    }
    if (finding['resolved'] !== undefined && typeof finding['resolved'] !== 'boolean')
        return 'resolved must be a boolean';
    if (finding['disposition'] !== undefined && finding['disposition'] !== 'defer' && finding['disposition'] !== 'risk-acceptance')
        return 'disposition is invalid';
    if (finding['dispositionReason'] !== undefined && typeof finding['dispositionReason'] !== 'string')
        return 'dispositionReason must be a string';
    if (finding['resolves'] !== undefined) {
        const resolves = finding['resolves'];
        if (!isRecord(resolves) || !nonemptyString(resolves['taskId']) || !nonemptyString(resolves['findingId'])
            || !Number.isSafeInteger(resolves['attempt']) || typeof resolves['revision'] !== 'string' || !/^[a-f0-9]{64}$/u.test(resolves['revision']))
            return 'resolves binding is invalid';
    }
    return undefined;
}
function validEscalationResolutions(value) {
    if (value === undefined)
        return true;
    if (!Array.isArray(value))
        return false;
    const ids = new Set();
    return value.every(item => {
        if (!isRecord(item) || item['version'] !== 1 || !nonemptyString(item['commandId']) || ids.has(item['commandId']) || !nonemptyString(item['ownerSessionId']) || !nonemptyString(item['reason']) || item['reason'].length > 2000 || !isFiniteNumber(item['at']) || !Number.isSafeInteger(item['commandRunSeq']) || item['commandRunSeq'] < 0 || !Number.isSafeInteger(item['commandDoneSeq']) || item['commandDoneSeq'] <= item['commandRunSeq'] || typeof item['decisionDigest'] !== 'string' || !/^[a-f0-9]{64}$/u.test(item['decisionDigest']) || !Number.isSafeInteger(item['findingLedgerHead']) || item['findingLedgerHead'] < 0 || item['before'] !== true || item['after'] !== false)
            return false;
        ids.add(item['commandId']);
        const taskRef = (ref) => isRecord(ref) && nonemptyString(ref['taskId']) && Number.isSafeInteger(ref['attempt']) && ref['attempt'] >= 0;
        return Array.isArray(item['judgedTasks']) && item['judgedTasks'].length > 0 && item['judgedTasks'].every(taskRef)
            && Array.isArray(item['sourceFindings']) && item['sourceFindings'].every(ref => taskRef(ref) && isRecord(ref) && nonemptyString(ref['findingId']) && typeof ref['revision'] === 'string' && /^[a-f0-9]{64}$/u.test(ref['revision']));
    });
}
export function isTeamTask(value) {
    if (!isRecord(value))
        return false;
    return typeof value['id'] === 'string'
        && (value['scopeSyntax'] === undefined || value['scopeSyntax'] === 'exact-v1')
        && (value['verdictStartScope'] === undefined || Array.isArray(value['verdictStartScope']) && value['verdictStartScope'].every(item => typeof item === 'string' && item.trim() !== ''))
        && isOptionalString(value['profileSeedId'])
        && (value['profileSeedId'] === undefined || value['profileSeedId'].trim() !== '')
        && typeof value['subject'] === 'string'
        && isOptionalString(value['description'])
        && (value['status'] === 'pending'
            || value['status'] === 'claimed'
            || value['status'] === 'in_progress'
            || value['status'] === 'completed'
            || value['status'] === 'failed'
            || value['status'] === 'cancelled')
        && isOptionalString(value['assignee'])
        && Array.isArray(value['dependencies'])
        && value['dependencies'].every((dependency) => typeof dependency === 'string')
        && isOptionalString(value['output'])
        && (value['attempt'] === undefined
            || (Number.isSafeInteger(value['attempt']) && value['attempt'] >= 0))
        && isOptionalString(value['attemptId'])
        && isOptionalString(value['handoffId'])
        && isOptionalString(value['handoffFromMemberId'])
        && validHandoffPreparation(value['handoffPreparation'])
        && (value['reassigning'] === undefined || typeof value['reassigning'] === 'boolean')
        && (value['toolPolicy'] === undefined || typeof value['toolPolicy'] === 'string')
        && (value['toolPolicyRejections'] === undefined || Array.isArray(value['toolPolicyRejections']))
        && (value['consultEnvelope'] === undefined || isConsultEnvelope(value['consultEnvelope']))
        && (value['progressNotes'] === undefined
            || (Array.isArray(value['progressNotes'])
                && value['progressNotes'].length <= PROGRESS_NOTE_MAX_COUNT
                && value['progressNotes'].every(isTaskProgressNote)))
        && isFiniteNumber(value['createdAt'])
        && isFiniteNumber(value['updatedAt'])
        && hasValidQualityTaskFields(value);
}
/** Validate the full team record before it can participate in authorization. */
function isTeamState(value, expectedId) {
    if (!isRecord(value))
        return false;
    const validShape = value['id'] === expectedId
        && typeof value['name'] === 'string'
        && value['name'].trim() !== ''
        && isOptionalString(value['description'])
        && (value['controlledRun'] === undefined || validateControlledRun(value['controlledRun']))
        && (value['metrics'] === undefined || validMetricsState(value['metrics']))
        && (value['profile'] === undefined || isTeamProfileSnapshot(value['profile']))
        && typeof value['captainSessionId'] === 'string'
        && value['captainSessionId'] !== ''
        && isFiniteNumber(value['createdAt'])
        && Array.isArray(value['members'])
        && value['members'].every(isTeamMember)
        && Array.isArray(value['tasks'])
        && value['tasks'].every(isTeamTask)
        && Number.isSafeInteger(value['taskSeq'])
        && value['taskSeq'] >= 0
        && (value['phase'] === undefined || value['phase'] === 'staged' || value['phase'] === 'running')
        && (value['planReviewState'] === undefined
            || value['planReviewState'] === 'awaiting_review'
            || value['planReviewState'] === 'awaiting_feedback')
        && (value['approvedAt'] === undefined || isFiniteNumber(value['approvedAt']))
        && (value['halted'] === undefined || typeof value['halted'] === 'boolean')
        && (value['haltedAt'] === undefined || isFiniteNumber(value['haltedAt']))
        && (value['reviewPolicy'] === undefined || isReviewPolicy(value['reviewPolicy']))
        && (value['escalated'] === undefined || typeof value['escalated'] === 'boolean')
        && validEscalationResolutions(value['escalationResolutions'])
        && (value['rerunChecks'] === undefined || typeof value['rerunChecks'] === 'boolean')
        && (value['rerunCwd'] === undefined || (typeof value['rerunCwd'] === 'string' && value['rerunCwd'].trim() !== ''))
        && (value['rerunTimeoutMs'] === undefined || isRerunTimeout(value['rerunTimeoutMs']))
        && (value['isolation'] === undefined || value['isolation'] === 'worktree')
        && (value['isolationInclude'] === undefined
            || (Array.isArray(value['isolationInclude'])
                && value['isolationInclude'].every(item => typeof item === 'string' && item.trim() !== '')))
        && validLandCohorts(value['landCohorts']);
    if (!validShape)
        return false;
    const members = value['members'];
    const tasks = value['tasks'];
    const memberIds = new Set();
    const memberKeys = new Set();
    for (const member of members) {
        const key = sanitizeKey(member.name);
        if (key === CAPTAIN_KEY || memberKeys.has(key))
            return false;
        if (member.id !== '') {
            if (memberIds.has(member.id))
                return false;
            memberIds.add(member.id);
        }
        memberKeys.add(key);
    }
    const taskIds = new Set();
    for (const task of tasks) {
        if (task.id === '' || taskIds.has(task.id))
            return false;
        taskIds.add(task.id);
    }
    return true;
}
/** Validate a mailbox record so later rendering cannot crash on `{}`/`null`. */
function isTeamMessage(value) {
    if (!isRecord(value))
        return false;
    return typeof value['id'] === 'string'
        && typeof value['from'] === 'string'
        && typeof value['to'] === 'string'
        && typeof value['content'] === 'string'
        && isFiniteNumber(value['ts'])
        && (value['deliveryClaimedAt'] === undefined || isFiniteNumber(value['deliveryClaimedAt']))
        && (value['deliveredAt'] === undefined || isFiniteNumber(value['deliveredAt']))
        && (value['readAt'] === undefined || isFiniteNumber(value['readAt']))
        && (value['discardedAt'] === undefined || isFiniteNumber(value['discardedAt']))
        && (value['taskId'] === undefined || typeof value['taskId'] === 'string')
        && (value['attemptId'] === undefined || typeof value['attemptId'] === 'string')
        && (value['sourceTaskId'] === undefined || typeof value['sourceTaskId'] === 'string')
        && (value['sourceAttemptId'] === undefined || typeof value['sourceAttemptId'] === 'string')
        && (value['sourceTaskStatus'] === undefined || ['pending', 'claimed', 'in_progress', 'completed', 'failed', 'cancelled'].includes(value['sourceTaskStatus']));
}
/**
 * Remove a team's whole directory (members should be interrupted first).
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team id.
 */
export async function removeTeamDir(stateRoot, teamId) {
    assertStateWriter(stateRoot);
    await rm(join(stateRoot, teamId), { recursive: true, force: true });
}
/**
 * `rename` with the same transient retry policy as the state-file atomic
 * write, for paths (like archiving a whole team directory) where there is no
 * content-equivalent direct-write degradation on Windows. A short-lived
 * delete-sharing lock on any file below the renamed path uses the same bounded
 * growing pause before the error propagates.
 * @param from - source path.
 * @param to - destination path.
 */
async function renameWithRetry(from, to) {
    for (let attempt = 0;; attempt += 1) {
        try {
            await rename(from, to);
            return;
        }
        catch (error) {
            if (isRetryableRenameError(error) && attempt < ATOMIC_RENAME_RETRIES) {
                await sleep(Math.min(ATOMIC_RENAME_RETRY_DELAY_MS * (attempt + 1), ATOMIC_RENAME_MAX_RETRY_DELAY_MS));
                continue;
            }
            throw error;
        }
    }
}
function assertArchiveSegment(value) {
    if (value === '' || value === '.' || value === '..' || /[\\/:\0]/u.test(value))
        throw new Error('invalid archive path component');
}
function generationStateRoot(stateRoot, teamId, generation) {
    assertArchiveSegment(teamId);
    if (generation === 'original')
        return join(stateRoot, 'archive');
    if (!/^\d{13}-[a-f0-9-]{36}$/u.test(generation))
        throw new Error('invalid archive generation');
    return join(stateRoot, 'archive', '.generations', teamId, generation);
}
function archiveCommitMarker(stateRoot, teamId) {
    return join(stateRoot, `.committed-${teamId}`);
}
/**
 * Bind an archive draft to the team instance that produced it. A later team
 * that merely reuses the same id is not proof that the draft's source is still
 * live; treating it as such could discard the only evidence of a lost archive.
 */
function archiveSourceFingerprint(team) {
    return createHash('sha256')
        .update(JSON.stringify([team.id, team.createdAt, team.captainSessionId]))
        .digest('hex');
}
async function readLiveArchiveIdentity(stateRoot, teamId) {
    let raw;
    try {
        raw = await readFile(join(stateRoot, teamId, 'team.json'), 'utf8');
    }
    catch (error) {
        if (['ENOENT', 'ENOTDIR'].includes(error.code ?? ''))
            return undefined;
        throw error;
    }
    let candidate;
    try {
        candidate = JSON.parse(stripLeadingBom(raw));
    }
    catch {
        return undefined;
    }
    if (typeof candidate !== 'object' || candidate === null)
        return undefined;
    const team = candidate;
    if (team.id !== teamId || typeof team.createdAt !== 'number' || typeof team.captainSessionId !== 'string')
        return undefined;
    return archiveSourceFingerprint(team);
}
async function archiveMarkerCommitted(stateRoot, locationRoot, teamId) {
    let text;
    try {
        text = await readFile(archiveCommitMarker(locationRoot, teamId), 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return false;
        throw error;
    }
    // A marker from an older build contained the generation name. Unknown marker
    // content fails closed: it must never silently downgrade a damaged archive.
    if (text === 'committed\n')
        return true;
    const prepared = text.startsWith('prepared:') ? text.slice('prepared:'.length).trim() : undefined;
    if (prepared === undefined || !/^[a-f0-9]{64}$/u.test(prepared))
        return true;
    // Only the exact live instance that prepared this marker proves the rename
    // did not happen. A missing source or a new team reusing the id fails closed.
    return await readLiveArchiveIdentity(stateRoot, teamId) !== prepared;
}
/**
 * A crash after writing a prepared marker but before the move leaves an
 * uncommitted draft. Retry under the team lock discards only drafts whose
 * source directory is still live and whose team directory never arrived;
 * committed generations and damaged records are never treated as disposable.
 */
async function clearAbandonedArchiveDrafts(stateRoot, archiveRoot, teamId, sourceIdentity) {
    const preparedMarker = `prepared:${sourceIdentity}\n`;
    let flatPresent = false;
    try {
        await stat(join(archiveRoot, teamId));
        flatPresent = true;
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    if (!flatPresent) {
        try {
            if (await readFile(archiveCommitMarker(archiveRoot, teamId), 'utf8') === preparedMarker) {
                await rm(archiveCommitMarker(archiveRoot, teamId), { force: true });
            }
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
    }
    let entries;
    try {
        entries = await readdir(join(archiveRoot, '.generations', teamId), { withFileTypes: true });
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return;
        throw error;
    }
    for (const entry of entries.filter(entry => entry.isDirectory() && /^\d{13}-[a-f0-9-]{36}$/u.test(entry.name))) {
        const root = generationStateRoot(stateRoot, teamId, entry.name);
        try {
            if (await readFile(archiveCommitMarker(root, teamId), 'utf8') !== preparedMarker)
                continue;
            try {
                await stat(join(root, teamId));
                continue;
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
            await rm(root, { recursive: true, force: true });
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
    }
}
/** Old flat archives stay in place; newer generations have independent directories. */
export async function listArchiveGenerations(stateRoot, teamId) {
    assertArchiveSegment(teamId);
    const result = [];
    const archiveRoot = join(stateRoot, 'archive');
    let originalPresent = false;
    try {
        const directory = await stat(join(archiveRoot, teamId));
        if (!directory.isDirectory())
            throw new Error('invalid archive generation directory: original');
        originalPresent = true;
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    if (!originalPresent) {
        originalPresent = await archiveMarkerCommitted(stateRoot, archiveRoot, teamId);
    }
    if (originalPresent)
        result.push({ generation: 'original', stateRoot: archiveRoot });
    try {
        const entries = await readdir(join(archiveRoot, '.generations', teamId), { withFileTypes: true });
        for (const entry of entries.filter(entry => entry.isDirectory() && /^\d{13}-[a-f0-9-]{36}$/u.test(entry.name)).sort((a, b) => a.name.localeCompare(b.name))) {
            const root = generationStateRoot(stateRoot, teamId, entry.name);
            let present = false;
            try {
                const directory = await stat(join(root, teamId));
                if (!directory.isDirectory())
                    throw new Error(`invalid archive generation directory: ${entry.name}`);
                present = true;
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
            // No team directory and no commit marker is an interrupted pre-rename
            // preparation: there is no committed generation there. A committed
            // generation whose team directory was later lost must fail closed.
            if (!present) {
                present = await archiveMarkerCommitted(stateRoot, root, teamId);
                if (!present)
                    continue;
            }
            result.push({ generation: entry.name, stateRoot: root });
        }
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    return result;
}
async function assertArchivedRecord(root, teamId, generation) {
    try {
        const directory = await stat(join(root, teamId));
        if (!directory.isDirectory())
            throw new Error(`archive generation ${generation} is incomplete: missing team directory`);
    }
    catch (error) {
        if (error.code === 'ENOENT')
            throw new Error(`archive generation ${generation} is incomplete: missing team directory`);
        throw error;
    }
    try {
        const record = await stat(join(root, teamId, 'team.json'));
        if (!record.isFile())
            throw new Error(`archive generation ${generation} is incomplete: missing team.json`);
    }
    catch (error) {
        if (error.code === 'ENOENT')
            throw new Error(`archive generation ${generation} is incomplete: missing team.json`);
        throw error;
    }
}
/** Archive without replacing any historical generation. No mutable index is required. */
export async function archiveTeamDir(stateRoot, teamId) {
    assertStateWriter(stateRoot);
    assertArchiveSegment(teamId);
    return withTeamLock(stateLockKey('archive', stateRoot, teamId), async () => {
        const archiveRoot = join(stateRoot, 'archive');
        await mkdir(archiveRoot, { recursive: true });
        const sourceIdentity = await readLiveArchiveIdentity(stateRoot, teamId);
        if (sourceIdentity === undefined)
            throw new Error(`cannot verify live team "${teamId}" before archiving`);
        await clearAbandonedArchiveDrafts(stateRoot, archiveRoot, teamId, sourceIdentity);
        const generations = await listArchiveGenerations(stateRoot, teamId);
        // Retain the original flat layout for the first generation, including old readers.
        // An occupied but damaged flat directory is never treated as disposable.
        let flatExists = false;
        try {
            await stat(join(archiveRoot, teamId));
            flatExists = true;
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
        let location = { generation: 'original', stateRoot: archiveRoot };
        if (flatExists || generations.length > 0) {
            const previous = generations.at(-1)?.generation;
            const previousTime = previous && previous !== 'original' ? Number(previous.slice(0, 13)) : 0;
            const generation = `${Math.max(Date.now(), previousTime + 1)}-${randomUUID()}`;
            location = { generation, stateRoot: generationStateRoot(stateRoot, teamId, generation) };
            await mkdir(location.stateRoot, { recursive: true });
        }
        const marker = archiveCommitMarker(location.stateRoot, teamId);
        // Prepare the marker before the atomic rename so a failure to create it
        // cannot leave an already-committed archive without loss-detection evidence.
        try {
            await writeFile(marker, `prepared:${sourceIdentity}\n`, { encoding: 'utf8', flag: 'wx' });
        }
        catch (error) {
            if (location.generation !== 'original')
                await rmdir(location.stateRoot).catch(() => undefined);
            throw error;
        }
        // A crash before rename leaves the live source in place; a crash after it
        // leaves the complete archive discoverable, even without a summary/index.
        try {
            await renameWithRetry(join(stateRoot, teamId), join(location.stateRoot, teamId));
        }
        catch (error) {
            await rm(marker, { force: true }).catch(() => undefined);
            if (location.generation !== 'original')
                await rmdir(location.stateRoot).catch(() => undefined);
            throw error;
        }
        // The rename committed the archive. If finalization fails, the prepare
        // marker still makes a later missing directory fail closed while there is
        // no live team, and the warning records why the marker stayed provisional.
        let commitMarkerWarning;
        try {
            await writeFile(marker, 'committed\n', { encoding: 'utf8' });
        }
        catch (error) {
            commitMarkerWarning = `archive generation ${location.generation} was committed, but its commit marker could not be finalized: ${String(error)}`;
        }
        return commitMarkerWarning === undefined ? location : { ...location, commitMarkerWarning };
    });
}
/** A derived summary is written once and bound to the intended generation. */
export async function writeArchivedSummary(stateRoot, teamId, text, generation) {
    assertStateWriter(stateRoot);
    const selected = generation ?? (await listArchiveGenerations(stateRoot, teamId)).at(-1)?.generation ?? 'original';
    const root = generationStateRoot(stateRoot, teamId, selected);
    await assertArchivedRecord(root, teamId, selected);
    const file = join(root, teamId, 'summary.md');
    await writeFile(file, text, { encoding: 'utf8', flag: 'wx' });
    return file;
}
/** Read latest by default; an explicit generation never falls back to another one. */
export async function readArchivedTeam(stateRoot, teamId, generation) {
    const selected = generation ?? (await listArchiveGenerations(stateRoot, teamId)).at(-1)?.generation;
    if (selected === undefined)
        return undefined;
    const root = generationStateRoot(stateRoot, teamId, selected);
    await assertArchivedRecord(root, teamId, selected);
    return readTeam(root, teamId);
}
export async function listArchivedTeamIds(stateRoot) {
    const ids = new Set();
    for (const root of [join(stateRoot, 'archive'), join(stateRoot, 'archive', '.generations')]) {
        try {
            const entries = await readdir(root, { withFileTypes: true });
            for (const entry of entries)
                if (entry.isDirectory() && !entry.name.startsWith('.'))
                    ids.add(entry.name);
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
    }
    return [...ids].sort();
}
/**
 * The visual state of one task: `claimed` after assignment, `running` only
 * after the explicit in_progress update, `completed`
 * when done, `failed`/`cancelled` when terminal without success, `blocked`
 * while any dependency is unfinished, else `open`.
 */
export function taskVisualState(status, dependencies, tasks, reassigning = false) {
    if (status === 'completed')
        return 'completed';
    if (status === 'failed')
        return 'failed';
    if (status === 'cancelled')
        return 'cancelled';
    if (reassigning)
        return 'blocked';
    if (status === 'in_progress')
        return 'running';
    if (status === 'claimed')
        return 'claimed';
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const openDependency = dependencies.some((dependencyId) => {
        const dependency = byId.get(dependencyId);
        return dependency !== undefined && dependency.status !== 'completed';
    });
    return openDependency ? 'blocked' : 'open';
}
/**
 * Longest dependency path depth per task id (each depth = one lane column).
 */
export function taskDepthsById(tasks) {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const depths = new Map();
    const visiting = new Set();
    const depthOf = (taskId) => {
        const cached = depths.get(taskId);
        if (cached !== undefined)
            return cached;
        if (visiting.has(taskId))
            return 0;
        const task = byId.get(taskId);
        if (task === undefined)
            return 0;
        visiting.add(taskId);
        const dependencies = task.dependencies
            .filter((dependencyId) => byId.has(dependencyId))
            .sort();
        const depth = dependencies.length === 0
            ? 0
            : 1 + Math.max(...dependencies.map(depthOf));
        visiting.delete(taskId);
        depths.set(taskId, depth);
        return depth;
    };
    for (const task of tasks)
        depthOf(task.id);
    return depths;
}
