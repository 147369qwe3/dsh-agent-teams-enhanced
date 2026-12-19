/**
 * Durable AgentTeams state types.
 *
 * A team is one directory under the state root holding `team.json` plus an
 * `inbox/` of per-agent JSONL mailboxes. Members are continuable subagents
 * whose durable child session ids are recorded in the team file, so a team
 * survives harness restarts.
 * @module dsh-agent-teams/types
 */
import type { MemberToolFilter } from './tool-policies.ts';
/** Task lifecycle statuses in progression order. */
export type TaskStatus = 'pending' | 'claimed' | 'in_progress' | 'completed' | 'failed' | 'cancelled';
/** Statuses after which a task can no longer be claimed or worked on. */
export declare const TERMINAL_TASK_STATUSES: readonly TaskStatus[];
/** Structured quality-gate kind. Absent / unknown values are treated as `work`. */
export type TaskKind = 'requirements' | 'implementation' | 'verification' | 'review' | 'repair' | 'integration' | 'work';
export declare const TASK_KINDS: readonly TaskKind[];
/** Review / requirements conclusion. Only `pass` may complete those kinds. */
export type ReviewVerdict = 'pass' | 'needs_revision' | 'reject';
export declare const REVIEW_VERDICTS: readonly ReviewVerdict[];
/** Finding severity used by review / requirements output. */
export type FindingSeverity = 'low' | 'medium' | 'high' | 'blocker';
export declare const FINDING_SEVERITIES: readonly FindingSeverity[];
/** Exact identity of one earlier finding event. */
export interface FindingReference {
    taskId: string;
    attempt: number;
    findingId: string;
    revision: string;
}
/** One structured review finding. */
export interface ReviewFinding {
    /** Stable id, for example `SEC-001`. */
    id: string;
    severity: FindingSeverity;
    file?: string;
    line?: number;
    problem: string;
    requiredFix: string;
    resolved?: boolean;
    /** Audit-only note; never changes the delivery gate. */
    disposition?: 'defer' | 'risk-acceptance';
    dispositionReason?: string;
    /** Exact prior finding identity closed by a later review; validated by delivery. */
    resolves?: FindingReference;
    /**
     * Withdraw this exact earlier revision of the same task. Recorded as an
     * auditable `withdrawn` event; it is never reported as resolved.
     */
    withdraws?: FindingReference;
    /**
     * Replace this exact earlier revision of the same task with this finding.
     * Recorded as an auditable `superseded` event plus a fresh observation.
     */
    supersedes?: FindingReference;
}
export interface FindingHistoryEvent {
    eventId: string;
    ledgerSeq?: number;
    teamId?: string;
    taskId?: string;
    seq: number;
    attempt?: number;
    at: number;
    actor: string;
    action: 'observed' | 'defer-note' | 'risk-acceptance-note' | 'resolved' | 'withdrawn' | 'superseded';
    finding: ReviewFinding;
    revision: string;
    resolvingReviewTaskId?: string;
    resolvingReviewAttempt?: number;
    /** The earlier event this withdrawal/supersede replaces; immutable audit link. */
    supersedesEventId?: string;
}
export type CancelledWriteState = 'audited-no-execution' | 'audited-no-delta' | 'residual-detected' | 'residual-unknown';
export interface WriteLifecycleEvent {
    seq: number;
    event: 'created' | 'baseline' | 'capability-granted' | 'capability-revoked' | 'writer-quiescent' | 'cancelled';
    at: number;
    attempt?: number;
    attemptId?: string;
    owner?: string;
    workspace?: string;
    writerIds?: string[];
    scope?: string[];
    snapshot?: ArtifactSnapshot;
}
export interface CancelledWriteAudit {
    state: CancelledWriteState;
    scope?: string[];
    baseline?: ArtifactSnapshot;
    final?: ArtifactSnapshot;
    affectedPaths?: string[];
    reason?: string;
}
/** Terminal fact that proved a never-started verdict chain could not run. */
export type AutoCancelCode = 'invalid-lineage' | 'dead-dependency' | 'dead-write' | 'incomplete-authors';
/**
 * Structured reason for a verdict task (review/verification) the plugin itself
 * cancelled before it ever started. Recorded on the task so the cancellation
 * is auditable without parsing `output`, and delivered to the captain.
 */
