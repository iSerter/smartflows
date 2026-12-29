# Code review `review-01` of `T03`: changes requested

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-01`
- **Tree:** `d46f18c3344a6ed0413245618892c9cab6fd87f1`
- This review ran on the machine itself, without a sandbox.

## Summary

Not approved: one MAJOR and one MODERATE finding. The MAJOR one is that a workflow change leaves a human approval in the manifest when the plan on disk currently differs from the approved text. Restoring that text makes the approval valid again under the stricter workflow, although its new review pass is still open. By reading the code, I checked these parts and found them consistent with the plan: - Rubric matching for exact SHA, provenance, the causing pass and \`latest\`. - The synchronous recompute and token comparison under \`task.lock\`. - The refusal rules, worktree delegation and \`configRoot\` resolution. - The lease check against starting commands. - Handling of a missing old workflow. The new tests cover the listed scenarios, but not an approval whose SHA differs from the plan on disk. I did not run any tests.

## Findings

### `T03-build-01-code-review-review-01-F01` MAJOR: An approval that does not match the current plan text survives the change and becomes valid again later

- **Where:** `src/engine/workflowChange.ts:259-265`
- **Category:** approval-bypass
- **Evidence:** \`approvalWithdrawn\` is \`hasActiveApproval &amp;&amp; passesBecomingOpen.length &gt; 0\`, and \`hasActiveApproval\` requires \`manifest.approval.approvedSha256 === diskMasterSha256\`. \`setTaskWorkflow\` removes \`manifest.approval\` only when \`approvalWithdrawn\` is true. No other engine code clears the approval; \`saveHumanMasterPlanEdit\` keeps it. Failure sequence: 1. Under \`plan-standard\`, a human approves plan text A (sufficiency verified), and the plan is split. 2. The human edits the plan to text B, in the IDE or the UI. The approval for A stays in the manifest but does not match the disk. 3. The task changes to a workflow that adds the \`security\` pass. The preview lists \`security\` as becoming open but reports \`approvalWithdrawn: false\`, and the record is kept. 4. The human undoes the edit, so the disk holds A again. \`evaluateTaskState\` then reports the plan as approved. \`requireApprovedGraph\` compares only the approval status and SHA (preflight.ts:63), and the task graph also matches A. The build can start under the new workflow although \`security\` never ran and no human approved under it. The approval rule in the plan and spec has no exception for an approval that currently does not match the disk: it is withdrawn if the new workflow has an unverified pass that was not already open.
- **Suggested fix:** Decide the withdrawal from the presence of the record: \`approvalWithdrawn = Boolean(manifest.approval) &amp;&amp; passesBecomingOpen.length &gt; 0\`. Keep \`hasActiveApproval\` only for the wording of notes if needed. Add a test that approves text A, edits to B, changes to a workflow with an extra pass, restores A, and expects no approval and a refusal from \`requireApprovedGraph\`.

### `T03-build-01-code-review-review-01-F02` MODERATE: A failed auto-commit reports the change as failed after it was written, and skips \`task-updated\`

- **Where:** `src/engine/workflows.ts:585-594`
- **Category:** error-handling
- **Evidence:** \`setTaskWorkflow\` saves the manifest inside the lock, then calls \`autoCommitTask\`, and only then emits \`task-updated\`. With \`git.autoCommit\` enabled, \`maybeAutoCommitTask\` throws when a rebase is in progress or when a git hook fails (gitPolicy.ts:196-203). The method then rejects with a plain \`Error\` although the workflow was changed and the approval possibly removed. No event is sent, so open pages keep showing the old workflow and approval. A retry with the same token is refused as stale. The spec requires \`task-updated\` after the write.
- **Suggested fix:** Emit \`task-updated\` directly after the locked write, before the auto-commit. Also consider not letting a commit failure reject a change that has already been applied, or report it separately. Add a test with \`autoCommit: true\` and a failing commit hook.

## Notes

- \`passesStayingVerified\` contains every pass that is verified under the new workflow, including one that was absent or open under the old one. T05 and T08 should word their output accordingly.
- When the old workflow is missing, the hot-files note is shown whenever the new workflow builds, although the old split may have known the hot files.
