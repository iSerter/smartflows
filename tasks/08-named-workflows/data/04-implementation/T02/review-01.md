# Code review `review-01` of `T02`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-01`
- **Tree:** `073c970b030800700d8be3abf211e6d2fec0d3ce`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no BLOCKER or MAJOR findings, one MODERATE and three MINOR. I read the full diff, the surrounding engine, lock, state, CLI, server and GitHub code, the Master Plan and the human notes. I did not run any tests; the recorded typecheck and unit test results passed. What I verified: - No caller of \`SmartFlowsEngine.getConfig()\` is left. The remaining \`getConfig\` calls are the GitHub option that keeps its name. - The accessors load the project config, locate the task, call \`requireTask\` and only then resolve the manifest. This includes worktree delegates. - \`createTask\` resolves the workflow and reads the brief before the first \`mkdir\`. - Every lease passes the resolved workflow choice, which is compared under \`task.lock\`. - The \`plan\` lease covers context building through cross-reviews. It ends before \`getTaskStatus\` and \`task-updated\` on both ways out, and also on failure. - \`allPassesVerified\` and \`readyToMerge\` are gated explicitly, also for an empty pass list. - The conflict matrix is unchanged. The edited \`actionStart\` test follows the documented new \`plan\` verdict and keeps the forced-synthesis case for \`propose\`. The main gap is that nested steps still load \`smartflows.json\` to locate the task, although the loaded content is not used for their configuration.

## Findings

### `T02-build-01-code-review-review-01-F01` MODERATE: Nested steps still read smartflows.json again, so a broken save can fail a running batch

- **Where:** `src/engine/workflows.ts:1397-1406`
- **Category:** contract
- **Evidence:** The spec says: 'Nested steps must not read \`smartflows.json\` again.' On a primary engine, \`runPropose\` (line 1399), \`runReview\` (line 1796) and \`runSplit\` (line 2969) call \`this.resolveTaskLocation(slug)\` before they look at \`preResolved\`. Its default argument is \`config = this.getProjectConfig()\`, which parses and validates \`smartflows.json\`. \`runPlanBatch\` also calls \`addHumanNote\`, which loads the project config. The resolved config is still the one used for agents and passes, so settings are not mixed. However, if the file is invalid for a moment during a batch (a half-finished edit, or a \`defaultWorkflow\` whose entry was just deleted), \`loadProjectConfig\` throws inside the nested step. Proposals or cross-reviews are then refused after earlier agent runs were already paid for. No test edits \`smartflows.json\` between the steps of a batch.
- **Suggested fix:** When \`preResolved\` is given, skip the location lookup, because the public method already routed to the owning engine. Alternatively pass the config: \`this.resolveTaskLocation(slug, preResolved?.config)\`. Give the nested \`addHumanNote\` call the resolved task directory or config too. Add a test that writes an invalid \`smartflows.json\` during Clarify and asserts that the proposals and cross-reviews still run with the original config.

### `T02-build-01-code-review-review-01-F02` MINOR: workflowIssue is returned for closed tasks

- **Where:** `src/engine/state.ts:402`
- **Category:** correctness
- **Evidence:** \`evaluateTaskState\` computes \`activeWorkflowIssue\` as undefined for tasks with a resolution, but returns the ungated value: \`...(workflowIssue ? { workflowIssue } : {})\`. The Master Plan's edge case table says for a workflow deleted on a closed task: 'The task stays viewable. The issue appears only after reopening.' A consumer that checks \`state.workflowIssue\`, such as the planned \`needsAttention(state)\` and the 'Missing workflow' pill, would flag completed and cancelled tasks. The new closed-task test checks only the badge and \`nextRunStep\`.
- **Suggested fix:** Return \`activeWorkflowIssue\` instead of \`workflowIssue\`, and assert in the closed-task test that \`state.workflowIssue\` is undefined until the task is reopened.

### `T02-build-01-code-review-review-01-F03` MINOR: getImplementation returns an ungated readyToMerge while the workflow is missing

- **Where:** `src/engine/workflows.ts:3719-3725`
- **Category:** correctness
- **Evidence:** \`getTaskStatus\` returns the gated implementation state, but \`getImplementation\` passes the result of \`readImplementationState\` straight to \`describeRecords\`. With a missing workflow, that state is evaluated against the project's fallback config, so \`GET /api/tasks/:slug/implementation\` can report \`readyToMerge: true\` while the task status reports false. The plan wants the badge, CLI and merge instructions to agree. I found no current consumer that reads \`readyToMerge\` from this detail response, so the impact is limited to an inconsistent API. The new test calls \`getImplementation\` after the workflow is deleted but checks only \`landedSubtaskIds\`.
- **Suggested fix:** In \`getImplementation\`, set \`readyToMerge: false\` on the state when the resolved workflow has an issue and the task is not closed, ideally through a helper shared with \`evaluateTaskState\`. Assert it in the existing after-completion test.

### `T02-build-01-code-review-review-01-F04` MINOR: The merge strategy resolves the workflow twice and clears the conflict in between

- **Where:** `src/engine/workflows.ts:3365-3391`
- **Category:** race
- **Evidence:** \`resolveConflict\` with \`merge\` calls \`requireTaskConfig\`, then removes \`manifest.conflict\` under the lock, adds a note, and calls \`runMaster\`, which resolves the task config again. If the workflow is deleted from \`smartflows.json\` between the two, \`runMaster\` throws \`UnknownWorkflowError\` after the conflict record is already gone. The candidate file stays in staging and its text (cut at 12,000 characters) is in the note, but the task no longer offers the conflict choices. The window is short.
- **Suggested fix:** Let \`runMaster\` accept an optional pre-resolved config and workflow, like \`runPropose\`, \`runReview\` and \`runSplit\`, and pass the result that \`resolveConflict\` already has. The lease check still catches a changed choice.

## Notes

- \`getMissingLocalConsent\` stays synchronous and uses the project config instead of \`getTaskConfig\`. This is safe, because consent depends only on \`sandbox\`, which is project-only.
- The race 'between resolving and leasing' is tested by calling \`registerInFlightCommand\` directly. The other race tests cover the public methods.
- Previews in \`bin.ts\` and \`POST /preview\` still use the project config. The plan assigns that to T05 and T06, so it is not a finding here.