export interface AutoCancelReason {
    code: AutoCancelCode;
    /** Human-readable terminal fact, naming the dead task ids. */
    reason: string;
    /** Task ids whose terminal state made the chain impossible to complete. */
    blockedBy: string[];
    /** Epoch milliseconds of the automatic cancellation. */
    at: number;
}
/** One acceptance criterion result recorded at completion. */
export interface AcceptanceResult {
    criterion: string;
    status: 'passed' | 'failed';
    evidence?: string;
}
/** One verification command result recorded at completion. */
export interface CommandResult {
    command: string;
    status: 'passed' | 'failed' | 'not_run' | 'blocked';
    exitCode?: number;
    evidence?: string;
}
/**
 * Identity of one workspace path at one instant. A verdict is evidence about a
 * revision, so recording the bytes it judged (not only the task id) lets the
 * delivery check refuse to advertise a revision no review ever saw.
 */
export interface ArtifactDigest {
    /** Workspace-relative POSIX path. */
    path: string;
    /** Whether a regular file existed when the digest was taken. */
    present: boolean;
    /** Lowercase hex sha256 of the file bytes; absent unless the file was read. */
    sha256?: string;
    /** File size in bytes; absent unless the file was read. */
    size?: number;
    /** File mtime in epoch ms; lets a legacy record detect a later edit. */
    mtimeMs?: number;
    /**
     * The path exists but could not be read or safely resolved (permissions,
     * symlink escaping the workspace, I/O error). Never conflated with "absent":
     * unreadable bytes cannot be claimed as unchanged.
     */
    unreadable?: boolean;
    /** Why the path could not be read, when `unreadable` is set. */
    reason?: string;
}
/**
 * A declared scope that could not be fully enumerated (file cap reached,
 * unreadable directory, path that is not workspace-relative). Recorded so a
 * partial artifact list is never mistaken for complete coverage.
 */
export interface ArtifactScopeGap {
    /** The pattern or path that could not be fully resolved. */
    pattern: string;
    reason: string;
}
/** One set of artifact digests captured at a single instant. */
export interface ArtifactSnapshot {
    /** Epoch ms when these bytes were read. */
    at: number;
    artifacts: ArtifactDigest[];
    /** Present when the recorded coverage is known to be incomplete. */
    gaps?: ArtifactScopeGap[];
}
/** Profile / team review-loop limits. */
export interface ReviewPolicy {
    requirementsMinRounds?: number;
    requirementsMaxRounds?: number;
    codeMaxRounds?: number;
    /**
     * Extra rounds the automatic repair/review loop may open past the configured
     * ceiling before it escalates to the human. A ceiling that stops the team
     * mid-chain leaves it idle with nothing to dispatch, which reads as a hang;
     * the extension keeps the loop converging and makes the hard stop the last
     * resort instead of the default. `0` restores the old hard-ceiling behavior.
     */
    autoExtendRounds?: number;
    maxRepairAttempts?: number;
    requiredReviewers?: string[];
}
/** One captain-only contract amendment recorded on a quality task. */
export interface TaskRevision {
    /** Epoch ms when the amendment was applied. */
    at: number;
    /** Identity that applied it (`captain`). */
    by: string;
    /** Why the previous contract was wrong; kept for the audit trail. */
    reason: string;
    /** Amended contract field names (`objective`, `acceptance`, …). */
    fields: string[];
    /** Previous values of the amended fields; fields absent before are omitted. */
    previous: Record<string, unknown>;
}
/** Append-only observations; never replace the terminal verdict or unlock a gate. */
export interface TaskEvidence {
    at: number;
    by: string;
    attempt: number;
    attemptId?: string;
    note?: string;
    acceptanceResults?: AcceptanceResult[];
    commandsRun?: CommandResult[];
}
/** Stable reasons a task-level tool policy is refused. */
export type TaskToolPolicyReasonCode = 'TASK_TOOL_POLICY_UNKNOWN' | 'TASK_TOOL_POLICY_EMPTY' | 'TASK_TOOL_POLICY_ASSIGNEE_REQUIRED' | 'TASK_TOOL_POLICY_CAPTAIN_UNSUPPORTED' | 'TASK_TOOL_POLICY_MEMBER_UNVERIFIED' | 'TASK_TOOL_POLICY_WIDENING' | 'TASK_TOOL_POLICY_RESOLUTION_FAILED';
/** One append-only refusal record for a task-level tool policy. */
export interface TaskToolPolicyRejection {
    at: number;
    operation: 'create' | 'assign' | 'reassign' | 'claim';
    reasonCode: TaskToolPolicyReasonCode;
    message: string;
    member?: string;
    memberPolicy?: string;
    taskPolicy: string;
    requestedExtraTools: string[];
}
/** One task of a team's task list. */
/** Structured handoff brief persisted on a task at reassignment. */
export interface TaskHandoff {
    /** What the previous owner already finished. */
    done?: string;
    /** What is still left to do. */
    remaining?: string;
    /** Known pitfalls / dead ends the successor should not repeat. */
    pitfalls?: string;
    /** Previous assignee name (member or captain), recorded by the tool. */
    from?: string;
    /** When the brief was written (epoch ms), recorded by the tool. */
    at?: number;
}
/**
 * One member-written progress note, append-only on the task.
 *
 * Unlike {@link TaskHandoff}, notes are never cleared by reassignment or by a
 * new attempt: they are the trail a successor reads to see where the work
 * actually stood. Each note names the author and the attempt it was written
 * under, so a successor can tell a stale note from the state it inherits.
 *
 * The trail is bounded: each note is at most 2048 characters and a task holds at
 * most `PROGRESS_NOTE_MAX_COUNT` notes, so `team.json` cannot grow without
 * bound. The writer refuses a note at the cap instead of evicting the oldest.
 */
