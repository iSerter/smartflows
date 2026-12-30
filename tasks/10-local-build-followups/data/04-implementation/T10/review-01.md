# Code review `review-01` of `T10`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `04d46f9164768ffdea665fc8b64359779e3b4e48`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved with one MODERATE and three MINOR findings. I compared the changed guides with the landed code: CLI commands and options (bin.ts, implementCommands.ts), detach and wait, the server probe, final checks and baselines, check reuse, the flaky repeat, the early stop, no-op landings, covered waves, open, activity, keep-awake and the clean-up flow. Every command and option shown exists in the CLI. Nothing promises a build time estimate, an automatic clean-up or an automatic merge. The one clearly wrong statement is that 04-implementation.md shows flaky check warnings. I read code only and ran no commands or tests.

## Findings

### `T10-build-01-code-review-review-01-F01` MODERATE: The guide says 04-implementation.md shows flaky check warnings, but it does not

- **Where:** `docs/dev-guide/implementation-factory.md:123`
- **Category:** correctness
- **Evidence:** Line 123 says that after a passing repeat "\`status\` and \`04-implementation.md\` show a \*\*flaky check\*\* warning". In src/engine/implementation/render.ts, renderImplementationMarkdown never reads \`flakyChecks\`. It prints only wave and subtask states, passes, ready sections and \`state.warnings\`. state.ts puts flaky results only into the \`flakyChecks\` fields (lines 501-509 and 571-586), and the only non-test code outside the web UI that prints them is progressLines in src/cli/implementCommands.ts:447. The master plan asks for the warning in the summary too, so code and plan differ here. The subtask spec says to describe the code and mention the difference in the build result.
- **Suggested fix:** Remove \`04-implementation.md\` from this sentence, so that it names only what shows the warning, such as \`status\`. Mention in the build result that the plan also wanted it in the summary and that render.ts does not do it.

### `T10-build-01-code-review-review-01-F02` MINOR: The path classes table now sits under "Landing without a commit"

- **Where:** `docs/dev-guide/implementation-factory.md:129-143`
- **Category:** documentation-structure
- **Evidence:** The new \`###\` sections were inserted between the gate table and the existing \*\*Path classes\*\* block. That block, and the hot file paragraph after it, now belong to the section "Landing without a commit" (line 129), which is unrelated. The Audit row of the gate table (line 78) still refers to "the classes below", which are now about 55 lines further down in another section.
- **Suggested fix:** Turn \*\*Path classes\*\* into its own \`### Path classes\` heading, preferably directly after the gate table, and link to it from the Audit row.

### `T10-build-01-code-review-review-01-F03` MINOR: The quickstart still presents two families as a requirement

- **Where:** `docs/dev-guide/quickstart.md:162`
- **Category:** consistency
- **Evidence:** Line 162 says a build needs "the agent CLIs, from two different families, so that one can review the other". Item 22 corrects exactly this in implementation-factory.md:30: another family is only the default, and a reviewer named in the config may share the family. pairing.ts:319-337 confirms that named reviewers are accepted whatever their family. The quickstart is owned by this subtask and the paragraph is directly above the changed lines, so the two guides now disagree.
- **Suggested fix:** Say that two different families are recommended because the default reviewer comes from another family, and link to the implementation guide for the exception.

### `T10-build-01-code-review-review-01-F04` MINOR: workDir does not depend on a live lease

- **Where:** `docs/dev-guide/architecture.md:296`
- **Category:** correctness
- **Evidence:** The paragraph says that overlayActivity adds the file only while a live \`implement\` lease matches, and then that "It turns \`ready\` into \`in-progress\` and adds \`workDir\`". In src/engine/implementation/activity.ts:135-137, \`workDir: input.workDir\` is set on every overlay, with or without a live lease or an activity file. Only the activity entries and the \`in-progress\` status depend on the lease.
- **Suggested fix:** Separate the two: the activity and \`in-progress\` need the live lease, while \`workDir\` is always added when state is read for the CLI or the UI.

## Notes

- The spec asks the builder to list in the build result which passages of .agents/skills/smartflows/SKILL.md a human has to update. The build result is not part of the files I was given, so I could not check that list. The diff correctly leaves SKILL.md alone.
- The introduction (line 5) and the flowchart (line 59) of implementation-factory.md still say that another family reviews the code. That is the default, so it is not wrong, but "another agent" would match the corrected line 30 better.
