# T24: Ordered code and integration review passes

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T03`, `T04`, `T06`, `T08`, `T10`, `T16`
- **Owned Paths:** `src/engine/implementation/codeReview.ts`, `src/engine/implementation/codeReview.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/codeReview.test.ts`

---

## Goal
Forward-only, cross-family, read-only review with strict finding accounting. Used for task passes and wave integration passes.

## Implementation
- `runReviewPass()` reviews one pass on one exact tree. The task runner drives the revise loop, so this module never edits code.
- Materialize the review tree with protected agent config restored from the run's base commit, so a builder cannot steer its reviewer. The supplied diff still shows the change.
- Run in a read-only review session with `mode: 'read-only'`. Provide the task spec, plan, notes, check results, ledger and exact diff as a read-only mount. Passes after the first also get the diff since pass 1 approved.
- Choose reviewers with `selectPassReviewers`, using the family of the agent that actually built the code. Record the actual reviewer, and re-check self-review after a fallback.
- With several reviewers, assign stable IDs and approve only if every required reviewer approves.
- The engine computes approval: the reviewer's verdict **and** zero open `BLOCKER` or `MAJOR` findings.
- Namespace finding IDs by task, build and pass. Require `code_location` anchors. If a cited file or line does not exist, keep the finding and mark its anchor unresolved.
- `verifyCodeLedger()` builds the tree and deletion sets from T06, calls the strict verifier, and writes the tree-bound ledger record. Violations are returned for a bounded retry.
- `nextPassToRun()` is forward-only: resume at the first pass without a valid approval. A revision made in pass *k* keeps approvals of passes before *k* and re-runs pass *k*.
- Write review JSON plus escaped Markdown. Return `review-blocked`, `plan_invalidated` or `agent-unavailable` outcomes in typed form.
- Integration mode takes the wave's task set and integration tip, and emits `integration_finding` entries.

## Tests
Forward-only order, self-review prevention after fallback, engine-computed approval, poisoned agent config, bad anchors, multi-reviewer approval, plan resolutions rejected, diff-since-pass-1 content, and session cleanup.