export interface TaskProgressNote {
    /** The note body (trimmed, at most 2048 characters). */
    note: string;
    /** Member name, or the captain, recorded by the tool. */
    author: string;
    /** When the note was written (epoch ms), recorded by the tool. */
    at: number;
    /** Task generation the author was working under. */
    attempt?: number;
    /** Capability id of that generation, when one was bound. */
    attemptId?: string;
}
/** One independently re-executed verification command (rerun_checks teams). */
export interface TaskRerunResult {
    command: string;
    /** Actual exit code observed by the plugin; null when the command timed out. */
    exitCode: number | null;
    /** True when the actual outcome matches the member's claim. */
    ok: boolean;
}
/** Plugin-side re-execution record written when a verification task completes. */
export interface TaskRerun {
    /** When the rerun happened (epoch ms). */
    at: number;
    /** Which root the commands ran under: the shared workspace or the member worktree. */
    base?: 'workspace' | 'worktree';
    /** Directory the commands actually ran in, relative to that root (`.` for the root). */
    cwd?: string;
    results: TaskRerunResult[];
}
/**
 * Where an auto-generated repair task's `inScope` came from. `changedPaths` is
 * the normal case (the implementation it repairs recorded what it touched);
 * `findings` is the fallback for a source that recorded nothing; `sourceInScope`
 * is the legacy last resort.
 */
