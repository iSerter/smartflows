# Code review `review-01` of `T07`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-01`
- **Tree:** `3b6804a2084cf85426e1ae0c7fd1caec36fb9fc0`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no BLOCKER or MAJOR findings, three MINOR ones. I read the full diff, the surrounding intake, manager, poller and state code, the workflow resolver and \`createTask\`. I ran no tests. Verified by reading: - \*\*Selection:\*\* it runs after the author check and before the claim, and requests events only when a mapped label is present. It uses exact names with \`Object.hasOwn\` and takes the latest \`labeled\` event per label. It then requires \`actor.type === 'User'\` and \`isActorAllowed\`, so I found no path for an outsider or bot to select a workflow. - \*\*Pagination:\*\* an HTTP error, a malformed page or too many pages all count as an incomplete read. The issue comment and manual trigger callers keep their earlier partial-read behaviour. - \*\*Refusals:\*\* a refused workflow raises an alert, returns the issue to \`queued\` without the choice, keeps the claim comment and returns \`false\`. - \*\*Stored choice:\*\* the optional nullable field keeps "not decided" and "follow the project" apart and still reads old state files. - \*\*Wiring and tests:\*\* \`onClearAlert\` is wired in the manager. The tests cover the scenarios the spec lists. The remaining findings are narrow crash, race and stale-alert cases.

## Findings

### `T07-build-01-code-review-review-01-F01` MINOR: The workflow check can requeue an issue whose task already exists

- **Where:** `src/github/intake.ts:753-762`
- **Category:** correctness
- **Evidence:** The spec asks for the second check only "while no task exists yet". The guard at line 753 tests \`rec.stage !== 'task-created'\`, not whether the task exists. If the process stops after \`createTask\` wrote the manifest (line 790) but before the stage is persisted (line 817), the record is still \`worktree-ready\`. If the workflow is unusable on resume, \`requeueWithWorkflowAlert\` sets the issue back to \`queued\` and deletes its stored choice, although the worktree and manifest exist. The next attempt selects again and may store a different workflow than the one in the manifest, because line 789 skips creation. The first check has a similar gap: an in-flight \`task-created\` record from an older state file has \`workflow === undefined\`, so line 534 selects for it and can requeue it.
- **Suggested fix:** Determine whether the task already exists (stage \`task-created\`, or a manifest for \`rec.slug\` in the indexed worktree) before both checks. Skip selection, checking and requeueing in that case. Add a test that crashes after \`createTask\`, removes the workflow and resumes.

### `T07-build-01-code-review-review-01-F02` MINOR: A workflow removed while the worktree is being created still ends the drain with an exception

- **Where:** `src/github/intake.ts:789-796`
- **Category:** error-handling
- **Evidence:** \`ensureTaskWorktree\` (line 764) is asynchronous git work that runs after the second check. \`createTask\` then reloads the config and calls \`resolveWorkflow\` again (src/engine/workflows.ts:866-890), which throws \`UnknownWorkflowError\` or \`WorkflowUnavailableError\`. Nothing in \`processOne\` or \`drainOnce\` catches these, so an edit to smartflows.json in that window ends the whole drain and later issues are skipped in that pass. No workflow alert is raised. The record stays \`worktree-ready\`, and the poller's retry condition only looks for \`queued\` records, so recovery waits for another kick. The window is short and the next drain handles the record properly, hence MINOR.
- **Suggested fix:** Catch \`UnknownWorkflowError\` and \`WorkflowUnavailableError\` around the \`createTask\` call and send them through \`requeueWithWorkflowAlert\`, which returns \`false\`. Rethrow all other errors.

### `T07-build-01-code-review-review-01-F03` MINOR: The workflow alert stays after its issue is closed for another reason

- **Where:** `src/github/intake.ts:475-531`
- **Category:** correctness
- **Evidence:** The alert is cleared only at lines 553 and 761, after a successful check. An issue with an open workflow alert is fetched again on each retry. If it now returns 404/410 (lines 475-487) or its author is no longer allowed (lines 515-531), the record becomes \`closed\` and is never processed again. The alert \`github-workflow-&lt;project&gt;-&lt;n&gt;\` then stays in the manager's map until the project is removed or the server restarts. For an event read failure it still says "The issue remains queued", which is no longer true.
- **Suggested fix:** Call \`this.opts.onClearAlert?.(this.workflowAlertId(issueNumber))\` in the early exits that set the stage to \`closed\`, and cover the 404 case with a test.

## Notes

- A refused issue with a mapped label fetches the issue and all its event pages again on every worker kick, including each \`task-updated\` and \`agent-run-finished\` broadcast. With up to 50 pages per issue this can use a noticeable part of the GitHub rate limit. A short per-issue retry delay would help if this shows up in practice.
- A \`kick()\` during a direct \`drain()\` call sets \`rerunRequested\`, but \`drain()\` never acts on it, so that rerun is dropped. I found no production caller of \`drain()\`, because production goes through \`kick()\` and \`drainLoop()\`. This only matters for tests and future callers.
