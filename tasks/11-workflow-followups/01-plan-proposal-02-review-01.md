# Cross-Review `P02-R01` of Plan Proposal `P02`

- **Reviewer:** `claude-opus` (`claude-opus-5-6`, family: `anthropic`, source: `reported`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `827ad6acef43`
- **Sibling Plans Compared:** `P01`

## Executive Summary

P02 is accurate and unusually specific. Every finding I traced in the source still applies, its root causes are correct, and its test matrix is close to complete. I checked by reading code only and ran nothing.

Five gaps should be fixed before it becomes the master plan:
1. Keeping `manifest.conflict` during a merge (#11) opens a new race. `keep-human` during a live merge succeeds, and the merge then overwrites the version the human chose.
2. More frequent worker kicks (#18, #19) stay on a promise without a rejection handler, so one failed GitHub request can end `smartflows serve`.
3. The `loginForAgent` helper (#1) reads `config.agents[id]` for fallback IDs that may not exist. That throws and takes down Doctor and `/api/alerts`.
4. The error attribution (#5) still blames the default workflow when the broken top-level setting is `agents`.
5. The #20 fix covers only `runPlanBatch`, although `runMaster` and `runImplement` end the same way.

It also plans no documentation updates, which AGENTS.md requires.

Recommendation: use P02 for its level of detail and tests. Take from P01 the live-merge guard, the rejection handling, the three-way attribution, the early manifest lookup in intake, and the verified outcome after a lost connection.

## Findings

### `P02-R01-F01` [MAJOR] Keeping the conflict during a merge lets `keep-human` succeed and then be overwritten
- **Category:** `concurrency` · **Anchor:** `P02 → 3.2 Engine Task Runtime & Workflow Recovery (Findings #10, #11, #20)`
- **Evidence:** P02 §3.2 item 2 removes the early `manifest.conflict = undefined` in the `merge` branch and adds no guard. Today that clear makes a second `resolveConflict` fail with 'has no active CAS conflict' (src/engine/workflows.ts:3456-3458). With P02 the conflict stays set for the whole synthesis.

`keep-human` (workflows.ts:3460-3475) takes only `withTaskLock`. It never calls `startCommand`, so the command conflict matrix does not stop it. The server also skips the operation guard for it, because only `strategy === 'merge'` is long (src/server/app.ts:985-1016).

`keep-human` leaves the file unchanged, so the disk SHA still equals the `expectedTargetSha256` that `runMaster` captured (workflows.ts:2461). `commitMasterPlanWithCas` then commits the merge over the version the human just chose (locks.ts:513-556).

The UI invites this. `deriveNextAction` hides the conflict card only when a server operation `resolve-conflict` exists (web/src/model/taskPresentation.ts:495-498), but the CLI command runs the engine directly (src/cli/bin.ts:796). The menu item at TaskWorkspace.tsx:880 depends only on `state.conflict`.
- **Suggested Fix:** In `resolveConflict`, refuse `keep-human` and `accept-candidate` while a `master` run is live. Call `reapStaleInFlightRuns` first, then check `loadLiveRuns` inside the same `withTaskLock` that changes the manifest. Make the UI show 'Watch live' whenever a `master` lease is live, not only for a server operation. Add tests for `keep-human` and `accept-candidate` during a merge, and describe the new behavior in the architecture guide.

### `P02-R01-F02` [MAJOR] More kicks on a promise without a rejection handler can end the server process
- **Category:** `reliability` · **Anchor:** `P02 → 3.4 GitHub Intake & Manager (Findings #15, #16, #17, #18, #19)`
- **Evidence:** `kick()` stores `this.drainLoop().finally(...)` without a `catch` (src/github/intake.ts:121-123). `drainOnce` rejects on ordinary GitHub failures, for example `Failed to fetch issue #N (HTTP 5xx)` (intake.ts:489-491) or a transport error. A search of `src/` finds no `unhandledRejection` or `uncaughtException` handler, so by Node's default the rejection ends `smartflows serve`.

P02 §3.4 item 5 makes every reconcile kick, including each save in Settings, and item 4 adds automatic follow-up kicks. Neither mentions the rejection.

Item 4 is also ambiguous for `drainLoop()`: 'wrap the do ... while in try { ... } finally { drainPromise = null }, then if rerunRequested ... kick()'. Code placed after the `finally` does not run when `drainOnce` throws, so a kick that arrived during a failing pass is still lost.
- **Suggested Fix:** Handle the rejection in `kick()`: catch it, raise a `github-intake-error-<projectId>` warning, and clear that warning on the next successful pass. Do the rerun check in a place that also runs after a failure, but do not retry a failing pass in a tight loop. Add a test in which a kicked pass gets HTTP 500: no unhandled rejection, an alert is raised, and a later kick works.

### `P02-R01-F03` [MAJOR] `loginForAgent` throws when a fallback chain names an undefined agent
- **Category:** `correctness` · **Anchor:** `P02 → 3.1 Engine Alerts, Config Loader & Pairing (Findings #1, #2, #5, #14)`
- **Evidence:** P02 §3.1 item 1 defines the helper as `const agent = config.agents[agentId]` followed by `l.provider === agent.provider`, and calls it for every ID in `config.fallbacks[agentId]`.

Fallback IDs need not exist in `agents`. `validateAgentReferences` does not check fallbacks (src/schemas/presets.ts:519-559), and a config that overrides `agents` without `fallbacks` keeps the preset chains (presets.ts:420-421). `DEFAULT_FALLBACKS.codex` starts with `opencode` and `agy-gemini` (presets.ts:58-63).

A project that defines only `codex` and `claude-opus`, uses a sandbox backend and has no Codex login therefore reaches `undefined.provider`. The TypeError escapes `collectAuthAlerts` and breaks both `runDoctor` and `GET /api/alerts`. Today's `loginOf` looks up by ID only and does not throw.

The compiler will not catch it, because tsconfig.json does not enable `noUncheckedIndexedAccess`. `resolveCallableAgentId` already guards this with `Boolean(config.agents[id])` (src/engine/pairing.ts:110-113).
- **Suggested Fix:** Return `undefined` from `loginForAgent` when the config does not define the agent (own-property check). Add a test with custom `agents`, inherited preset fallbacks and a missing login.

### `P02-R01-F04` [MODERATE] Error attribution still blames the default workflow when top-level `agents` is the broken setting
- **Category:** `correctness` · **Anchor:** `P02 → 3.1 Engine Alerts, Config Loader & Pairing (Findings #1, #2, #5, #14)`
- **Evidence:** P02 §3.1 item 3 reports the bare path only when the slot is set at the top level. Otherwise it reports `workflows.<default>.<path>`.

Example: `raw.agents` defines only `codex`, and the default workflow `custom` extends `plan-standard` with no slots of its own. The failing slot `planning.clarify.agent` = `claude-opus` comes from the preset, so neither `wf` nor `raw` defines it. P02 reports `workflows.custom.planning.clarify.agent`, although the user broke the top-level `agents`. That is the case brief finding 5 describes ('blame the default workflow for a broken top-level setting').

When the workflow replaces `agents` and the slot is set at the top level, P02 reports a `workflows.custom.planning...` path that does not exist in the file.
- **Suggested Fix:** Use a three-step rule: the workflow if it defines the slot, otherwise the top level if it defines the slot, otherwise the `agents` map that lacks the ID (`workflows.<name>.agents` or `agents`). Use it for both the default check and the per-workflow loop. Test slots that come from the workflow, the top level and the preset.

### `P02-R01-F05` [MODERATE] The broken-config fallback covers only `runPlanBatch` and catches every error
- **Category:** `completeness` · **Anchor:** `P02 → 3.2 Engine Task Runtime & Workflow Recovery (Findings #10, #11, #20)`
- **Evidence:** P02 §3.2 item 3 uses `readFinalTaskState` only at the two exits of `runPlanBatch`. The same unguarded `getTaskStatus` call follows finished work in `runMaster` (src/engine/workflows.ts:2490, 2579, 2620, 2666), at 3324 in the split code, and in `runImplement` and `runCheck` (3782, 3806). A config that breaks during a costly synthesis or build still makes the command report an error after its results were saved.

The proposed `catch` is also unconditional. Any other `getTaskStatus` failure is retried with the old config, which hides its cause.
- **Suggested Fix:** Extract the evaluation part of `getTaskStatus` and use one helper at the end of every long command. Fall back only when `loadProjectConfig` itself fails, and rethrow other errors. If the scope stays at `runPlanBatch`, record the other commands as a named follow-up.

### `P02-R01-F06` [MODERATE] Issues that were already requeued by bug #15 can still get stuck
- **Category:** `edge-case` · **Anchor:** `P02 → 3.4 GitHub Intake & Manager (Findings #15, #16, #17, #18, #19)`
- **Evidence:** P02 §3.4 item 1 adds the manifest check only at the second workflow check, before the worktree step (src/github/intake.ts:753).

A record that the current bug already reset has `stage: 'queued'`, no `workflow`, and its `slug` (requeueWithWorkflowAlert, intake.ts:396-414). On the next pass, Stage 1.5 runs first because `rec.workflow === undefined` (intake.ts:534-555). If selection still yields the missing workflow, the issue is requeued again and never reaches the new check, although its task exists.

When the check is skipped, `onClearAlert` at line 761 is skipped with it. A stale workflow alert can then outlive the issue, also through the terminal transition in src/github/sync.ts:988, which P02's list of close paths does not cover.
- **Suggested Fix:** Look up `rec.slug` in the worktree index near the start of `processOne`, right after the issue and author checks. If the task's manifest exists, skip selection and both workflow checks and clear the workflow alert. Add a test that starts from a record already requeued with its slug.

### `P02-R01-F07` [MODERATE] No documentation updates are planned
- **Category:** `documentation` · **Anchor:** `P02 → 6. Verification Strategy`
- **Evidence:** AGENTS.md requires: 'When behavior changes, update the matching guide in docs/dev-guide/, the README, and .agents/skills/smartflows/SKILL.md, which is shipped to users.' P02 names no documentation file in its architecture, verification or non-goals sections.

It does change visible behavior: new per-workflow alerts and a severity change from critical to warning, a new CLI error after a lost connection, conflict choices that stay during a merge, and intake that starts on every reconcile. The brief also asks that a finding closed without a test gets a recorded reason, and P02 names no place for that.
- **Suggested Fix:** Add a documentation step for `architecture.md`, `github-automation.md`, the README and `SKILL.md` where they describe the changed behavior. Add a closing table with the outcome of each finding, including why #14 has no test.

### `P02-R01-F08` [MINOR] The automatic restart can overlap with a waiting `drain()`
- **Category:** `concurrency` · **Anchor:** `P02 → 3.4 GitHub Intake & Manager (Findings #15, #16, #17, #18, #19)`
- **Evidence:** `drain()` waits for `this.drainPromise` once and then starts its own pass without checking again (src/github/intake.ts:239-253). P02 §3.4 item 4 calls `this.kick()` in the `finally` of the previous pass, which sets a new `drainPromise` before the waiting caller resumes. Two passes can then process the same issue at the same time, with duplicate claim comments or a second `createTask`. The exposure is small, because only tests call `drain()` today.
- **Suggested Fix:** Let `kick()` and `drain()` share one runner, or at least wait in a loop: `while (this.drainPromise) await ...`. Add a test with an aborted `drain(signal)`, a kick and a second waiting `drain()`.

### `P02-R01-F09` [MINOR] A connection that breaks while the response body is read is not handled
- **Category:** `edge-case` · **Anchor:** `P02 → 3.3 CLI Delegation & Test Coverage (Findings #12, #13)`
- **Evidence:** `postToServer` swallows body errors with `res.json().catch(() => null)` (src/cli/serverClient.ts:99). If the server sends headers and then drops the connection, the result is `{ kind: 'ok', json: null }`, and `delegateSetWorkflowToServer` throws `Server returned HTTP 200` (serverClient.ts:308-310, 206). P02 §3.3 item 1 handles only `kind: 'offline'`, so the user gets no hint that the change was probably applied.
- **Suggested Fix:** Treat a 2xx answer with an unreadable body as 'outcome unknown', like a lost connection after sending. Add a test server that sends headers and a partial body, then destroys the socket.

### `P02-R01-F10` [MINOR] Agent references of a named default are listed twice, once under a misleading path
- **Category:** `ux` · **Anchor:** `P02 → 3.5 Wire Types, Catalog & Web Settings / New Task UI (Findings #3, #4, #6, #7, #8, #9)`
- **Evidence:** P02 §3.5 item 3 collects references from `computePreviewEffective(raw, presets, null)` with an empty prefix, then again for each workflow without its own `agents`, which includes the default. An agent used only in `workflows.bugfix.planning.proposals` appears as `planning.proposals.agents` and as `workflows.bugfix.planning.proposals.agents`. The first path does not exist at the top level. AgentsTab prints every reference and tells the user to reassign those slots (web/src/features/settings/AgentsTab.tsx:155-168).
- **Suggested Fix:** Attribute each reference to the place that defines the slot, using the existing `getWorkflowSlotSource` logic, and drop duplicates. Assert the exact list in `settingsModel.test.ts`.

### `P02-R01-F11` [MINOR] A problem of a named default workflow is still reported as one of the whole machine
- **Category:** `ux` · **Anchor:** `P02 → 3.1 Engine Alerts, Config Loader & Pairing (Findings #1, #2, #5, #14)`
- **Evidence:** P02 §3.1 item 2 tags the project default with `workflowName: null` even when `defaultWorkflow` is a project workflow, and skips the workflow's own entry when the text is the same. The user then sees only 'No agent can build or review on this machine' (src/engine/alerts.ts:183-191), without the workflow's name. Brief finding 2 says 'The alert should name the workflow'.
- **Suggested Fix:** Keep the ID `local-build-agents` and the critical severity for the project default, but name the default workflow in the title or detail when it is a project workflow. Do the same in `describeSandbox` and `DoctorTab`.

## Must-Adopt Ideas

- **`P02-R01-A01` (P02) — Keep the worst severity per agent, provider and model:** If one workflow has a usable fallback and another does not, the alert must be critical. P02 states the aggregation key and the rule clearly, which avoids an order-dependent result.
- **`P02-R01-A02` (P02) — A separate `workflowAgentProblems` list next to `agentProblem`:** It reports every workflow by name, keeps the existing field and alert ID for the project, and is an optional addition for older reports. P02 also names all consumers: alerts, `describeSandbox`, `DoctorTab` and the type-equality test.
- **`P02-R01-A03` (P02) — Rely on the CAS commit to clear the conflict, also for `accept-candidate`:** Every failure before the commit then keeps all three choices, not only a deleted workflow. It must be combined with a guard against `keep-human` and `accept-candidate` during a live merge (F01).
- **`P02-R01-A04` (P02) — Test matrix with a concrete scenario per finding:** P02 describes setups that can be implemented directly, such as removing the workflow through the `gitExec` hook while a second issue waits, a standby host for #19, and config corruption at both the Clarify and the final exit.
- **`P02-R01-A05` (P02) — Mark undefined reviewers in the Implementation editor too:** `PassListEditor` belongs to the same settings flow. Labelling unknown IDs the same way in all three editors avoids a new inconsistency at little cost.
- **`P02-R01-A06` (P02) — Disable 'Start planning' for a created task whose workflow is unavailable, but keep 'Open the task' enabled:** P02 separates the two actions. Planning would be refused by the server anyway, while opening the task is where the user can change the workflow.
- **`P02-R01-A07` (P01) — Refuse `keep-human` and `accept-candidate` while a `master` run is live:** Needed as soon as the conflict stays visible during a merge. Without it, the merge can overwrite the version the human chose, which breaks the rule to never overwrite human edits.
- **`P02-R01-A08` (P01) — Catch failures of a kicked intake pass and raise an alert:** The kicked promise has no rejection handler and `src/` has no process-level handler. #18 and #19 make kicks more frequent, so the fix belongs in the same change.
- **`P02-R01-A09` (P01) — Look for the task's manifest at the start of `processOne`:** It also repairs issues that the bug has already requeued, and it clears their workflow alert. P02's later check does not reach them if selection fails first.
- **`P02-R01-A10` (P01) — Attribute save errors in three steps, ending at the `agents` map that lacks the ID:** It covers slots that come from the preset, where the broken setting is the top-level `agents`. P02's rule still blames the workflow there.
- **`P02-R01-A11` (P01) — Plan documentation, a closing table per finding and subtasks with separate files:** AGENTS.md requires documentation for changed behavior, and the brief requires a reason for each finding closed without a test. The subtask table shows which work can run in parallel.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| `collectSandboxAlerts` looks up logins and deduplicates builders only by agent ID (#1). | **verified** | src/engine/alerts.ts:161-171: `loginOf` uses `l.agentIds.includes(agentId)` and `seenBuilderIds` holds only agent IDs. |
| `collectSandboxReadiness` stops at the first agent problem and reports it for the whole machine (#2). | **verified** | src/engine/configLoader.ts:634-649 sets `agentProblem` and then `break`s. alerts.ts:183-191 turns it into the critical alert 'No agent can build or review on this machine'. |
| `SettingsView` passes `computeProjectPreviewEffective`, which removes `defaultWorkflow`, into the agent removal check (#3). | **verified** | web/src/features/settings/SettingsView.tsx:131 computes it, settingsModel.ts:453-477 strips `defaultWorkflow` and `workflows`, and AgentsTab.tsx:92-96 passes `effective` to `findAgentReferences`. |
| The Planning and Passes editors list only defined agents (#4). | **verified** | PlanningTab.tsx:134, 172, 311 and 325 and PassesTab.tsx:220 iterate `agentIds = Object.keys(effective?.agents ?? {})`. `BuilderSelect` already shows `(not defined)` (ImplementationTab.tsx:334-336). |
| `saveProjectConfig` prefixes every path with `workflows.<defaultWorkflow>.` when the default is a project workflow (#5). | **verified** | src/engine/configLoader.ts:157-166. |
| `computePreviewEffective` looks up the preset without an own-property check (#6). | **verified** | web/src/model/settingsModel.ts:370-371: `structuredClone(presets[presetName] ?? ...)`. `flattenWorkflow` passes `wf.extends` through unchecked (src/schemas/workflowLayers.ts:149-150). The exact `DataCloneError` was not reproduced. |
| The browser compares only the seven summary fields, while the CLI compares full configs (#7). | **verified** | web/src/model/workflowModel.ts:98-129 compares `WorkflowSummaryWire`. src/cli/workflowCommands.ts:21-56 compares both full configs with `stableStringify`. |
| The 'Open the task' button is enabled, but `handleSubmit(false)` still refuses an unavailable workflow (#8). | **verified** | web/src/features/home/NewTaskSheet.tsx:184 enables it once `created` is set. Lines 129-134 return on `!selectedAvailable` without looking at `created`. |
| `resolveSelectedWorkflow` can still return an unknown default (#9). | **verified** | web/src/model/workflowSettings.ts:105 returns `projectNames[0] ?? defaultWorkflowName(raw)` without an existence check. WorkflowsTab.tsx:204 uses the same unchecked value after a removal. |
| `getImplementation` ignores `workflow.issue`, unlike `evaluateTaskState` (#10). | **verified** | src/engine/workflows.ts:3880-3889 destructures only `env`. src/engine/state.ts:263-267 sets `readyToMerge: false` for an active workflow issue. |
| `commitMasterPlanWithCas` already clears `manifest.conflict` in the same lock as the commit (#11). | **verified** | src/engine/locks.ts:602 and 614. A new conflict replaces the old one at locks.ts:531-540. |
| Any `offline` result of the set-workflow POST leads to a local retry with a stale token (#12). | **verified** | src/cli/serverClient.ts:302-304 returns `{ delegated: false }`. src/cli/workflowCommands.ts:273-280 then retries locally, and lines 293-305 print 'Workflow change was not applied'. |
| `delegateLongAction` falls back only on `ECONNREFUSED` and can serve as the model for #12. | **verified** | src/cli/implementCommands.ts:628-654. |
| `split`, `approve`, `check` and the `ack` commands refuse a missing workflow before they delegate to a server (#13). | **verified** | src/cli/bin.ts:687 and 732 call `requireTaskConfig` before `delegateActionToServer`. src/cli/implementCommands.ts:746-750, 1041 and 1105 follow the same order. The planned tests should therefore pass without a source change. |
| The doc comment of `assignCrossReviewers` is attached to `ProposalForCrossReview` (#14). | **verified** | src/engine/pairing.ts:136-152. |
| An existing task can be requeued, and an error from `createTask` ends the pass (#15, #16). | **verified** | src/github/intake.ts:753-760 checks the workflow whenever the stage is not `task-created`, before the manifest check at 789. `createTask` at 790-795 has no `catch`, and `drainOnce` does not catch per issue (263-273). |
| There are five `closed` transitions in `processOne`, plus `removeTask`, and none clears the workflow alert (#17). | **verified** | src/github/intake.ts:477, 508, 520, 596 and 650, and src/github/manager.ts:617-623. A further transition to `closed` exists in src/github/sync.ts:988-993 for finished tasks, which P02 does not list. |
| `drain()` ignores `rerunRequested`, and `reconcileProject` kicks only for a new runtime (#18, #19). | **verified** | src/github/intake.ts:245-252 runs `drainOnce` once. src/github/manager.ts:366-368 kicks only if `newlyCreated`. |
| Both return paths of `runPlanBatch` call `getTaskStatus`, which throws if the config cannot be loaded (#20). | **verified** | src/engine/workflows.ts:1297 and 1348. `getTaskStatus` starts with `getProjectConfig()` (854), which calls `loadProjectConfig`. |
| `accept-candidate` can rely on `commitMasterPlanWithCas` to clear the conflict. | **verified** | src/engine/workflows.ts:3489-3518 clears it in a separate lock before the commit, and the commit clears it again on success (locks.ts:602). The branch ignores the commit's result, so a new conflict is still announced as 'accepted candidate' (3521). |
| `tsconfig` settings would catch an unguarded `config.agents[id]` lookup. | **incorrect** | P02 does not claim this. I checked it for F03: tsconfig.json enables `strict` but not `noUncheckedIndexedAccess`, so the compiler treats the lookup as always defined. |
| The planned tests pass and the full gates stay green. | **unverified** | This review had read and search tools only. No typecheck, unit or browser test was run. |

## Incompatible Design Forks

### Set-workflow request whose outcome is unknown (#12)
- **`P02`:** Fall back to the local path only on `ECONNREFUSED`. After any other lost connection, stop with an error that says the change may have been applied and names the command to check it.
- **`P01`:** Mark the result as `mayHaveReached`. Read the task's current choice, report success if it equals the target, otherwise apply locally with the same token and read again if the token is stale.
- **Recommendation:** Combine them. After an ambiguous failure, read the task's choice and report success if it equals the target. Otherwise stop with P02's message instead of retrying. This gives the user a definite answer in the common case and never sends a second write while the first may still be running. The token would make P01's retry safe, but it adds paths for little gain.

### Conflict choices during a merge (#11)
- **`P02`:** Keep the conflict until the commit for `merge` and `accept-candidate`, with no guard against other choices during the merge.
- **`P01`:** Keep the conflict until the commit for `merge`, and refuse `keep-human` and `accept-candidate` while a `master` run is live.
- **Recommendation:** Use P01's guard together with P02's cleanup of `accept-candidate`. The guard is required, because `keep-human` takes no lease and leaves the file unchanged, so the CAS check cannot detect it.

### Scope of the broken-config fallback (#20)
- **`P02`:** A helper for the two exits of `runPlanBatch` that catches any `getTaskStatus` error and evaluates with the batch's config.
- **`P01`:** A shared helper for `runPlanBatch`, `runMaster`, `runSplit` and `runImplement` that falls back only if the project config cannot be loaded.
- **Recommendation:** P01. The fault is the same after the more expensive commands, the helper is shared, and the narrow condition does not hide other errors. Include `runCheck`, which ends the same way.

### Where a failing slot is reported (#5)
- **`P02`:** Report the top-level path only if the top level defines the slot, the workflow does not, and the workflow inherits `agents`. Otherwise report the workflow.
- **`P01`:** Report the workflow if it defines the slot, then the top level if it does, then the place whose `agents` lacks the ID.
- **Recommendation:** P01's order, with one refinement from P02's edge case: if the workflow replaces `agents` and thereby breaks a valid top-level slot, report `workflows.<name>.agents`. Every reported path then exists in the file and points to the setting to fix.

### Browser comparison for a named default (#7)
- **`P02`:** Use the server flag `differsFromProjectDefault` and keep the summary comparison as a fallback when the flag is absent.
- **`P01`:** Use the server flag `differsFromProject` and remove `workflowSummariesEqual` and the browser's own comparison.
- **Recommendation:** P01. The server ships the UI, so the fallback mostly serves a mismatch that does not occur, and it keeps the incomplete comparison alive. An absent flag should mean that no hint is shown.

### When intake detects an existing task (#15)
- **`P02`:** Check for the manifest at the second workflow check, just before the worktree step.
- **`P01`:** Check near the start of `processOne`, skip selection and both workflow checks, and clear the workflow alert.
- **Recommendation:** P01. It also recovers issues that were already requeued and avoids a needless read of label events. Keep the issue and author checks before it.

### Alert IDs when one agent ID has several providers (#1)
- **`P02`:** Keep the plain ID while there is one binding. Add the provider and model to every ID once there are several.
- **`P01`:** Keep the plain ID for the first variant and add a suffix only to further variants.
- **Recommendation:** P02. Its IDs do not depend on the order of workflows in the config, so an alert keeps its identity when workflows are reordered. The ID changes only when a second binding appears, which is acceptable.
