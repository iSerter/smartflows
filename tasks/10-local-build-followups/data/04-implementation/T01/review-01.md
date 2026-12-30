# Code review `review-01` of `T01`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-03`
- **Tree:** `e8421b36e140e8b92ce125702debfbe883dc1afd`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no blocking or major defects. I compared the diff with the T01 spec, the plan's contract sections and escalation E01, and read the surrounding code. Verified by reading: - \*\*Config:\*\* \`finalChecks\` and \`multi-and-final\` are present in the Zod schemas, presets, workflow layering, JSON schema and browser copies. Under the repository's Zod 3, \`.partial()\` does not inject the new default into raw configs. - \*\*Records and wire types:\*\* all new fields are optional. \`pid\` is written in both places in \`locks.ts\` that push to history. - \*\*Hashes:\*\* \`computeGateConfigHash\` is unchanged, and the final hash follows the specified formula. - \*\*Waves helper:\*\* \`waves.ts\` has no imports, and its logic handles gaps in wave numbers, ties and cycles. - \*\*Split output:\*\* \`manualWork\` is required with closed items in both output schemas. Every scripted split answer in the four E01 files has it, and no assertion there changed. I ran no tests myself. The supplied check results show typecheck, the full suite and the browser tests passing. The two findings are an unbounded brace expansion in the new agent-settings helper and a small test gap in the browser workflow model.

## Findings

### `T01-build-03-code-review-review-01-F01` MODERATE: findAgentSettingsPaths expands braces without a limit

- **Where:** `src/engine/implementation/agentSettingsPaths.ts:6-12`
- **Category:** robustness
- **Evidence:** \`expandBraces\` in agentSettingsPaths.ts recursively builds every alternative before anything is matched. A pattern such as \`'{a,b}'.repeat(30)\` produces 2^30 strings and blocks or exhausts the Node process. \`ownedPaths\` is agent output from the split (\`z.array(z.string()).min(1)\`), and \`validateAndNormalizeTaskGraph\` does not limit braces. The existing matcher in diffAudit.ts guards against exactly this with \`MAX\_BRACE\_EXPANSIONS = 1024\`, and diffAudit.test.ts tests that same pattern ('stays fast on hostile patterns'). Passing the expanded text as the path argument of \`matchPathGlob\` bypasses that guard. Nothing calls the helper yet, but T02 (preflight) and T03 (split) will use it on these patterns.
- **Suggested fix:** Cap the number of alternatives in this helper, for example an iterative expansion that stops above 1024. Define the result for such a pattern without throwing, because callers only want warnings. Add a test with \`'{a,b}'.repeat(30)\`.

### `T01-build-03-code-review-review-01-F02` MINOR: The browser workflow handling of finalChecks has no test

- **Where:** `web/src/model/workflowSettings.ts:37-53`
- **Category:** tests
- **Evidence:** workflowSettings.ts adds \`finalChecks\` to \`PROJECT\_FACT\_WORKFLOW\_SLOTS\` and \`WORKFLOW\_ALLOWED\_IMPLEMENTATION\_SLOTS\`, but workflowSettings.test.ts is unchanged and never mentions it. The slot source test covers only \`implementation.checks\`, and the \`applyWorkflowEditorRaw\` test sets only \`enabled\` and \`integration\` as allowed keys. If either entry were removed, no test there would fail: the UI would report the wrong source, or edits to a workflow's \`finalChecks\` would be dropped. T09 builds its editor on both.
- **Suggested fix:** In workflowSettings.test.ts, assert that \`getWorkflowSlotSource(raw, 'feature', 'implementation.finalChecks')\` is \`'project'\` when only the project sets it. Also assert that \`applyWorkflowEditorRaw\` writes and removes a workflow's \`finalChecks\`.

## Notes

- Until package E lands, \`multi-and-final\` is accepted and selectable but not honored by \`waveGate.ts\`: reviews of earlier waves are skipped as with \`final\`, while the last review covers only the last wave, because the full-build base is chosen only for \`=== 'final'\` (line 230). The spec limits T01 to accepting the value, so this is expected here, but do not release T01 without the wave gate change.
- The preflight in \`configLoader.ts:1108\` also still compares \`reviewWaves\` with \`every\` only. It should switch to \`shouldReviewWave\` in its own package.
