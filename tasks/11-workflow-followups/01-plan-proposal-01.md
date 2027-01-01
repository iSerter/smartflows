# Plan Proposal P01: Named workflows, open review findings

## 1. Problem & Constraints

Task 08 was merged with 20 open review findings. Each must be fixed with a test or closed with a reason, and `pnpm typecheck`, `pnpm test` and `pnpm test:browser` must pass.

**Basis of this plan.** I checked every finding by reading the current source. I had no shell, so nothing was run or reproduced.

- All 20 still apply, #9 and #18 only in narrower cases than the brief suggests.
- The review records in `tasks/08-named-workflows/` are deleted in this worktree, so I could not compare my fixes with the suggested ones. They look tracked: try `git show HEAD:tasks/08-named-workflows/data/04-implementation/<scope>/review-NN.json` before each fix.
- I opened one file outside the workspace: the harness's saved output of my own search of this repository.

**Outcome per finding**

| # | Verdict | Fix in one line |
|---|---|---|
| 1 | Fix | Match sandbox logins by agent ID, provider and (OpenCode) model |
| 2 | Fix | One alert per workflow with a build problem, naming the workflow |
| 3 | Fix | Check agent removal against the configs the server validates |
| 4 | Fix | Show unknown agents as `(not defined)` in both editors |
| 5 | Fix | Report the path where the broken slot is really set |
| 6 | Fix | Own-property lookup of the base preset |
| 7 | Fix | Server sends `differsFromProject`; the browser stops guessing |
| 8 | Fix | Skip the availability check once the task exists |
| 9 | Fix | Never select a workflow that does not exist |
| 10 | Fix | Apply the missing-workflow gate in `getImplementation` too |
| 11 | Fix | Leave the conflict in place until the merge commits |
| 12 | Fix | Tell "never sent" from "outcome unknown" |
| 13 | Fix | Add the missing CLI tests |
| 14 | Close without a test | Comment only; no behavior to test |
| 15 | Fix | Skip the workflow check when the task already exists |
| 16 | Fix | Requeue on a workflow error from `createTask` |
| 17 | Fix | Clear the workflow alert on every close path |
| 18 | Fix | Run again after `drain()` when a kick arrived |
| 19 | Fix | Kick on every reconcile |
| 20 | Fix | Use the batch's own config if the file cannot be loaded |

**Constraints from `AGENTS.md` that shape the fixes**

- State is computed, not stored.
- Human edits to the master plan are never overwritten.
- `task.lock` is held for milliseconds only.
- A change on disk must never start a GitHub sync (`src/server/app.ts:235`).
- `wireTypes.ts` stays free of Node, Zod and engine imports.

## 2. Existing Repo Primitives to Reuse

| Primitive | Used for |
|---|---|
| `namedDefaultDiffersFromProject`, `stableStringify` (`src/cli/workflowCommands.ts:21-56`) | #7: already compares full configs |
| `describeWorkflows` / `buildEntry` (`src/schemas/workflowCatalog.ts`) | #7: carries the flag to the browser |
| `evaluateNamedWorkflows`, `findMissingAgent` (`src/engine/configLoader.ts`) | #2 |
| `computePreviewEffective(raw, presets, choice)` | #3: tested to match the server's `resolveWorkflow` |
| `BuilderSelect` (`ImplementationTab.tsx:316-347`) | #4: the `(not defined)` pattern |
| Implementation gate in `evaluateTaskState` (`src/engine/state.ts:263-267`) | #10 |
| `commitMasterPlanWithCas` (`src/engine/locks.ts:602`) | #11: already clears `manifest.conflict` on commit |
| Change token checked in `setTaskWorkflow` under `task.lock` | #12: makes a local retry safe |
| `requeueWithWorkflowAlert`, `workflowAlertId`, `readIndex` | #15 to #17 |

Test fixtures to reuse:

- **GitHub:** `FakeGhTransport` and the `afterStagePersist` crash hook.
- **Engine:** `setupEngine` and `createFakeRegistry`.
- **CLI:** `createWorkflowHarness` and `startFakeWorkflowServer`.
- **Browser:** the e2e `Harness`.

## 3. Proposed Architecture & Data Flow

No new subsystem, config key or stored state. There are three small contract changes:

- `WorkflowCatalogEntryWire.differsFromProject?: boolean`
- `SandboxReadinessSection.workflowAgentProblems?: { workflow: string; detail: string }[]`
- `PostToServerResult` of kind `offline` gains `mayHaveReached?: boolean`

