# Code review `review-01` of `T06`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `4501b72e8f4d1769bc145b0a51595b2dd67c21fb`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no BLOCKER or MAJOR findings. By reading the code (I ran nothing), I verified these areas: - Covered waves drive the diff base, authors, reviewer specs and fix ownership. - The last wave uses the final hash, the required commands, reuse and changedPaths. An accepted red final check pauses without a repair. - Early stop compares per command, both inside the fix runner and after a landed fix. - No-op landing is limited to integration fixes. Retry and recovery match commit, scope and build, and the lock order is unchanged. - The activity overlay runs only after state evaluation. \`writeSummary\` and the GitHub sync digest do not use it. - The watcher allowlist adds exactly one file, and engine test fixtures inject the keep-awake launcher. The remaining findings concern display data and one missing test. The most visible is a wrong \`workDir\` for GitHub worktree tasks.

## Findings

### `T06-build-01-code-review-review-01-F01` MODERATE: \`workDir\` names the wrong folder for GitHub worktree tasks

- **Where:** `src/engine/workflows.ts:3892-3898`
- **Category:** correctness
- **Evidence:** \`withActivity\` computes \`path.join(this.workRootDir, computeRepoId(this.repoRoot))\`. For a worktree task, \`getTaskStatus\` runs on the delegate engine, whose \`repoRoot\` is the worktree directory. The build copies are created by \`createOwnedDir\` with \`git.repoRoot\`, which comes from \`implementationEnv().repoRoot\`. For a linked engine that is \`this.configRoot\`, the parent repository. \`computeRepoId\` hashes the path, so the status shows a folder that does not hold the copies. \`getImplementation\` called on the parent engine uses the parent's \`repoRoot\`, so the two read paths also disagree for the same task.
- **Suggested fix:** Derive the path from the environment that owns the task, for example pass \`env.repoRoot\` into \`withActivity\`, or use \`this.link ? this.configRoot : this.repoRoot\`. Add an assertion with \`setupEngine({ worktree: true })\` that both read paths return the folder where the copies are created.

### `T06-build-01-code-review-review-01-F02` MODERATE: The required byte-equality test for \`04-implementation.md\` is missing

- **Where:** `src/engine/implementation/service.test.ts:361-376`
- **Category:** tests
- **Evidence:** The acceptance criteria and the Activity row of the plan require that \`04-implementation.md\` has the same bytes with and without a live run's activity file. The new service test only checks, after the run has ended and the activity file is gone, that the summary does not contain the work path. It would still pass if \`writeSummary\` rendered from the overlaid state during a run and wrote \`in-progress\` or activity times. The current code is correct because \`writeSummary\` calls \`readImplementationState\` directly, but nothing guards that.
- **Suggested fix:** Add a test that renders the summary for the same records twice, once with a live \`implement\` lease and a matching activity file and once without the file, and compares the bytes. The wave-complete milestone is a point where the summary is written during a live run.

### `T06-build-01-code-review-review-01-F03` MINOR: One unusual agent ID hides the activity of the whole run

- **Where:** `src/engine/implementation/activity.ts:18-28`
- **Category:** robustness
- **Evidence:** The file schema accepts \`agentRunId\` only if it matches \`/^\[\\w.-\]+$/\`. The builder creates it as \`implement-${agentId}-…\` without cleaning the ID (\`builder.ts:289\`), while \`codeReview.ts:615\` does clean it. The config schema allows any string as an agent key, so an ID such as \`claude:opus\` or one with a space produces a run ID that fails the regex. \`readActivity\` then returns null for the complete file, so every parallel subtask loses its phase and shows \`ready\` again.
- **Suggested fix:** Clean the agent ID in the builder as the reviewer does, or validate \`agentRunId\` per item and only skip \`lastActivityAt\` for a value that is not a safe file name.

### `T06-build-01-code-review-review-01-F04` MINOR: With several reviewers, the shown activity can be that of a finished one

- **Where:** `src/engine/implementation/codeReview.ts:680-705`
- **Category:** correctness
- **Evidence:** The reviewers of a pass run in parallel (\`Promise.allSettled\` in \`runReviewPass\`), and each calls \`activity.set(scopeId, 'reviewing', { agentId, agentRunId })\`. The map holds one entry per scope, so the last one to start wins. If that reviewer finishes first, \`lastActivityAt\` stays at the end of its log while another reviewer still works. The planned 5-minute silence warning would then appear although an agent is active.
- **Suggested fix:** Track the running reviewers of a scope and, when the shown one finishes, switch the entry to one that is still running. Alternatively, leave out \`agentRunId\` once the shown reviewer has finished.

## Notes

- If the last gate is red in both a normal check and a \`finalChecks\` command, a fix that repeats only the normal failure is not seen as repeated, because the fix runner never runs \`finalChecks\`. This follows the wording of the plan and costs at most one more bounded repair round.
- When no agent changed any file in the covered waves, \`collectAuthors\` falls back to the landed builders. This goes slightly beyond the author rule, but \`authorRules\` throws without an author, so the fallback is reasonable.
- While a subtask waits for the landing lock, its activity still shows the previous phase, because \`landing\` is set only once the lock is held.
