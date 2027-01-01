# Master Plan: Named workflows, open review findings (`11-workflow-followups`)

This plan combines P02's level of detail and test scenarios with P01's safeguards, and settles every point where the reviews disagreed. This revision also resolves `M-R01-B01` and takes up the notes of master review `M-R01`. The plan was written by reading the source at `fd17fd6`. Nothing was run or reproduced.

## Problem & Constraints

Task 08 was merged with 20 open review findings. Each one must be fixed with a test or closed with a reason, and `pnpm typecheck`, `pnpm test` and `pnpm test:browser` must pass.

### Outcome per finding

All 20 findings still apply. The subtasks are listed under "Subtasks and file ownership".

| # | Outcome | Fix in one line | Subtask |
|---|---|---|---|
| 1 | Fix | Match sandbox logins by agent ID, provider and (OpenCode) model | S2 |
| 2 | Fix | Report every workflow with a build problem by name | S2 |
| 3 | Fix | Check agent removal against the configs the server validates | S6 |
| 4 | Fix | Show unknown agents as `(not defined)` in all three editors | S6 |
| 5 | Fix | Report the place in the file where the broken setting is | S2 |
| 6 | Fix | Look up the base preset as an own property | S6 |
| 7 | Fix | The server sends `differsFromProject`; the browser stops guessing | S1, S7 |
| 8 | Fix | "Open the task" no longer needs an available workflow | S7 |
| 9 | Fix | Never select a workflow that does not exist | S6 |
| 10 | Fix | Use one shared gate for `readyToMerge` | S3 |
| 11 | Fix | Keep the conflict until the commit, and tie every choice to the conflict the user saw | S3 |
| 12 | Fix | Tell "never sent" from "outcome unknown", then check the task | S4 |
| 13 | Fix | Add the missing CLI tests | S4 |
| 14 | **Closed without a test** | Move the comment. It has no runtime behavior to test | S2 |
| 15 | Fix | Look for the existing task before selecting a workflow | S5 |
| 16 | Fix | Requeue when `createTask` reports a workflow error | S5 |
| 17 | Fix | Clear the workflow alert on every close path | S5 |
| 18 | Fix | `kick()` and `drain()` share one runner that never loses a kick | S5 |
| 19 | Fix | Kick on every reconcile | S5 |
| 20 | Fix | Fall back to the run's own config when the file cannot be loaded | S3 |

### Constraints

- State is computed, not stored. No new "current step" field.
- Human edits to the master plan are never overwritten.
- `task.lock` is held for milliseconds only. No agent run or network call moves into it.
- A change on disk must never start a GitHub sync (`src/server/app.ts:235`).
- `src/schemas/wireTypes.ts` stays free of imports from Node, Zod and the engine. `web/src/guards.test.ts` must stay green.
- `SandboxDoctorSection` and `SandboxReport` in `DoctorTab.tsx` must stay equal. A type test compares them.
- The alert IDs `sandbox-builder-login-<agentId>` and `local-build-agents` stay as they are in the normal case.
- Only the engine writes to `tasks/<slug>/`, so builders do not add files there.

### Before each fix

Line numbers refer to `fd17fd6`. The original evidence is missing from this planning worktree but is tracked in git: `git show HEAD:tasks/08-named-workflows/data/04-implementation/<scope>/review-NN.json`.

## Existing Repo Primitives to Reuse

| Primitive | Used for |
|---|---|
| `commitMasterPlanWithCas` (`src/engine/locks.ts:502`) | #11: clears `manifest.conflict` in the same lock as the commit (line 602) |
| `expectedWorkflow` check in `registerInFlightCommand` (`locks.ts:404-413`) | #11: model for checking the expected conflict under the lock, before a lease exists |
| `reapStaleInFlightRuns`, `loadLiveRuns`, `CommandConflictError` (`locks.ts`) | #11: guard while `master` runs, answered as HTTP 409 |
| `evaluateTaskState` gate (`src/engine/state.ts:263-267`) | #10 |
| `resolveTaskConfigInternal`, `readImplementationState`, `withActivity` (`workflows.ts`) | #20 |
| `addHumanNote(params, config)` (`workflows.ts:1077`) | #20: already accepts the run's config |
| `findMissingAgent`, `evaluateNamedWorkflows` (`src/engine/configLoader.ts`) | #2 |
| `config.agents[id]` check in `resolveCallableAgentId` (`src/engine/pairing.ts:110-113`) | #1: model for undefined fallback agents |
| `namedDefaultDiffersFromProject`, `stableStringify` (`src/cli/workflowCommands.ts:21-56`) | #7: already compare full configs |
| `describeWorkflows` (`src/schemas/workflowCatalog.ts`) | #7: feeds the server and the CLI |
| `delegateLongAction` (`src/cli/implementCommands.ts:635`) | #12: falls back only on `ECONNREFUSED` |
| Change token checked in `setTaskWorkflow` | #12: unchanged |
| `readIndex`, `requeueWithWorkflowAlert`, `workflowAlertId` (`src/github/intake.ts`) | #15 to #17 |
| `computePreviewEffective`, `getWorkflowSlotSource` (`web/src/model/`) | #3: mirror the server and know where a slot is set |
| `BuilderSelect` (`ImplementationTab.tsx:335`) | #4: the `(not defined)` pattern |