### 3.1 Alerts and configuration (#1, #2, #5, #14)

**#1, `src/engine/alerts.ts:161-181`**
- `loginOf(config, agentId)` reads the agent from that config. It matches a login on agent ID and provider, plus model when `login.model` is set.
- Fallbacks are looked up through the same config.
- Dedupe on agent ID, provider and OpenCode model. If the same key occurs in several configs, keep the worst severity.
- Keep the alert ID `sandbox-builder-login-<agentId>` for the first variant. Add a provider/model suffix only for further variants.

**#2, `src/engine/configLoader.ts:634-649`**
- `buildingConfigs` carries `{ workflow: string | null, config }`, and the loop no longer stops at the first problem.
- `agentProblem` and the critical `local-build-agents` alert describe only the project's own config.
- Each workflow problem becomes a warning `workflow-build-agents-<name>` whose title names the workflow.
- Skip the entry for a named default if its text equals the project's problem.
- Update both callers (`runDoctor`, `collectAlertsForProject`), `src/cli/implementCommands.ts:506`, and `DoctorTab.tsx`, which has its own copy of the type.

**#5, `saveProjectConfig`, `configLoader.ts:157-197`**
- A pure helper decides where a failing slot was set:
  1. the workflow, if it defines the slot
  2. otherwise the project's top level, if it defines the slot
  3. otherwise the place whose `agents` lacks the ID
- Both the default check and the per-workflow loop use it.

**#14:** move the doc comment from `ProposalForCrossReview` to `assignCrossReviewers` in `src/engine/pairing.ts`.

### 3.2 Engine (`src/engine/workflows.ts`: #10, #11, #20)

**#10**
- Extract the gate from `evaluateTaskState` into one exported function in `state.ts`. It returns `readyToMerge: false` for an open task with a workflow issue.
- `getImplementation` uses the same function. `getImplementationOwner` already returns `workflow.issue`, so its signature does not change.

**#11**
- Delete the early clear in the `merge` branch (lines 3528-3532). A successful commit already clears the conflict, and a new conflict replaces it.
- Any failure before the commit then leaves the choices intact, not only a deleted workflow.
- The conflict is now visible during the merge. `keep-human` must therefore be refused while a `master` run is live, or the merge could overwrite the version the user just chose. Refuse `accept-candidate` then too.

**#20**
- Add `statusAfterRun(slug, used)`. It calls `getTaskStatus`. If that throws and the project config cannot be loaded either, it evaluates the state with the config the run used. Any other error is rethrown.
- Extract the evaluation part of `getTaskStatus` so both paths share it.
- Use the helper at both exits of `runPlanBatch`, and at the ends of `runMaster`, `runSplit` and `runImplement`, which have the same fault after costly runs.

### 3.3 CLI (#12, #13)

**#12**
- `postToServer` sets `mayHaveReached` unless the error code proves that no connection was made, such as `ECONNREFUSED`, `ENOTFOUND` or `EHOSTUNREACH`.
- `delegateSetWorkflowToServer` passes this on, also for a 2xx answer with an unreadable body.
- When the outcome is unknown, `workflowCommands.ts`:
  1. Reads the task's current choice. If it equals the target, report success.
  2. Otherwise applies the change locally with the same token.
  3. If the token is stale, reads the choice again. If it now equals the target, report success. Otherwise show the existing "not applied" message.

**#13:** tests only, see section 6. If one of them fails, that is a real bug to fix in this task.

### 3.4 GitHub intake (#15 to #19)

**#15**
- Near the start of `processOne`, look up the slug in the worktree index and check whether the task's manifest exists there.
- If it does, skip workflow selection and both workflow checks, and clear the workflow alert. This also repairs records that the bug already requeued.
- Planning then fails on the task itself, where the user can change the workflow.

**#16**
- Catch only `UnknownWorkflowError` and `WorkflowUnavailableError` around `createTask`, and call `requeueWithWorkflowAlert`.
- The slug stays on the record, so the worktree is reused. Other errors still propagate, because the crash tests depend on that.

**#17**
- One `closeIssue` helper in `intake.ts` updates the record and clears `github-workflow-<projectId>-<issue>`. Use it for all five close paths.
- `removeTask` in `manager.ts:616-624` clears the same alert.

