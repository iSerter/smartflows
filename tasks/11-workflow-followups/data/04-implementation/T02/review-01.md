# Code review `review-01` of `T02`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `5cb7d1feb71c67cfd0066b666d63cba9757a50da`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved with no findings. I read the changed code together with \`presets.ts\`, \`workflowLayers.ts\` and \`preflight.ts\`; I did not run any tests. - #1: \`loginForAgent\` guards undefined agents with \`Object.hasOwn\` and is used for builders and fallbacks. Alerts are grouped by agent and binding, and a result without a fallback always wins, whatever the order. ID suffixes count bindings across all building configs, including those whose login works. - #2: Every use of \`buildingConfigs\` has the new shape, and both callers pass the default workflow's name only if it is an own key of \`raw.workflows\`. The project's entry always comes first, so the comparison before the prefix is correct. A project that does not build keeps the default workflow's own entry. The alerts, CLI and Doctor tab follow the spec, and the summary pill still depends only on \`agentProblem\`. - #5: \`savedIssuePath\` matches what \`flattenWorkflow\` really inherits: all slots when following the project, only \`implementation.builder\` for a named workflow. It handles bracketed paths, replaced \`agents\` and preset slots as specified. Errors without a path behave as before. - #14: This is a pure move of the type. The new tests cover the specified scenarios and check specific IDs, severities and paths.

## Findings

None.

## Notes

- No test covers a save error in \`implementation.builder.perWave\[...\]\` or \`perSubtask\[...\]\`. Reading the code, the cut at the first \`\[\` handles both.
- If a top-level builder slot has one agent broken by the workflow's \`agents\` and another that is unknown everywhere, the error points at the top-level slot, even if the first failing ID is the valid one. This follows the spec, which requires the whole slot to be valid, and a second save then reports the other problem.
- \`src/engine/configLoader.workflows.test.ts\` ends with an extra blank line.
