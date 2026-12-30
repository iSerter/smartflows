# Code review `review-01` of `T08`: changes requested

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `625a97a4e27057dcc8713f78f54e045e476048b8`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Changes requested, for one MAJOR finding. By reading the code, without running anything, I compared the diff with the plan's gap table, flow and failure rules. I followed clean-up start, resume, ledger, landing, cut-off, gate and end of run through \`service.ts\`, \`scheduler.ts\`, \`subtaskRunner.ts\`, \`waveGate.ts\`, \`state.ts\`, \`codeReview.ts\`, the CLI, the preview and the routes. These parts match the spec: ownership, \`cleanupFindingIds\` through repairs and adopted trees, the ledger rules, the cut-off helper and its uses, wave acceptances, the plan-problem stop without an escalation record, and the crash points. \*\*Blocking:\*\* a clean-up can silently run in another environment than the build it cleans up. If it then stops before landing, the task is no longer \`READY\_TO\_MERGE\`, although the branch did not move. \*\*Not blocking:\*\* the findings list repeats entries when one reviewer fills several slots, and one CLI test does not check what its name says.

## Findings

### `T08-build-01-code-review-review-01-F01` MAJOR: A clean-up in the configured environment drops READY\_TO\_MERGE when the build ran in the other one

- **Where:** `src/engine/implementation/service.ts:410-419`
- **Category:** correctness
- **Evidence:** Without \`--sandbox\`, \`implementTask\` evaluates readiness with no override, so \`evaluateImplementationState\` uses the environment of the last run (\`input.unsandboxed ?? latestRun?.unsandboxed\`, state.ts:389). \`requireCleanupPossible\` therefore passes. The backend is then chosen from \`sandboxOverride ?? implementation.sandbox.backend\` (service.ts:419 and preflight), which may be the other environment. Example: the config says \`local\`, the task was built with \`--sandbox docker\`, and the human runs the printed command \`implement &lt;slug&gt; --cleanup\`, which names no sandbox. The new run record gets \`unsandboxed: true\`. From then on the final gate fails \`matchesBinding\`/\`sameEnvironment\` (state.ts:91-98 and 456-460), so \`readyToMerge\` is false although nothing landed. If the clean-up now stops before landing (protected path, plan problem, red check, cancel, crash): - \`cleanupStopped\` in scheduler.ts:501 is false, because it needs \`state.readyToMerge\`, so a \`paused\` milestone goes to GitHub. - \`pause\` is set and \`cleanup\` is not derived (state.ts:518 and 617). - The CLI exits with the paused code and prints \`--resume\`. - \`--cleanup\` is refused until the whole final gate has passed again in the new environment. The plan says the branch has not moved, so the task stays \`READY\_TO\_MERGE\`, \`pause\` stays \`null\`, the exit code is 0 and no milestone is sent. Its only exception is a check that fails on the unchanged tip tree. Before this change, a plain \`implement\` on a ready task returned early and could not switch the environment this way. No test covers it.
- **Suggested fix:** Keep the clean-up in the environment that the ready state was proven in. For example, without \`--sandbox\`, compare the selected environment with that of the last run before the run record is written, and either use the last run's backend or refuse with a message that names the \`--sandbox\` value to pass. Apply the same rule in \`prepareImplement\`, \`refuseEarly\` and the preview, never choose \`local\` without the existing consent check, and include the needed \`--sandbox\` in the printed \`--cleanup\` command. Add a test where the configured backend differs from the last run's and the clean-up stops before landing.

### `T08-build-01-code-review-review-01-F02` MODERATE: Findings are listed and counted several times when one reviewer fills several slots

- **Where:** `src/engine/implementation/codeReview.ts:284-311`
- **Category:** correctness
- **Evidence:** When listed reviewers share one fallback agent, \`assignReviewers\` returns one assignment with \`slots &gt; 1\`. \`runReviewPass\` then writes the same review once per slot. The copies reuse the first record's finding IDs (codeReview.ts:1163-1166, and \`original?.id ?? id\` at line 1053). \`listMinorFindings\` goes through every review record and never removes repeated IDs, so each \`MODERATE\` or \`MINOR\` finding of such a round appears once per slot. The duplicates reach the CLI list, \`04-implementation.md\`, the wire state (repeated \`id\` values, which the UI may use as keys), \`cleanupFindingCount\` in the preview, and \`cleanupFindingIds\` on the build record.
- **Suggested fix:** Remove repeated finding IDs in \`listMinorFindings\`, for example by collecting into a \`Map\` keyed by \`f.id\` and keeping the first record. Add a unit test with two review records that carry the same finding ID.

### `T08-build-01-code-review-review-01-F03` MINOR: The test for the second command of a normal wave fix never checks \`--resume\`

- **Where:** `src/cli/implementCommands.test.ts:913-917`
- **Category:** tests
- **Evidence:** The test 'names --resume after the acknowledgement of a normal wave fix' only asserts that \`nextCommand\` contains \`ack-protected-paths demo --subtask W1\`. The spec requires that a normal wave fix prints \`--resume\` as the second command. That comes from the \`Then:\` line in \`pauseLines\`, which this test does not call. The only \`Then:\` assertion in the source tests is the one for \`--cleanup\`. Dropping the line for normal fixes, or printing \`--cleanup\` there, would not fail any test.
- **Suggested fix:** Run the output path with a wave fix that is paused on a protected path while the task is not ready, for example through \`describeImplementation\` or a paused \`implement\`. Assert \`Next: ... ack-protected-paths demo --subtask W1\` followed by \`Then: ... implement demo --resume\`.

## Notes

- If no unlanded clean-up build can be resumed, for example because its checkpoint ref is missing, \`start()\` builds from the tip again. \`usableLedgers(..., true)\` still counts the answers of that lost attempt, so the builder may see no open findings and an old \`fixed\` answer can be carried on without its change. This is rare, and the integration review still sees the answer.
- \`stoppedCleanup\` takes \`buildId\` only from builds made since the newest clean-up run started. A second \`--cleanup\` that stops again on the same waiting build therefore reports no \`buildId\`. The field is optional.
- The \`activeBuilder\` shown during a clean-up skips \`builder.perSubtask\['W&lt;last&gt;'\]\`, which the preview and preflight do honour. This affects the display only.
