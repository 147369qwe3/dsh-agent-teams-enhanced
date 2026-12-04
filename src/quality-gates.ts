/**
 * Pure quality-gate rules: contracts, path audit, completion, follow-up,
 * coverage, and resume. Tools and persistence call these; they do not I/O.
 * @module dsh-agent-teams/quality-gates
 */

// 本文件是拆分后的统一出口：公开导出与拆分前完全一致。
// 实现在 qg-*.ts 各职责模块中；外部一律从这里导入。
export { taskKindOf, isQualityKind, isVerdictKind, isTaskKind, isReviewVerdict, isFindingSeverity } from './qg-kinds.ts'
export { normalizeWorkspacePath, pathMatchesScope, isDefaultExcludedPath, classifyChangedPath, collectChangedPaths, inScopeOverlap } from './qg-paths.ts'
export type { PathClassification } from './qg-paths.ts'
export { resolveReviewPolicy, isReviewPolicy, reviewEligibilityError, reviewChainDead, reviewBlocker, reviewedTargetOf, repairCoversDependency, pendingWriteDependencies } from './qg-review-chain.ts'
export { validateCreateTask, taskEvidenceError, evaluateQualityCompletion } from './qg-create-completion.ts'
export type { CreateTaskInput, ValidateCreateTaskResult, QualityCompletionUpdate, QualityCompletionResult } from './qg-create-completion.ts'
export { repairScopeFromFindings, findingDerivedPaths, excludedFindingsOf, stripLineAnchors } from './qg-findings.ts'
export { DEFAULT_REVIEW_ACCEPTANCE, DEFAULT_REVIEW_OBJECTIVE, amendTaskContract, looksLikeGateTestContract, sanitizeReviewObjective, sanitizeReviewAcceptance } from './qg-contract.ts'
export type { ContractAmendmentInput, AmendTaskContractResult } from './qg-contract.ts'
export { planQualityFollowUp, buildCoverageMatrix } from './qg-follow-up.ts'
export type { PlannedFollowUpTask, PlanQualityFollowUpResult, CoverageRow, PlanQualityFollowUpOptions } from './qg-follow-up.ts'
export { artifactDriftDetails, artifactDrift, gapDrift, contractStaleness } from './qg-drift.ts'
export type { ArtifactDriftDetail } from './qg-drift.ts'
export { bindReviewToRevision, verdictScopePatterns, verdictAuditNotes } from './qg-verdict.ts'
export type { ReviewBinding, VerdictAuditNote } from './qg-verdict.ts'
export { deliveryScopePatterns, deliveryArtifactPaths, workOrderWarnings, qualityGateSummary, canDeclareDelivery } from './qg-delivery.ts'
export type { DeliveryResult, ScopeEntry, DeliveryAudit, WorkOrderWarning, QualityGateSummary } from './qg-delivery.ts'
export { isValidFindingLine, isReviewFinding, isAcceptanceResult, isCommandResult, isTaskRevision, isArtifactDigest, isArtifactScopeGap, isArtifactSnapshot, normalizeBlankOptionalTaskFields, normalizeSentinelNumericTaskFields, hasValidQualityTaskFields, isTaskEvidence, appendTaskEvidence } from './qg-guards.ts'
export { resumeTeamState, defaultQualityDeliveryGraph, qualityPlanningPrompt, describeQualityLoop } from './qg-loop.ts'
export type { ResumeTeamResult, QualityLoopState, QualityLoopSnapshot, QualityGraphDraft } from './qg-loop.ts'
