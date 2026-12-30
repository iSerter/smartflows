# Code review `review-01` of `T09`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `37ffd4631b2705241cf1d7b6ea5f3335448b51c8`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved, with no blocking or major findings. I checked the diff by reading the code against the spec, the plan, and the server and engine code that supplies the data; I ran no tests. These parts match their contracts: - the preview DTO - the \`finalChecks\` settings slot, including the workflow override - the start dialog order and its renewed confirmation - activity and flaky check display - the clean-up scope, which goes through the action guard - clean-up availability compared with \`canImplement\` - manual work from the task graph - the last verified commit - plain-text rendering of untrusted content Three non-blocking defects remain: - The silence warning stays on screen after the agent writes again. - A normal \`W&lt;N&gt;\` protected-path pause cannot be accepted in the UI. - The "As configured" label can name the wrong agent when the dialog is reopened.

## Findings

### `T09-build-01-code-review-review-01-F01` MODERATE: The silence warning stays after the agent writes output again

- **Where:** `web/src/features/workbench/BuildStatus.tsx:30-47`
- **Category:** correctness
- **Evidence:** \`useSilentScopes\` relies only on \`activity.lastActivityAt\` from the loaded task. After the single reload, the silence key is marked as checked and the warning shows. If the agent then resumes, for example after the machine wakes, \`filtersForEvent\` returns \`\[\]\` for \`agent-cli-event\`, so the task is not reloaded and \`lastActivityAt\` and the key do not change. The page keeps saying "No output from T01 for 5 minutes" while the Runs dock streams output. This lasts until the next phase change, another task event or a resync, which can take many minutes in a long build phase. The spec says stale data must cause no false warning. The browser already receives these output events in \`liveEventsStore\`, but the warning ignores them.
- **Suggested fix:** Combine the server's \`lastActivityAt\` with the time of the last output event for the same \`agentRunId\`, kept in the live events store, and use the later one in \`isSilent\`. This needs no request. Add a test in which output after the warning removes it without a task reload.

### `T09-build-01-code-review-review-01-F02` MODERATE: "Review protected files" leads nowhere for a paused wave fix

- **Where:** `web/src/features/workbench/TaskWorkspace.tsx:528-535`
- **Category:** missing-behavior
- **Evidence:** The new acknowledge support for \`W&lt;N&gt;\` can only be reached from the \`CleanupWarning\` box, which needs \`state.cleanup\`. The engine sets that only while the task is ready to merge. When a normal wave fix, or a fix after a landed clean-up, pauses with \`protected-path\`, \`implementation.pause.scopeId\` is \`W&lt;N&gt;\`. The \`ack-protected-paths\` branch of \`handleNextAction\` searches only \`implementation.subtasks\`, finds nothing and calls \`openBoard()\`. The Wave Board shows the pause reason but has no action for the wave's \`unacknowledgedProtectedPaths\`. The user has to use the CLI, although the sheet, \`wavePaths\` and the server route already support this scope.
- **Suggested fix:** In the \`ack-protected-paths\` case, first check whether \`implementation.pause?.scopeId\` matches \`W&lt;N&gt;\` and \`wavePaths\` returns open paths. If so, call \`setAcknowledging({ kind: 'protected-paths', subtaskId: scopeId })\`. Add a test for a wave pause.

### `T09-build-01-code-review-review-01-F03` MINOR: "As configured" can name the wrong agent when the dialog is opened again

- **Where:** `web/src/features/workbench/sheets/ImplementSheet.tsx:84-91`
- **Category:** correctness
- **Evidence:** \`configured\` is reset to null whenever \`open\` changes, and is set again only when \`preview\`, \`builder\` or \`defaultBuilder\` changes. For the scope \`{}\` (all remaining subtasks), the preview parameters are the same with the dialog closed and open, so the mounted query observer keeps its data. After closing and reopening with no builder chosen, a refetch with equal content keeps the same object through React Query's structural sharing. The second effect does not run, and the label falls back to \`builder.agent\`. With wave or subtask overrides, it then names only the default agent, while the builders list above shows others.
- **Suggested fix:** Compute the label during render when no builder is chosen: \`!builder &amp;&amp; preview ? configuredBuilderLabel(preview.builders, defaultBuilder) : configured ?? fallback\`. Keep the stored value only for the time after a builder was chosen. Alternatively, add \`open\` to the dependencies of the second effect.

## Notes

- The browser test for silence checks that at least two loads happened and that no more follow, but not that the reload came before the warning. The unit test of \`checkSilence\` covers that it waits for the answer.
- The browser tests for the clean-up and the silent build use a hand-made task state, so they do not prove that the real server fills these fields. I compared the field names and conditions with \`src/engine/implementation/state.ts\`, \`src/engine/implementation/activity.ts\` and \`src/server/implementationRoutes.ts\`, and they match.
