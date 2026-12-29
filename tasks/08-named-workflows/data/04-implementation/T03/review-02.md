# Code review `review-02` of `T03`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-02`
- **Tree:** `6437ced182bfc57cf9b794c40720b83680ba0a9d`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved with no findings, based on reading the code; I did not run the tests. - \*\*Rubric identity:\*\* \`evaluatePassProvenance\` filters reviews by \`(passId, rubric)\` for the exact SHA, for provenance and for the latest review. The causing review must match the configured pass's rubric. \`findLastFullyVerifiedSha\` follows from the same function, and the \`runMaster\` loop stays consistent with it. - \*\*Preview and effects:\*\* \`computeWorkflowChange\` is synchronous and compares passes by \`(id, rubric)\`. It handles a missing old workflow, and its token covers both choices, both configs, the plan, ledger, reviews, approval and effects. - \*\*Applying the change:\*\* \`setTaskWorkflow\` reloads config, manifest and live runs under one \`task.lock\`, compares the token before any write, and never takes the landing lock. It emits \`task-updated\` after the write. - \*\*GitHub tasks:\*\* both methods delegate to the worktree engine and resolve definitions through \`configRoot\`. - \*\*Refusals:\*\* live runs, closed tasks, unknown or unavailable targets, and existing or corrupt implementation records are all refused. - \*\*Races:\*\* \`runApprove\`, \`runSplit\` and \`runMaster\` pass \`expectedWorkflow\` to the lease, so a workflow change that lands first makes them refuse. - \*\*Ledger:\*\* the earlier MAJOR finding is fixed. Withdrawal now depends on whether any approval record exists, not on whether it matches the plan on disk. A regression test covers restoring the old plan text. - \*\*Tests:\*\* they cover the cases listed in the spec and would fail without the new behaviour.

## Findings

None.

## Notes

- When the old workflow is missing, the note 'The existing split did not know the configured hot files' is shown for any split task whose new workflow builds. The deleted workflow may have built too, so the note can be wrong. It is only advisory.
- If \`git.autoCommit\` is on and a commit hook fails, \`setTaskWorkflow\` rejects although the change is already saved and \`task-updated\` was emitted. A test asserts this. T05 and T06 should not present that error as 'nothing changed'.
- The race test runs both orders one after the other instead of truly concurrently. That is acceptable, because both sides are serialized by \`task.lock\`.
