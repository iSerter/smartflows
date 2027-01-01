# Cross-Review `P01-R01` of Plan Proposal `P01`

- **Reviewer:** `codex` (`gpt-6-luna`, family: `openai`, source: `configured`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `8fc7e2a203b1`
- **Sibling Plans Compared:** `P02`

## Executive Summary

P01 covers the full set of 20 brief findings and cites mostly existing repository primitives. Two gaps need resolution before it is a safe basis for the Master Plan: candidate acceptance still clears conflict state before commit, and GitHub kicks can leave rejected drain promises unhandled. P02 addresses both. The ambiguous POST recovery proposals also differ and need an explicit choice.

## Findings

### `P01-R01-F01` [MAJOR] Accepting a candidate still clears the conflict before commit
- **Category:** `concurrency` · **Anchor:** `P01 → 3.2 Engine (`src/engine/workflows.ts`: #10, #11, #20)`
- **Evidence:** Section 3.2 says to remove the early clear in the merge branch, but does not include the accept-candidate branch. In the current code, accept-candidate clears manifest.conflict under task.lock before calling commitMasterPlanWithCas. If the CAS fails or the process stops before commit, the conflict choices are lost. P02 explicitly removes this pre-commit clear for both strategies.
- **Suggested Fix:** Preserve manifest.conflict through candidate acceptance and let commitMasterPlanWithCas clear it atomically on success. Add a failure or CAS-conflict test asserting the conflict record remains available.

### `P01-R01-F02` [MAJOR] Kick-triggered drain failures can become unhandled rejections
- **Category:** `reliability` · **Anchor:** `P01 → 3.4 GitHub intake (#15 to #19)`
- **Evidence:** The current IntakeWorker.kick assigns drainLoop().finally(...) to drainPromise without attaching a rejection handler. drainLoop awaits drainOnce, which can reject. P01 proposes more frequent kicks in reconcileProject but does not specify handling that rejection. P02 identifies this case and proposes catching it and surfacing an intake warning.
- **Suggested Fix:** Adopt P02’s failure handling, or otherwise ensure kick-triggered drain failures are observed and reported, with the warning cleared after a successful pass. Test a rejected drain started through kick().

## Must-Adopt Ideas

- **`P01-R01-A01` (P02) — Keep conflict choices until the candidate commit succeeds:** Both merge and accept-candidate need an atomic success boundary. Clearing manifest.conflict before CAS commit can destroy recovery choices on a conflict or failure.
- **`P01-R01-A02` (P02) — Observe and report rejected GitHub intake drains:** The manager starts drains through kick(), whose promise can reject without a handler. More frequent kicks increase exposure; failures should be caught and reported, then cleared after a successful retry.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| The repository has the cited pnpm typecheck, test, and test:browser scripts and requires Node >=22. | **verified** | package.json defines all three scripts and sets engines.node to >=22. |
| commitMasterPlanWithCas clears manifest.conflict when the master plan commit succeeds. | **verified** | src/engine/locks.ts contains commitMasterPlanWithCas; the current accept-candidate branch in src/engine/workflows.ts clears the conflict before calling it, which is why the timing matters. |
| The implementation readiness gate is in evaluateTaskState, and getImplementation currently does not apply it. | **verified** | src/engine/state.ts applies the workflow issue gate to readyToMerge. src/engine/workflows.ts getImplementation reads implementation state and returns it with activity, without applying that gate. |
| IntakeWorker can drop a kick received during a drain, and reconcileProject only kicks newly created workers. | **verified** | src/github/intake.ts kick sets rerunRequested while drainPromise exists, while drainLoop resets that flag at the start of each pass. src/github/manager.ts calls worker.kick only inside the newlyCreated branch at the end of reconcileProject. |
| The task brief requires every finding to be fixed with a test or closed with a reason, followed by typecheck, test, and browser test. | **verified** | The acceptance criteria in tasks/11-workflow-followups/00-task-brief.md state those requirements. |

## Incompatible Design Forks

### Recovery from an ambiguous set-workflow POST
- **`P01`:** Mark ambiguous outcomes as mayHaveReached; read the task choice, then retry locally using the same CAS token if it does not match, and reread after a stale-token result.
- **`P02`:** Fall back locally only for a refused connection; for other transport failures, report that the update may have applied and tell the user how to inspect it.
- **Recommendation:** Prefer P02’s fail-closed behavior for ambiguous transport outcomes. It avoids issuing a second mutation after the server may have committed; report the uncertain outcome and provide the inspection command. Preserve local fallback for errors known to occur before connection, such as ECONNREFUSED.