Test fixtures to reuse: `FakeGhTransport`, `afterStagePersist` and the `gitExec` hook; `setupEngine` and `createFakeRegistry`; `createWorkflowHarness` and `startFakeWorkflowServer`; the browser `Harness`.

## Proposed Architecture & Data Flow

There is no new subsystem, config key or stored state. A few small contracts change:

```ts
// src/schemas/wireTypes.ts
WorkflowCatalogEntryWire.differsFromProject?: boolean

// src/engine/configLoader.ts, mirrored in DoctorTab.tsx
SandboxReadinessSection.workflowAgentProblems?: { workflow: string; detail: string }[]

// src/engine/locks.ts
interface ConflictIdentity { detectedAt: string; candidatePath: string }
CasMasterCommitParams.expectedConflict?: ConflictIdentity        // only accept-candidate
registerInFlightCommand params: expectedConflict?: ConflictIdentity // only merge

// src/cli/serverClient.ts
PostToServerResult 'offline' gains code?: string
class ServerOutcomeUnknownError extends Error
```

### Sandbox login alerts (#1)

In `collectSandboxAlerts` (`src/engine/alerts.ts:161-181`):

- `loginForAgent(agentId, config, logins)` returns `undefined` if the config does not define the agent, checked with `Object.hasOwn`. This guard is required. Fallback chains may name undefined agents, because `validateAgentReferences` does not check them and a config that replaces `agents` keeps the preset's chains. Without the guard, Doctor and `/api/alerts` would throw, and the compiler would not notice.
- Otherwise it matches a login on agent ID and provider, plus the model for OpenCode.
- Fallbacks are looked up through the same function and the same config.
- **Worst severity wins.** Results are grouped by agent ID, provider and OpenCode model. If one workflow has a usable fallback and another has none, the alert is critical and names no fallback.
- **Alert IDs.** An agent ID with one binding keeps `sandbox-builder-login-<agentId>`. With several bindings, every ID gets a provider suffix, plus the model for OpenCode. Count the distinct bindings of an agent ID as builder across **all** building configs, not only the failing ones. The IDs then depend neither on the order of workflows nor on which logins work at the moment. The OpenCode title also names the model.

### Build problems per workflow (#2)

In `configLoader.ts`:

- `buildingConfigs` becomes a list of `{ workflow: string | null; config }`, where `null` is the project's own config. Update both callers, `runDoctor` and `collectAlertsForProject`. `probeBuilderLogins` and `collectSandboxAlerts` receive the configs.
- Both callers also pass the default workflow's name to `collectSandboxReadiness`, but only if `raw.defaultWorkflow` is an own key of `raw.workflows`.
- The loop at lines 634-649 no longer stops at the first problem.
- `agentProblem` describes only the project's own config. A separate `workflowAgentProblems` list holds one entry per named workflow.
- If the project's default is a project workflow, the `agentProblem` text starts with `Default workflow '<name>':`. Alerts, CLI and UI then all name it without another field.
- The entry of the default workflow is skipped if its problem equals the project's. Compare the texts before the prefix is added.

Consumers:

| Consumer | Change |
|---|---|
| `alerts.ts` | `local-build-agents` stays critical. Each workflow problem becomes the warning `local-build-agents-<workflow>`, whose title names the workflow |
| `describeSandbox` (`implementCommands.ts:506`) | One extra line per workflow problem |
| `DoctorTab.tsx` | Same optional field and one notice per workflow. The summary pill still depends only on `agentProblem` |

### Where a save error is reported (#5)

A pure helper in `configLoader.ts` turns the path of a `WorkflowUnavailableError` into a path that exists in the file. Both the default check and the loop over workflows use the helper.

**Finding the slot.** Pass lists give paths such as `planning.masterReviewPasses[<id>].reviewers`. Cut the path at the first `[`, then take its first two parts, here `planning.masterReviewPasses`. Without the cut, the lookup would search for a key that includes the brackets and never find the slot. Only the lookup uses the short form. In steps 1 and 2 the reported path keeps its full form.

1. The workflow defines the slot: `workflows.<name>.<path>`.
2. The top level defines the slot **and the workflow inherits it**: `<path>`. If the workflow replaces `agents` and so breaks a valid top-level slot: `workflows.<name>.agents`.
3. The slot comes from the preset: the `agents` map that lacks the ID, which is `workflows.<name>.agents` or `agents`.

