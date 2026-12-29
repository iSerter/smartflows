# Code review `review-01` of `T05`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-02`
- **Tree:** `56e9ae99b207b8c009d5fbb02a144bd6f38b58af`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no blocking or major defects. I read the changed CLI files, the engine code they call, the master plan sections and the human notes; I did not run any tests. Every row of the plan's CLI table is implemented. plan, propose, review and master compute previews from requireTaskConfig with cached detections, and plan also passes skipClarify. approve, split, check, ack-baseline and ack-protected-paths refuse early on a missing workflow. The project config is now used only for the server address, workflow layers and tasksDir. Presets are validated before any write, and --yes does not grant local-build consent. The remaining findings concern a stale-token code the shared contract does not define, gaps in the preview tests, and a misleading message after a lost connection.

## Findings

### `T05-build-02-code-review-review-01-F01` MODERATE: Showing new effects after a stale token relies on a 409 code that the T05/T06 contract does not define

- **Where:** `src/cli/serverClient.ts:173-182`
- **Category:** contract
- **Evidence:** The spec contract says only that 'a refused change is 409'. It names a code for unknown workflows (UNKNOWN\_WORKFLOW) but none for a stale token. throwWorkflowServerError treats a 409 as stale only if body.code === 'WORKFLOW\_CHANGE\_STALE\_TOKEN'; every other 409 becomes WORKFLOW\_CHANGE\_REFUSED. The \`workflow\` command re-previews only for the stale code. ApiErrorCodeWire in src/schemas/wireTypes.ts does not contain this code, and T06 is built in parallel. If T06 returns a 409 without a code, or with another one, the delegated command prints an error instead of the required new effects. The fake server in the test returns the assumed code, so the test cannot reveal a mismatch.
- **Suggested fix:** Do not depend on the unspecified code. After a 409 from set-workflow, fetch the preview again. If it succeeds and its token differs from the one sent, show the new effects; otherwise report the server's error. Add a fake-server case with a 409 that has no code.

### `T05-build-02-code-review-review-01-F02` MINOR: Preview tests do not prove the task config for review, and omit implement, check, split and run

- **Where:** `src/cli/workflowCommands.test.ts:516-525`
- **Category:** tests
- **Evidence:** The spec asks for a test that 'the preview of each task command uses the task's config'. The review assertion expects 1 planned run, but previewBatchCost uses only config.planning.proposals.agents\[0\] for review. That is claude-opus in both plan-standard and plan-deep, so the assertion would also pass with the project's config. The new test file has no case for the implement preview, or for the early refusals added to check, split, approve, ack-baseline and ack-protected-paths when the task's workflow is missing. implementCommands.test.ts contains no workflow case either.
- **Suggested fix:** For review, use a project workflow whose first planner differs from the project's and assert the agent in the preview breakdown. Add an implement preview case for a task that names a building workflow in a project that does not build. Add a table test that split, approve, check and the ack commands refuse a task with a removed workflow.

### `T05-build-02-code-review-review-01-F03` MINOR: A connection lost after set-workflow was sent can report an applied change as not applied

- **Where:** `src/cli/serverClient.ts:277-279`
- **Category:** error-handling
- **Evidence:** postToServer returns kind 'offline' for any fetch error, including a connection reset after the server processed the request. delegateSetWorkflowToServer then returns delegated: false, and the command calls engine.setTaskWorkflow locally with the same token. If the server had already written the change, fromChoice in the token hash is different, so the local call throws WORKFLOW\_CHANGE\_STALE\_TOKEN. The command prints 'Workflow change was not applied' and exits 1 although the task was changed. The token prevents a double write, so only the message and exit code are wrong.
- **Suggested fix:** After the request was sent, fall back only when the connection was refused, as delegateLongAction does with ECONNREFUSED. For other connection errors, say that the change may have been applied and point to \`smartflows workflow &lt;slug&gt;\`.

## Notes

- \`master --passes &lt;ids&gt;\` still previews all configured passes, because previewBatchCost has no input for a subset. This was already so before this change and can only overstate the count.
- The implement preview does not pass detections. This has no effect today: previewImplement uses its own sandbox detections and ignores that input.
- With \`--detach\`, plan, propose, review and master return before requireTaskConfig runs, so a missing workflow is only refused in a background process whose output is discarded. The early return predates this change, but checking the workflow first would be friendlier.
- For a missing workflow, \`status\` prints the valid names twice and the recovery hint twice, because issue.reason already contains both.
- The status list labels every workflow issue as MISSING, also when the workflow exists but is unavailable.