**#18**
- `kick()` and `drain()` share one runner. When it finishes and a rerun was requested, it starts another pass, unless the worker was stopped.
- Check the flag in the same step that resets `drainPromise`, so no kick falls between the two.
- **Related risk:** the promise made in `kick()` has no rejection handler, and I found no `unhandledRejection` handler in `src/`. By Node's default, one failed GitHub request could end the server process. Catch it and raise a `github-intake-error-<projectId>` warning, which the next successful pass clears. #19 makes kicks more frequent, so this belongs in the same change.

**#19:** `reconcileProject` always kicks at the end. This covers saving in Settings. Editing the file by hand still does not start intake, in line with the rule in `app.ts:235`.

### 3.5 Web UI (#3, #4, #6 to #9)

- **#3:** in project scope, `findAgentReferences` checks `computePreviewEffective(raw, presets, null)`, unless the default workflow has its own `agents`. It also checks each named workflow without its own `agents`, and drops duplicates. The two-argument form stays.
- **#4:** a shared helper lists known and used agent IDs and marks unknown ones `(not defined)`. Use it for clarify, synthesizer, decomposer, proposal agents and explicit reviewers.
- **#6:** use `Object.hasOwn` for the preset lookup in `settingsModel.ts:371`, with `plan-standard` as the fallback.
- **#7:**
  - Move the CLI comparison to `src/schemas/workflowCatalog.ts`.
  - Set the flag on the entry named like the default, and read it in `NewTaskSheet.tsx`.
  - Remove `workflowSummariesEqual` and the browser's own comparison.
- **#8:** in `NewTaskSheet.tsx:129`, refuse only when `!created && !selectedAvailable`.
- **#9:** `resolveSelectedWorkflow` returns the default only if it is a project workflow or a preset. Otherwise it returns a valid `raw.preset`, then the first preset.

### 3.6 Suggested subtasks

| Wave | Subtask | Findings | Main files |
|---|---|---|---|
| 0 | Shared contracts, catalog flag, moved comparison | 7 (server and CLI part) | `src/schemas/*`, `workflowCommands.ts`, `bin.ts` |
| 1 | Alerts and config | 1, 2, 5, 14 | `alerts.ts`, `configLoader.ts`, `pairing.ts`, `DoctorTab.tsx`, `implementCommands.ts` |
| 1 | Engine | 10, 11, 20 | `workflows.ts`, `state.ts` |
| 1 | CLI | 12, 13 | `serverClient.ts`, `workflowCommands.ts` |
| 1 | GitHub | 15 to 19 | `src/github/intake.ts`, `manager.ts` |
| 1 | Settings | 3, 4, 6, 9 | `web/src/model/*Settings*`, `PlanningTab.tsx`, `PassesTab.tsx`, `AgentsTab.tsx` |
| 1 | New Task form | 7 (browser part), 8 | `NewTaskSheet.tsx`, `workflowModel.ts` |
| 2 | Browser tests, docs, closing table | all | `web/e2e/`, `docs/dev-guide/`, `SKILL.md` |

Wave 1 subtasks own separate source files and can run in parallel.

## 4. Edge Cases & Failure Modes

