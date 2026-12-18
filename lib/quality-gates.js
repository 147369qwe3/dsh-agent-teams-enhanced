/**
 * Pure quality-gate rules: contracts, path audit, completion, follow-up,
 * coverage, and resume. Tools and persistence call these; they do not I/O.
 * @module dsh-agent-teams/quality-gates
 */
// 本文件是拆分后的统一出口：公开导出与拆分前完全一致。
// 实现在 qg-*.ts 各职责模块中；外部一律从这里导入。
export { taskKindOf, isQualityKind, isVerdictKind, isTaskKind, isReviewVerdict, isFindingSeverity } from "./qg-kinds.js";
export { normalizeWorkspacePath, pathMatchesScope, isDefaultExcludedPath, classifyChangedPath, collectChangedPaths, inScopeOverlap, normalizeRerunDir, isDocumentationPath, isVersionMetadataPath, isGeneratedPath, isSemanticPath } from "./qg-paths.js";
export { parseScopeEntry, classifyScopePath } from "./qg-paths.js";
export { DEFAULT_REVIEW_POLICY, resolveReviewPolicy, isReviewPolicy, reviewEligibilityError, reviewChainDead, reviewBlocker, reviewedTargetOf, repairCoversDependency, pendingWriteDependencies, verdictChainFailure, cancelOrphanVerdictTasks } from "./qg-review-chain.js";
export { validateCreateTask, taskEvidenceError, evaluateQualityCompletion } from "./qg-create-completion.js";
export { repairScopeFromRevision, findingDerivedPaths, citedOutsideScope, excludedFindingsOf, stripLineAnchors } from "./qg-findings.js";
export { DEFAULT_REVIEW_ACCEPTANCE, DEFAULT_REVIEW_OBJECTIVE, amendTaskContract, validateContractCoherence, contractPathTokens, looksLikeGateTestContract, sanitizeReviewObjective, sanitizeReviewAcceptance } from "./qg-contract.js";
export { planQualityFollowUp, buildCoverageMatrix } from "./qg-follow-up.js";
export { artifactDriftDetails, artifactDrift, gapDrift, contractStaleness } from "./qg-drift.js";
export { bindReviewToRevision, verdictScopePatterns, verdictAuditNotes } from "./qg-verdict.js";
export { deliveryScopePatterns, deliveryArtifactPaths, workOrderWarnings, qualityGateSummary, canDeclareDelivery } from "./qg-delivery.js";
export { isValidFindingLine, isReviewFinding, isAcceptanceResult, isCommandResult, isTaskRevision, isArtifactDigest, isArtifactScopeGap, isArtifactSnapshot, normalizeBlankOptionalTaskFields, normalizeSentinelNumericTaskFields, hasValidQualityTaskFields, isTaskEvidence, appendTaskEvidence } from "./qg-guards.js";
export { resumeTeamState, defaultQualityDeliveryGraph, qualityPlanningPrompt, describeQualityLoop } from "./qg-loop.js";
