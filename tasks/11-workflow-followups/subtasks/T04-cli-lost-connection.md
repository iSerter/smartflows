# T04: CLI: unknown outcome after a lost connection, and missing workflow tests

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/cli/serverClient.ts`, `src/cli/serverClient.test.ts`, `src/cli/workflowCommands.ts`, `src/cli/workflowCommands.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test src/cli/serverClient.test.ts src/cli/workflowCommands.test.ts src/cli/trigger.test.ts`

---

# T04: CLI (findings #12, #13)

Master Plan sections: "Lost connection after a workflow change (#12)", "CLI tests (#13)", the two #12 rows of "Edge Cases & Failure Modes", and rows 12 and 13 of "Test matrix".

## #12 `src/cli/serverClient.ts`

- The `offline` variant of `PostToServerResult` gains `code?: string`. Fill it from `err.cause.code` (or `err.code`) and leave it out if there is none. Keep the `error` text as it is. `trigger.ts` and `implementCommands.ts` also use this type and need no change.
- Export `class ServerOutcomeUnknownError extends Error`.
- `delegateSetWorkflowToServer`:
  - It returns `{ delegated: false }` only for a missing token, a server that was offline before the request, or `code === 'ECONNREFUSED'`.
  - Any other `offline` result throws `ServerOutcomeUnknownError`.
  - So does a 2xx answer without a readable body. `postToServer` reports that as `kind: 'ok'` with `json: null`. Treat a 2xx body without `state` that is not an explicit `ok: false` the same way.
  - HTTP errors, 409 refusals and `ok: false` keep today's handling.
- Do **not** change `delegateActionToServer` or the read-only `delegateWorkflowPreviewToServer`. See "Explicit Non-Goals".

## #12 `src/cli/workflowCommands.ts`

Catch `ServerOutcomeUnknownError` around the delegated change and read the task's current choice from disk through the engine.

- If it equals the target (`null` means follow the project), print the normal success line with the task's current badge.
- If it differs, or if reading fails, stop with exit code 1 and exactly this message:

  `Lost the connection to smartflows serve while changing the workflow of '<slug>'. The change may have been applied or may still be in progress. Check it with: smartflows workflow <slug>`

- Never send a second write, neither to the server nor through `engine.setTaskWorkflow`. Never say "not applied" in this case. The existing stale-token branch must not catch this error.
- No message may contain the server token.

## Tests for #12

Extend the existing `startFakeWorkflowServer` and `createWorkflowHarness`:

- The server applies the change and destroys the socket: success with the current badge.
- The server destroys the socket without applying it: the message above, exit code 1, one write request in total, an unchanged manifest, and no "not applied".
- A partial 200 body, once with the change applied and once without: same handling.
- `ECONNREFUSED` after a successful probe: the local path applies the change.
- `postToServer` returns the `code` for a refused connection.

## Tests for #13 (tests only)

Add these to `workflowCommands.test.ts`:

- The `review` preview counts the task workflow's first agent, not the project's.
- The `implement` preview shows the task workflow's builder while the project has implementation off.
- `split`, `approve`, `check`, `ack-protected-paths` and `ack-baseline` refuse a task whose workflow is missing.

These may pass at once. If one fails, it has found a real bug that belongs to this task. If the fix lies in a file of another wave 1 subtask (`bin.ts`, `workflows.ts` or `implementCommands.ts`), keep it minimal and name it in your report.