Step 2 needs care. When a task follows the project, every top-level slot applies. A *named* workflow inherits only `implementation.builder` of the slots checked here, because `flattenWorkflow` ignores the project's process slots. The loop must therefore not blame `planning.*` at the top level.

If the loop reports a path outside `workflows.<name>`, it adds the workflow's name to the message. Otherwise the user cannot see which workflow needs the agent.

### Doc comment (#14)

Move the type `ProposalForCrossReview` above the doc comment in `src/engine/pairing.ts:136-152`, so that the comment belongs to `assignCrossReviewers`.

### Ready to merge without a workflow (#10)

Extract the gate from `evaluateTaskState` into one exported function in `state.ts`. It returns `readyToMerge: false` for an open task with a workflow issue and leaves closed tasks alone. `getImplementation` calls it with `workflow.issue`, which `getImplementationOwner` already returns.

### Conflict choices during a resolution (#11)

**Keep the conflict until the commit succeeds.** Remove the early `manifest.conflict = undefined` in both the `merge` branch (`workflows.ts:3528-3532`) and the `accept-candidate` branch (3489-3493). `commitMasterPlanWithCas` clears the conflict atomically, or replaces it if the file changed again. Any failure before the commit then leaves all three choices.

**Tie each choice to the conflict the user saw.** `resolveConflict` calls `reapStaleInFlightRuns`, then reads `manifest.conflict` once. Its `detectedAt` and `candidatePath` identify the conflict, and its `humanSha256` identifies the human text. Compare-and-swap alone is not enough, because `keep-human` resolves a conflict without changing the file. Two small helpers in `src/engine/locks.ts` cover this:

- `assertSameConflict(manifest, expected)` throws if the conflict is gone or has another identity.
- `assertNoLiveMaster(taskDir)` throws if `loadLiveRuns` contains a `master` run.

Both throw `CommandConflictError`, which the server already answers with 409. Both are called only while `task.lock` is held, in the same lock section as the change they protect:

| Choice | Where the checks run | Expected text of the plan |
|---|---|---|
| `keep-human` | Both checks, inside the existing `withTaskLock` that changes the manifest | None. The file on disk is what the user keeps |
| `accept-candidate` | Both checks, inside the lock of `commitMasterPlanWithCas`, before it reads or writes any file | `conflict.humanSha256`, or `null` if it is `(deleted)` |
| `merge` | `assertSameConflict` inside the lock of `registerInFlightCommand`. The command matrix already blocks a second `master` there | SHA-256 of the human text used in the merge note |

**`accept-candidate`.**

- It passes `expectedTargetSha256: conflict.humanSha256 === '(deleted)' ? null : conflict.humanSha256`. Remove the fresh `diskSha` read at line 3495. That read makes the comparison always succeed, so an edit saved after the conflict was detected is overwritten.
- It passes the new optional `expectedConflict`. If that is set, `commitMasterPlanWithCas` runs both checks first in its own lock. There is no separate check before the commit, because `keep-human` could succeed between the two locks. A refusal writes nothing, not even a new candidate.
- The synthesis commit inside `runMaster` does **not** pass `expectedConflict`. Its own `master` run is live and would be refused.
- If the outcome is `conflict`, the user's file is untouched and the candidate is staged again under a new conflict. Emit `emitTaskUpdated(slug, 'CONFLICT', …)` so that open pages reload, then throw a `CommandConflictError` saying that the plan changed again and nothing was overwritten. The new conflict holds the SHA of the current text, so the user can compare the texts and accept again. There is no dead end.

**`merge`.**

- It runs both checks under the lock before it adds its note, so that a normal refusal leaves no note behind. This check only saves work. The one at registration decides.
- `runMaster` gets an internal option with the conflict's identity and the SHA of the human text. It passes the identity to `registerInFlightCommand` as `expectedConflict` and uses the SHA as `expectedTargetSha256`. An edit made after the note was written then becomes a new candidate and is not overwritten.
- **If the expected conflict is gone or changed, `runMaster` throws `CommandConflictError`.** The check runs in the registration lock, next to `expectedWorkflow` and before the run is recorded. This is stronger than a check after the lease. No lease exists that would have to be completed, no agent starts, and `onStarted` is not called, so the server answers 409 and not `queued: true`.
- After registration the lease itself protects the merge, because `keep-human` and `accept-candidate` then see a live `master` run.
- The server route passes named fields only, so clients cannot set this option.

**CLI.** `smartflows resolve-conflict` must not print "Conflict resolved" when the returned state still has a conflict, which can happen after `merge`. It prints the conflict and exits with 42, as `master` does. A `CommandConflictError` is a normal error with exit code 1.

