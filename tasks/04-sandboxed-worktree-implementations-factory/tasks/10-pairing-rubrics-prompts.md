# T10: Generalized reviewer pairing, code rubrics and implementation prompts

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `src/engine/pairing.ts`, `src/engine/pairing.implementation.test.ts`, `src/engine/rubrics.ts`, `src/engine/implementation/prompts.ts`, `src/engine/implementation/prompts.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/pairing.implementation.test.ts src/engine/implementation/prompts.test.ts src/engine/engine.test.ts`

---

## Goal
Reuse pairing for any author agent, and centralize the text sent to builders, reviewers and the decomposer.

## Pairing
- Extract `selectPassReviewers({ pass, authorAgentId, authorFamily, config, detections, context })` from `selectMasterPassReviewers`. Keep the old function as a wrapper with identical results and messages.
- The author is the agent that **actually** built the code, including after a fallback.
- If no cross-family reviewer exists, use another CLI in the same family and return `sameFamilyWarning`. If none exists, throw a typed error that maps to `agent-unavailable`. Never select the builder.
- Apply the same exclusion to a reviewer's fallback agent.

## Rubrics
- Add `builtin:code-review` and `builtin:integration-review`. Both require `code_location` anchors and approval only with zero `BLOCKER` or `MAJOR` findings.
- `builtin:security` must read sensibly for code as well as plans. Do not weaken its plan instructions.
- Update `buildSplitTaskGraphPrompt`: do not list configured hot files in `ownedPaths` merely because a task adds a dependency; a task whose main purpose is that file should still own it. Accept the hot-file list as an optional parameter.
- Add `buildAmendSplitPrompt` with the current graph, landed task IDs, and instructions to return only changed, added and removed unlanded nodes plus unchanged IDs. Changes to landed work must become follow-up tasks.

## `prompts.ts`
Build bounded prompts for the initial build, scope repair, check or hook repair (exact command, exit code, output tail), review revision, integration fix, code review and integration review. Passes after the first include the diff since pass 1 approved. Point builders at the read-only context mount and the report schema. Fence and label command output and diffs as untrusted data.

## Tests
Master pairing is unchanged, fallback author families are avoided, same-family warning, unavailable error, and prompt content and truncation.
