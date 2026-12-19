/**
 * tools-profile: 由 tools.ts 机械拆分而来（行为逐字保留）。
 */

import { createMemberCapabilitySnapshot, type MemberCapabilityComparison } from './capability-snapshot.ts'
import { assertKnownExperts } from './experts.ts'
import { installMemberSelectionRuntime, resolveMemberLlmSelection, type MemberRuntimeConfig, validateMemberLlmSelections } from './members.ts'
import { resolveTeamProfile } from './profiles.ts'
import { createTeamDir } from './state.ts'
import { trimmedOptional } from './tools-guards.ts'
import { memberToolSelection } from './tools-plan.ts'
import { type ToolsConfig } from './tools-types.ts'
import { type StallReport } from './stall-report.ts'
import { type TeamMember, type TeamState } from './types.ts'
import { type Context } from '@deepseek-ai/cordis'
import { type Agent } from '@deepseek-ai/dsh-agent'
import { type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { type JsonValue } from '@deepseek-ai/dsh-util-values'
import { join } from 'node:path'

export async function initializeProfileTeam(input: {
  ctx: Context
  config: ToolsConfig
  memberSelections: ReturnType<typeof installMemberSelectionRuntime>
  captain: Agent
  exec: ToolRunContext
  stateRoot: string
  teamName: string
  teamId: string
  profileName: string
  inlinePlan?: import('./profiles.ts').TeamProfileConfig
  /** Team-level isolation requested by the same create call. */
  isolation?: 'worktree'
  description?: string
  staged: boolean
}): Promise<{ committed: true; state: TeamState }> {
  // Tool gateways can materialize omitted optional strings as blanks (#234).
  // Normalize only the tool-supplied roster; owner profile validation remains
  // strict, and required fields, unknown policies and route pairing still fail.
  const inlinePlan = input.inlinePlan === undefined ? undefined : {
    ...input.inlinePlan,
    members: input.inlinePlan.members.map(member => ({
      ...member,
      role: trimmedOptional(member.role),
      provider: trimmedOptional(member.provider),
      model: trimmedOptional(member.model),
      reasoning_effort: trimmedOptional(member.reasoning_effort),
      tool_policy: trimmedOptional(member.tool_policy),
      expert: trimmedOptional(member.expert),
    })),
  }
  const profile = resolveTeamProfile(inlinePlan === undefined ? input.config.profiles : { [input.profileName]: inlinePlan }, input.profileName, input.config.maxMembers)
  // One index read for the whole roster: an unresolvable slug fails here,
  // before the team directory exists, so a stored slug always resolved.
  assertKnownExperts(profile.members.map(member => member.expert))
  // The flag only means something where copies exist; fail at roster creation
  // instead of storing a value dispatch would ignore.
  if (input.isolation !== 'worktree') {
    const flagged = profile.members.find(member => member.worktree !== undefined)
    if (flagged !== undefined) {
      throw new Error(`member "${flagged.name}" sets worktree, but this team is not being created with isolation:"worktree"; without isolation every member already runs in the shared main workspace`)
    }
  }
  const selections: Awaited<ReturnType<typeof resolveMemberLlmSelection>>[] = []
  for (const template of profile.members) {
    selections.push(await resolveMemberLlmSelection(input.ctx, input.captain, {
      provider: template.provider,
      model: template.model,
      defaultModel: input.config.memberModel,
      defaultProvider: input.config.memberLlmProvider,
      reasoningEffort: template.reasoningEffort,
      fallback: template.fallback ?? profile.fallback ?? input.config.fallback,
    }, input.exec.signal))
  }
  await validateMemberLlmSelections(input.ctx, selections, input.exec.signal)
  const now = Date.now()
  const seedToActual = new Map(profile.tasks.map((template, index) => [template.id, `t${index + 1}`] as const))
  const draft: TeamState = {
    name: input.teamName,
    id: input.teamId,
    description: input.description,
    profile: {
      name: profile.name,
      ...profile.description === undefined ? {} : { description: profile.description },
      ...profile.protocol === undefined ? {} : { protocol: profile.protocol },
      ...profile.executionPrompt === undefined ? {} : { executionPrompt: profile.executionPrompt },
      ...profile.fallback === undefined ? {} : { fallback: profile.fallback },
      taskPlanning: profile.taskPlanning,
      ...profile.reviewPolicy === undefined ? {} : { reviewPolicy: profile.reviewPolicy },
    },
    ...profile.reviewPolicy === undefined ? {} : { reviewPolicy: profile.reviewPolicy },
    ...input.isolation === 'worktree' ? { isolation: 'worktree' as const } : {},
    captainSessionId: input.captain.id,
    createdAt: now,
    ...input.staged ? { phase: 'staged' as const, planReviewState: 'awaiting_review' as const } : {},
    members: profile.members.map((template, index) => {
      const selection = selections[index]!
      // A profile member selects a policy by id; an unknown id fails here,
      // before the team directory and any child session exist (#59).
      const toolSelection = memberToolSelection(input.config, input.captain, template.toolPolicy)
      const member: TeamMember = {
        id: '',
        name: template.name,
        role: template.role,
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort,
        executionPrompt: template.executionPrompt ?? profile.executionPrompt ?? input.config.executionPrompt,
        ...selection.fallback === undefined ? {} : { fallback: selection.fallback },
        ...toolSelection,
        ...template.expert === undefined ? {} : { expert: template.expert },
        ...template.worktree === undefined ? {} : { worktree: template.worktree },
        joinedAt: now,
        status: 'idle' as const,
      }
      member.capabilitySnapshot = createMemberCapabilitySnapshot(member, now)
      return member
    }),
    tasks: profile.tasks.map((template, index) => ({
      scopeSyntax: 'exact-v1' as const,
      id: `t${index + 1}`,
      profileSeedId: template.id,
      subject: template.subject,
      description: template.description,
      status: 'pending' as const,
      assignee: template.assignee,
      dependencies: template.dependencies.map((dependency) => seedToActual.get(dependency) ?? dependency),
      attempt: 0,
      createdAt: now,
      updatedAt: now,
    })),
    taskSeq: profile.tasks.length,
  }
  // Roster creation is durable planning only. The scheduler starts each
  // member with its first actual task once its dependencies are satisfied.
  if (input.inlinePlan !== undefined) delete draft.profile
  await createTeamDir(input.stateRoot, draft)
  return { committed: true, state: draft }
}

export function memberRuntime(config: ToolsConfig): MemberRuntimeConfig {
  return {
    provider: config.memberProvider,
    maxDepth: config.memberMaxDepth,
    executionPrompt: config.executionPrompt,
    fallback: config.fallback,
  }
}

/**
 * One capability line for a member, only when the durable record cannot prove
 * it still matches creation evidence. Read-only: names the member and field,
 * never repairs the record.
 */

function capabilityDriftLine(member: {
  name: string
  capability?: MemberCapabilityComparison
}): string | undefined {
  const capability = member.capability
  if (capability === undefined || capability.status === 'applied') return undefined
  const details = capability.fields
    .filter(field => field.status !== 'applied')
    .map((field) => {
      if (field.status === 'not-persisted') return `${field.field}=not-persisted`
      return `${field.field}=${field.status} (declared ${JSON.stringify(field.declared)}, actual ${JSON.stringify(field.actual)})`
    })
  return `      capability drift ${capability.status}: ${member.name} — ${details.join(', ')}`
}

/**
 * One 未决点 row as the status JSON carries it. Rendered verbatim; the
 * destination label (接受风险 / 推迟并有负责人 / 阻断交付 / 已修复并复核) is
 * decided by the delivery check, never by the renderer.
 */

interface DeliveryReportItemView {
  ref: string
  category: string
  severity?: string
  problem: string
  destination: string
  owner: string
  detail?: string
}

/**
 * One 未决点 bullet. Every row must carry a destination and an owner (the
 * service writes 未指派 rather than leaving it blank); the renderer keeps that
 * honest by printing both unconditionally.
 */

function deliveryReportItemLine(item: DeliveryReportItemView, withOwner: boolean): string {
  const severity = item.severity === undefined ? '' : ` · ${item.severity}`
  const owner = withOwner ? ` · 负责人 ${item.owner}` : ''
  const detail = item.detail === undefined ? '' : `; ${item.detail}`
  return `    - [${item.destination}] ${item.ref}${severity}${owner}: ${item.problem}${detail}`
}

/** Render the status snapshot as compact text for the model. */

export function renderStatus(value: JsonValue): string {
  // `unknown` step: the structural view below describes the JSON the status tool
  // returns, and TS refuses a direct assertion once the nested required fields
  // outgrow the JsonValue object index signature.
  const team = value as unknown as {
    team_name: string
    description?: string
    profile?: { name: string; protocol?: string; task_planning?: string }
    viewer: string
    members: {
      name: string
      role: string
      provider: string
      model: string
      reasoning_effort: string
      tool_policy: string
      capability: MemberCapabilityComparison
      status: string
      activity: string
      /** Present on worktree-isolation teams: "copy" or "main". */
      worktree?: string
      spawn_error?: string
      dispatch_failure?: { at: number; reason: string }
    }[]
    tasks: { id: string; subject: string; status: string; assignee: string; dependencies: string[]; attempt: number; attempt_id: string; reassigning: boolean; seed_id?: string; output?: string; kind?: string; round?: number; verdict?: string; findings_open?: number; supplemental_evidence?: string; fixes?: string; supersedes?: string[]; rerun?: { at: number; cwd?: string; base?: string }; binding?: { target: string; attempt: number; artifacts: number; semantic: number }; contract_warnings?: string[]; scope_basis?: string; verify_writes?: string[]; strict_binding?: boolean; advisory_drift?: string[]; findings?: { id: string; severity: string; revision: string; problem: string; requiredFix: string; disposition_state: string }[]; environment_recovery?: string; cancelled_write_audit?: Record<string, unknown>; policy_rejection?: { reasonCode: string; operation: string; at: number; member: string | null }; consult?: { references: string[]; max_turns: number; turns: number; tokens?: number; token_budget?: number; deadline?: string; allowed_tools?: string[] } }[]
    captain_inbox: { from: string; content: string }[]
    member_inbox?: { from: string; content: string }[]
    member_inboxes: Record<string, { count: number; latest: string; held_back?: number }>
    mailbox_warnings: string[]
    mailbox_warning_count: number
    halted?: boolean
    escalated?: boolean
    loop_state?: string
    loop_summary?: string
    deliverable?: boolean
    coverage?: { goal_item: string; status: string; task_ids: string[] }[]
    delivery?: { ok: boolean; blockers: string[]; warnings?: string[] }
    // 四段式交付：段名与顺序固定（结论 / 依据 / 未决点 / 待用户决定）。这里
    // 按结构读，不 import 服务端类型——渲染层只消费 status 的 JSON。
    delivery_report?: {
      conclusion: string
      evidence: string[]
      open_items: DeliveryReportItemView[]
      resolved_items?: DeliveryReportItemView[]
      open_summary: string
      user_decisions: string[]
      counts: { tasks: number; findings: number; exceptions: number }
    }
    finding_history?: { total: number; resolved: number; withdrawn: number; superseded: number; next_cursor: number | null }
    closing?: string
    quality?: { gates?: string; gated_tasks?: number; work_tasks?: number; verdicts_on_ungated_tasks?: number }
    stall?: StallReport
    /** Present since 0.1.30-enhanced.27; older status payloads omit it. */
    build?: { version?: string; builtAt?: string; source?: string; output?: string }
    warnings?: string[]
    rerun_checks?: boolean
    rerun_cwd?: string
    advisory_drift?: string[]
  }
  const flags = [
    team.halted ? 'halted' : undefined,
    team.escalated ? 'escalated' : undefined,
    team.deliverable ? 'deliverable' : undefined,
    team.loop_state && team.loop_state !== 'running' && team.loop_state !== 'halted' && team.loop_state !== 'escalated'
      ? team.loop_state
      : undefined,
  ].filter((item): item is string => item !== undefined)
  // team.deliverable and loop_state can report the same state; list each once.
  const uniqueFlags = [...new Set(flags)]
  // The build identity sits directly under the title: "the code is changed" and
  // "the running host loaded it" used to look identical on every surface, and
  // that is exactly how a profile stayed three days behind its workspace. The
  // title itself stays line 0 — the flag line has its own callers (and a
  // regression test that counts the states it names). A missing build object
  // (older status payload) or a missing field renders `unknown`, because a
  // renderer that throws here would take the whole status down.
  const buildVersion = typeof team.build?.version === 'string' && team.build.version !== '' ? team.build.version : 'unknown'
  const buildBuiltAt = typeof team.build?.builtAt === 'string' && team.build.builtAt !== '' ? team.build.builtAt : 'unknown'
  const lines: string[] = [
    `Team "${team.team_name}"${team.description ? ` —${team.description}` : ''}${uniqueFlags.length > 0 ? ` [${uniqueFlags.join(', ')}]` : ''}`,
    `Build: ${buildVersion} (built ${buildBuiltAt})`,
    ...team.profile === undefined ? [] : [`Profile: ${team.profile.name}${team.profile.task_planning ? ` [${team.profile.task_planning}]` : ''}${team.profile.protocol ? ` —${team.profile.protocol}` : ''}`],
    ...team.loop_summary ? [`Loop: ${team.loop_state ?? ''} —${team.loop_summary}`.replace(/^Loop:  —/u, 'Loop: ')] : [],
    `Viewing as: ${team.viewer}`,
    ...team.rerun_checks === true
      ? [`Verification rerun: on · cwd ${team.rerun_cwd === undefined || team.rerun_cwd === '' ? '.' : team.rerun_cwd} (relative to the team workspace)`]
      : [],
    `Members (${team.members.length}):`,
    ...team.members.map((member) => {
      const route = member.provider && member.model ? ` · ${member.provider}/${member.model}` : ''
      const effort = member.reasoning_effort ? ` · reasoning ${member.reasoning_effort}` : ''
      const failure = member.spawn_error === undefined ? '' : `\n      start failed: ${member.spawn_error.slice(0, 400)}`
      // Distinct from `start failed`: this member had a session and the host
      // refused to hand it a turn. Without this line the row reads
      // "idle/ready" while its task stays pending, which is exactly how three
      // separate stalls looked identical.
      const dispatchFailure = member.dispatch_failure === undefined
        ? ''
        : `\n      dispatch refused: ${member.dispatch_failure.reason.slice(0, 400)}`
      const policy = member.tool_policy ? ` · policy ${member.tool_policy}` : ''
      const area = member.worktree === undefined ? '' : ` · worktree:${member.worktree}`
      const drift = capabilityDriftLine(member)
      return `  - ${member.name} [${member.role}] ${member.status}/${member.activity}${route}${effort}${policy}${area}${failure}${dispatchFailure}${drift === undefined ? '' : `\n${drift}`}`
    }),
    `Tasks (${team.tasks.length}):`,
    ...team.tasks.map((task) => {
      const deps = task.dependencies.length > 0 ? ` (deps: ${task.dependencies.join(',')})` : ''
      const output = task.output !== undefined ? `\n      output: ${task.output.slice(0, 300)}` : ''
      const evidence = task.supplemental_evidence ? `\n      Supplemental observations (original verdict unchanged): ${task.supplemental_evidence}` : ''
      const handoff = task.reassigning ? ' (reassigning)' : ''
      const seed = task.seed_id === undefined || task.seed_id === '' ? '' : ` seed ${task.seed_id}`
      const kind = task.kind ? ` ${task.kind}` : ''
      const round = task.round === undefined ? '' : ` r${task.round}`
      const verdict = task.verdict === undefined ? '' : ` verdict ${task.verdict}`
      const fixes = (task.fixes === undefined ? '' : ` fixes ${task.fixes}`)
        + (task.supersedes === undefined || task.supersedes.length === 0 ? '' : ` replaces ${task.supersedes.join(',')}`)
      // A refused tool-policy narrowing leaves no state behind, so without this
      // line the captain only ever sees the thrown error and nothing afterwards.
      const rejection = task.policy_rejection === undefined
        ? ''
        : `\n      policy rejected ${task.policy_rejection.reasonCode} at ${task.policy_rejection.operation}`
          + (task.policy_rejection.member === null ? '' : ` (member ${task.policy_rejection.member})`)
      const rerunCwd = task.rerun?.cwd === undefined
        ? ''
        : `\n      rerun cwd ${task.rerun.cwd === '' ? '.' : task.rerun.cwd} (${task.rerun.base ?? 'workspace'})`
      // A pass bound to a semantic subset deserves to be visible: "reviewed the
      // code, not the release notes" is a different claim from "reviewed all".
      const binding = task.binding === undefined
        ? ''
        : `\n      binding: ${task.binding.target} attempt ${task.binding.attempt} · semantic ${task.binding.semantic}/${task.binding.artifacts}`
      const contractWarnings = task.contract_warnings === undefined || task.contract_warnings.length === 0
        ? ''
        : `\n      contract warnings: ${task.contract_warnings.slice(0, 3).join('; ')}${task.contract_warnings.length > 3 ? ` (+${task.contract_warnings.length - 3} more)` : ''}`
      const scopeBasis = task.scope_basis === undefined ? '' : `\n      inScope basis: ${task.scope_basis}`
      const verifyWrites = task.verify_writes === undefined ? '' : `\n      verify writes: ${task.verify_writes.join(', ')}`
      const advisory = task.advisory_drift === undefined || task.advisory_drift.length === 0
        ? ''
        : `\n      advisory drift: ${task.advisory_drift.map((item) => item.replace(/^advisory drift:\s*/u, '')).join('; ')}`
      // Same reasoning for the envelope: the captain created a bound, so it has
      // to be able to see the bound and how close the task is to it.
      // The budget prints as a pair so the ceiling cannot be mistaken for another
      // turn counter (an unmeasured task used to read "turns 0/5/1000"). An
      // unmeasured task shows "—" rather than 0: no sample is not a zero sample,
      // and the gate treats the two differently.
      const measuredTokens = task.consult?.tokens
      const tokenBudget = task.consult?.token_budget
      const tokenField = tokenBudget === undefined
        ? (measuredTokens === undefined ? '' : ` · tokens ${measuredTokens}`)
        : ` · tokens ${measuredTokens === undefined ? '—' : measuredTokens}/${tokenBudget}`
      const consult = task.consult === undefined
        ? ''
        : `\n      consult ${task.consult.references.join(',') || 'no references'}`
          + ` · turns ${task.consult.turns}/${task.consult.max_turns}`
          + tokenField
          + (task.consult.deadline === undefined ? '' : ` · deadline ${task.consult.deadline}`)
          + (task.consult.allowed_tools === undefined ? '' : ` · tools ${task.consult.allowed_tools.length}`)
      const findings = Array.isArray(task.findings) && task.findings.length > 0
        ? `\n      unresolved findings: ${task.findings.map((finding: any) => `#${finding.id}@${finding.revision} (${finding.severity}, ${finding.disposition_state}): ${finding.problem}; required fix: ${finding.requiredFix}`).join(' | ')}`
        : ''
      const cancelledAudit = task.cancelled_write_audit === undefined ? '' : `\n      cancelled write audit: ${JSON.stringify(task.cancelled_write_audit)}`
      return `  - ${task.id} [${task.status}]${kind}${round}${verdict}${fixes} attempt ${task.attempt}${handoff}${seed} ${task.subject} →${task.assignee || 'unassigned'}${deps}${output}${evidence}${rejection}${consult}${rerunCwd}${binding}${contractWarnings}${scopeBasis}${verifyWrites}${advisory}${findings}${cancelledAudit}${task.environment_recovery === undefined ? '' : `\n      environment recovery: ${task.environment_recovery}`}`
    }),
    ...team.quality === undefined ? [] : [
      team.quality.gates === 'off'
        ? `Quality gates: off —${team.quality.work_tasks ?? 0} work task(s), 0 gated. Nothing here bound evidence; create kind=implementation/verification/review tasks, since kind=work never records a verdict.`
        : `Quality gates: on —${team.quality.gated_tasks ?? 0} gated, ${team.quality.work_tasks ?? 0} work${team.quality.verdicts_on_ungated_tasks === undefined ? '' : `, ${team.quality.verdicts_on_ungated_tasks} legacy verdict(s) on work tasks`}`,
    ],
    // "Running, nothing happens" must not be something the reader has to infer
    // from a column of pending rows; name each ready task and why it cannot
    // start.
    ...team.stall === undefined || team.stall.diagnostics.length === 0 ? [] : [
      `Stall (${team.stall.diagnostics.filter((diagnostic) => diagnostic.kind === 'stalled').length} task(s) cannot start):`,
      ...team.stall.diagnostics.map((diagnostic) => `  - ${diagnostic.task}: ${diagnostic.reason}${diagnostic.kind === 'waiting' ? ' [waiting, not broken]' : ''}`),
      ...team.stall.hint === undefined ? [] : [`  next: ${team.stall.hint}`],
    ],
    ...team.coverage === undefined || team.coverage.length === 0 ? [] : [
      'Coverage:',
      ...team.coverage.map((row) => `  - ${row.goal_item}: ${row.status} (${row.task_ids.join(',') || 'none'})`),
    ],
    ...team.delivery === undefined ? [] : [
      `Delivery: ${team.delivery.ok ? 'ok' : `blocked (${team.delivery.blockers.join('; ')})`}`,
    ],
    // 四段式交付：段名顺序固定，缺一段就等于交付格式变了，所以即使为空也
    // 显式渲染（「本次无…」由服务端算好写进 open_summary）。
    ...team.delivery_report === undefined ? [] : [
      `  结论: ${team.delivery_report.conclusion}`,
      '  依据:',
      ...team.delivery_report.evidence.map((line) => `    - ${line}`),
      `  未决点: ${team.delivery_report.open_summary}`,
      ...team.delivery_report.open_items.map((item) => deliveryReportItemLine(item, true)),
      ...(team.delivery_report.resolved_items ?? []).map((item) => deliveryReportItemLine(item, false)),
      `  待用户决定: ${team.delivery_report.user_decisions.join('; ')}`,
    ],
    // The JSON carries a cursor; the rendered text has to say so, or a captain
    // reading only this line will believe the visible history is exhaustive.
    ...team.finding_history === undefined ? [] : [
      `Finding history: ${team.finding_history.total} event(s) — resolved ${team.finding_history.resolved}, withdrawn ${team.finding_history.withdrawn}, superseded ${team.finding_history.superseded}${team.finding_history.next_cursor === null ? '' : `; next page cursor ${team.finding_history.next_cursor} (call status with findings_cursor)`}`,
    ],
    ...team.closing === undefined ? [] : [`Closing: ${team.closing}`],
    ...(team.delivery?.warnings ?? []).length === 0 ? [] : [
      'Gate warnings (delivery is not blocked, but these recorded verdicts or generated work orders no longer describe the current bytes):',
      ...(team.delivery?.warnings ?? []).map((warning) => `  - ${warning}`),
    ],
    ...(team.advisory_drift ?? []).length === 0 ? [] : [
      'Advisory drift (non-semantic files changed after the pass; the reviewed code still matches):',
      ...(team.advisory_drift ?? []).map((warning) => `  - ${warning}`),
    ],
    `Captain inbox (${team.captain_inbox.length}):`,
    ...team.captain_inbox.map((message) => `  - [${message.from}] ${message.content}`),
    ...(team.member_inbox ?? []).map(message => `  - [${message.from}] ${message.content}`),
  ]
  for (const [name, inbox] of Object.entries(team.member_inboxes)) {
    const heldBack = inbox.held_back === undefined || inbox.held_back === 0
      ? ''
      : ` (${inbox.held_back} held back by the consult envelope)`
    lines.push(`Member inbox ${name} (${inbox.count}${heldBack}): latest —${inbox.latest.slice(0, 120)}`)
  }
  if (team.mailbox_warning_count > 0) {
    lines.push(
      `Mailbox warnings (${team.mailbox_warning_count}; malformed lines were skipped; showing up to 10):`,
      ...team.mailbox_warnings.map((warning) => `  - ${warning}`),
    )
  }
  return lines.join('\n')
}
