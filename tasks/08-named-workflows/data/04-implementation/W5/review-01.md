# Integration review `review-01` of `W5`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `agy-gemini-medium`
- **Tree:** `b6813087acad37ac9f399089bc1ae7f7e3cb8cf2`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved Wave 5 integration (T09: Web Settings Workflows tab, scoped implementation settings, and GitHub mapping) on top of Waves 1–4. Verified shared contracts across the stack: \`web/src/lib/router.ts\` (\`tab: 'workflows'\`) and \`web/src/api.ts\` (\`WorkflowCatalogEntryWire\`, \`TaskSummaryItem.workflow\`, \`/api/config\` catalog) are wired cleanly without modifying either file; \`WorkflowsTab\`, \`ImplementationTab\` (workflow scope writing only \`integration.reviewWaves\`), \`AgentsTab\` (\`findAgentReferences\` across inheriting workflows), \`PlanningTab\`, \`PassesTab\`, \`GitHubTab\` (\`github.workflow\` / \`github.preset\` / \`github.workflowLabels\`), and \`SettingsView\` (Default workflow header, \`computeProjectPreviewEffective\`, affected open-task warnings, and server validation issue routing) align with \`src/schemas/config.ts\`, \`src/schemas/workflowLayers.ts\`, \`src/schemas/githubSafety.ts\`, \`src/engine/configLoader.ts\`, and \`src/server/errors.ts\`. Boundaries are respected (\`web/e2e/\`, \`router.ts\`, \`api.ts\`, and protected files untouched), deterministic checks (\`pnpm typecheck\` and all 1668 tests) passed, and Wave 6 (T10) can build directly on this state. Zero BLOCKER or MAJOR findings.

## Findings

### `W5-integration-review-review-01-F01` MINOR: WorkflowsTab fallback selection can pick an unknown defaultWorkflow name

- **Where:** `web/src/features/settings/WorkflowsTab.tsx:108-111`
- **Category:** edge-case
- **Evidence:** When \`projectWorkflowNames\` is empty and \`raw.defaultWorkflow\` points to an unknown name (for example, edited in Raw JSON), \`effectiveSelected\` falls back to \`currentDefault\`, which is neither in \`projectWorkflowNames\` nor in \`presetNames\`. The header then renders Rename/Remove/Duplicate buttons for a non-existent workflow whose confirm handlers silently return without feedback when the pure helpers return \`{ ok: false }\`.
- **Suggested fix:** Only fall back to \`currentDefault\` when it is present in \`projectWorkflowNames\` or \`presetNames\`, otherwise fall back to \`presetNames\[0\] ?? 'plan-standard'\`.

## Notes

- src/engine/implementation/scheduler.test.ts includes a 3-line test-only flake fix sorting parallel wave-1 landings (T02/T03); it is unrelated to T09 but benign and keeps the test suite deterministic.
- When a workflow has an unknown agent in \`planning.proposals.agents\` or explicit \`masterReviewPasses\` reviewers, the slot's Reset button restores a valid state in the visual UI, though individual unknown agent IDs are not rendered as removable toggle chips in PlanningTab/PassesTab (pre-existing behavior).
