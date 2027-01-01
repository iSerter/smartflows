# T07: New Task form: server flag, open a created task and vanished workflows

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `web/src/features/home/NewTaskSheet.tsx`, `web/src/model/workflowModel.ts`, `web/src/model/workflowModel.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test web/src/model/workflowModel.test.ts web/src/guards.test.ts`

---

# T07: New Task form (finding #8 and the browser part of #7)

Master Plan sections: "New Task form (#8)", "Difference from the project default (#7)", the #8 row of "Edge Cases & Failure Modes", and rows 7 and 8 of "Test matrix". The browser test for #8 belongs to T08.

## #7 Use the server's flag

- The hint in `NewTaskSheet.tsx` appears only if the selected entry has `differsFromProject === true` (added to `WorkflowCatalogEntryWire` by T01). An absent flag means no hint.
- Remove `workflowSummariesEqual`, the browser's own `namedDefaultDiffersFromProject` and helpers that become unused, such as `stringArrayEqual`. Do not keep a fallback comparison.

## #8 Availability

Put the decision into a small pure function in `workflowModel.ts`, so that it can be tested without a browser. It takes the catalog and the selected value, and returns whether the workflow is available and, if not, the reason.

- An entry in the catalog: use its `available` and `unavailableReason`.
- No entry and a **named** choice: unavailable. The reason says that the workflow is no longer defined in `smartflows.json`.
- No entry and `choice === null`: available. A catalog that is empty or still loading must not mark the preselected "Project default" as unavailable.

In `NewTaskSheet.tsx`:

- `handleSubmit` refuses only if `(!created || sendToPlanning) && !selectedAvailable`, with the reason from the function.
- "Open the task" works as soon as the task exists. "Create brief only" still needs an available workflow.
- "Start planning" and "Create & start planning" are disabled while the workflow is unavailable, also for a created task.
- Show the reason for a vanished workflow as well. Today the whole summary block needs `selectedEntry`, so a missing entry shows nothing. The workflow select should keep showing the name that was picked, although the catalog no longer lists it.
- The run preview stays off while the workflow is unavailable.

## Tests (`workflowModel.test.ts`)

- Replace the tests of the removed comparison. Two entries have equal summaries and only the flag differs: the form's decision follows the flag. No flag: no hint.
- Availability: available entry, unavailable entry with its reason, vanished named workflow, and `Project default` with an empty catalog.

## Acceptance criteria

- `workflowSummariesEqual` no longer appears anywhere in the repository's source.
- `web/src/guards.test.ts` stays green.
- No redesign of the form.
