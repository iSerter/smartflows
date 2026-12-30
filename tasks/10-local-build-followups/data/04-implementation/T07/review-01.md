# Code review `review-01` of `T07`: changes requested

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `258f167616c735b1d6b2639e65bbf603775a161a`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Not approved: one MAJOR and two MINOR findings. For every GitHub task, the start text and the API preview name a folder that the builders never use. I read the full diff and traced it through the engine by reading only; I ran no tests. The following match the spec: builder sources and fallbacks, covered waves and authors through the shared selection code, baseline matching for check times, start text before the consent, status output, split output, \`open\` and \`--remove\`, the shared detach helper, the server probe with the direct stop fallback, and the doctor warning. CLI and API use the same loader, so they agree with each other, including on the wrong folder.

## Findings

### `T07-build-01-code-review-review-01-F01` MAJOR: \`place.workDir\` names the wrong folder for GitHub tasks

- **Where:** `src/server/implementationRoutes.ts:184-196`
- **Category:** correctness
- **Evidence:** \`buildRepoRoot\` returns \`task.worktreeDir\` for a GitHub task, so the preview shows \`&lt;workRoot&gt;/computeRepoId(worktreeDir)\`. The engine files the copies under the parent repository instead. \`implementationEnv\` in \`src/engine/workflows.ts:3623\` sets \`repoRoot: this.link ? this.configRoot : this.repoRoot\`, and \`getOrCreateDelegate\` (workflows.ts:654-671) passes the parent's \`configRoot\` and a link. \`implementTask\` then calls \`HardenedGit.open(env.repoRoot)\`, and \`materializeTree\`/\`createOwnedDir\` (\`src/engine/implementation/buildTrees.ts:31-34, 97-101\`) use \`computeRepoId(git.repoRoot)\`, which is the parent repository. \`computeRepoId\` hashes the path, so the two folders always differ. The comment 'A GitHub task is built from its own worktree, and the copies are filed under that' is therefore false. The CLI prints this path before the local consent, and the API returns it to the browser, so the human is told a wrong place for every GitHub task. The new preview test covers only a non-worktree task and checks \`workDir\` only with \`stringContaining('work')\`, so it cannot catch this.
- **Suggested fix:** Remove \`buildRepoRoot\` and use \`path.join(engine.workRootDir, computeRepoId(engine.configRoot))\`, which is the parent repository for both kinds of task. Add a preview test with \`setup({ worktree: true })\` that expects exactly \`path.join(engine.workRootDir, computeRepoId(repo))\`, ideally compared with the folder a build really creates.

### `T07-build-01-code-review-review-01-F02` MINOR: Worst-case run count ignores repairs caused by \`finalChecks\`

- **Where:** `src/engine/configLoader.ts:1173-1177`
- **Category:** correctness
- **Evidence:** Repair runs of a wave are counted only when \`revisions &gt; 0 \|\| impl.checks.length &gt; 0\`. The plan gives an ordinary red final check on the last wave a normal repair, paid from the same repair rounds. With \`checks: \[\]\`, non-empty \`finalChecks\` and integration passes without revise rounds, the preview counts no fix runs. \`maxRuns\`, printed as 'at worst', and \`totalPlannedRuns\`, which decides on the batch confirmation, are then too low by up to \`autoRepairRounds\`.
- **Suggested fix:** Use the engine's own rule: \`requiredCheckCommands(impl, w === waves.at(-1)).length &gt; 0\` from \`implementation/checks.ts\` instead of \`impl.checks.length &gt; 0\`. Add a preview case with only \`finalChecks\` configured.

### `T07-build-01-code-review-review-01-F03` MINOR: \`open\` refuses a GitHub task that has a worktree but no build run yet

- **Where:** `src/cli/implementCommands.ts:1007-1014`
- **Category:** contract
- **Evidence:** The spec says 'For GitHub tasks print the existing worktree'. \`openAction\` throws 'has no integration branch yet' whenever \`impl.branch\` or \`impl.tipSha\` is missing, before \`openBranchResult\` can look up the task worktree. \`readImplementationState\` takes the branch from the newest run record (\`service.ts:143\`), so it is undefined before the first \`implement\`. The worktree and its branch already exist then, and \`getTaskStatus\` returns the branch in \`origin.branch\`. The new test runs \`implement\` first and does not cover this.
- **Suggested fix:** For a task with \`origin.kind === 'github'\`, print the indexed worktree without requiring a recorded run, or fall back to \`origin.branch\` and its commit. Add a test that calls \`open\` on a worktree task before \`implement\`.

## Notes

- \`waveGate.ts\` in this working directory still has the old covered-wave and author logic. That file belongs to the parallel T06, so the preview and the engine agree on it only once both are merged.
- \`checkDuration\` is left out when only \`finalChecks\` are configured, because \`checksMs\` is required in the planned type.
