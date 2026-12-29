# Code review `review-01` of `T09`: changes requested

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-01`
- **Tree:** `51ff024170a81940742f3fd81978b7057667513f`
- This review ran on the machine itself, without a sandbox.

## Summary

Not approved: two MAJOR defects. I read the new model and tab code, the layering module, the save/load validation and the added tests; I did not run anything. Default switching, rename across references, blocked removal, GitHub mapping, issue prefixing and project-only card hiding match the spec. However: (1) typing a space in a workflow description is impossible, because the text is trimmed on every keystroke; (2) when a named default workflow overrides a slot, the project tabs show the workflow's values as the project's, and an edit there overwrites the project's own settings with them. There are also one MODERATE and two MINOR findings.

## Findings

### `T09-build-01-code-review-review-01-F01` MAJOR: The workflow description field swallows spaces while typing

- **Where:** `web/src/model/workflowSettings.ts:324-331`
- **Category:** correctness
- **Evidence:** The description input in WorkflowsTab.tsx (814-827) is controlled by \`selectedDef.description\` and calls \`updateWorkflowMeta(raw, name, { description: e.target.value })\` on every change. \`updateWorkflowMeta\` (workflowSettings.ts:324-327) stores \`patch.description?.trim()\`. After typing \`New \`, the draft holds \`New\`, so React resets the input to \`New\`. The next key gives \`Newf\`, so typing \`New features\` produces \`Newfeatures\`. A multi-word description cannot be typed normally in the edit form. The unit test only covers an empty description, so it does not catch this.
- **Suggested fix:** Store the text as typed in \`updateWorkflowMeta\` and delete the key only when the text is empty or blank. Alternatively, keep local input state and trim on blur. Add a test that a description with a trailing space survives one update.

### `T09-build-01-code-review-review-01-F02` MAJOR: Project tabs edit the default workflow's values and write them over the project's own slots

- **Where:** `web/src/features/settings/SettingsView.tsx:130-133`
- **Category:** data-loss
- **Evidence:** SettingsView passes \`computePreviewEffective(rawDraft, presets)\` to all project tabs. With a named default this is the config after the workflow's own slots were laid on top (\`flattenWorkflow\`: \`wfVal !== undefined ? wfVal : projVal\`). The tabs use it as the editable value and write to the project's raw config. Example: project \`planning.proposals.agents: \['a'\]\`, default workflow \`feature\` with \`\['b','c'\]\`. PlanningTab shows b and c. Clicking d calls \`updateSlot('proposals', { agents: \['b','c','d'\] })\`, which destroys the project's \`\['a'\]\`, and the display does not change because the workflow still wins. PassesTab \`setPasses\` does the same with the whole pass list. In AgentsTab, if \`feature\` defines its own \`agents\`, the project's agents are not shown at all. Editing an agent that exists only in the workflow writes \`{ ...undefined, ...patch }\`, such as \`{ model: 'x' }\`, into \`raw.agents\`, which is an invalid entry. If \`raw.agents\` is absent, the workflow's agents are copied into the project. Removal checks in AgentsTab also use the workflow's references, although such a workflow does not depend on the project's agents. This is exactly the state that the new 'Overridden by default workflow' mark describes, and this subtask makes named defaults selectable in the UI. The mark is shown, but the project value beneath it cannot be seen or safely edited.
- **Suggested fix:** Give the project tabs a preview without the default workflow's own slots: resolve the raw config with \`defaultWorkflow\` removed and \`preset\` set to that workflow's \`extends\`. Keep the full preview only where the final result is meant. Put this in a pure helper and test that editing an overridden planning, passes, agents or integration slot starts from the project's value and never copies workflow values into the project.

### `T09-build-01-code-review-review-01-F03` MODERATE: Any workflow edit silently drops unknown implementation keys

- **Where:** `web/src/model/workflowSettings.ts:473-493`
- **Category:** contract
- **Evidence:** \`applyWorkflowEditorRaw\` rebuilds \`target.implementation\` from the allow-list alone (473-490) and reduces \`integration\` to \`reviewWaves\`. It runs for every section, so toggling a planner in the Planning section also deletes unrelated keys under \`workflows.&lt;name&gt;.implementation\`, for example a misspelled \`check\`, a \`sandbox\` block or \`integration.branchPrefix\` entered in the JSON tab. The spec says 'Never drop unknown keys from the draft', and the function's own comment claims to preserve unknown keys. The user loses the text without seeing the server's validation error for it. The impact is limited, because the strict schema would refuse to save such keys.
- **Suggested fix:** Start from the workflow's existing \`implementation\` object and change only the allowed slots, leaving other keys in place. The editor should avoid writing project-only keys instead of the apply step deleting them. Add a test with an unknown implementation key and an edit in the planning section.

### `T09-build-01-code-review-review-01-F04` MINOR: Editor state carries over when another workflow is selected

- **Where:** `web/src/features/settings/WorkflowsTab.tsx:835-928`
- **Category:** correctness
- **Evidence:** The scoped PlanningTab, PassesTab, ImplementationTab and AgentsTab are rendered without a \`key\` for the selected workflow. Their local state survives a change of selection. For example, AgentsTab's \`blockedRemove\` message ('Cannot remove X, still referenced by ...') and a half-entered new agent from workflow A are still shown for workflow B, where they may be wrong.
- **Suggested fix:** Set \`key={effectiveSelected}\` on the wrapper of the slot editors so that they remount for each workflow.

### `T09-build-01-code-review-review-01-F05` MINOR: The reviewWaves-only test does not exercise ImplementationTab's write path

- **Where:** `web/src/features/settings/ImplementationTab.tsx:836-843`
- **Category:** tests
- **Evidence:** The spec asks for a test that ImplementationTab in workflow scope has 'only \`reviewWaves\` in the written object'. The test renders static markup with \`onChangeRaw: noop\` and then calls \`applyWorkflowEditorRaw\` with a hand-written \`{ reviewWaves: 'every' }\`. The tab's \`setWorkflowReviewWaves\` is never called. If the tab went back to \`setIntegration\`, which writes the whole slot, this test would still pass.
- **Suggested fix:** Move the workflow-scope write into a pure exported function that the tab uses, and test its output directly, or trigger the select's change handler in the test and check the object passed to \`onChangeRaw\`.

## Notes

- \`resetWorkflowSlot\` is used only by its test. The UI resets slots through \`resetRawSlot\` and \`applyWorkflowEditorRaw\`.
- If the task list has not loaded or failed to load, the rename, removal and default-change panels show no affected tasks. A short 'task list not available' note would avoid a false impression.
