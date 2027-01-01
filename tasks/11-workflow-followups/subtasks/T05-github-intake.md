# T05: GitHub intake: existing tasks, workflow errors, alerts and one runner

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/github/intake.ts`, `src/github/intake.test.ts`, `src/github/manager.ts`, `src/github/manager.test.ts`, `src/github/sync.ts`, `src/github/sync.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test src/github/intake.test.ts src/github/manager.test.ts src/github/sync.test.ts src/server/githubAutomation.e2e.test.ts`

---

# T05: GitHub intake (findings #15 to #19)

Master Plan sections: "GitHub intake (#15 to #19)", the #15 to #18 rows of "Edge Cases & Failure Modes", "Risk with existing tests (#18)", the GitHub point of "Security & Policy Guardrails", and rows 15 to 19 of "Test matrix".

Write each regression test first and see it fail. Reuse `FakeGhTransport`, `afterStagePersist` and the `gitExec` hook.

## #15 Find the existing task first (`processOne`)

- Right after the issue and author checks, look up `rec.slug` in the worktree index (`readIndex`) and check whether `<worktreeDir>/<tasksDir>/<slug>/data/manifest.json` exists. The index entry must belong to this issue (`issueNumber`).
- If it exists, clear the workflow alert, and skip workflow selection **and** both workflow checks (stage 1.5 and the one before `ensureTaskWorktree`).
- A record that the bug already requeued has the stage `queued` and no `workflow`. It must pass the remaining stages. Caps, claims and allowlists still apply, and `createTask` is skipped because the manifest exists.
- If the manifest already lists proposals, set the stage to `running` without calling `runPlanBatch`. Otherwise planning starts as usual, and a missing workflow is reported on the task.

## #16 Workflow removed while the worktree is created

Around `createTask`, catch only `UnknownWorkflowError` and `WorkflowUnavailableError` and return `requeueWithWorkflowAlert(…)` with the same kind of title and detail as the existing checks. The slug stays on the record, so the worktree is reused. Every other error still propagates, because the crash tests depend on that.

## #17 Clear the alert on every close path

- One helper in `intake.ts` closes the record and clears `github-workflow-<projectId>-<issue>`. Use it for all five paths: issue gone, pull request, rejected author, claim refused with 404/410, and lost claim. Keep what each path writes today, such as `processedTriggers` and `githubPostingDisabled`.
- `removeTask` in `manager.ts`: clear the alert of each record it closes.
- `sync.ts:988`: clear it when the next stage is `closed`.

## #18 One runner

Implement `kick`, `drain`, `startPasses` and `runPasses` as shown in the plan section. They replace `drainLoop`. Keep these points:

- `drainOnce` stays `async`. Otherwise `finally` could clear `drainPromise` before `startPasses` sets it.
- `drainPromise` never rejects. `drain()` rejects for its own caller. `kick()` never causes an unhandled rejection.
- A failed pass raises the warning `github-intake-error-<projectId>` (source `automation`), and the next successful pass clears it. A stopped worker or an aborted signal raises nothing and starts no further pass.
- `reportIntakeError` must not throw, so that `finally` always runs with the original error.
- `waitForIdle()` and `stop()` keep working when a pass restarts in `finally`.

## #19 Kick on every reconcile

`reconcileProject` always ends with `rt.worker.kick()`, not only for a new runtime, and also on a standby host. The early returns for disabled or invalid projects stay. A change on disk alone must still start nothing (`src/server/app.ts:235`).

## Tests

Cover rows 15 to 19 of the matrix:

- #15: a crash right after `createTask`, then the workflow is removed: not requeued. A record that is already requeued with its slug is repaired and its alert is cleared. A task with proposals gets no second batch.
- #16: remove the first issue's workflow through the `gitExec` hook. It is requeued with an alert, and the second issue proceeds in the same pass.
- #17: all five close paths, `removeTask`, and the sync of a finished task.
- #18: a kick during `drain()`; a kick during a failing pass; HTTP 500 in a kicked pass gives an alert and no unhandled rejection, and a later kick clears it; a broken `smartflows.json` during a kick gives a warning only; an aborted `drain(signal)` with a kick and a second waiting `drain()` never overlap; a stopped worker with a pending rerun does nothing more.
- #19: a standby host with a queued issue starts it after the config is fixed and reconciled. A change on disk alone starts nothing.

`drain()` now runs again if a kick arrives during its pass. An existing test that expects exactly one pass may need an explicit cap or a blocked run. Adjust such a setup, but do not weaken the rerun or the assertion.

## Out of scope

No general isolation of errors per issue, no new trigger, and no change to caps, claims or allowlists.