**UI.** `deriveNextAction` offers "Watch live" whenever a `master` run is in `inFlightRuns`, not only for a server operation, because the CLI runs the engine directly. The menu item in `TaskWorkspace.tsx:880` and the confirm button in `ConflictSheet` are disabled for the same reason.

### Broken config at the end of a run (#20)

- Extract the evaluation part of `getTaskStatus` (`workflows.ts:875-894`) into a private method that takes a resolved config.
- Add `statusAfterRun(slug, used)`. It calls `getTaskStatus`. Only if that throws **and** `loadProjectConfig` fails too, it evaluates the state with the config the run used. Any other error is rethrown, so its cause stays visible.
- Use it wherever finished work is followed by `getTaskStatus`:

| Command | Lines |
|---|---|
| `runPlanBatch` | 1297, 1348 |
| `runMaster` | 2490, 2579, 2620, 2666 |
| `runApprove` | 3069 |
| `runSplit` | 3324 |
| `runImplement` | 3763 (milestone), 3782 |
| `runCheck` | 3806 |

- `runImplement` also saves its note after the build with `addHumanNote` and no config (3771). With a broken file, that marks a finished build as failed. Pass the run's `config`.

A task whose own workflow was deleted while the file is valid keeps today's behavior: `getTaskStatus` succeeds and reports the workflow issue.

### Lost connection after a workflow change (#12)

The reviews recommend combining both proposals, and this plan does:

1. `postToServer` adds the error `code` to an `offline` result.
2. `delegateSetWorkflowToServer` returns `{ delegated: false }` only for a missing token, a server that was offline before the request, or `ECONNREFUSED`.
3. Any other lost connection throws `ServerOutcomeUnknownError`. So does a 2xx answer whose body cannot be read, which today ends as "Server returned HTTP 200".
4. `workflowCommands.ts` catches that error and reads the task's current choice.
   - It equals the target: report success with the current badge.
   - Otherwise, or if reading fails: stop with exit code 1 and this message: `Lost the connection to smartflows serve while changing the workflow of '<slug>'. The change may have been applied or may still be in progress. Check it with: smartflows workflow <slug>`

The CLI never sends a second write after an unknown outcome. P01's local retry would be safe because of the token, but it adds paths for little gain.

### CLI tests (#13)

Tests only, listed in the test matrix. The code appears correct already. If a test fails, it has found a real bug that belongs to this task.

### GitHub intake (#15 to #19)

**#15: find the existing task first.** In `processOne`, right after the issue and author checks, look up `rec.slug` in the worktree index and check whether `data/manifest.json` exists there.

- If it does, clear the workflow alert, and skip workflow selection and both workflow checks. This also repairs records that the bug has already requeued, which a check just before the worktree step would not reach.
- The record then passes through the remaining stages, which skip `createTask`. Caps, claims and allowlists still apply.
- If the manifest already lists proposals, the user has planned the task by hand. Set the stage to `running` without starting a second batch, which would repeat paid runs.
- Otherwise planning starts and reports a missing workflow on the task itself, where the user can change it.

**#16: workflow removed while the worktree is created.** Catch only `UnknownWorkflowError` and `WorkflowUnavailableError` around `createTask` and call `requeueWithWorkflowAlert`. The slug stays on the record, so the worktree is reused. The pass continues with the next issue. Other errors still propagate, because the crash tests depend on that.

**#17: clear the alert on every close path.** One helper closes the record and clears `github-workflow-<projectId>-<issue>`. Use it for all five paths in `processOne`: issue gone, pull request, rejected author, claim refused with 404/410, and lost claim. Clear the same alert in `removeTask` (`manager.ts:616-624`) and when `sync.ts:988` closes a finished task.

**#18: one runner that never loses a kick or a failure.**

```ts
kick(): void {
  if (this.stopped) return
  this.rerunRequested = true
  if (!this.drainPromise) void this.startPasses(this.abortController.signal).catch(() => {})
}

async drain(signal?: AbortSignal): Promise<void> {
  while (this.drainPromise) await this.drainPromise // never rejects
  if (this.stopped || signal?.aborted) return
  await this.startPasses(signal) // rejects for this caller
}

private startPasses(signal?: AbortSignal): Promise<void> {
  const run = this.runPasses(signal)
  this.drainPromise = run.catch(() => {})
  return run
}

private async runPasses(signal?: AbortSignal): Promise<void> {
  try {
    do {
      this.rerunRequested = false
      await this.drainOnce(signal)
    } while (this.rerunRequested && !this.stopped && !signal?.aborted)
    if (!this.stopped && !signal?.aborted) this.clearIntakeError()
  } catch (err) {
    if (!this.stopped && !signal?.aborted) this.reportIntakeError(err)
    throw err
  } finally {
    this.drainPromise = null
    if (this.rerunRequested && !this.stopped) this.kick()
  }
}
```

