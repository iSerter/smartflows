# Code review `review-01` of `T05`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-02`
- **Tree:** `ef1173f2cf84dc05bd41cab7fe8dd671b08b7c96`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no blocker or major defects. I reviewed by reading only and ran no tests. I read the diff with the surrounding code: gitPlumbing, buildTrees, candidates, records, taskWorktrees, pairing and its callers. The modules match the spec. Worktrees are created with \`--no-checkout\` through HardenedGit with empty hooks and filters disabled. Standalone copies have no remote or alternates and are gated on the checkpoint tree. Targets must be new or listed in the index, and removal checks for edits, untracked files, commits and extra refs. keepAwake uses the planned commands without a shell, always releases, and warns at most once. Pairing keeps its selection results and separates the author reason from the failure reason, and callers without the new parameter still work. The tests cover the planted hook, clean status, a dirty refusal, an unlisted folder, a missing checkpoint and updating the branch while its worktree is open. Two non-blocking edge cases remain: removal in repositories with submodules, and recovery after an interrupted open.

## Findings

### `T05-build-02-code-review-review-01-F01` MODERATE: An opened branch can never be removed when the repository has submodules

- **Where:** `src/engine/implementation/gitPlumbing.ts:474-479`
- **Category:** correctness
- **Evidence:** \`removeWorktree\` runs \`git worktree remove -- &lt;dir&gt;\` without \`--force\`. Git refuses this for every worktree whose index contains a gitlink, even a clean one ("working trees containing submodules cannot be moved or removed"; the git docs say such worktrees need \`--force\`). \`worktreeHasChanges\` explicitly supports gitlinks and reports an untouched worktree with empty submodule directories as clean. \`removeOpenedResult\` therefore passes its own clean check and then always fails with \`OpenRefusedError\` in such a repository. The user has to delete the folder by hand. No test covers a tree with a gitlink.
- **Suggested fix:** After the module's own clean check has passed, handle worktrees with gitlinks separately: delete the verified-clean folder with \`removeTree\`, then drop its registration through HardenedGit. Add a test that opens and removes a branch whose tree has a 160000 entry, and one that refuses when a file was put in the submodule directory.

### `T05-build-02-code-review-review-01-F02` MINOR: An interrupted \`open\` leaves a folder that neither \`open\` nor its removal accepts

- **Where:** `src/engine/implementation/openResult.ts:221-234`
- **Category:** error-handling
- **Evidence:** The index entry is saved only after the whole checkout (line 234 for branches, line 288 for copies). If the process is killed during the checkout, for example with Ctrl-C on a large repository, the catch blocks do not run. The default folder then exists but is not listed, so both opening and removing refuse it with "was not made by 'open'". For a branch, deleting the folder by hand is not enough either: line 221 calls \`forgetWorktree\` only when an index entry exists, so \`git worktree add\` then fails because the path is "missing but already registered" until the user runs \`git worktree prune\`.
- **Suggested fix:** Save the entry before creating the folder, with a marker that it is incomplete, and complete it afterwards. Let \`open\` recover an incomplete entry. At least, call \`forgetWorktree\` for a missing target under the default open folder even without an index entry.

## Notes

- In \`checkoutAsEdits\`, when the build turns a base file \`x\` into a directory \`x/…\` (or the reverse), \`git add --intent-to-add\` should replace the conflicting index entry. The deletion of \`x\` would then appear as staged instead of in plain \`git diff\`. File contents are not affected.
- Ignored files do not count as changes, so removing a folder or replacing an older subtask copy also deletes things like a hand-written \`.env\`. This is needed for \`node\_modules\`, but T07 could mention it in the command's help.
- \`caffeinate\` and \`systemd-inhibit\` share the terminal's process group. Ctrl-C may therefore end them before the run finishes pausing and print the 'ended early' warning. T06 may want to suppress it while stopping.
- The \`open\` index is read and written without a lock. The read and write are synchronous, so the window is very small, but two simultaneous \`open\` processes for one repository could lose an entry.
