# Code review `review-01` of `T02`: changes requested

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `a3781d29ba7c6f4ce2f75164d420da877e4ee395`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Changes requested: one MAJOR and one MODERATE finding. I read the complete diff, the changed modules, waveGate.ts, hashing.ts, waves.ts, records.ts and the plan. I ran no tests; I relied on the recorded check results. Reuse conditions, final hash and command coverage, the flaky repeat, baseline separation in the scheduler, \`smartflows check\` on the last wave, the preflight author rules and the move of \`assignReviewers\` match the plan and have meaningful tests. The gap is in the fingerprints. Test totals are removed only from a few summary lines, so the plan's rule 'same assertion with other test totals: same fingerprint' does not hold for Vitest's own per-file failure line, nor for pytest, cargo or mocha summaries. The early stop and the accepted final baseline both depend on that rule.

## Findings

### `T02-build-01-code-review-review-01-F01` MAJOR: Fingerprints still contain test totals, so the same failure gets a new value when a test is added

- **Where:** `src/engine/implementation/setup.ts:61-93`
- **Category:** correctness
- **Evidence:** Step 2 of \`Early stop for repeated failures\` says to remove totals, and the edge-case table requires 'Same assertion with other test totals: Same fingerprint, so it pauses'. \`NOISE\_LINES\` only drops lines that start with \`Test Files\`, \`Tests\`, \`Test Suites:\`, \`Snapshots:\` and the node \`#\`/\`ℹ\` counters. No \`VOLATILE\` rule covers counts elsewhere. Vitest 3, which this repository uses, prints a header for each failing file: \` ❯ src/x.test.ts (13 tests \| 1 failed) 640ms\`. The passing form \`✓ src/x.test.ts (13 tests) 6434ms\` is visible in check-results.json. After normalization the header becomes \`❯ src/x.test.ts (13 tests \| 1 failed)\`. If a repair adds one test to that file and the same assertion still fails, the line reads \`(14 tests \| 1 failed)\` and the fingerprint changes. Adding a test is a very common repair step. \`FAILURE\_LINE\` in checks.ts already matches this \`N failed ... )\` format, so the format was known. Other runners are affected on every change in the number of tests: pytest \`=== 1 failed, 127 passed in 3.41s ===\`, cargo \`test result: FAILED. 10 passed; 1 failed; ...\`, mocha \`12 passing\`. There are two consequences. The early stop does not trigger. \`applyAcceptedFinalBaseline\` also compares a fingerprint from before the build with one from after it. With those runners a known, accepted red final check therefore looks new once the build adds a test, and it uses up repair rounds, which the plan forbids. The tests do not show this. The W5 excerpts are truncated tails without the per-file header, and 'ignores totals' only varies the \`Tests ...\` summary line.
- **Suggested fix:** Normalize counts in per-file headers and summaries before comparing. For example, replace \`(\\d+ tests?( \\\| \\d+ (failed\|skipped\|passed\|todo))\*)\` with a placeholder, and drop or normalize the pytest, cargo and mocha summary lines. Keep file names, assertions and \`file:line:col\`. Add a test where only \`(13 tests \| 1 failed)\` becomes \`(14 tests \| 1 failed)\`, plus one for a pytest-style summary, and expect equal fingerprints.

### `T02-build-01-code-review-review-01-F02` MODERATE: Accepting a red final baseline can accept an old normal baseline instead

- **Where:** `src/engine/implementation/preflight.ts:410-429`
- **Category:** correctness
- **Evidence:** \`findRedBaseline\` always checks the normal kind first and returns its last record if that is red and not accepted, even when that record no longer matters. \`checkBaseline\` returns ok without writing a record when an earlier matching pass is known, or when \`checks\` is empty. Example: \`checks\` = A passes (check-01). It is edited to B, which fails (check-02), and then changed back to A. The next run finds check-01 and continues to the final baseline, which fails (check-03) and pauses the run. \`acknowledgeBaseline\` now records an acceptance for check-02, a failure the pause did not show. The next \`implement\` runs the slow final checks again and pauses again with the same \`baseline-red\`. Setting \`checks: \[\]\` after a red normal baseline leads to the same result. The spec says \`acknowledgeBaseline\` accepts the red one that is open. Before this change there was only one kind, so this mix-up could not happen.
- **Suggested fix:** Collect the open red record of each kind and return the newest by record number, since the last baseline written is the one that paused the run. Adjust the expectation in 'accepts each kind on its own', and add a test with an old red normal record followed by a newer red final record.

## Notes

- Until T06 changes waveGate.ts, state and gate disagree for the new settings. With non-empty \`finalChecks\` the gate still writes the normal hash, and with \`multi-and-final\` it skips the reviews of an earlier wave with several subtasks. State then never accepts the gate, and \`runWaves\` repeats it until the time limit. This follows from the planned package split and does not affect default settings, but T06 has to close it.
- A red final baseline that nobody has accepted runs again on every start. This matches the existing behavior of the normal baseline and lets a repaired environment pass, but it can be slow for \`finalChecks\`.
- The W5 fixtures come from real records in the working tree, as the spec asked. \`scheduler.test.ts\` accepts both orders of the parallel builds, because it sorts the two middle landings before comparing.
