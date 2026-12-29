# Code review `review-01` of `T01`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-01`
- **Tree:** `f1a62e47935a4736c52266b9de4c40e9b032182f`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no BLOCKER or MAJOR findings. I read the full implementation files, the callers and the tests against the spec and the master plan. The precedence rule is correct for following and naming tasks, including both \`implementation.integration\` rules. Existing configs without the new keys resolve as before. Load is tolerant and save is strict as the plan's table requires. The GitHub safety list is required and passed by all callers. The shared modules have no imports, and the catalog does not throw on broken entries. The recorded checks show \`pnpm typecheck\` and \`pnpm test\` passing; I did not run them myself. One MODERATE finding: the browser resolver can now throw during render on malformed but syntactically valid JSON. Two MINOR findings concern a misleading error path and a lookup without \`Object.hasOwn\`.

## Findings

### `T01-build-01-code-review-review-01-F01` MODERATE: computePreviewEffective throws while rendering when masterReviewPasses is valid JSON but not an array

- **Where:** `web/src/model/settingsModel.ts:380-388`
- **Category:** regression
- **Evidence:** \`computePreviewEffective\` now takes any \`masterReviewPasses\` that is not \`undefined\` and calls \`.reduce(...)\` on it, reading \`p.defaultReviseRounds\` from each entry. The Raw JSON tab passes unvalidated input here: \`editConfigText\` stores any syntactically valid JSON object as \`draft.raw\`, and \`SettingsView\` computes the preview in a \`useMemo\` during render (SettingsView.tsx:113), even while the JSON tab is active. Text such as \`"masterReviewPasses": null\`, \`{}\` or \`\[null\]\` therefore raises a TypeError on that keystroke. The old code used \`raw.planning?.masterReviewPasses ?? preset...\` and never iterated the value, so it did not throw here. \`web/src\` has no error boundary, so the React tree unmounts and the unsaved draft is lost. Before, the user could keep typing, and saving would return a readable validation error.
- **Suggested fix:** Guard the sum: use \`Array.isArray(masterReviewPasses)\` before reducing, and read \`p?.defaultReviseRounds\` only when it is a number. Treat \`null\` as absent, as the old \`??\` did. Add a settingsModel test that malformed \`masterReviewPasses\` values (\`null\`, \`{}\`, \`\[null\]\`), at project level and inside a default workflow, do not throw.

### `T01-build-01-code-review-review-01-F02` MINOR: Save blames the default workflow for a broken slot that comes from the project's top level

- **Where:** `src/engine/configLoader.ts:148-157`
- **Category:** error-handling
- **Evidence:** When \`resolveEffectiveConfig\` fails and \`defaultWorkflow\` is a project workflow, the issue path is always prefixed with \`workflows.&lt;default&gt;.\`. A task that follows the project also gets the project's own process slots, so the bad reference may not be in the workflow. Example: the default workflow \`custom\` sets its own \`agents\` without \`codex\`, while the top level has \`planning.synthesis.agent: 'codex'\`. Saving reports \`workflows.custom.planning.synthesis.agent\`, a field that does not exist in the file. The workflow resolves fine when named directly. The user is sent to the wrong place, and field-level display in Settings would mark the wrong slot. The new tests only cover a bad slot defined inside the workflow itself.
- **Suggested fix:** Prefix with \`workflows.&lt;name&gt;.\` only if that workflow defines the failing slot (for example \`planning.synthesis\` or \`implementation.builder\`). If the slot comes from the project's top level, report the plain path and mention the default workflow in the message. Add a test for this combination.

### `T01-build-01-code-review-review-01-F03` MINOR: The browser looks up the base preset without Object.hasOwn

- **Where:** `web/src/model/settingsModel.ts:367-369`
- **Category:** contract
- **Evidence:** The spec and plan require \`Object.hasOwn\` for every lookup by name, including in the browser. \`flattenWorkflow\` copies \`wf.extends\` into \`preset\` without checking it, and \`computePreviewEffective\` then evaluates \`structuredClone(presets\[presetName\] ?? ...)\`. The browser input is unvalidated. If the default workflow has \`"extends": "constructor"\` or \`"toString"\` in the Raw JSON tab, the lookup returns an inherited function and \`structuredClone\` throws a DataCloneError during render. Node is safe because Zod restricts \`extends\` first.
- **Suggested fix:** Use \`Object.hasOwn(presets, presetName) ? presets\[presetName\] : presets\['plan-standard'\] ?? {}\` in \`computePreviewEffective\`, and add a test with \`extends: 'constructor'\` that expects the \`plan-standard\` fallback.

## Notes

- \`collectAuthAlerts\` takes \`validWorkflowNames\` as optional and falls back to \`PRESET\_NAMES\`. Both production callers pass it, but a future caller that forgets it would report false alerts for project workflows, which is what the required parameter in \`githubSafety.ts\` is meant to prevent.
- \`POST /preview\` in \`src/server/app.ts:737\` still overlays \`preset\` on the raw config, so it has no effect once a project sets \`defaultWorkflow\`. The Settings header's preset select (\`updateRawPreset\`) has the same limit. The plan assigns both to later subtasks (6 and 9).
- In the precedence table test, the project and the \`custom\` workflow both use \`reviewWaves: 'final'\`, so those rows cannot tell the two sources apart. The separate integration test covers the distinction.
