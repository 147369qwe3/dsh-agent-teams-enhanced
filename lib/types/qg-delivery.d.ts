/**
 * qg-delivery: 由 quality-gates.ts 机械拆分而来（行为逐字保留）。
 * 公开面仍由 quality-gates.ts 统一转发；本模块的额外 export 仅供内部模块间引用。
 */
import { type ArtifactDigest, type ArtifactScopeGap, type TeamState, type TeamTask } from './types.ts';
export interface DeliveryResult {
    ok: boolean;
    blockers: string[];
    /**
     * Non-blocking observations: gates that legitimately drifted because a later
     * revision superseded them, and generated work orders whose cited files
     * moved on. Delivery is still allowed, but never silently.
     */
    warnings: string[];
}
/**
 * Current workspace bytes handed to the delivery check. The rules stay pure:
 * the caller (which owns the workspace path) reads the digests and passes them
 * in. Omit it when no workspace is available — the attempt-level staleness
 * checks still run, and content checks simply cannot be made.
 */
export interface ScopeEntry {
    path: string;
    present: boolean;
}
export interface DeliveryAudit {
    /** Current bytes of the paths recorded by verdicts and work orders. */
    artifacts?: readonly ArtifactDigest[];
    /**
     * Current contents of the scope patterns recorded verdicts bound. A path that
     * appears here but not in the verdict's recorded artifacts was never
     * reviewed, so a broad scope cannot silently absorb it.
     */
    expandedScope?: readonly ScopeEntry[];
    /**
     * Parts of the *current* read that could not be completed (expansion cap,
     * unreadable directory or file, illegal pattern). A non-empty list means the
     * audit itself is incomplete, so no verdict may be confirmed from it.
     */
    gaps?: readonly ArtifactScopeGap[];
}
export declare function deliveryScopePatterns(team: TeamState): string[];
export declare function deliveryArtifactPaths(team: TeamState): string[];
/**
 * File mtimes carry sub-millisecond precision while task stamps are whole
 * milliseconds, so a file written in the same millisecond as the verdict would
 * otherwise read as "modified after". Only a clearly later write counts;
 * content digests are exact and need no tolerance.
 */
export interface WorkOrderWarning {
    taskId: string;
    message: string;
}
/**
 * Open auto-generated work orders whose cited bytes moved on (issue #174).
 * A repair round's acceptance/inScope is a snapshot of the workspace at
 * finding-generation time; every later round invalidates it, and nothing used
 * to say so — a member following it literally edits the wrong line or redoes
 * work that is already done.
 */
export declare function workOrderWarnings(team: TeamState, current: readonly ArtifactDigest[] | undefined): WorkOrderWarning[];
/** Failed gates with no follow-up at all: work that genuinely remains. */
export declare function unresolvedGates(team: TeamState): TeamTask[];
/**
 * Why this review fails to cover the current revision, or `undefined` when it
 * does. A review must bind every write it judges, not just the last repair's
 * subset; the reason names the offending task/path so the captain knows what to
 * re-review instead of reading one opaque "binding is missing" for every cause
 * (C3-05: delivery blockers must name the uncovered task id).
 */
export declare function reviewCoverageIssue(team: TeamState, review: TeamTask, audit: DeliveryAudit): string | undefined;
/**
 * Whether the quality gate is in play, as a fact about the team rather than a
 * reading of its subjects. Eleven real teams in two days ran 75 tasks, every
 * one kind=work, and each of them looked finished: the count has to be visible
 * where the captain reads status, and a delivery over ungated work must say
 * that nothing was evidence-checked.
 */
export interface QualityGateSummary {
    gates: 'on' | 'off';
    gated_tasks: number;
    work_tasks: number;
    verdicts_on_ungated_tasks?: number;
}
export declare function qualityGateSummary(team: Pick<TeamState, 'tasks'>): QualityGateSummary;
export declare function canDeclareDelivery(team: TeamState, audit?: DeliveryAudit): DeliveryResult;
/**
 * 四段式交付：结论 / 依据 / 未决点 / 待用户决定。
 *
 * 段名与顺序是契约：上游文档（docs/research-2026-12-05.md）与下游渲染（
 * `agent_teams_status` 的文本输出）都按这个顺序读，改名字等于换交付格式。
 *
 * 为什么不是「记一笔未决点」：任何持久化的未决点清单都是写入方自己声明自己
 * 干净，一条漏记就等于未决项消失。所以这里一个字段都不新增——全部从现有
 * team state 现算（任务、finding history、取消记录、评审范围缺口、workspace
 * audit）。手改 team.json 改不动这些数字，因为它们不来自 team.json。
 *
 * 核心目标：低/中级 finding、被排除的异常、范围缺口在 review pass 之后
 * 仍然出现在「未决点」段，并各自带一个去向；高/blocker 依旧是硬阻断。
 */
export declare const DELIVERY_SECTIONS: readonly ["结论", "依据", "未决点", "待用户决定"];
/** 没有负责人时的显式写法：留空会被读成「没人需要管」。 */
export declare const UNASSIGNED_OWNER = "\u672A\u6307\u6D3E";
/**
 * 未决项的去向。四个值都是终态，不允许「待定」：一条 finding 停在
 * 「待定」时读者无法判断它是否还挡着交付。
 */
export type DeliveryDestination = '接受风险' | '推迟并有负责人' | '阻断交付' | '已修复并复核';
export type DeliveryOpenCategory = 'finding' | 'exception' | 'scope-gap';
export interface DeliveryOpenItem {
    /** 回指用：任务 id（finding 行附带 attempt/severity 在 problem 与 detail 里）。 */
    ref: string;
    category: DeliveryOpenCategory;
    severity?: string;
    problem: string;
    destination: DeliveryDestination;
    owner: string;
    detail?: string;
}
export interface DeliveryCounts {
    tasks: number;
    findings: number;
    exceptions: number;
}
export interface DeliveryReport {
    conclusion: string;
    evidence: string[];
    /** 仍然未决的项（去向：接受风险 / 推迟并有负责人 / 阻断交付）。 */
    open_items: DeliveryOpenItem[];
    /** 曾经未决、已被一次通过的评审关闭的项（去向：已修复并复核）。 */
    resolved_items: DeliveryOpenItem[];
    open_summary: string;
    user_decisions: string[];
    counts: DeliveryCounts;
}
export declare function deliveryReport(team: TeamState, result: DeliveryResult, audit?: DeliveryAudit): DeliveryReport;