- **Failures are observed.** Today the promise in `kick()` has no rejection handler and `src/` has no process-level one, so by Node's default one failed GitHub request can end `smartflows serve`. A failed pass now raises the warning `github-intake-error-<projectId>`, and the next successful pass clears it.
- **A kick during a failing pass is kept,** because the check is in `finally`. There is no tight loop: each further pass needs a new kick.
- **Passes never overlap.** A waiting `drain()` checks again in a loop, so a restart cannot run next to it.
- **The runner needs a real `await` before `finally`.** `drainOnce` must stay `async`. Otherwise `finally` could clear `drainPromise` before `startPasses` sets it.

**#19: kick on every reconcile.** `reconcileProject` always ends with `rt.worker.kick()`, so saving in Settings starts queued issues also on a host that does not poll. Editing the file by hand still starts nothing.

### Difference from the project default (#7)

- Move `stableStringify` and `namedDefaultDiffersFromProject` from the CLI to `src/schemas/workflowCatalog.ts`. The CLI imports them from there.
- `describeWorkflows` sets `differsFromProject: true` on the entry named like the default if its full config differs. Otherwise the field is absent, which means no hint.
- The New Task form reads only this flag. Remove `workflowSummariesEqual` and the browser's own comparison. The server ships the UI, so a fallback would only keep the incomplete comparison alive.

### New Task form (#8)

- "Open the task" works as soon as the task exists. Refuse only if `(!created || sendToPlanning) && !selectedAvailable`.
- "Start planning" is disabled while the workflow is unavailable, also for a created task. The server would refuse it anyway.
- A named workflow that has disappeared from the catalog counts as unavailable. Today a missing entry counts as available. Show that it is no longer defined in `smartflows.json`.

### Settings (#3, #4, #6, #9)

**#3, `findAgentReferences` in project scope.** Check the same configs as the server:

- `computePreviewEffective(raw, presets, null)`, unless the default workflow has its own `agents`. In that case check only `raw.fallbacks` for the project.
- Each project workflow without its own `agents`, as today.
- Report each reference where the slot is set. Use `workflows.<name>.` if a workflow defines the slot or a named workflow takes it from its preset. Use the plain path for project slots. Drop duplicates, so that a reference of the default workflow is not listed twice, once under a path that does not exist.
- The two-argument form for the workflow scope stays.

**#4, unknown agents.** A shared helper lists the defined agents plus the used ones and marks unknown IDs. Unknown IDs appear as `<id> (not defined)`:

- `PlanningTab`: clarify agent, synthesizer, decomposer and proposal agents.
- `PassesTab`: explicit reviewers.
- `ImplementationTab`: explicit reviewers in `PassListEditor`, which already lists them but without the label.

**#6.** `computePreviewEffective` uses a preset name only if it is a string and an own property of `presets`. Otherwise it uses `plan-standard`. `computeProjectPreviewEffective` also uses `raw.defaultWorkflow` for its lookups only if it is a string, because the JSON tab can hold any value there.

**#9.** `resolveSelectedWorkflow` returns the first of these that exists: the user's pick, the first project workflow, the default, `raw.preset`, the first preset. `handleConfirmRemove` in `WorkflowsTab.tsx` sets the pick to `null` and no longer repeats the unchecked logic.

### Subtasks and file ownership

| Wave | Subtask | Findings | Files |
|---|---|---|---|
| 0 | S1 Catalog contract | 7 (server, CLI) | `wireTypes.ts`, `workflowCatalog.ts`, imports in `workflowCommands.ts` and `bin.ts` |
| 1 | S2 Alerts and config | 1, 2, 5, 14 | `alerts.ts`, `configLoader.ts`, `pairing.ts`, `implementCommands.ts`, `DoctorTab.tsx`, `implementationSettings.test.ts` |
| 1 | S3 Engine | 10, 11, 20 | `workflows.ts`, `locks.ts`, `state.ts`, `bin.ts`, `taskPresentation.ts`, `TaskWorkspace.tsx`, `ConflictSheet.tsx` |
| 1 | S4 CLI | 12, 13 | `serverClient.ts`, `workflowCommands.ts` |
| 1 | S5 GitHub | 15 to 19 | `intake.ts`, `manager.ts`, `sync.ts` |
| 1 | S6 Settings | 3, 4, 6, 9 | `settingsModel.ts`, `workflowSettings.ts`, `PlanningTab.tsx`, `PassesTab.tsx`, `ImplementationTab.tsx`, `WorkflowsTab.tsx` |
| 1 | S7 New Task form | 7 (browser), 8 | `NewTaskSheet.tsx`, `workflowModel.ts` |
| 2 | S8 Browser tests and docs | all | `web/e2e/workflows.e2e.ts`, documentation, `CHANGELOG.md` |

