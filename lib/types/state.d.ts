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
import { type TaskProgressNote, type TaskStatus, type TeamMessage, type TeamState, type TeamTask, type TaskToolPolicyRejection, type ConsultEnvelope, type WriteLifecycleEvent, type ArtifactSnapshot, type FindingHistoryEvent } from './types.ts';
import { type LeadIdentity } from './lineage.ts';
export { amendTaskContract, buildCoverageMatrix, canDeclareDelivery, classifyChangedPath, collectChangedPaths, defaultQualityDeliveryGraph, describeQualityLoop, evaluateQualityCompletion, hasValidQualityTaskFields, isQualityKind, isTaskRevision, isValidFindingLine, normalizeBlankOptionalTaskFields, normalizeSentinelNumericTaskFields, pathMatchesScope, planQualityFollowUp, qualityPlanningPrompt, resumeTeamState, sanitizeReviewAcceptance, sanitizeReviewObjective, taskKindOf, validateCreateTask, } from './quality-gates.ts';
export type { ContractAmendmentInput } from './quality-gates.ts';
/** Mailbox key of the captain. */
export declare const CAPTAIN_KEY = "captain";
/** Single message length limit, in bytes of the serialized JSONL line. */
export declare const MAILBOX_MAX_MESSAGE_BYTES: number;
/**
 * Per-recipient inbox total message count limit. Count (not bytes) is the
 * cheaper bound here: it is computed by counting newline-delimited records in
 * the already-read existing text, without re-serializing every message. The
 * count is also stable under message edits that only change a flag.
 */
export declare const MAILBOX_MAX_MESSAGES = 100;
/**
 * Per-team append-only audit of refused task-level tool policies.
 *
 * A refusal is thrown before `writeTeam`, so `team.json` must stay byte-for-byte
 * unchanged and the in-memory `task.toolPolicyRejections` trace dies with the
 * stack unwind. A separate line-delimited file inside the team directory keeps
 * that trace without writing team state, and it archives with the team.
 */
export declare const TOOL_POLICY_REJECTIONS_FILE = "tool-policy-rejections.jsonl";
/**
 * Per-team append-only consult trace (contract §5).
 *
 * Written as a file, not a session event: this host's
 * `KNOWN_SESSION_EVENT_TYPES` registers no `agent-teams/*` type, so
 * `appendTeamEvent` silently drops those appends.
 */
export declare const CONSULT_TRACE_FILE = "consult-trace.jsonl";
/**
 * Size at which a per-team JSONL audit file rotates to `<file>.1`.
 *
 * Both audit files are append-only and never read back to completion by the
 * running plugin, so an unbounded file only ever costs disk and an ever-slower
 * `status` read. One previous generation is enough to answer "what happened
 * just before this", which is the question these files exist for.
 */
export declare const AUDIT_FILE_ROTATE_BYTES: number;
/**
 * Serialize mutations of one team across the whole process.
 * @param key - the team id (or any mutation scope).
 * @param fn - the mutation to run exclusively.
 * @returns the mutation's result.
 */
export declare function withTeamLock<T>(key: string, fn: () => Promise<T>): Promise<T>;
/**
 * Keys with an in-process lock queue (held or waiting), snapshot for
 * diagnostics and leak checks. The queue promises themselves stay private.
 */
export declare function teamLockQueueKeys(): readonly string[];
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
export declare function sanitizeKey(name: string): string;
/**
 * Whether `dependencies` are all satisfied (every named task exists and
 * completed) for the given task list.
 * @param tasks - the team's tasks.
 * @param dependencies - task ids the candidate depends on.
 * @returns the ids that are still unsatisfied, empty when claimable.
 */
export declare function unsatisfiedDependencies(tasks: TeamTask[], dependencies: string[]): string[];
/**
 * The allowed task status transitions, keyed by current status.
 * Terminal statuses have no outgoing transitions.
 */
export declare const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>>;
/**
 * Validate one task status transition.
 * @param current - the task's current status.
 * @param next - the requested status.
 * @returns the transition error, or undefined when allowed.
 */
