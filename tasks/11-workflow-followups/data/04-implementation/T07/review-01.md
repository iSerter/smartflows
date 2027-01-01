# Code review `review-01` of `T07`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `54e0bfb041fc756b2665a370b2d46790e637337a`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved with no findings. I read the form, the model, its tests, the server's catalog builder and the preview hook. - \*\*#7:\*\* The hint depends only on \`differsFromProject === true\`, which \`describeWorkflows\` sets on the named default entry. \`workflowSummariesEqual\`, the browser's \`namedDefaultDiffersFromProject\` and \`stringArrayEqual\` are gone from the source, and no fallback comparison remains. - \*\*#8 availability:\*\* \`workflowAvailability\` covers all the specified cases: a catalog entry, a vanished named workflow, and "Project default" with an empty catalog. - \*\*#8 form:\*\* The submit guard matches the required condition. "Open the task" works once the task exists, and both planning buttons are disabled while the workflow is unavailable. The select keeps the picked name, the reason is shown without a catalog entry, and the preview request is off. - \*\*Tests:\*\* They exercise the new flag and availability decisions and would fail under the old behaviour. The replaced test covered only the removed comparison. I ran no tests myself. The recorded typecheck, full test run and \`guards.test.ts\` all passed. The component wiring was checked by reading only, because its browser test belongs to T08.

## Findings

None.

## Notes

- While the workflow is unavailable, the preview query is disabled, so \`BatchPreviewBox\` keeps showing "calculating…" although no count is coming. Unavailable catalog entries already behaved this way; vanished workflows now do too. The spec only asks for the preview to stay off, and the planning button is disabled, so this is cosmetic.
- In \`NewTaskSheet.tsx\`, the \`selectedEntry &amp;&amp;\` before \`differsFromDefault\` is logically redundant, but it narrows the type for \`selectedEntry.name\`, so it is fine to keep.