Each subtask also owns the tests next to its files. Wave 1 subtasks share no file and can run in parallel. S6 puts its render tests in a new file, because S2 owns `implementationSettings.test.ts`. S3 owns the engine tests that #11 needs: `engine.test.ts`, `engineEvents.test.ts`, `taskWorkflow.test.ts` and a new `locks.conflict.test.ts`.

## Edge Cases & Failure Modes

| Case | Expected behavior |
|---|---|
| Fallback chain names an undefined agent (#1) | It is skipped. Doctor and `/api/alerts` do not throw |
| Same agent and provider, fallback only in one workflow (#1) | One critical alert, whatever the order |
| One of an agent's two logins starts to work (#1) | Its alert disappears and the other alert keeps its ID |
| Several workflows have build problems, the project has none (#2) | One warning each and no critical alert |
| Default workflow and project have the same problem (#2) | One critical alert that names the default workflow |
| Top-level `agents` lacks an agent that a preset slot needs (#5) | The path is `agents`, not a workflow path |
| Named workflow fails on a preset slot while the top level sets the same slot (#5) | The top-level slot is not blamed, because the workflow ignores it |
| Unknown reviewer in a pass list, even with a dot in the pass ID (#5) | The slot is found, because the path is cut at the first `[` |
| Workflow deleted, or synthesis fails, during a merge (#11) | The conflict and all three choices remain. The merge note remains too, so a retry adds a second scoped note |
| `keep-human` during a live merge (#11) | Refused with a clear message (409) |
| `keep-human` just before the merge registers its run (#11) | `keep-human` wins. The merge fails with `CommandConflictError`, without a lease or an agent run. Its unused scoped note remains |
| `keep-human` and `accept-candidate` at the same time (#11) | The first one to get the lock wins. The other is refused and writes nothing |
| User edits the plan after the conflict was detected, then accepts the candidate (#11) | The edit stays, a new conflict is recorded and the call fails with 409. Accepting again works |
| User edits the plan during a merge (#11) | A new candidate is staged and nothing is overwritten |
| User deleted the plan before the conflict was detected (#11) | `accept-candidate` expects no file and commits. `merge` needs both texts and fails before it changes anything |
| Merging process dies (#11) | Its lease is reaped and the choices can be used again |
| Config breaks, then is repaired before the state is read (#20) | The normal path succeeds |
| `getTaskStatus` fails for another reason (#20) | The error is rethrown |
| Server is still applying the change when the CLI reads (#12) | The CLI reports an unknown outcome and never "not applied" |
| Another user set a different workflow meanwhile (#12) | Also reported as unknown, with the command to check |
| Issue already requeued by the old bug (#15) | Repaired on the next pass and its alert is cleared |
| Task exists and was planned by hand (#15) | No second planning batch |
| `smartflows.json` is broken when a kick arrives (#18) | A warning is raised and the server keeps running |
| Worker stopped with a rerun pending (#18) | No further pass and no alert about the abort |
| The only proposal agent is unknown (#4) | It stays visible. Add a known agent first, then remove it |
| `extends` or `preset` is `null`, a number or `"constructor"`, or `defaultWorkflow` is not a string (#6, #9) | The preview does not break. It uses `plan-standard` if no valid preset is named |
| Workflow deleted after the task was created (#8) | "Open the task" works and "Start planning" is disabled |

**Risk with existing tests (#18).** `drain()` now runs again if a kick arrives during its pass, for example from a planning run that ends. Tests in `intake.test.ts` that expect exactly one pass may need an explicit cap or a blocked run. Adjust such a setup, but do not weaken the rerun.

## Security & Policy Guardrails

- **Human edits:** no path clears a conflict before a commit or an explicit human choice. No path takes the expected SHA from a fresh read just before the commit. The identity checks under `task.lock` cover the case that compare-and-swap cannot see, which is a choice that leaves the file unchanged.
- **Missing workflows stay strict:** `split`, `approve`, `implement`, `check` and the `ack` commands keep refusing. #10 only makes the reported state stricter.
- **The fallback config (#20)** describes finished work. It never starts a run.
- **Local builds:** consent and backend selection do not change. The new alerts only report.
- **GitHub:** allowlists, claims, caps and `effectiveGithubEnabled` run as before. #15 skips only the workflow checks, and only if the task's manifest exists in the worktree indexed for that issue. #19 adds no trigger for changes on disk.
- **Config names as keys:** every new lookup by a name from the config uses `Object.hasOwn`.
- **Secrets:** the server token never appears in the new CLI messages. Alerts carry only agent IDs, providers, models and the existing kind of detail text.
- **Locks:** #11 removes two writes and adds only short checks inside existing lock sections. `task.lock` is not reentrant, so the two helpers must not take it themselves, and `reapStaleInFlightRuns` runs before the lock. The lock order does not change.
- **Subscriptions only:** no new provider and no model API call.

## Verification Strategy

Write each regression test first and see it fail on the current code. The tests for #13 may pass at once, because they only add coverage. All tests use fake agents and a temporary `SMARTFLOWS_HOME`.

### Test matrix

| # | Test file | Scenario |
|---|---|---|
| 1 | `alerts.test.ts` | One agent ID with two providers and with two OpenCode models: the right one is named. Critical wins in both orders. With two bindings, the alert ID is the same whether one or both logins are missing. Custom `agents` with inherited preset fallbacks and a missing login does not throw. The `login()` helper needs a provider parameter |
| 2 | `configLoader.implementation.test.ts`, `alerts.test.ts`, `implementationSettings.test.ts` | Healthy project with two broken workflows: two named warnings and no `local-build-agents`. A broken named default is named once, both in Doctor and in the alerts of `collectAlertsForProject`. Doctor renders the notices |
| 3 | `settingsModel.test.ts` | Default workflow overrides a slot: an unused agent can be removed. Default workflow turns on implementation: a used reviewer is blocked. Assert the exact list without duplicates |
| 4 | New render test in `web/src/features/settings/`, `workflows.e2e.ts` | `ghost (not defined)` appears in every select and list of the three editors. In the browser it can be removed |
| 5 | `configLoader.workflows.test.ts` | Slot from the workflow, the top level and the preset, each for the default and for another workflow. An unknown reviewer in `masterReviewPasses` and in `codeReviewPasses`. A workflow that replaces `agents` gives `workflows.<name>.agents` |
| 6 | `settingsModel.test.ts` | `extends: "constructor"`, `preset: "toString"` and `null` give the `plan-standard` preview. A `defaultWorkflow` that is a number or an object does not break the project preview |
| 7 | `workflowLayers.test.ts`, `workflowModel.test.ts` | Only the synthesis agent differs: the flag is set and the form uses it. Equal configs: no flag |
| 8 | `workflows.e2e.ts` | Create a task, let the plan start fail, make the workflow unavailable: "Start planning" is disabled and "Open the task" opens it. Repeat with a deleted workflow |
| 9 | `workflowSettings.test.ts` | Unknown default with and without project workflows, and after a removal |
| 10 | `taskWorkflow.test.ts` | A build is ready to merge, then its workflow is deleted: `getImplementation` and `getTaskStatus` both report `false` |
| 11 | `locks.conflict.test.ts`, `engine.test.ts`, `engineEvents.test.ts`, `taskWorkflow.test.ts`, `taskPresentation.test.ts` | See the list below |
| 12 | `serverClient.test.ts`, `workflowCommands.test.ts` | Server applies the change and drops the socket: success. Server drops it without applying: unknown outcome, no second write, no "not applied". Partial 200 body: same handling. `ECONNREFUSED`: local path |
| 13 | `workflowCommands.test.ts` | `review` preview counts the task workflow's first agent, not the project's. `implement` preview shows the task workflow's builder while the project has implementation off. `split`, `approve`, `check`, `ack-protected-paths` and `ack-baseline` refuse a missing workflow |
| 14 | None | Comment only |
| 15 | `intake.test.ts` | Crash right after `createTask`, then the workflow is removed: not requeued. A record that is already requeued with its slug is repaired and its alert is cleared. A task with proposals gets no second batch |
| 16 | `intake.test.ts` | Remove the first issue's workflow through the `gitExec` hook: it is requeued with an alert and the second issue proceeds in the same pass |
| 17 | `intake.test.ts`, `manager.test.ts`, `sync.test.ts` | The alert is cleared on all five close paths, by `removeTask` and when a finished task is synced |
| 18 | `intake.test.ts` | Kick during `drain()`. Kick during a failing pass. HTTP 500 in a kicked pass: alert, no unhandled rejection, and a later kick clears it. Aborted `drain(signal)` with a kick and a second waiting `drain()`: no overlap |
| 19 | `manager.test.ts` | Standby host with a queued issue: fix the config and reconcile, and it starts. A change on disk alone starts nothing |
| 20 | `taskWorkflow.test.ts` | Break the file during Clarify and during the last review: `runPlanBatch` returns its results at both exits. Same for `runMaster`, `runSplit` and `runImplement` with a note. Another error is still thrown |

Scenarios for #11:

1. The workflow is deleted between the first check and `runMaster`: the call fails and the conflict stays on disk.
2. The synthesis fails: same result.
3. `keep-human`, `accept-candidate` and a second `merge` are refused with `CommandConflictError` during a live merge.
4. `keep-human` wins just before the merge registers. The fake registry's `detectAll`, which `runMaster` calls before registration, performs the `keep-human`. The merge throws `CommandConflictError`, `onStarted` is not called, `inFlight` is empty and no agent ran.
5. The plan is edited after the conflict was recorded and before `accept-candidate` is called. The call throws `CommandConflictError`, the edited file is byte-identical, and a conflict with a new `humanSha256` is present. A second `accept-candidate` commits. No timing is needed, and the test fails on the current code.
6. `commitMasterPlanWithCas` with an `expectedConflict` that `keep-human` has already resolved, while the file still has the expected SHA: it throws, and the plan, manifest and staging files are unchanged. Repeat with a replaced conflict and with a live `master` run.
7. `keep-human` with an outdated conflict identity is refused and does not mark an agent's revision as written by a human.
8. The human deleted the plan, so `humanSha256` is `(deleted)`: `accept-candidate` commits. If the file was created again meanwhile, it is not overwritten.
9. "Watch live" is offered for a `master` run started from the CLI.

The existing test for `accept-candidate` (`engine.test.ts:934-940`) must pass unchanged.

### Final gate

1. `pnpm typecheck && pnpm test`. On a busy machine: `pnpm test --maxWorkers=4 --minWorkers=1`.
2. `pnpm test:browser`
3. Search for leftovers: `workflowSummariesEqual`, callers that still use the old `buildingConfigs` shape, and any `diskSha` passed as `expectedTargetSha256` in `resolveConflict`.

Do not run the smoke scripts. They use real CLIs and need a request.

### Documentation

| File | Change |
|---|---|
| `docs/dev-guide/architecture.md` | The conflict stays until the commit, each choice applies only to the conflict it was made for, and which choices are refused meanwhile. The state after a run with a broken config |
| `docs/dev-guide/github-automation.md` | A workflow removed during worktree creation, existing tasks, the new intake warning, and start after saving on a standby host |
| `docs/dev-guide/quickstart.md` | Where save errors point, and `resolve-conflict` during a merge or after another edit |
| `docs/dev-guide/sandboxing.md` | Alerts per workflow, if the guide describes the Doctor output |
| `README.md`, `.agents/skills/smartflows/SKILL.md` | Only where they describe changed behavior |
| `CHANGELOG.md` | An "Unreleased" section with the fixes |

The table "Outcome per finding" is the closing record. S8 repeats it in its commit body with any deviation found during the build.

### Coverage of review items

| Items | Decision | Section |
|---|---|---|
| `M-R01-B01` | Integrated: expected SHA from the conflict, checks inside the commit lock, `CommandConflictError` from `runMaster`. That check runs at registration instead of after the lease, so nothing has to be cleaned up | Conflict choices during a resolution (#11) |
| `P01-R01-A01`, `P01-R01-F01`, `P02-R01-A03` | Integrated | Conflict choices during a resolution (#11) |
| `P02-R01-A07`, `P02-R01-F01` | Integrated, plus the gap before the lease | Conflict choices during a resolution (#11) |
| `P01-R01-A02`, `P01-R01-F02`, `P02-R01-A08`, `P02-R01-F02` | Integrated | GitHub intake (#15 to #19) |
| `P02-R01-A09` | Integrated | GitHub intake (#15 to #19) |
| `P02-R01-A01`, `P02-R01-F03` | Integrated | Sandbox login alerts (#1) |
| `P02-R01-A02` | Integrated | Build problems per workflow (#2) |
| `P02-R01-A10` | Integrated, limited to slots the workflow really inherits | Where a save error is reported (#5) |
| `P02-R01-A05` | Integrated | Settings (#3, #4, #6, #9) |
| `P02-R01-A06` | Integrated, also for deleted workflows | New Task form (#8) |
| `P02-R01-A04` | Integrated | Test matrix |
| `P02-R01-A11` | Integrated | Documentation, Outcome per finding, Subtasks and file ownership |
| Non-blocking notes of `M-R01` | All four integrated | Sections for #1, #2, #5 and #6 |

## Explicit Non-Goals

- **`delegateActionToServer`** treats a lost connection as "offline" and might start a planning run twice. Runs have no change token, so this needs its own design. Record it as a follow-up.
- No GitHub intake or sync after a manual edit of `smartflows.json`.
- No general isolation of intake errors per issue. Only the two workflow errors are caught; other failures end the pass, are reported, and are tried again at the next kick.
- No new config keys, no schema change and no change to how workflows are layered.
- No redesign of Doctor, the Settings tabs, the conflict sheet or the New Task form.
- No removal of a merge note whose merge was refused or failed. It is scoped, so later runs do not use it.
- No change to the length limits of the merge note, to the command conflict matrix, to `@iserter/cli-agents` or to the sandbox drivers.
- No check of fallback chains when saving. Undefined fallback agents are still skipped.
- No restoring or editing of the deleted `tasks/` files in this worktree.
