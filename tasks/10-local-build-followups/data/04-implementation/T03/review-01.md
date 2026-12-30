# Code review `review-01` of `T03`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `1af913ea294ee65c2684b372ede7790bd7f06f9d`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: the diff delivers what the T03 spec asks for, with no BLOCKER or MAJOR findings. I read the changed code in its surroundings: \`runSplit\`, \`applyAmendSplit\`, both split prompts, the builder prompt, the schemas, \`findAgentSettingsPaths\` and the approval and review hash handling. \`manualWork\` is saved on a new split and merged by path on an amended one, and old graphs without the list work. Notes come only from reviews whose target hash equals \`approval.approvedSha256\`. They are fenced, limited to 12,000 characters and left out when empty. The agent settings warning covers both kinds of split through the existing task event. The new tests exercise these behaviours, and no existing assertion was weakened. Two non-blocking prompt problems remain: the amend prompt does not show the saved manual work that its answer can overwrite, and sizing rule 6 contradicts the manual work rule. I did not run the tests, because this review is read-only.

## Findings

### `T03-build-01-code-review-review-01-F01` MODERATE: The amend prompt does not show the saved manualWork list that its answer overwrites

- **Where:** `src/engine/rubrics.ts:400-406`
- **Category:** correctness
- **Evidence:** \`buildAmendSplitPrompt\` fences only \`params.currentGraph.subtasks\`, and its \`currentGraph\` type is \`Pick&lt;TaskGraphArtifact, 'subtasks' \| 'sizing'&gt;\`. The decomposer therefore never sees the existing \`manualWork\`, and the prompt does not explain that returned entries replace saved ones by path and omitted ones are kept. \`applyAmendSplit\` then replaces the whole entry for a returned path. Example: the saved entry for \`.mcp.json\` says 'Add server A', and the revised plan also needs server B. The model returns \`.mcp.json\` with 'Add server B', and the instruction for server A is lost without notice. The plan wants the merge to ensure that 'nothing disappears silently'.
- **Suggested fix:** Add \`manualWork\` to the \`currentGraph\` Pick. When the list is not empty, include it as a fenced section and state the merge rule: an entry with the same path replaces the saved one, so it must contain the complete instructions, and omitted entries are kept. Add a prompt test. \`runSplit\` already passes the full graph.

### `T03-build-01-code-review-review-01-F02` MINOR: Sizing rule 6 contradicts the new manualWork rule

- **Where:** `src/engine/rubrics.ts:299-307`
- **Category:** contract
- **Evidence:** Rule 6 in \`subtaskSizingRules()\` still says 'Every deliverable must belong to a subtask.' Line 307 of the same prompt says that needed changes to agent settings go into \`manualWork\`, 'not into a subtask'. When the plan has such a file as a deliverable, the model gets two opposite absolute instructions. If it follows rule 6, it creates the unbuildable subtask that this change is meant to prevent.
- **Suggested fix:** Add the exception to rule 6, for example: 'Every deliverable must belong to a subtask, except changes that go into \`manualWork\`.'

## Notes

- If one answer contains two \`manualWork\` entries with the same path, \`applyAmendSplit\` keeps only the last one, while a new split saves both. A later amend then collapses those saved duplicates. Asking for one entry per path in the prompt would avoid this.
- The agent settings warning is tested only for a new split. The amended split uses the same code after the branch, so the risk is low.
- The object literal pushed to \`manifest.masterReviews\` in the new \`engine.test.ts\` test is indented incorrectly.
