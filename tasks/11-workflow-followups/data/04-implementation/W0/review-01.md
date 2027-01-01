# Integration review `review-01` of `W0`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `claude-sonnet`
- **Tree:** `5afe3a5d66dba33ce8b2aef43182da1a4d36ef5d`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved Wave 0 integration review (T01). Verified that \`WorkflowCatalogEntryWire.differsFromProject?: boolean\` in \`src/schemas/wireTypes.ts\` remains zero-import and matches server and browser wire usage; \`namedDefaultDiffersFromProject\` and private \`stableStringify\` moved cleanly into \`src/schemas/workflowCatalog.ts\` with no re-export left in \`src/cli/workflowCommands.ts\`; \`describeWorkflows\` sets \`differsFromProject: true\` only on an available named entry matching the project default whose full resolved config differs from following the project, omitting the key otherwise and never throwing on broken workflows; both server endpoints (\`/api/config\` GET/PUT via \`describeWorkflows\`) and CLI callers (\`src/cli/bin.ts\` and \`src/cli/workflowCommands.ts\`) share the single implementation; unit tests in \`src/schemas/workflowLayers.test.ts\` cover named workflow defaults, built-in preset defaults, equal configs, and broken defaults; and Wave 1 subtasks (T03, T04, T07) can build directly on this contract. One minor unused type import remains in \`src/cli/workflowCommands.ts\`.

## Findings

### `W0-integration-review-review-01-F01` MINOR: Unused \`RawSmartFlowsConfig\` type import left in \`src/cli/workflowCommands.ts\`

- **Where:** `src/cli/workflowCommands.ts:4`
- **Category:** code-hygiene
- **Evidence:** Line 4 of \`src/cli/workflowCommands.ts\` still has \`import type { RawSmartFlowsConfig } from '../schemas/config'\`, which is no longer referenced in the file after \`namedDefaultDiffersFromProject\` moved to \`src/schemas/workflowCatalog.ts\`.
- **Suggested fix:** Remove the unused \`import type { RawSmartFlowsConfig } from '../schemas/config'\` line from \`src/cli/workflowCommands.ts\`.

## Notes

- \`src/engine/workflowChange.ts\` retains its private \`stableStringify\` and \`web/src/model/workflowModel.ts\` retains its browser-side \`namedDefaultDiffersFromProject\` and \`workflowSummariesEqual\` until Wave 1 subtask T07, as specified by the Master Plan and T01 spec.
