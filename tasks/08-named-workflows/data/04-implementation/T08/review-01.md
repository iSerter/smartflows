# Code review `review-01` of `T08`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-01`
- **Tree:** `a3b9f2d97e2b55ed7f0fd0a6b8fa58f3b5b29b76`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no blocker or major findings. I read the full diff and the surrounding client files, plus the server and engine code it talks to (preview, set-workflow, TaskOperations, workflowIssue). Verified: - \*\*Start request:\*\* the form, the Home list and the task page all start planning with no payload. - \*\*Task creation:\*\* the form sends \`workflow\` as a name or null. - \*\*deriveNextAction:\*\* the new branch sits after closed tasks and before CONFLICT, and is silent during live runs, including a lone \`plan\` lease. The existing order tests are unchanged. - \*\*needsAttention:\*\* it replaces all three badge lookups. - \*\*\`plan\` lease:\*\* it is excluded from the next-action count, dock, panel and top bar, but still counts as live. - \*\*Change sheet:\*\* it submits through the action guard with both tokens. After a stale token it loads the preview again and asks again. - \*\*Shared client files:\*\* router.ts and api.ts match the server's routes and wire types. I ran no tests myself; the recorded typecheck and unit test results passed. The main weakness is that the form's run-count confirmation fails open while the server preview is loading or has failed. Two smaller gaps concern the 'differs from default' notice and one retry path.

## Findings

### `T08-build-01-code-review-review-01-F01` MODERATE: New Task form skips the run-count confirmation while the preview is loading or has failed

- **Where:** `web/src/features/workbench/sheets/BatchPreviewBox.tsx:43-66`
- **Category:** correctness
- **Evidence:** NewTaskSheet no longer passes \`clientEstimateRuns\`, so \`useActionPreview\` returns \`totalRuns = null\` until the server answers. \`requiresConfirmation\` is then \`preview?.requiresConfirmation ?? (totalRuns !== null &amp;&amp; totalRuns &gt; threshold)\`, which is false, so \`needsConfirmation\` is false and 'Create &amp; start planning' is enabled. The slug and workflow are part of the preview key, so every slug keystroke or workflow change clears the preview for the 200 ms debounce plus the request, which also awaits \`registry.detectAll()\`. If the preview fails, the box shows 'unavailable' and the button stays enabled for good. The server does not enforce \`safety.confirmBatchAboveRuns\` when an action starts: a search of src finds it only in the preview calculation and the CLI prompt. Selecting a workflow above the threshold and clicking promptly therefore starts the batch without the confirmation. Before this change the client estimate covered this window, as the removed comment said: 'Decides about the confirmation until the server's preview arrives'. This is not rated MAJOR because the task page's start button has no such confirmation either.
- **Suggested fix:** Without a client estimate, treat an unknown count as not yet confirmable. For example, expose \`pending: enabled &amp;&amp; totalRuns === null &amp;&amp; !error\` from \`useActionPreview\` and disable the primary button while it is true. When the preview has failed, require an explicit confirmation such as 'run count unknown', or block the start until a retry succeeds. Keep 'Create brief only' enabled. Put the decision in a pure function and test the loading, failed and above-threshold cases.

### `T08-build-01-code-review-review-01-F02` MINOR: The 'differs from project default' notice misses differences outside the catalog summary

- **Where:** `web/src/model/workflowModel.ts:114-129`
- **Category:** contract
- **Evidence:** \`namedDefaultDiffersFromProject\` compares only the catalog summaries: Clarify on/off, planners, reviews, pass lists and builds. The engine compares the complete resolved configs for the same question (\`stableStringify(toResolved.config) !== stableStringify(projectResolved.config)\` in src/engine/workflowChange.ts:298-306). If a project overrides only \`planning.synthesis\` at the top level, such as another synthesis agent or \`allowAutoApproveForSplit\`, the two results differ. The change sheet then shows the note, but the New Task form says nothing. The plan asks that the form say so whenever the results differ.
- **Suggested fix:** The wire catalog does not carry enough data to detect this in the browser. Either have the server add a flag to the catalog entry, computed from the full configs, in a follow-up to the subtask that owns it, or always tell the user, when the named default is selected, that top-level process overrides do not apply.

### `T08-build-01-code-review-review-01-F03` MINOR: After the task was created, 'Open the task' is enabled but refuses if the workflow became unavailable

- **Where:** `web/src/features/home/NewTaskSheet.tsx:129-134`
- **Category:** correctness
- **Evidence:** The footer buttons use \`(!created &amp;&amp; !selectedAvailable)\`, so they stay enabled once the task exists. \`handleSubmit\` checks \`!selectedAvailable\` without looking at \`created\` and returns early with an error. Suppose the task was created, the start failed, and the config is loaded again with the selected entry now unavailable. 'Open the task' then shows only the unavailable message, although opening needs no workflow. The select is disabled in that state, so the user cannot change it and has to cancel and find the task in the list.
- **Suggested fix:** Use the same condition in \`handleSubmit\` as in the buttons: \`if (!created &amp;&amp; !selectedAvailable)\`. Opening the task then works, and a retried start gets the server's own message.

## Notes

- In taskPresentation.ts the precedence comment ('Deterministic System-1 next action derivation') sits above \`watchRuns\`, not above \`deriveNextAction\`. The misplacement is older than this diff.
- On Home, the 'Change workflow' button opens the task page but not the change sheet, so the user has to click the action again there. The spec only asks for handling in TaskWorkspace.
- BatchPreviewBox shows the label 'server preview' while the count is still 'calculating…' or 'unavailable'.
