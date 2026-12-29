# Integration review `review-01` of `W0`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `agy-gemini-medium`
- **Tree:** `f1a62e47935a4736c52266b9de4c40e9b032182f`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved Wave 0 (T01). All shared contracts across Zod schemas, JSON Schema, the zero-import workflowLayers module, Node resolveWorkflow, browser computePreviewEffective, workflowCatalog, configLoader load/save validation, GitHub safety checks, and wireTypes are consistent, well-tested (pnpm typecheck and 120 test suites / 1561 tests passing), respect subtask boundaries and protected paths, and provide a clean foundation for Waves 1+ (T02–T10). Only one minor error-path attribution nuance was noted in saveProjectConfig.

## Findings

### `W0-integration-review-review-01-F01` MINOR: Default custom workflow save error prefixes top-level project override path with workflow name

- **Where:** `src/engine/configLoader.ts:148-158`
- **Category:** error-reporting
- **Evidence:** In \`saveProjectConfig\`, when \`resolveEffectiveConfig(raw)\` throws \`WorkflowUnavailableError\` and \`raw.defaultWorkflow\` points to an entry in \`raw.workflows\`, \`issuePath\` is unconditionally prefixed with \`workflows.${raw.defaultWorkflow}.\`. Because tasks following the project inherit top-level process overrides that the default workflow omits, a broken top-level slot (such as \`planning.clarify.agent\` referencing an unknown agent while \`workflows.&lt;default&gt;\` does not define \`planning.clarify\`) is reported at \`workflows.&lt;default&gt;.planning.clarify.agent\` instead of \`planning.clarify.agent\`.
- **Suggested fix:** Only prefix \`err.path\` with \`workflows.${raw.defaultWorkflow}.\` when the offending slot is defined on \`raw.workflows\[raw.defaultWorkflow\]\` (or inherited from its base preset because the project did not override it), and keep the top-level \`err.path\` when the slot came from top-level \`raw\`.

## Notes

- Verified zero-import browser boundary for src/schemas/workflowLayers.ts, src/schemas/githubSafety.ts, and src/schemas/wireTypes.ts, as well as parity between Node resolveWorkflow and browser computePreviewEffective across follow-project and named-workflow choices.
- Verified Zod / JSON Schema parity (36 object schemas in implementationConfig.test.ts), Object.hasOwn lookups for workflow names and workflowLabels, strict rejection of project-only keys and reserved names, and all four effectiveGithubEnabled call sites in src/github/manager.ts plus alerts.ts and GitHubTab/SettingsView.
- Contracts exported by T01 (workflowLayers, resolveWorkflow/UnknownWorkflowError/WorkflowUnavailableError, describeWorkflows, wireTypes) align cleanly with downstream subtasks T02–T10; ApiErrorCodeWire intentionally awaits T06 for UNKNOWN\_WORKFLOW.
