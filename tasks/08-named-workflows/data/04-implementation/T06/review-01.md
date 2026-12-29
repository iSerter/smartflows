# Code review `review-01` of `T06`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-01`
- **Tree:** `58f084c76f23d975a19225ac3f01f2deb2886c90`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: the diff delivers the T06 contract and I found no blocking or major defects. This was a read-only review; I did not run the tests. What I checked by reading the code: - \*\*Catalog and tasks:\*\* GET and PUT /api/config return the catalog. Task list, detail and create return \`workflow\`. The create body is strict, matches what the current web client sends, and refuses two different values. An unknown name fails before any folder is created. - \*\*Preview:\*\* a given value, including \`null\`, is resolved from the project's raw config without reading the task for planning actions. Without a value it uses \`requireTaskConfig\`, and the project's config for \`\_new\`. \`skipClarify\` uses the same helper as \`runPlanBatch\`, and \`detections\` are passed on. - \*\*set-workflow:\*\* the route is registered before the general action route and has a strict body. It checks \`expectedActivity\`, refuses while any operation is active, and records itself as an operation. \`TaskOperations.start\` stays synchronous, and the operation ends in a \`finally\`. The engine rechecks the token, live runs and implementation records under \`task.lock\`. - \*\*Errors and token:\*\* the three error types map to the specified statuses and details, and the activity token includes \`manifest.workflow\`. - \*\*Implementation routes:\*\* \`refuseEarly\` is strict. Stop, dismiss, details and diff do not call \`requireTaskConfig\` in the server layer. - \*\*Tests:\*\* the new tests cover each scenario in the spec and assert run counts, error codes and missing folders, so they would fail without the change.

## Findings

None.

## Notes

- src/server/app.ts:812 awaits \`detectAll()\` for every preview action, but \`previewBatchCost\` does not use \`detections\` for \`split\`, \`implement\` or \`check\`. Limiting it to the planning actions would avoid a detection delay on a cold cache.
- No route test covers a provider reported as unavailable, so removing \`detections\` from the preview call would not fail a server test. The engine tests cover the counting itself.
- With an explicit workflow and the action \`implement\`, the preview still reads the task when builds are enabled, because it needs the task graph. A slug that does not exist then answers 404. This seems unavoidable, and the form only previews \`plan\`.
- The missing-workflow test covers stop, details and diff, but not \`dismiss-escalation\`.
- The comment in src/server/workflowRoutes.test.ts says that plan-deep needs codex, while the assertion checks for \`opencode\`. Both agents are missing in that fixture, so only the comment is misleading.
