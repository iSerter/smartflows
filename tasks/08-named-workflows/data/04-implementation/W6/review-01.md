# Integration review `review-01` of `W6`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `claude-sonnet`
- **Tree:** `2bda1b902947b823577d1f89741123fad9f228ee`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved for human merge with one MODERATE non-blocking finding (W6-integration-review-F01). Verified Wave 6 deliverables (web/e2e/workflows.e2e.ts, updated web/e2e/forms.e2e.ts, WorkflowsTab initial selection fix via resolveSelectedWorkflow with unit tests, SettingsView pluralization fix, README.md, quickstart.md, architecture.md, github-automation.md, implementation-factory.md, and CHANGELOG.md) and audited the full integrated feature end-to-end against the Master Plan across schemas, workflowLayers.ts, presets/catalog, engine accessors/leases/change tokens, CLI, server routes/error codes, GitHub intake/label attribution, and Web UI. Shared contracts, precedence rules, security guardrails (project-only sandbox/setup/hotFiles/branchPrefix, human approval, local consent, browser import boundary), CLI help, and documentation match the implementation, and all deterministic checks passed (pnpm typecheck and 129 test files / 1670 tests).

## Findings

### `W6-integration-review-review-01-F01` MODERATE: evaluateTaskState leaks workflowIssue onto closed tasks

- **Where:** `src/engine/state.ts:400-403`
- **Category:** contract
- **Evidence:** src/engine/state.ts:106 computes \`activeWorkflowIssue = !manifest.resolution ? workflowIssue : undefined\` to suppress missing-workflow errors on closed (COMPLETED/CANCELLED) tasks and uses \`activeWorkflowIssue\` for pass verification, capabilities, readyToMerge, and nextRunStep. However, line 402 returns \`...(workflowIssue ? { workflowIssue } : {})\` instead of \`...(activeWorkflowIssue ? { workflowIssue: activeWorkflowIssue } : {})\`. As a result, when a closed task's workflow is deleted from smartflows.json, InfoTab (web/src/features/workbench/inspector/InfoTab.tsx:47,125-145) displays a red 'Missing workflow' pill and error box with recovery instructions while Change is disabled, and \`smartflows status\` (src/cli/bin.ts:901,959-960) prints a workflow issue and recovery command that refuses to run on closed tasks. This contradicts the Master Plan edge case ('Workflow deleted for a closed task \| The task stays viewable. The issue appears only after reopening.') and docs/dev-guide/architecture.md:250 ('evaluateTaskState reports it for an open task whose workflow is missing or unavailable'). Closed tasks remain viewable and are already excluded from 'Needs your attention' by hasActiveWorkflowIssue in web/src/model/taskPresentation.ts:203.
- **Suggested fix:** Return \`...(activeWorkflowIssue ? { workflowIssue: activeWorkflowIssue } : {})\` at src/engine/state.ts:402, and assert in src/engine/taskWorkflow.test.ts that \`closedStatus.state.workflowIssue\` is \`undefined\` while closed and reappears after reopening.

## Notes

- Reminder from Master Plan / NOTE-02: \`.agents/skills/smartflows/SKILL.md\` was intentionally left untouched by subtasks and should be updated by hand on the finished branch before merging.
- Minor edge case in \`src/engine/configLoader.ts:1272\`: in \`previewBatchCost\` for \`action === 'master'\`, if an unknown agent ID is supplied via \`params.agents\[0\]\` (e.g., \`--agent unknown\`), \`config.agents\[synthRequested\]!.family\` will throw a TypeError if \`synthResolved\` is null. Guardeing \`config.agents\[synthRequested\]?.family\` avoids an uncaught crash during preview.