export type RepairScopeBasis = 'changedPaths' | 'sourceInScope';
export interface TeamTask {
    /** Absent on historical contracts; only explicit amendment migrates them. */
    scopeSyntax?: import('./workflow-types.ts').ScopeSyntax;
    /**
     * Owner-declared tool-policy id this task narrows its owner to. Only a
     * subset of the member's own policy is accepted; absent means no narrowing.
     */
    toolPolicy?: string;
    /** Stable task id from the profile template; absent for ad-hoc tasks. */
    profileSeedId?: string;
    /** Stable task id within the team (`t1`, `t2`, …). */
    id: string;
    /** Brief title for the task. */
    subject: string;
    /** What needs to be done. */
    description?: string;
    status: TaskStatus;
    /** Member name (or `captain`) the task is assigned to; unassigned tasks await a claim. */
    assignee?: string;
    /** Task ids that must reach `completed` before this task can be claimed. */
    dependencies: string[];
    /** All identities granted a write attempt; never cleared by retry/reassignment. */
    writeAuthors?: string[];
    /** False/absent on already-executed legacy tasks: their prior authors are unknown. */
    writeAuthorsComplete?: boolean;
    /** The worker's written result, set when the task completes or fails. */
    output?: string;
    /** Monotonic execution generation. Reassignment/retry invalidates every older attempt. */
    attempt?: number;
    /** Append-only capability history; missing legacy history is never treated as no execution. */
    writeLifecycle?: WriteLifecycleEvent[];
    /** Last persisted pre-capability baseline bound to the frozen scope, writer workspace and attempt. */
    writeBaseline?: {
        attempt: number;
        scope: string[];
        snapshot: ArtifactSnapshot;
        owner: string;
        workspace?: string;
        attemptId?: string;
    };
    /** Fail-closed cancellation audit, populated only after revocation and proven quiescence. */
    cancelledWriteAudit?: CancelledWriteAudit;
    /** Host-only attestation: first turn failed before any assistant/tool output. */
    environmentFailure?: {
        /** Absent on v4 records, which cannot authorize source-only recovery. */
        directoryEvidenceVersion?: 1;
        attempt: number;
        attemptId: string;
        memberId: string;
        code: string;
        message: string;
        workspace: string;
        at: number;
    };
    /**
     * Set only when the plugin auto-cancelled this never-started verdict task
     * because its judged chain was already dead. Preserved on the record.
     */
    autoCancelReason?: AutoCancelReason;
    /** Complete finding observations/notes/resolutions retained across retries. */
    findingHistory?: FindingHistoryEvent[];
    /** Capability for the current claimed/in-progress attempt. Members must present it when updating. */
    attemptId?: string;
    /** Opaque generation for a revocation/handoff that has not started its next attempt yet. */
    handoffId?: string;
    /** Previous activation retained until a handoff drain succeeds (retryable). */
    handoffFromMemberId?: string;
    /** Bound journal for a never-started task with no old activation to drain. */
    handoffPreparation?: {
        version: 1;
        handoffId: string;
        assignee: string;
    };
    /** A handoff is quiescing the old owner; the scheduler must not dispatch it yet. */
    reassigning?: boolean;
    /** Quality-gate kind. Missing values are treated as `work`. */
    kind?: TaskKind;
    /** Review / requirements / repair loop index, 1-based when present. */
    round?: number;
    verdict?: ReviewVerdict;
    findings?: ReviewFinding[];
    objective?: string;
    inScope?: string[];
    outOfScope?: string[];
    acceptance?: string[];
    verify?: string[];
    deliverables?: string[];
    nonGoals?: string[];
    changedPaths?: string[];
    acceptanceResults?: AcceptanceResult[];
    commandsRun?: CommandResult[];
    /** Supplemental observations, attributed to their original execution generation. */
    supplementalEvidence?: TaskEvidence[];
    reviewedTaskId?: string;
    /** Execution generation of the reviewed task at the moment of judgment. */
    reviewedAttempt?: number;
    /**
     * Bytes this verdict judged, read from the workspace when the gate closed.
     * A later edit, deletion or re-attempt invalidates the verdict.
     */
    reviewedArtifacts?: ArtifactDigest[];
    /** Scope of that verdict that could not be fully enumerated, if any. */
    reviewedGaps?: ArtifactScopeGap[];
    /**
     * The part of `reviewedArtifacts` whose content belongs to the semantic
     * revision the verdict judged (source, tests, contracts). A later change to
     * only documentation/version metadata no longer invalidates the verdict;
     * a change or deletion of these paths still does. Absent on legacy records,
     * which are read as "every recorded artifact is semantic".
     */
    reviewedSemanticArtifacts?: ArtifactDigest[];
    /**
     * Scope patterns the verdict bound (e.g. `lib/`). A file that appears under
     * one of them later was never reviewed, so the verdict must not claim it.
     */
    reviewedScope?: string[];
    /**
     * Drift observed while this verdict was being formed (the workspace changed
     * between claim and close). The verdict cannot be read as binding a stable
     * revision.
     */
    reviewedDuringDrift?: string[];
    /**
     * Workspace snapshot taken when this verdict's attempt started, so a close
     * can tell whether it judged a revision that was changing underneath it.
     */
    verdictStartSnapshot?: ArtifactSnapshot;
    /** Exact scope frozen with a newly started verdict; absent on legacy attempts. */
    verdictStartScope?: string[];
    /**
     * Workspace snapshot an auto-generated contract (acceptance / inScope /
     * verify) was derived from. When a cited artifact changes underneath it the
     * work order is marked stale instead of being read as authoritative.
     */
    contractSnapshot?: ArtifactSnapshot;
    /** Repair source: the implementation / previous successful artifact. */
    sourceTaskId?: string;
    /**
     * The failed gate task(s) whose findings this repair fixes. Recorded as an
     * explicit causal edge because `dependencies` cannot carry it: a failed task
     * never reaches `completed`, so a dependency on it would make the repair
     * permanently unclaimable. Delivery reads this to tell a closed loop from
     * genuinely unresolved work (issue #175A).
     */
    findingSourceTaskIds?: string[];
    sourceFindingIds?: string[];
    /**
     * The failed verification/integration gate this repair legitimately takes
     * over. A gate that failed without publishing any finding (a t19-shaped
     * batch verification: `findings: 0`, several verify commands, status
     * failed) cannot be repaired through `sourceFindingIds`, and no separately
     * dispatched implementation or verification ever clears its red light — the
     * only legal exit was missing, so the team dead-locked. This explicit field
     * records that causal edge without weakening any refusal: the value must
     * name a gate that actually failed.
     */
    sourceGateTaskId?: string;
    /** Findings the generated repair refused as contract material (default-excluded or cited outside its scope). */
    excludedFindingIds?: string[];
    /**
     * Tasks this one replaces after they were cancelled or failed. Recorded so a
     * plan that changed mid-flight keeps its trail: cancelling a started task and
     * filing a fresh one is legitimate, but the second task must say what it
     * supersedes instead of leaving the cancelled attempt unexplained.
     */
    supersedes?: string[];
    /** User-constraint / goal items this task claims to cover. */
    coverageOf?: string[];
    /**
     * Structured handoff brief written at reassignment: the successor receives
     * what the predecessor finished, what remains, and known pitfalls instead
     * of inheriting only a free-text reason. Cleared by a later bare reassign.
     */
    handoff?: TaskHandoff;
    /**
     * Append-only member progress notes recorded through agent_teams_update_task.
     * Reassignment keeps them: the newest one is carried into the successor's
     * dispatch prompt, the older ones stay as history.
     */
    progressNotes?: TaskProgressNote[];
    /** Plugin-side rerun record; only written on rerun_checks teams. */
    rerun?: TaskRerun;
    /**
     * Workspace-relative directory the plugin re-runs this verification task's
     * commands in (e.g. a monorepo package). Absent falls back to the team-level
     * `rerunCwd`, then to the base workspace root.
     */
    rerunCwd?: string;
    /** Paths a verification/implementation task expects its own `verify` chain to write. */
    verifyWrites?: string[];
    /** Contract coherence warnings recorded at creation; hard conflicts never create the task. */
    contractWarnings?: string[];
    /** Where an auto-generated repair task's inScope was derived from. */
    scopeBasis?: RepairScopeBasis;
    /**
     * Opts a verdict out of semantic binding: every recorded byte must still
     * match, documentation and version metadata included. For reviews where the
     * documentation itself is the deliverable.
     */
    strictBinding?: boolean;
    /** When this task's member branch landed in the main workspace (epoch ms). */
    landedAt?: number;
    /** Merge commit recorded by agent_teams_land. */
    landedCommit?: string;
    /**
     * Append-only trace of task-tool-policy rejections. Recorded so a narrowed
     * request can be audited after the fact without a new session event type.
     */
    toolPolicyRejections?: TaskToolPolicyRejection[];
    /** Consult Envelope：成员间咨询的结构化包裹。见 Slice C 契约。 */
    consultEnvelope?: ConsultEnvelope;
    /**
     * Tokens this task's consult has consumed so far, summed from the host's
     * per-step `assistant/message.usage` records.
     *
     * Persisted on the task rather than derived at read time: the counting has to
     * survive a restart, and a budget that resets when the plugin reloads is not
     * a budget. Absent means "never measured", which is different from zero.
     */
    tokensConsumed?: number;
    /**
     * Session-event watermark the next usage sample starts from.
     *
     * A member's session log is cumulative across attempts, so the scheduler needs
     * the index where this task's last sample ended; without it every attempt
     * would re-count the same events.
     */
    usageBaselineEvents?: number;
    /** Captain-only contract amendments, oldest first (see amendTaskContract). */
    revisions?: TaskRevision[];
    createdAt: number;
    updatedAt: number;
}
/** Member lifecycle status. */
export type MemberStatus = 'idle' | 'working' | 'removed';
/** Immutable capability evidence captured when a member is created. */
export interface MemberCapabilitySnapshot {
    provider: string | null;
    model: string | null;
    reasoningEffort: string | null;
    toolPolicy: string | null;
    expert: string | null;
    executionPromptDigest: string | null;
    capturedAt: number;
}
/** One team member: a continuable subagent plus its team-side record. */
export interface TeamMember {
    /** Durable continuable subagent session id (empty until spawned). */
    id: string;
    /** Unique display name inside the team. */
    name: string;
    /** Role description, e.g. `researcher`, `engineer`, `reviewer`. */
    role?: string;
    /** Resolved LLM provider route captured when this member was created. */
    provider?: string;
    /** Resolved model captured when this member was created. */
    model?: string;
    /** Resolved reasoning effort captured from the captain or target model default. */
    reasoningEffort?: string;
    /** Prompt specific to this member's execution turns. */
    executionPrompt?: string;
    /**
     * Agency expert slug whose identity and core mission are folded into this
     * member's persona. Validated against the on-disk expert index when the
     * member is created, so a stored slug always resolved at least once.
     */
    expert?: string;
    /** Configured second-choice route. */
    fallback?: TeamModelFallback;
    /** Active route after fallback, without changing the primary descriptor route. */
    activeProvider?: string;
    activeModel?: string;
    /** Whether the fallback route is currently active. */
    fallbackActive?: boolean;
    /**
     * Owner-declared tool-policy id this member selected (`#59`), absent for a
     * member without a policy (the unchanged default behavior). The Captain
     * model may only select a configured id; it never submits raw tool lists.
     */
    toolPolicy?: string;
    /**
     * The immutable effective tool filter resolved when the member was created
     * and handed to the child's `toolFilter`. `team.json` keeps it for audit,
     * status, and recovery diagnostics; the continuable descriptor remains the
     * authority that reapplies the filter to a cold-resumed child.
     */
    toolFilter?: MemberToolFilter;
    /**
     * Per-member worktree choice on a worktree-isolation team. Omitted inherits
     * the team (the member works in its own git copy); explicit `false` keeps
     * this member in the shared main workspace, for read-only or shared-state
     * work. A team without `isolation:"worktree"` rejects the flag.
     */
    worktree?: boolean;
    /** Exact child-scoped setup restored on hosts with managed activations. */
    runtimeSetup?: {
        persona: string;
        toolFilter: MemberToolFilter;
    };
    /** Immutable creation-time capability evidence; absent on legacy records. */
    capabilitySnapshot?: MemberCapabilitySnapshot;
    joinedAt: number;
    status: MemberStatus;
    /**
     * When this row was revived after removal. A removed name stays usable: the
     * same record becomes active again with role/route/prompt taken from the new
     * add_member call, so the roster keeps one readable row per name instead of
     * forking `name-v2`.
     */
    revivedAt?: number;
    /** Execution admission is closed while a failed/pending handoff is drained. */
    stopping?: boolean;
    /**
     * Last member-start failure, recorded so the captain can see why a member
     * never acquired a session instead of observing an unexplained `unspawned`
     * member. Cleared by the next successful start.
     */
    spawnError?: string;
    /**
     * Last failure to hand a turn to a member that already has a session.
     *
     * `spawnError` covers only members that never acquired one, so a member whose
     * durable child had been disposed produced no diagnostic at all: dispatch
     * returned false, the scheduler called it "not now", and the captain saw a
     * member sitting idle with a task pending. Recording the refusal with its
     * reason lets `agent_teams_status` name the stall instead of leaving it to be
     * inferred from a column of pending rows.
     */
    lastDispatchFailure?: {
        at: number;
        reason: string;
    };
}
/** One mailbox message. */
export interface TeamMessage {
    id: string;
    /** `captain` or a member name. */
    from: string;
    /** `captain` or a member name. */
    to: string;
    content: string;
    ts: number;
    /** Process-local delivery lease; prevents fallback and direct delivery racing. */
    deliveryClaimedAt?: number;
    /** Set after the durable message was accepted by the recipient's live Harness inbox. */
    deliveredAt?: number;
    /** Set once the recipient has consumed or been shown the durable fallback. */
    readAt?: number;
    /** Guidance is scoped to the recipient's execution generation, when present. */
    taskId?: string;
    attemptId?: string;
    /** Source execution generation, independent of the recipient guidance generation. */
    sourceTaskId?: string;
    sourceAttemptId?: string;
    sourceTaskStatus?: TaskStatus;
    /** Cancelled delivery is retained for audit but must not wake the recipient. */
    discardedAt?: number;
}
/** Snapshot of the named profile used to seed a team. */
export interface TeamModelFallback {
    provider: string;
    model: string;
}
export interface TeamProfileSnapshot {
    name: string;
    description?: string;
    protocol?: string;
    executionPrompt?: string;
    fallback?: TeamModelFallback;
    /** Frozen planning mode: captain plans the graph; seed keeps template tasks. */
    taskPlanning?: 'captain' | 'seed';
    /** Frozen review-loop policy from the creating profile. */
    reviewPolicy?: ReviewPolicy;
}
export interface EscalationResolution {
    version: 1;
    commandId: string;
    commandRunSeq: number;
    commandDoneSeq: number;
    ownerSessionId: string;
    at: number;
    reason: string;
    decisionDigest: string;
    sourceFindings: {
        taskId: string;
        attempt: number;
        findingId: string;
        revision: string;
    }[];
    judgedTasks: {
        taskId: string;
        attempt: number;
    }[];
    findingLedgerHead: number;
    before: true;
    after: false;
}
/**
 * One successful landing and exactly the tasks it stamped.
 *
 * Git history alone cannot answer "which completed tasks belonged to this
 * merge", and wall-clock/sequence inference kept producing wrong classifications
 * at ties and clock rollbacks. The land tool therefore records the stamped task
 * ids together with the merge commit in the same durable write, giving the
 * read-only classifier an unambiguous cohort identity.
 */
