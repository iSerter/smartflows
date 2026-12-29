# Code review `review-02` of `T09`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-02`
- **Tree:** `e99f594b0bfb7c6fe61bec463d0ffb6082b8a943`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no BLOCKER or MAJOR findings, two MODERATE ones. I read the changed settings components, the model functions, the workflow and implementation settings tests, and the shared layering, schema and save-validation code they depend on. I ran no tests. Checked and correct: - Default, rename, remove and duplicate operations and name validation match the schema. - Workflow-scoped edits write only allowed keys, and only \`reviewWaves\` for \`integration\`. - \`github.preset\` accepts only built-in names, so leaving it out of rename and removal is correct. \`github.workflow\` replaces it without leaving two values. - Only owned paths are changed. Both ledger fixes hold. The description field keeps spaces while typing, and the project tabs now use a preview without the default workflow's own slots. The two findings concern an agent-reference case for named defaults, and unknown agents that the reused editors do not show.

## Findings

### `T09-build-02-code-review-review-02-F01` MODERATE: Agent removal never checks the config that the default workflow really gives to tasks that follow the project

- **Where:** `web/src/model/settingsModel.ts:661-681`
- **Category:** correctness
- **Evidence:** \`findAgentReferences\` combines two views: the project preview without the default workflow's slots (SettingsView passes \`computeProjectPreviewEffective\`), and each workflow resolved as a named choice (\`computePreviewEffective(raw, presets, wfName)\`), which ignores the project's process slots. Tasks that follow a named default use a third combination: project process slots plus the default workflow's own slots. Missed reference: the project sets \`implementation.codeReviewPasses\` with reviewer \`x\` and does not enable builds. The default workflow \`feature\` sets \`implementation.enabled: true\` and does not define its own \`agents\`. The project preview has \`enabled: false\`, so \`collectAgentReferences\` skips implementation. The named view of \`feature\` takes the preset's passes, so \`x\` is not found. AgentsTab removes \`x\`, and \`resolveEffectiveConfig\` then refuses the save because the merged config references an unknown agent. False block: if the default workflow overrides \`planning.proposals\`, an agent used only by the base preset's proposals still blocks removal as \`planning.proposals.agents\`, although no resolved config uses it. The server refuses the bad save, so nothing is lost, but the tab does not block an agent that is needed.
- **Suggested fix:** In project scope with a named default, also collect references from \`computePreviewEffective(raw, presets, null)\` when the default workflow does not define its own \`agents\`, and remove duplicates. Consider using that view instead of the stripped preview for the unprefixed references. Add a test with project review passes and \`enabled\` set only by the default workflow.

### `T09-build-02-code-review-review-02-F02` MODERATE: An unknown agent in a broken workflow is not shown in the reused planning and passes editors and cannot be removed there

- **Where:** `web/src/features/settings/PlanningTab.tsx:129-197`
- **Category:** usability
- **Evidence:** The spec says broken entries stay visible so that they can be repaired, and the plan's main example of a broken workflow is an unknown agent in \`workflows.bugfix.planning.proposals.agents\`. WorkflowsTab shows the reason, but the reused editors only render agents that exist. PlanningTab's proposal buttons iterate over \`agentIds\`, while \`cur\` still contains the unknown ID. With \`agents: \['ghost'\]\`, clicking \`a\` writes \`\['ghost', 'a'\]\`. The workflow stays broken, and \`ghost\` has no button to remove it. The Clarify, synthesizer and decomposer selects have no option for the unknown value, so the browser shows the first agent as if it were selected, and picking that one fires no change event. PassesTab's explicit reviewers have the same problem. This state is reachable in the new UI: resetting a workflow's own \`agents\` slot has no reference check, so slots that use workflow-only agents become broken. Resetting the affected slot or using the JSON tab are the only clean repairs. \`BuilderSelect\` in ImplementationTab already handles this case with a \`(not defined)\` option.
- **Suggested fix:** In PlanningTab and PassesTab, also render selected IDs that are missing from \`agentIds\`, marked \`(not defined)\`: as removable buttons for lists and as an extra option for selects, as \`BuilderSelect\` does. Add a render test with an unknown agent.

## Notes

- If the task list has not loaded or failed to load, \`loadedTasks\` is empty, so rename, removal and default changes show no affected tasks. A short 'task list not available' note would avoid a false all-clear.
- \`hasMalformedSelected\` checks only \`extends\`. A wrong type typed in the JSON tab, such as a string for a workflow's \`planning.masterReviewPasses\`, makes \`computePreviewEffective\` throw when the Workflows tab renders. Project-level values already had this weakness, and the server refuses such a file on load and save.
- Confirming Duplicate for a workflow entry that is not an object does nothing and shows no message, because the error from \`duplicateWorkflow\` is ignored.
