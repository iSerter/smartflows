# Code review `review-01` of `T03`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `7c542f846fd473c900d077bdb025c5dc94d8cffb`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved. The change delivers #10, #11 and #20 as specified, and I found only two MINOR test issues. This was a source review; I did not run the tests. #11: - \`resolveConflict\` reaps dead leases, then reads the conflict once. - \`keep-human\` runs both checks in the same lock section that changes the manifest. - \`accept-candidate\` passes the recorded \`humanSha256\` (or null for a deleted plan) and the conflict identity. \`commitMasterPlanWithCas\` checks these before it reads or writes any file, and it reaps outside the non-reentrant lock. - \`merge\` hashes the exact bytes used in its note. The identity is checked inside the registration lock before the run is recorded, and the synthesis commits correctly omit \`expectedConflict\`. - The internal option survives worktree delegation through the params spread. - Failures before the commit keep the conflict on disk. #10: \`gateReadyToMerge\` is shared by \`evaluateTaskState\` and \`getImplementation\`, and closed tasks are left alone. #20: \`statusAfterRun\` is used at every site in the plan's table. It falls back only when the project config cannot be loaded either, and rethrows the original error otherwise. The path to \`evaluateTask\` does not read the broken config again. \`runImplement\` passes the run's config to \`addHumanNote\`. CLI and UI: \`resolve-conflict\` exits with 42 when a conflict remains. The "Watch live" action, the menu item and the confirm button all use the \`master\`-run helper. The engine tests cover the nine listed #11 scenarios, and by reading they would fail without the change.

## Findings

### `T03-build-01-code-review-review-01-F01` MINOR: The new exit code 42 path of \`resolve-conflict\` has no test in this diff

- **Where:** `src/cli/bin.ts:800-808`
- **Category:** tests
- **Evidence:** The action now prints \`CAS CONFLICT: …\`, sets \`process.exitCode = 42\` and returns when \`state.conflict\` is set. The diff adds no CLI test. The engine test 'stages a new candidate when the plan is edited during a merge' only checks the returned state, so a regression that prints 'Conflict resolved' again would go unnoticed.
- **Suggested fix:** Add a small CLI test that stubs \`SmartFlowsEngine.prototype.resolveConflict\` to return a state with a conflict. Assert the stderr text, exit code 42 and that 'Conflict resolved' is not printed.

### `T03-build-01-code-review-review-01-F02` MINOR: Dead conditional in the conflict test fixture

- **Where:** `src/engine/engine.test.ts:1302-1306`
- **Category:** tests
- **Evidence:** \`expectedTargetSha256: expected === 'x' ? null : 'stale'\` compares a SHA-256 hex digest with 'x', which can never be equal. The value is always 'stale', and the \`expected\` variable has no other use. It suggests a case that does not exist.
- **Suggested fix:** Remove \`expected\` and pass \`expectedTargetSha256: 'stale'\` directly.

## Notes

- The broken-config tests do not cover the conflict and needs-direction exits of \`runMaster\`, nor \`runApprove\` and \`runCheck\`. They all use the same helper, so the risk is low.
- The import of \`gateReadyToMerge\` in \`src/engine/workflows.ts:166-167\` is split unevenly across two lines.
- The guides and README that describe the new conflict behavior are not in this subtask's owned paths, so they need to be updated elsewhere in the plan.
