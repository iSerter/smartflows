# Integration review `review-01` of `W3`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-01`
- **Tree:** `aba168ea407752c3f378b6e9d42ecea0eadcce8a`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved Wave 3 integration (T05 CLI and T06 Server API). Verified shared contracts across both subtasks: \`POST /api/tasks/:slug/workflow/preview\` and \`POST /api/tasks/:slug/actions/set-workflow\` match \`delegateWorkflowPreviewToServer\` and \`delegateSetWorkflowToServer\` in URL, strict request body fields (\`projectId\`, \`repoRoot\`, \`workflow\`, \`token\`, \`expectedActivity\`), response shapes (\`{ ok, preview }\` and \`{ ok, state, activity }\`), and error mapping (\`400 UNKNOWN\_WORKFLOW\` with \`validNames\`, \`400\` with \`reason\` for unavailable workflows, \`409 WORKFLOW\_CHANGE\_STALE\_TOKEN\` / \`WORKFLOW\_CHANGE\_REFUSED\` / \`ALREADY\_RUNNING\` / \`STALE\_ACTIVITY\`). Verified consistent \`--workflow\`/\`--preset\` vs \`workflow\`/\`preset\` conflict and \`choiceFromLegacyPreset\` handling across CLI \`new\`, \`POST /api/tasks\`, and \`POST /api/tasks/:slug/preview\`, consistent task-config resolution (\`requireTaskConfig\` for previews/refusals, \`getTaskConfig\` for read-only/recovery paths, project config for server/sandbox/repo settings), \`detections\` + \`skipClarify\` forwarding to \`previewBatchCost\`, \`TaskOperations.token\` including \`manifest.workflow\`, \`set-workflow\` registration ahead of \`/actions/:action\` with synchronous \`TaskOperations.start\`, \`ApiErrorCodeWire\` parity in \`src/schemas/wireTypes.ts\`, and backward compatibility for the existing web client ahead of Wave 4 (T08/T09). Deterministic checks (\`pnpm typecheck\` and all 127 test files / 1641 tests) pass.

## Findings

None.

## Notes

- \`stableStringify\` is implemented identically in both \`src/cli/workflowCommands.ts\` and \`src/engine/workflowChange.ts\` for comparing named-default vs. follow-project effective configs; no behavioral mismatch exists.
- In \`src/cli/bin.ts\` (\`status\` summary list), any \`state.workflowIssue\` is labelled \`(MISSING; valid: ...)\` even when the workflow is defined but unavailable (e.g. a removed agent); \`status &lt;slug&gt;\` and \`workflow &lt;slug&gt;\` display the full \`issue.reason\`.
- \`src/cli/workflowCommands.test.ts\` verifies CLI-to-server delegation against a fake HTTP server rather than \`createSmartFlowsApp\`, though line-by-line inspection confirms all URLs, strict request schemas, response payloads, and 400/409 error codes match between \`src/cli/serverClient.ts\` and \`src/server/app.ts\` / \`src/server/errors.ts\`.
