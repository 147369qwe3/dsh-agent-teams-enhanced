# Stage 1 — Delivery Confidence Baseline

## Purpose and scope

This is a read-only baseline record for the approved Stage 1 work: delivery confidence. It is not an implementation or a new plan. Stages 2–4 (recovery/idempotency, risk-tiered operation controls, and experience reuse) are out of scope.

## Repository snapshot

- Repository: `D:\dsh开发\agent-teams-plugin`
- Branch: `main`
- HEAD at baseline check: `2ed6c1dd417d24359f6613ac66c5d27ba6cb9b11` — `docs(handoff): record batch-1 commit 5261cfa and gate-blocked reasons`
- Package version at baseline check (`package.json:3`): `0.1.30-enhanced.19`
- Worktree at baseline check: no tracked modifications. Four untracked Markdown files were present: two unrelated research notes (`docs/research-2026-12-05-agent-orchestration.md`, `docs/research-2026-12-05.md`) and two Stage 1 artifacts (`docs/stage-1-baseline.md`, this record; `docs/stage-1-requirements.md`). The research notes are outside this work and must not be overwritten; the Stage 1 documents are untracked artifacts, not tracked baseline changes.

## Confirmed current behavior / gaps

1. `src/qg-delivery.ts:259-273` skips cancelled quality tasks (`:271`). Independent review coverage is only required for completed implementation/repair tasks (`:283-290`), while the changed-path scope check covers all implementation/repair records (`:329-335`) but is not a passing-review requirement. Thus a cancelled implementation/repair with residual changed paths can avoid review coverage; a prior read-only probe against the compiled quality-gates module reproduced `ok: true` with such a cancelled implementation and completed remaining work. This is the primary delivery-gate gap to close.
2. Current review-chain controls remain relevant and should not be weakened: `src/qg-review-chain.ts:229-254` validates target/dependency causality, complete author lineage, reviewer independence and active membership; `:269-277` rejects unsuperseded failed/cancelled dependencies; `:287-297` requires judged writes to be completed or superseded by a completed repair. `src/qg-delivery.ts:167-215` checks coverage of current attempt, recorded artifact bytes, drift, and all changed paths/declared scope; `:283-290` requires a completed passing review that covers the implementation/repair.
3. `src/qg-create-completion.ts:338-350` blocks a review/requirements pass for unresolved high/blocker findings only; `src/qg-shared.ts:37-41` defines that threshold. Unresolved medium/low findings may remain on a passing review; the product policy for these needs to be explicitly specified, not inferred during implementation.
4. Finding contract presently has no disposition field/type: `src/types.ts:50-65` defines severity, location, problem, required fix and resolved flag only; `src/state.ts:1390-1399, 1422-1436` validates those fields and unique IDs, without a disposition rule. This is a scoped source inspection, not a claim about arbitrary malformed persisted data.
5. `src/tool-status.ts:110-156` returns only `findings_open` count per task, not finding details or disposition. `src/tools-profile.ts:239-291` renders task metadata without findings; delivery blockers/warnings are rendered at `src/tools-profile.ts:302-309`, but do not supply auditable per-finding disposition.

## Existing focused test baseline

Command (repository root):

```text
node --test scripts/quality-gates-independent-review.test.mjs
```

Result from this baseline run: 17 tests passed, 0 failed, 0 cancelled, 0 skipped, 0 todo (Node test runner; duration 476.8887 ms). These cover independent reviewer eligibility, repair lineage, current-attempt review binding, path coverage, and related fail-closed cases. Their test names and assertions do not cover cancelled quality-task residual writes, nor finding disposition/detail visibility.

## Initial file ownership map for staged work

Exact ownership remains subject to T1 requirements and the Agent Teams task board:

- Runtime / status schema and rendering (implementation owner only): `src/qg-delivery.ts`, `src/qg-create-completion.ts`, `src/tool-status.ts`, `src/tools-profile.ts`, `src/types.ts`, plus only the build/generated counterparts required by repository conventions.
- Regression tests and fixtures (verification owner only): focused quality-gate scripts/tests and their isolated fixtures. Do not change runtime files from the verification slice.
- Independent reviewer: read-only; no file writes.
- Captain/integrator: baseline, final diff and integration checks only; no implementation/test edits.

## Open T1 decisions — not yet made

- What authoritative evidence counts as a cancelled task's residual write set, and what happens if that evidence is absent, incomplete, or unreadable?
- Whether unresolved medium/low findings block, require a disposition, or can be deferred/accepted under predeclared conditions; which actor/evidence and fields make a disposition auditable without a just-in-time approval prompt?
- Legacy records and malformed/missing dispositions: compatibility behavior and safe default.
- Finding-detail output limits/redaction and the compatible status format.

These decisions must be frozen in T1 before runtime implementation. The previous approved staged plan still requires a successful preflight; no team was created at the time this baseline was written.