| Case | Expected behavior |
|---|---|
| Two workflows give `codex` different providers, one without a login (#1) | One alert, naming the provider without a login |
| Several workflows have build problems (#2) | One warning each; no machine-wide critical alert if the project itself is fine |
| Default workflow has its own `agents` (#3) | Its uses do not block removing a project agent |
| The only proposal agent is unknown (#4) | It stays visible; add a known agent first, then remove it |
| Closed task with a missing workflow (#10) | The gate does not apply, as in `evaluateTaskState` |
| Merge fails halfway (#11) | The old conflict and all three choices remain. The merge note also remains, so a retry adds a second scoped note |
| User edits the plan during the merge (#11) | Compare-and-swap stages a new candidate, as today |
| Server applies the change after the CLI's first read (#12) | The local attempt gets a stale token; the second read reports success |
| Another user set a different workflow meanwhile (#12) | The choice is not the target, so "not applied" is correct |
| Crash after `createTask`, then the workflow is deleted (#15) | The task is kept and shows "Missing workflow" |
| Worker stopped with a rerun pending (#18) | No further pass |
| Config breaks between two reads (#20) | The helper tries the normal path first and falls back only if loading fails |

## 5. Security & Policy Guardrails

- **Local builds:** no change to consent or backend selection. The new alerts only report, and `allow-local` stays a human decision.
- **Missing workflow stays strict:** `implement`, `check`, `split`, `approve` and the `ack` commands keep refusing. #10 only makes the reported state stricter.
- **Fallback config (#20)** is used to describe finished work, never to start a run.
- **GitHub:** the actor and author allowlists, claims and caps run as before. #15 skips only the workflow checks, and only when the task's manifest exists in its indexed worktree.
- **Prototype keys:** #6 and the helper in #5 use own-property checks on names from the config.
- **Secrets:** the server token must not appear in the new CLI messages. Alerts carry only agent IDs, providers, models and existing detail texts.
- **Locks:** #11 removes a write. No agent run or network call moves into `task.lock`.

## 6. Verification Strategy

Write each regression test first and see it fail on the current code. #13 only adds coverage, so its tests may pass at once.

| # | Test file | What it proves |
|---|---|---|
| 1 | `src/engine/alerts.test.ts` | Same ID with two providers or OpenCode models: right provider named, right fallback. Fix the `login()` helper, which always uses `claude-code` |
| 2 | `configLoader.implementation.test.ts` | Two broken workflows give two named warnings; the project's own problem is still critical |
| 3, 6 | `web/src/model/settingsModel.test.ts` | Missed use and wrong block with a named default; `extends: "constructor"` gives a preview |
| 4 | Model test for the helper, `web/e2e/workflows.e2e.ts` | An unknown agent is visible and can be removed in both editors |
| 5 | `configLoader.workflows.test.ts` | Paths for a slot from the workflow, the top level and the preset |
| 7 | `workflowLayers.test.ts`, `workflowModel.test.ts` | Another synthesis agent sets the flag, and the form uses it |
| 8 | `web/e2e/workflows.e2e.ts` | Create a task, fail the plan start, remove the workflow, then "Open the task" works |
| 9 | `web/src/model/workflowSettings.test.ts` | Unknown default, with and without project workflows |
| 10 | `src/engine/taskWorkflow.test.ts` | `getImplementation` reports `readyToMerge: false` after the workflow is deleted |
| 11 | `src/engine/engine.test.ts` | Conflict survives a workflow deleted during `merge` and a failed synthesis; `keep-human` is refused during a live merge |
| 12 | `serverClient.test.ts`, `workflowCommands.test.ts` | A server that applies and then drops the connection gives success; a refused connection still uses the local path |
| 13 | `src/cli/workflowCommands.test.ts` | `review` and `implement` previews show counts that differ from the project's; `split`, `approve`, `check` and both `ack` commands refuse a missing workflow |
| 15 to 18 | `src/github/intake.test.ts` | Crash after `createTask`; workflow removed during worktree creation while the next issue proceeds; alert cleared on each close path; kick during `drain()`; failed kicked pass raises an alert without an unhandled rejection |
| 17, 19 | `src/github/manager.test.ts` | `removeTask` clears the alert; a standby host starts a queued issue on reconcile, without a broadcast |
| 20 | `src/engine/taskWorkflow.test.ts` | Config still broken at the end: `runPlanBatch` returns its results at both exits, and `runMaster` does too |

**Final gate**

1. `pnpm typecheck && pnpm test`. On a busy machine, use `pnpm test --maxWorkers=4 --minWorkers=1`.
2. `pnpm test:browser`
3. Search for leftover uses of `workflowSummariesEqual` and the old `buildingConfigs` shape.

Do not run the smoke scripts. They use real CLIs and need a request.

**Documentation:** update the matching guides in `docs/dev-guide/` for the new alerts, conflict handling during a merge and the GitHub changes. Update the README and `.agents/skills/smartflows/SKILL.md` where they describe changed behavior. Record the outcome of each finding, including the reason for closing #14 without a test.

**Still to confirm during implementation**

- How `runSplit` ends (#20). I saw only its call to `getTaskStatus`.
- Whether the server route reads the config again after a batch (#20). If it does, it needs the same fallback.

## 7. Explicit Non-Goals

- **`delegateActionToServer`** treats a broken connection the same way as #12 and might start a run twice. That needs its own design, because a run has no change token. Record it as a follow-up.
- No GitHub intake or sync triggered by editing `smartflows.json` by hand.
- No general isolation of all intake errors per issue; only the two workflow errors are caught.
- No new config keys, workflow features or changes to how workflows are layered.
- No redesign of the Settings tabs or the New Task form.
- No restoring or editing of the deleted `tasks/` files in this worktree.
