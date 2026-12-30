# Integration review `review-01` of `W1`: changes requested

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `claude-sonnet`
- **Tree:** `bc139d84b4f3ae08fedecff7d1ffa56e9be2011f`
- This review ran on the machine itself, without a sandbox.

## Summary

Wave 1 integration review found one MAJOR cross-subtask contract mismatch between T02 and T05: \`assignReviewers\` (extracted by T02 into \`src/engine/implementation/reviewerAssignment.ts\`) still passes \`authors\` through \`avoidAgentIds\` instead of T05's new \`authorAgentIds\` parameter on \`selectPassReviewers\`, causing multi-author exclusion errors to emit the old generic \`(excluded)\` message and leaving \`reviewerAssignment.ts\` unwired ahead of Wave 2 (where Package E / T06 does not list \`reviewerAssignment.ts\`). Two smaller non-blocking issues were also noted in \`state.ts\` (\`activeBuilder\` derivation) and \`checks.ts\` (\`repeatFlaky\` with mixed failing commands). All other cross-subtask integrations (\`manualWork\`, \`findAgentSettingsPaths\`, \`finalChecks\`/baseline/reuse/fingerprints, \`buildId\`/probe/detach/wait, \`openResult\`/\`HardenedGit\`, and \`keepAwake\`) are consistent and ready for Wave 2.

## Findings

### `W1-integration-review-review-01-F01` MAJOR: assignReviewers passes multi-author IDs via avoidAgentIds instead of authorAgentIds

- **Where:** `src/engine/implementation/reviewerAssignment.ts:111-119`
- **Category:** cross-subtask-contract
- **Evidence:** T05 updated \`selectPassReviewers\` and \`resolveCallableAgentId\` (\`src/engine/pairing.ts:121-125,276-279,315-329\`) to distinguish \`authorAgentIds\` from \`avoidAgentIds\` so author exclusions emit \`"'X' wrote this work, and an agent cannot review its own work."\`. Meanwhile T02 extracted \`assignReviewers\` out of \`codeReview.ts\` into \`src/engine/implementation/reviewerAssignment.ts\` and still calls \`selectPassReviewers\` with \`avoidAgentIds: \[...authors, ...avoid\]\` and without \`authorAgentIds\` (\`reviewerAssignment.ts:111-119\`). Consequently, whenever \`preflight.ts\` (\`findMissingIntegrationReviewer\`) or \`codeReview.ts\` (\`runReviewPass\`) checks a multi-author wave where an explicitly configured reviewer is a non-primary author with no callable fallback, \`resolveCallableAgentId\` emits the old \`"Agent 'X' is unavailable (excluded)..."\` error instead of the author message. Additionally, because T02 moved \`assignReviewers\` into \`reviewerAssignment.ts\` (which is not listed in Package E / T06's files in the Master Plan), leaving this unwired here risks blocking T06 or leaving multi-author exclusion messages broken across later waves.
- **Suggested fix:** In \`src/engine/implementation/reviewerAssignment.ts\` (\`assignReviewers\`, lines 111-119), pass \`authorAgentIds: authors\` and \`avoidAgentIds: avoid\` to \`selectPassReviewers\` (keeping \`excludedIds\` identical while ensuring every author is recognized as an author). Add a test in \`src/engine/implementation/reviewerAssignment.test.ts\` covering an explicitly listed non-primary author with no callable fallback.

### `W1-integration-review-review-01-F02` MODERATE: activeBuilder ignores selection.subtaskId and becomes undefined during wave fixes or clean-up runs

- **Where:** `src/engine/implementation/state.ts:561-569`
- **Category:** state-derivation
- **Evidence:** In \`evaluateImplementationState\` (\`src/engine/implementation/state.ts:561-569\`), \`activeBuilder\` looks up \`const next = nodes.find((n) =&gt; n.wave === openWave?.wave &amp;&amp; !landings.has(n.id))\` whenever \`latestRun.selection.builder\` is unset. If a run was started with \`--subtask T02\` while \`T01\` in the same wave is still unlanded, \`next\` picks \`T01\` and reports \`T01\`'s configured builder instead of \`T02\`'s. Furthermore, once all subtasks in \`openWave\` have landed (during a \`gate-pending\` wave fix or a later \`--cleanup\` run when \`openWave\` is \`undefined\`), \`next\` is \`undefined\`, causing \`activeBuilder\` to be omitted even while \`running\` is \`true\`.
- **Suggested fix:** When deriving \`activeBuilder\` for a running \`latestRun\` without \`latestRun.selection.builder\`, resolve \`latestRun.selection.subtaskId\` first if present; otherwise pick the next unlanded subtask in \`openWave\`, and when none remains (wave fix or clean-up), fall back to \`config.builder.perWave\[String(openWave?.wave ?? finalWave)\] ?? config.builder.agent\`.

### `W1-integration-review-review-01-F03` MINOR: repeatFlaky repeats commands with no recognised failing test file when paired with a failing test command

- **Where:** `src/engine/implementation/checks.ts:302-307`
- **Category:** checks
- **Evidence:** In \`repeatFlaky\` (\`src/engine/implementation/checks.ts:302-307\`), \`files\` maps each failed command to its recognised failing test files, then checks \`if (all.length === 0 \|\| all.some((file) =&gt; changed.has(file))) return null\`. When two commands fail—for example \`pnpm typecheck\` (yielding \`\[\]\`) and \`pnpm test\` (yielding an untouched test file)—\`all.length &gt; 0\` holds, so \`repeatFlaky\` opens a fresh copy and re-runs both commands even though the first command had no failing test file and is not a flaky test (and if it somehow passed on retry, it would record a \`flaky\` entry with \`files: \[\]\`).
- **Suggested fix:** Guard \`repeatFlaky\` with \`if (files.some((list) =&gt; list.length === 0) \|\| all.some((file) =&gt; changed.has(file))) return null\` so a repeat only runs when every failed command names at least one untouched test file in the tree.

## Notes

- Verified brief item 9: both \`src/engine/implementation/scheduler.test.ts:33\` and \`src/engine/implementation/service.test.ts:42\` sort the parallel wave slice so either landing/start order of T02 and T03 passes.
- \`openBranchResult\` (\`src/engine/implementation/openResult.ts:191-196\`) always returns \`failedChecks: \[\]\`; if T07 allows \`smartflows open\` on a branch paused at a failing wave gate, it may want to populate failed wave checks for the branch tip tree as well.
- Verified \`manualWork\` flow across T01/T02/T03 (\`TaskGraphArtifactSchema\`, \`runSplit\`, \`applyAmendSplit\`, \`evaluateImplementationState\`), \`buildId\` and server probe across T04 (\`buildInfo.ts\`, \`tsup.config.ts\`, \`app.ts\`, \`serverClient.ts\`, \`detach.ts\`, \`waitForTask.ts\`), and \`HardenedGit\` / \`openResult.ts\` / \`keepAwake.ts\` security boundaries in T05.
