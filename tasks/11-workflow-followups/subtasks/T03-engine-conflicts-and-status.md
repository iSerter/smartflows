# T03: Conflict choices tied to the seen conflict, ready-to-merge gate and status after a run

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/engine/workflows.ts`, `src/engine/locks.ts`, `src/engine/state.ts`, `src/engine/locks.conflict.test.ts`, `src/engine/engine.test.ts`, `src/engine/engineEvents.test.ts`, `src/engine/taskWorkflow.test.ts`, `src/cli/bin.ts`, `web/src/model/taskPresentation.ts`, `web/src/model/taskPresentation.test.ts`, `web/src/features/workbench/TaskWorkspace.tsx`, `web/src/features/workbench/sheets/ConflictSheet.tsx`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test src/engine/locks.conflict.test.ts src/engine/locks.matrix.test.ts src/engine/engine.test.ts src/engine/engineEvents.test.ts src/engine/taskWorkflow.test.ts src/engine/state.implementation.test.ts web/src/model/taskPresentation.test.ts`

---

# T03: Engine (findings #10, #11, #20)

Master Plan sections: "Ready to merge without a workflow (#10)", "Conflict choices during a resolution (#11)", "Broken config at the end of a run (#20)", the matching rows of "Edge Cases & Failure Modes", "Security & Policy Guardrails", rows 10, 11 and 20 of "Test matrix", and the list "Scenarios for #11".

These findings stay together because all three change `workflows.ts`. Write each regression test first and see it fail.

## #11 Conflict choices

### `src/engine/locks.ts`

- Add `ConflictIdentity { detectedAt; candidatePath }`, `assertSameConflict(manifest, expected)` and `assertNoLiveMaster(taskDir)`. Both throw `CommandConflictError` with a clear message. They must be called only while `task.lock` is held and must not take it themselves, because it is not reentrant.
- `candidatePath` alone does not identify a conflict: a candidate that is staged again for the same revision reuses the path. Compare `detectedAt` too.
- `registerInFlightCommand`: new optional `expectedConflict`. Check it inside the lock, next to `expectedWorkflow` and before the run is recorded.
- `commitMasterPlanWithCas`: new optional `expectedConflict`. If it is set, run both checks first inside the lock, before any file is read or written. A refusal changes neither the plan, the manifest nor the staging files.
- If `expectedConflict` is set, `commitMasterPlanWithCas` also calls `reapStaleInFlightRuns(params.taskDir)` **before** `withTaskLock`, so that a dead `master` lease cannot block a direct caller. Never call it inside the lock.

### `resolveConflict` in `src/engine/workflows.ts`

Call `reapStaleInFlightRuns`, then read `manifest.conflict` **once**. Take the identity and `humanSha256` from that read. Then follow the table in the plan section:

- `keep-human`: both checks inside the existing `withTaskLock` that changes the manifest.
- `accept-candidate`: remove the early `manifest.conflict = undefined` and the fresh `diskSha` read. Pass `expectedTargetSha256` from `conflict.humanSha256` (`null` for `(deleted)`) and `expectedConflict`. On the outcome `conflict`, call `emitTaskUpdated(slug, 'CONFLICT', …)` and then throw a `CommandConflictError` saying that the plan changed again and nothing was overwritten.
- `merge`: remove the early clear. Run both checks under the lock before the note is added. Hash the human text that goes into the note, and pass the identity and that SHA to `runMaster` through an internal option.
- `runMaster` passes the identity to `startCommand`/`registerInFlightCommand` and uses the given SHA as the initial `expectedTargetSha256`, instead of its own read. Its synthesis commits do **not** pass `expectedConflict`, because its own live run would be refused. The option must survive the delegation to a worktree engine.
- The server route in `src/server/app.ts` already passes named fields only. Do not add the internal option there.

Every failure before the commit must leave `manifest.conflict` on disk. The merge note may remain.

### CLI (`resolve-conflict` in `bin.ts`)

If the returned state still has `conflict`, print it in the style of the `master` command (`CAS CONFLICT: …` with the candidate path) and set `process.exitCode = 42`. Do not print "Conflict resolved". A `CommandConflictError` stays a normal error with exit code 1.

### UI

- Put one small helper in `taskPresentation.ts` that tells whether `state.inFlightRuns` contains a `master` run. `deriveNextAction` offers "Watch live" for a conflict if that is true or a `resolve-conflict` operation is running. A live run of another kind, such as `review`, still leads to `resolve-conflict`.
- Use the helper to disable the conflict menu item (`TaskWorkspace.tsx:880`) and the confirm button in `ConflictSheet`.

## #10 Ready to merge

Extract the gate at `state.ts:263-267` into one exported function that takes the implementation state, the workflow issue and whether the task is closed. It returns `readyToMerge: false` for an open task with an issue, and leaves closed tasks alone. `evaluateTaskState` and `getImplementation` both use it. `getImplementation` finds the issue in `workflow.issue` from `getImplementationOwner`. No stored state.

## #20 Status after a run

- Extract the evaluation part of `getTaskStatus` (lines 875-894) into a private method that takes a resolved config, workflow and issue.
- Add `statusAfterRun(slug, used)`, where `used` holds the config and workflow of the run. It calls `getTaskStatus`. Only if that throws **and** `loadProjectConfig(this.configRoot)` fails too does it evaluate the state with `used`. Rethrow the original error in every other case.
- Replace `getTaskStatus` at the ten places in the plan's table, including both exits of `runPlanBatch`, all four of `runMaster` and the milestone in `runImplement`. `runMaster` also needs `manifest` from the result. Do not change calls that come **before** work starts.
- `runImplement`: pass the run's `config` to `addHumanNote` after the build (line 3771).
- The fallback describes finished work only and never starts a run. A valid file with a deleted task workflow keeps today's behavior.

## Tests

- `locks.conflict.test.ts` (new): scenario 6 with a resolved conflict, a replaced conflict and a live `master` run; a dead `master` lease does not block; `registerInFlightCommand` with a gone or changed conflict records nothing.
- `engine.test.ts`, `engineEvents.test.ts`, `taskWorkflow.test.ts`: scenarios 1 to 5, 7 and 8. For scenario 4, let the fake registry's `detectAll` perform the `keep-human`. For scenario 5 no timing is needed. Also cover a plan edit during a merge: a new candidate is staged and nothing is overwritten.
- The existing `accept-candidate` test (`engine.test.ts:934-940`) must pass **unchanged**.
- `taskPresentation.test.ts`: scenario 9.
- `taskWorkflow.test.ts`: #10 with a build that is ready to merge and a deleted workflow, checked through `getImplementation` and `getTaskStatus`. #20: break the file during Clarify and during the last review for `runPlanBatch`, and during `runMaster`, `runSplit` and `runImplement` with a note. Another error is still thrown.
- Use fake agents and a temporary `SMARTFLOWS_HOME`.

## Acceptance criteria

- `resolveConflict` passes no freshly read SHA as `expectedTargetSha256`.
- No agent run or network call happens under `task.lock`. The command conflict matrix and the length limits of the merge note do not change.
