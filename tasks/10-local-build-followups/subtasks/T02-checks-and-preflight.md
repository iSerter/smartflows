# T02: Final checks, separate baseline, check reuse, flaky repeat, stable fingerprints and preflight

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/engine/implementation/checks.ts`, `src/engine/implementation/checks.test.ts`, `src/engine/implementation/setup.ts`, `src/engine/implementation/setup.test.ts`, `src/engine/implementation/preflight.ts`, `src/engine/implementation/preflight.test.ts`, `src/engine/implementation/state.ts`, `src/engine/implementation/state.test.ts`, `src/engine/implementation/service.ts`, `src/engine/implementation/service.test.ts`, `src/engine/implementation/scheduler.ts`, `src/engine/implementation/scheduler.test.ts`, `src/engine/implementation/codeReview.ts`, `src/engine/implementation/codeReview.test.ts`, `src/engine/implementation/reviewerAssignment.ts`, `src/engine/implementation/reviewerAssignment.test.ts`, `src/engine/implementation/testing/**`
- **Verification Commands:**
  - `pnpm test src/engine/implementation/checks.test.ts src/engine/implementation/setup.test.ts src/engine/implementation/preflight.test.ts src/engine/implementation/state.test.ts`
  - `pnpm test src/engine/implementation/service.test.ts src/engine/implementation/scheduler.test.ts src/engine/implementation/codeReview.test.ts src/engine/implementation/reviewerAssignment.test.ts`

---

# T02: Checks, baseline and preflight

This is work package **B**. Read `Final checks and their own gate hash`, `Separate baseline for final checks`, `Reusing passed checks`, `Repeating a possibly flaky test once`, steps 1–4 of `Early stop for repeated failures`, the preflight part of `Covered waves: one source for diff, authors and ownership`, and `Checks and gates`.

The wave gate and the fix runner are changed in T06. Here you provide what they call, and test it directly. Do not edit `waveGate.ts` or `subtaskRunner.ts`.

## Check runner (`checks.ts`)
- Honor the new inputs `configHash`, `final`, `reuse` and `changedPaths`. Without `configHash`, `ctx.configHash` is written as today.
- With `reuse`, copy the reused command results into `results` in the required command order, write `reused` with the sources, and run only missing commands. When nothing is missing, open no session.
- Export `findReusableCheck`. It decides **per command group** as the plan's table says and returns the value for the `reuse` input. All listed conditions must match: code tree, graph, environment, image digest for sandboxes, the **same run** for `local`, every reused command passed in the required order, and no corrupt later record in that scope. `finalChecks` never come from a record with the normal hash.
- Flaky repeat: only for kinds `subtask` and `wave`, only after an ordinary failure, only when a failing test file was found in the tree and none of those files is in `changedPaths`, and only if the time left covers the first duration of these commands plus 30 seconds. Run only the failed commands again, once, in a fresh copy. File names taken from output are only compared with tree paths, never executed. Without `changedPaths` there is no repeat.
- Return and store fingerprints per command (`failureFingerprint` on the result, `fingerprints` on `GateFailure`). Keep the record-wide fingerprint.
- Stored output goes through `redactAndBound`.

## Fingerprints (`setup.ts`)
Start with step 1 of `Early stop for repeated failures`: read the task 08 W5 records in the working tree and add short excerpts as fixtures under `testing/`. If they are missing in your copy, write fixtures from the rules in step 2 and **say so in your build result**. Keep line numbers. Remove duplicates and sort before the 2,000-line limit.

## Baselines (`preflight.ts`, `scheduler.ts`, `service.ts`)
- `checkBaseline` and `findRedBaseline` evaluate the normal and the final kind separately, by `final` on the record. An acknowledgement counts only for the kind of the record its `checkPath` names. `acknowledgeBaseline` accepts the red one that is open.
- In `scheduler.ts` change only the baseline step: the normal baseline first, then the final one, and the final one only when the run can reach the last wave. The final baseline also runs when work has landed, then on the tree of the run's base commit. An already known matching result is not repeated.
- Export a helper for T06 that compares failed commands with the accepted final baseline, following the table under **A known failure in the final gate**.

## State (`state.ts`)
- Use `shouldReviewWave` for the required passes. The last wave and its gate use the final hash and need all of `checks` and `finalChecks`; other scopes keep the normal hash.
- For wave scopes, `evaluateChecks` also requires that a passed record covers every required command. A `W<last>` record from a wave fix with only `checks` must not satisfy the final gate, also when both hashes are equal. With empty `finalChecks`, green gates of old records stay green.
- Fill `flakyChecks` for subtasks and waves, `unacknowledgedProtectedPaths` for waves, `activeBuilder`, `lastVerifiedCommitSha` (the `tipSha` of the newest passed final gate) and `manualWork` from the graph. Evaluation stays pure. Leave `minorFindings` and `cleanup` to T08 and `activity`/`workDir` to T06.

## Service
- Record the chosen builder in the run's `selection.builder`.
- `smartflows check` on the last wave runs `checks` and `finalChecks` with the final hash. Manual checks are never repeated as flaky.

## Preflight
- Check every integration pass the run can reach, with the real authors of landed work and the planned builders of the rest, over `coveredWaves`. Use the same selection code as the reviewer: move `assignReviewers` and its author rules out of `codeReview.ts` into `reviewerAssignment.ts` without changing behavior, and use it in both places. T07 uses it for the preview.
- If nobody could review, pause with `agent-unavailable` before the first builder starts.
- Warn when a subtask of the run owns a path found by `findAgentSettingsPaths`.

## Acceptance criteria
- The rows **Compatibility**, **Final checks**, **Reuse**, **Flaky** and the fingerprint part of **Early stop** in `Automated tests` have tests here, as far as they do not need the wave gate. Write one test per condition that blocks reuse.
- `--wave 0` and `--subtask` do not run final checks.
- Brief item 9: confirm that `scheduler.test.ts` and `service.test.ts` accept both orders of parallel builds, and say so in the build result.
