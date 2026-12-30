# Code review `review-02` of `T07`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-02`
- **Tree:** `776eca7a5f247d60868f41556dad4183adca4642`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no BLOCKER or MAJOR findings, one MODERATE and two MINOR. I read the complete diff and the surrounding code. No tests were run in this read-only review. Checked against the spec and plan: - \*\*Preview:\*\* fields, covered waves, shared reviewer selection and check-time matching. CLI and API load the preview through the same function. - \*\*Start text and consent:\*\* the start text is printed before the consent text, and \`--yes\` still does not give the consent. - \*\*Status, split and merge text:\*\* model text goes through \`plain\`/\`indent\`, and the new state fields are treated as optional. - \*\*\`open\`:\*\* built on \`openResult.ts\`, including GitHub worktrees, \`--remove\` and a later \`implement --resume\`. - \*\*Detach, probe and doctor:\*\* the shared detach helper waits for a new run record. The probe refuses a mismatched server, and an interrupt then writes the stop request directly. \`isLocalServerOnline\` is gone, and the doctor warning leaves \`overallHealthy\` alone. The ledger entry for \`place.workDir\` is really fixed. It now uses \`computeRepoId(engine.configRoot)\`, which matches the \`repoRoot\` that \`implementationEnv\` passes for linked worktrees. A test compares it with the folder a build creates, with and without a worktree.

## Findings

### `T07-build-02-code-review-review-02-F01` MODERATE: Preview counts a hypothetical wave fixer as an author, so it can disagree with preflight and the engine

- **Where:** `src/engine/configLoader.ts:1151-1172`
- **Category:** correctness
- **Evidence:** \`previewImplement\` always puts \`fixer = builderFor('W&lt;N&gt;', w)\` first in \`authors\`, even when no fix exists. The preflight check (\`findMissingIntegrationReviewer\` in preflight.ts:216-249) uses only the planned builders of the covered subtasks plus \`collectLandedAuthors\`. Example: default builder \`a\`, \`perSubtask: { T01: 'b' }\`, one subtask, integration reviewer \`a\`. Preflight has authors \`\[b\]\`, so \`a\` may review. The preview has authors \`\[a, b\]\`, so \`a\` is forbidden. It then counts a fallback instead, or finds nobody, leaves the review out of \`minRuns\`/\`maxRuns\` and adds the note that 'a run would pause there', which is false for a run without a wave fix. The plan asks that preview, state and engine agree on covered waves and authors. The fixer entry existed before this diff, but this subtask rewrote the author computation. The new tests do not cover a wave whose builders all differ from the default builder.
- **Suggested fix:** Build the authors as preflight does: planned builders of unlanded covered subtasks plus \`collectLandedAuthors\` for the covered subtasks and \`W&lt;N&gt;\` scopes. Skip the review when that list is empty. Keep \`fixer\` only for counting repair runs. Add a test with \`perSubtask\` builders and the default builder as integration reviewer.

### `T07-build-02-code-review-review-02-F02` MINOR: A pause on a wave fix points to the branch, not to the failing fix

- **Where:** `src/cli/implementCommands.ts:165-172`
- **Category:** usability
- **Evidence:** For a \`W&lt;N&gt;\` pause, \`openCommandFor\` always suggests \`open &lt;slug&gt;\`, which opens the branch tip. If a wave fix was built but did not land (for example, its checks failed), the failing edits are only in the build of scope \`W&lt;N&gt;\`, so the opened folder does not show them and no failed checks are printed. \`openAction\` can already open that build with \`--subtask W&lt;N&gt;\`, because it looks up builds by scope ID, but no message or help text mentions this.
- **Suggested fix:** When the newest \`W&lt;N&gt;\` build has not landed, suggest \`open &lt;slug&gt; --subtask W&lt;N&gt;\`. Otherwise keep the branch command. Mention wave scopes in the \`--subtask\` help text.

### `T07-build-02-code-review-review-02-F03` MINOR: \`open --subtask\` calls landed work unlanded

- **Where:** `src/cli/implementCommands.ts:1003-1006`
- **Category:** correctness
- **Evidence:** \`openAction\` opens the newest build of the scope without checking whether it has landed. For a landed subtask, \`openedLines\` still prints 'Opened the unlanded work as uncommitted changes', which tells the user that finished work is missing from the branch.
- **Suggested fix:** Check \`impl.landedSubtaskIds\` or the landing records. For landed work, print neutral text such as 'Opened the build of T01 as uncommitted changes', and say that it is already on the branch.

## Notes

- The start text goes to stderr, while the \`local-consent\` pause goes to stdout. A caller that captures only stdout sees the consent text without the place and run counts. This follows the existing stream convention.
- \`checkDuration\` is left out when only \`finalChecks\` are configured, because the contract requires \`checksMs\`.
- \`implement\` finds an outdated server only after the consent and batch questions, so a user can answer both and then be refused. Probing earlier would be friendlier.