export interface LandCohort {
    /** Merge commit recorded by agent_teams_land. */
    commit: string;
    /** Task ids this merge stamped as landed. */
    taskIds: string[];
}
/** The full durable team record. */
export interface TeamState {
    escalationResolutions?: EscalationResolution[];
    controlledRun?: import('./goal-controller.ts').ControlledRun;
    metrics?: import('./run-metrics.ts').MetricsState;
    /** Original team name. */
    name: string;
    /** Sanitized directory id; the team's stable identity. */
    id: string;
    /** Team purpose/goal. */
    description?: string;
    /** Immutable named profile snapshot, when created from a profile. */
    profile?: TeamProfileSnapshot;
    /** Session id of the captain agent that owns this team. */
    captainSessionId: string;
    createdAt: number;
    /** Teammates only; the captain is implicit (the owning session). */
    members: TeamMember[];
    tasks: TeamTask[];
    /** Read-time audit integrity error; never persisted as an authorable field. */
    findingLedgerError?: string;
    /** Highest append-only finding-ledger sequence committed with team state. */
    findingLedgerHead?: number;
    /** Monotonic task id counter. */
    taskSeq: number;
    /**
     * Two-phase execution lifecycle. Missing means `running` for durable
     * compatibility with teams created before staging existed.
     */
    phase?: 'staged' | 'running';
    /**
     * Human-facing review sub-state while `phase` is `staged`. Missing staged
     * records are treated as `awaiting_review` for backward compatibility.
     * `awaiting_feedback` means the user returned to chat and the Captain must
     * ask what should change before editing this same draft.
     */
    planReviewState?: 'awaiting_review' | 'awaiting_feedback';
    /** Timestamp written only after a staged plan is explicitly approved. */
    approvedAt?: number;
    /**
     * Human halt from the captain chat. The team remains on disk, members stay
     * available, and unfinished work is cancelled until the captain resumes.
     */
    halted?: boolean;
    /** Timestamp of the latest human halt, when present. */
    haltedAt?: number;
    /** Review-loop policy snapshot copied from the creating profile, when present. */
    reviewPolicy?: ReviewPolicy;
    /** Set when an automatic review/repair loop hits its configured ceiling. */
    escalated?: boolean;
    /**
     * Opt-in zero-trust verification: when true, completing a verification task
     * re-runs its commandsRun in the workspace and rejects mismatched claims.
     * Missing means off (durable compatibility with older teams).
     */
    rerunChecks?: boolean;
    /**
     * Workspace-relative directory rerun_checks re-runs commands in by default
     * (a monorepo package, say). Missing means the team workspace root, which
     * keeps older teams running exactly where they ran before.
     */
    rerunCwd?: string;
    /**
     * Per-command budget in milliseconds for `rerun_checks` (5_000–900_000).
     * Missing means the built-in default. Raise it for slow but honest checks
     * (for example a full `node --test`) instead of deleting them from `verify`,
     * which would silently shrink what the gate actually re-checks.
     */
    rerunTimeoutMs?: number;
    /**
     * Opt-in worktree isolation: members work in independent git copies and
     * results land through agent_teams_land. Missing means off (durable
     * compatibility with older teams).
     */
    isolation?: 'worktree';
    /**
     * Opt-in worktree isolation seed: workspace-relative ignored files and
     * directories copied into every new member copy (`.env`, local config,
     * generated assets). Snapshotted at creation; later edits do not affect
     * existing copies. Missing means none.
     */
    isolationInclude?: string[];
    /**
     * Durable land cohorts, oldest first. Each entry pairs one successful land
     * merge with the exact tasks it stamped, so `inspectLandState` can tell
     * already-landed history from work that still needs to land without relying on
     * timestamps or task-id ordering. Missing means none (older teams).
     */
    landCohorts?: LandCohort[];
}
/** Consult Envelope 版本。 */
export type ConsultEnvelopeVersion = '0.1.0';
/** 预算约束。 */
export interface ConsultBudget {
    /** 最大往来轮数。 */
    maxTurns: number;
    /** ISO 8601 截止时间。 */
    deadline?: string;
    /** 预估 token 上限。 */
    tokenBudget?: number;
    /** 预估费用上限。 */
    costBudget?: number;
}
/** 取消谓词。 */
export interface ConsultCancel {
    /** 取消原因。 */
    reason: string;
    /** 取消判断规则，如 "turnCount >= maxTurns"、"tokenCount > tokenBudget"、"unrecoverableError"、"requestedUnhandledTool"、"driftDetected"、"authorUnknown"。 */
    predicate: string;
}
/** Trace 元数据。 */
export interface ConsultTrace {
    /** 父 session id（如有）。 */
    parentSession?: string;
    /** 子 task attempt id。 */
    childAttempt?: string;
    /** profile 内容摘要（SHA256 前 8 位）。 */
    profileDigest?: string;
    /** 调用的工具集合指纹。 */
    toolDigest?: string;
    /** trace 的原因码。 */
    reasonCode: 'normal' | 'drift' | 'policyWidening' | 'unrecoverable' | 'authorUnknown' | 'costExceeded' | 'turnExceeded' | 'invalidEnvelope' | string;
}
/** Consult Envelope：成员间咨询的结构化包裹。 */
export interface ConsultEnvelope {
    /** 协议版本。 */
    version: ConsultEnvelopeVersion;
    /** 显式输入引用——被咨询的任务/attempt 列表，格式 "taskId:attemptIndex"。 */
    references: string[];
    /** 输出 schema：咨询方期望得到的返回结构。 */
    outputSchema: Record<string, unknown>;
    /**
     * 允许调用的工具白名单（可选）。缺省表示不额外收紧，行为等同于无该字段；
     * 团队协议工具（claim/update/send_message/status）始终放行，否则成员无法交付。
     */
    allowedTools?: string[];
    /** 预算。 */
    budget: ConsultBudget;
    /** 取消谓词（可选）。 */
    cancel?: ConsultCancel;
    /** Trace 元数据。 */
    trace: ConsultTrace;
}
/** Consult 结果：被咨询方返回的结构化结果。 */
export interface ConsultResult {
    /** 是否成功。 */
    success: boolean;
    /** 部分或完整的结果，符合 outputSchema。 */
    output?: Record<string, unknown>;
    /** 失败/取消原因。 */
    error?: string;
    /** 实际消耗的轮次。 */
    turnsConsumed: number;
    /** 实际消耗的 token。 */
    tokensConsumed?: number;
    /** 实际消耗的费用。 */
    costConsumed?: number;
    /** Trace 元数据副本。 */
    trace: ConsultTrace;
}