export declare function transitionError(current: TaskStatus, next: TaskStatus): string | undefined;
/** Activate the task's current generation for one owner and return its capability id. */
export declare function appendWriteLifecycle(task: TeamTask, event: WriteLifecycleEvent['event'], details?: Partial<WriteLifecycleEvent>): void;
export declare function setWriteBaseline(task: TeamTask, snapshot: ArtifactSnapshot, scope: string[], owner: string, workspace?: string): void;
export declare function activateTaskAttempt(task: TeamTask, assignee: string): string;
/** Start a fresh task generation for one owner. */
export declare function beginTaskAttempt(task: TeamTask, assignee: string): string;
/**
 * Revoke the current worker immediately. Clearing its capability makes old
 * updates stale; a separate handoff generation serializes async quiescence.
 */
/** Cancel one unfinished task without returning it to the ready pool. */
export declare function cancelUnfinishedTask(task: TeamTask, output?: string): void;
export declare function invalidateTaskAttempt(task: TeamTask, nextAssignee?: string, reassigning?: boolean): void;
/** Upper bound for one member progress note (matches the handoff brief budget). */
export declare const PROGRESS_NOTE_MAX_CHARS = 2048;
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
export declare const PROGRESS_NOTE_MAX_COUNT = 20;
/** Whether one persisted value is a well-formed progress note. */
export declare function isTaskProgressNote(value: unknown): value is TaskProgressNote;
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
export declare function parseProgressNote(value: unknown): string | undefined;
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
export declare function appendTaskProgressNote(task: TeamTask, note: string, author: string): TaskProgressNote;
/**
 * The newest progress note recorded on a task, if any.
 * @param task - task to read.
 * @returns the latest note, or undefined when none was recorded.
 */
export declare function latestProgressNote(task: TeamTask): TaskProgressNote | undefined;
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
export declare function createTeamDir(stateRoot: string, state: TeamState): Promise<void>;
/**
 * Read one team record; `undefined` when absent.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team's sanitized id.
 */
export declare function findingLedgerPath(stateRoot: string, teamId: string): string;
export declare function findingEventKey(event: FindingHistoryEvent): string;
export declare function reconcileFindingLedger(stateRoot: string, team: TeamState, append: boolean): Promise<string | undefined>;
export declare function isFindingHistoryEvent(value: unknown): value is FindingHistoryEvent;
export declare function readTeam(stateRoot: string, teamId: string): Promise<TeamState | undefined>;
/**
 * Synchronously read one team record while a continuable child is being
 * composed. Harness requires child setup contributions to be synchronous;
 * this narrow boundary lets a cold-resumed member restore its durable model
 * selection before its first request can be published.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team's sanitized id.
 * @returns the team record, or `undefined` when absent.
 */
export declare function readTeamSync(stateRoot: string, teamId: string): TeamState | undefined;
/** Pair a cancellation-sensitive team replacement with its live effect. */
interface TeamWriteCommit {
    signal: AbortSignal;
    onCommit: () => void;
}
/**
 * Persist one team record (inside the caller's lock).
 * @param stateRoot - resolved absolute state root directory.
 * @param state - the record to persist.
 * @param commit - gate and synchronous effect for a cancellation-sensitive replacement.
 */
