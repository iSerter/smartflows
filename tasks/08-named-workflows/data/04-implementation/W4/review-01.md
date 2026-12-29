# Integration review `review-01` of `W4`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-01`
- **Tree:** `a3b9f2d97e2b55ed7f0fd0a6b8fa58f3b5b29b76`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved wave 4 integration review (T08). Verified cross-layer alignment between \`src/server/app.ts\`, \`src/server/errors.ts\`, \`src/server/operations.ts\`, \`src/schemas/wireTypes.ts\`, and the web client (\`web/src/api.ts\`, \`web/src/lib/router.ts\`, \`web/src/model/workflowModel.ts\`, \`web/src/model/taskPresentation.ts\`, \`web/src/state/actions.ts\`, \`web/src/state/liveEvents.ts\`, \`web/src/state/projectData.ts\`, and UI components). Shared client additions in \`router.ts\` (\`workflows\` settings tab) and \`api.ts\` (catalog responses on config GET/PUT, \`workflow\` on task list/detail/create, \`workflow\` on batch preview, workflow change preview/set endpoints, and \`UNKNOWN\_WORKFLOW\` \`validNames\` surfacing) match the server contracts and cover T09 (Settings) requirements. \`NewTaskSheet\` and \`TaskWorkspace\` send the identical empty \`plan\` start payload through \`useTaskAction\`, \`ChangeWorkflowSheet\` handles preview tokens and \`WORKFLOW\_CHANGE\_STALE\_TOKEN\`/\`STALE\_ACTIVITY\` refresh cleanly, \`needsAttention\` and \`deriveNextAction\` integrate \`workflowIssue\` without altering existing priority order, and the \`plan\` lease is excluded from displayed agent run counts while remaining treated as a live run. Only one minor closed-task UI consistency finding was noted in \`InfoTab.tsx\`.

## Findings

### `W4-build-01-integration-review-review-01-F01` MINOR: InfoTab displays missing-workflow banner on closed tasks

- **Where:** `web/src/features/workbench/inspector/InfoTab.tsx:47-146`
- **Category:** integration-contract
- **Evidence:** \`src/engine/state.ts\` still attaches \`workflowIssue\` to \`EvaluatedTaskState\` for \`COMPLETED\` and \`CANCELLED\` tasks (gating only \`activeWorkflowIssue\`). \`HomeView\`, \`Sidebar\`, and \`deriveNextAction\` all gate on \`hasActiveWorkflowIssue(state)\`, which suppresses closed tasks, whereas \`InfoTab\` reads \`detail.state.workflowIssue\` directly and renders the red "Missing workflow" pill, danger banner, and (when \`canChange\` is false) "Open Workflow Settings" button on closed tasks, alongside "Reopen the task before changing its workflow." This conflicts slightly with the Master Plan edge-case rule that for a closed task the issue appears only after reopening.
- **Suggested fix:** Suppress the missing-workflow pill and danger callout in \`InfoTab.tsx\` when \`detail.state.badge === 'COMPLETED' \|\| detail.state.badge === 'CANCELLED'\` (e.g., \`const isClosed = detail.state.badge === 'COMPLETED' \|\| detail.state.badge === 'CANCELLED'; const workflowIssue = isClosed ? undefined : detail.state.workflowIssue\`), keeping the rest of the workflow card and disabled Change button intact.

## Notes

- In \`web/src/features/home/HomeView.tsx\` (lines 130-141 and 489-496), the ghost button labeled "Open" in the All tasks list delegates to \`handleCardCta(item)\`, so for a task whose next action is \`restore-workflow\` clicking "Open" navigates to Settings → Workflows instead of opening the task (the task slug button still opens the task directly; this follows the pre-existing pattern of that button).
- In \`web/src/model/workflowModel.ts\` (\`namedDefaultDiffersFromProject\`), difference detection compares the resolved \`WorkflowSummaryWire\` fields returned by the catalog endpoint rather than full effective configs (as the CLI and \`workflowChange.ts\` do). This matches what \`/api/config\` exposes in \`WorkflowCatalogEntryWire\` without changing server contracts, though overrides outside \`WorkflowSummaryWire\` (such as \`synthesizer\` or \`reviewWaves\`) will not trigger the inline form hint.