export declare function writeTeam(stateRoot: string, state: TeamState, commit?: TeamWriteCommit): Promise<void>;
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
export declare function assertWritableTeam(state: TeamState): void;
/** Synchronous role hydration before the host's first prompt assembly. */
export declare function readRetiredMemberIdsSync(stateRoot: string): Set<string>;
export declare function readRetiredMemberIds(stateRoot: string): Promise<Set<string>>;
/** Atomically add session ids to the durable retired-member deny-list. */
export declare function recordRetiredMemberIds(stateRoot: string, memberIds: readonly string[]): Promise<void>;
/** One durable task-tool-policy refusal record, in contract §3.3 trace shape. */
export interface TaskToolPolicyRejectionRecord extends Omit<TaskToolPolicyRejection, 'member' | 'memberPolicy'> {
    event: 'task-tool-policy-rejected';
    teamId: string;
    taskId: string;
    /** Absent fields are recorded as null so a reader never guesses. */
    member: string | null;
    memberPolicy: string | null;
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
export declare function appendTaskToolPolicyRejections(stateRoot: string, teamId: string, taskId: string, rejections: readonly TaskToolPolicyRejection[]): Promise<void>;
/**
 * Read one team's durable refusals in append order (oldest first).
 *
 * A malformed or foreign line is skipped rather than thrown: a torn audit line
 * must not break `status`, which is the surface that reports these refusals.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team to read.
 */
export declare function readTaskToolPolicyRejections(stateRoot: string, teamId: string): Promise<TaskToolPolicyRejectionRecord[]>;
/** One durable consult-trace line, in contract §5 trace shape. */
export interface ConsultTraceRecord {
    event: 'consult-trace';
    teamId: string;
    taskId: string;
    attempt: number;
    reasonCode: string;
    at: number;
    parentSession?: string;
    childAttempt?: string;
    profileDigest?: string;
    toolDigest?: string;
    /** Free-form explanation of why the line was written (kept short and non-secret). */
    detail?: string;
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
export declare function appendConsultTrace(stateRoot: string, teamId: string, records: readonly Omit<ConsultTraceRecord, 'event' | 'teamId'>[]): Promise<void>;
/**
 * Read one team's consult traces in append order (oldest first). A malformed
 * line is skipped so a torn write cannot break the reader.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team to read.
 */
export declare function readConsultTrace(stateRoot: string, teamId: string): Promise<ConsultTraceRecord[]>;
/**
 * Find the team owned by one captain session (at most one per captain).
 * @param stateRoot - resolved absolute state root directory.
 * @param captainSessionId - the owning session id.
 * @param lead - durable lead identity of the calling session, when it may lead
 *   through a fork chain; omitted keeps the exact-id contract.
 * @returns the team record, or undefined when the captain leads no team.
 */
export declare function findTeamByCaptain(stateRoot: string, captainSessionId: string, lead?: LeadIdentity): Promise<TeamState | undefined>;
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
export declare function findTeamByParticipant(stateRoot: string, agentSessionId: string, lead?: LeadIdentity): Promise<TeamState | undefined>;
/** Build a fresh message record. */
export declare function createMessage(from: string, to: string, content: string): TeamMessage;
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
export declare function appendMailbox(stateRoot: string, teamId: string, agentKey: string, message: TeamMessage): Promise<void>;
/**
 * Read one agent's whole mailbox, oldest first.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team id.
 * @param agentKey - `captain` or a member name.
 * @param onMalformedLine - optional diagnostic hook; malformed records are
 * skipped so one manually damaged line cannot make the whole team unreadable.
 * @returns the messages, empty when the mailbox does not exist yet.
 */
export declare function readMailbox(stateRoot: string, teamId: string, agentKey: string, onMalformedLine?: (lineNumber: number, error: unknown) => void): Promise<TeamMessage[]>;
/** Read only messages that have not been acknowledged by their recipient. */
export declare function readUnreadMailbox(stateRoot: string, teamId: string, agentKey: string, onMalformedLine?: (lineNumber: number, error: unknown) => void): Promise<TeamMessage[]>;
/** Pending delivery is distinct from delivered-but-not-yet-read input. */
export declare function readPendingMailbox(stateRoot: string, teamId: string, agentKey: string): Promise<TeamMessage[]>;
/** Lease selected fallback messages to one delivery path. */
export declare function claimMailboxDelivery(stateRoot: string, teamId: string, agentKey: string, messageIds: readonly string[]): Promise<void>;
/** Release a failed delivery lease so the scheduler can retry it later. */
export declare function releaseMailboxDelivery(stateRoot: string, teamId: string, agentKey: string, messageIds: readonly string[]): Promise<void>;
/**
 * Mark selected durable mailbox records delivered/read while preserving
 * malformed lines for diagnostics. Callers serialize this with the team lock.
 */
export declare function acknowledgeMailbox(stateRoot: string, teamId: string, agentKey: string, messageIds: readonly string[]): Promise<void>;
/** Acceptance by Harness is not evidence that a model step consumed input. */
export declare function markMailboxDelivered(stateRoot: string, teamId: string, agentKey: string, ids: readonly string[]): Promise<void>;
export declare function discardMailboxMessages(stateRoot: string, teamId: string, agentKey: string, ids: readonly string[]): Promise<void>;
/** Filesystem primitives used by {@link replaceFileAtomicOrDirect}; injectable for tests. */
export interface AtomicReplacePrimitives {
    rename: (from: string, to: string) => Promise<void>;
    writeFile: (file: string, content: string) => Promise<void>;
    remove: (file: string) => Promise<void>;
}
/** Tuning knobs for {@link replaceFileAtomicOrDirect} (defaults match production). */
export interface AtomicReplaceOptions {
    /** Rename attempts before the direct-write fallback (default 3). */
    retries?: number;
    /** Delay between rename attempts in ms (default 50). */
    retryDelayMs?: number;
}
/**
 * Replace `file` with `content`, preferring an atomic same-directory rename of
 * an already-written temp file.
 *
 * On Windows, `rename(tmp, file)` over an existing target throws EPERM while
 * any other process keeps the target open without FILE_SHARE_DELETE (editors,
 * indexers, antivirus scans, preview panes). By that point the payload has
 * already been fully written to the temp file, so a direct overwrite of the
 * target is a content-equivalent degraded path: retry the rename a few times
 * (transient locks clear quickly), then write the target in place. Every path
 * removes the temp file; when both the atomic rename and the direct write
 * fail, the combined error surfaces as an {@link AggregateError}.
 *
 * @returns nothing once the file has been replaced by one of the two paths.
 */
export declare function replaceFileAtomicOrDirect(temporary: string, file: string, content: string, primitives: AtomicReplacePrimitives, options?: AtomicReplaceOptions): Promise<void>;
/** One captain's outstanding preflight draft, persisted across restarts. */
export interface PreflightDraftRecord {
    goal: string;
    status: 'draft' | 'failed';
    plan?: string;
    attempt: number;
}
/** A user-approved clean plan, bound to one captain and persisted across restarts. */
export interface PreflightApprovalRecord {
    ownerId: string;
    goal: string;
    plan: string;
    attempt: number;
}
/** The on-disk ledger of all captains' preflight records for one state root. */
export interface PreflightLedger {
    drafts: Record<string, PreflightDraftRecord>;
    approvals: Record<string, PreflightApprovalRecord>;
}
/** Read the durable preflight ledger, treating a missing file as empty. */
export declare function readPreflightLedger(stateRoot: string): Promise<PreflightLedger>;
/** Atomically replace the durable preflight ledger (Windows-safe rename). */
export declare function writePreflightLedger(stateRoot: string, ledger: PreflightLedger): Promise<void>;
/** Serialize a read-modify-write of one owner's preflight records. */
export declare function withPreflightLedger<T>(stateRoot: string, ownerId: string, mutate: (ledger: PreflightLedger) => T | Promise<T>): Promise<T>;
/** Whether a value is a valid ConsultEnvelope (Slice C). */
export declare function isConsultEnvelope(value: unknown): value is ConsultEnvelope;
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
export declare function describeTeamStateDefect(raw: unknown, expectedId: string): string;
export declare function isTeamTask(value: unknown): value is TeamTask;
/**
 * Remove a team's whole directory (members should be interrupted first).
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team id.
 */
export declare function removeTeamDir(stateRoot: string, teamId: string): Promise<void>;
/**
 * Archive a team instead of deleting it: the whole directory (team.json with
 * tasks and dependency graph, plus the mailboxes) moves under
 * `<stateRoot>/archive/<teamId>/` so later sessions can review how tasks were
 * planned and rebuild dependency relationships. The archive directory has no
 * team.json of its own, so the live activity scan skips it naturally.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team id.
 */
export declare function archiveTeamDir(stateRoot: string, teamId: string): Promise<void>;
/**
 * Write a readable digest next to an archived team, so the archive can be
 * understood without parsing `team.json`.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the archived team id.
 * @param text - rendered Markdown.
 * @returns the absolute path of the written summary.
 */
export declare function writeArchivedSummary(stateRoot: string, teamId: string, text: string): Promise<string>;
/**
 * Read one archived team (already moved under `archive/`), or undefined when
 * it was never archived.
 * @param stateRoot - resolved absolute state root directory.
 * @param teamId - the team id.
 */
export declare function readArchivedTeam(stateRoot: string, teamId: string): Promise<TeamState | undefined>;
/**
 * List every archived team id under the state root.
 * @param stateRoot - resolved absolute state root directory.
 * @returns the archived team ids, empty when the archive does not exist.
 */
export declare function listArchivedTeamIds(stateRoot: string): Promise<string[]>;
/** Visual task state for the activity panel. */
export type VisualTaskState = 'blocked' | 'open' | 'claimed' | 'running' | 'completed' | 'failed' | 'cancelled';
/**
 * The visual state of one task: `claimed` after assignment, `running` only
 * after the explicit in_progress update, `completed`
 * when done, `failed`/`cancelled` when terminal without success, `blocked`
 * while any dependency is unfinished, else `open`.
 */
export declare function taskVisualState(status: string, dependencies: readonly string[], tasks: readonly TeamTask[]): VisualTaskState;
/**
 * Longest dependency path depth per task id (each depth = one lane column).
 */
export declare function taskDepthsById(tasks: readonly TeamTask[]): Map<string, number>;
