# Cross-Review `P02-R01` of Plan Proposal `P02`

- **Reviewer:** `claude-opus` (`claude-opus-5-6`, family: `anthropic`, source: `reported`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `870347c4a5b1`
- **Sibling Plans Compared:** `P01`

## Executive Summary

P02 is thorough and mostly accurate about the code. It cites real symbols, stays inside the clarified scope, and has good designs for check reuse, `finalChecks` hashing and `smartflows open`. It is not ready to build as written.

Five findings are MAJOR:
- The new `multi-and-final` mode widens the review diff to skipped waves but not the author list. An agent could then review its own code.
- The clean-up pass uses a new `cleanup` record scope that landing recovery, the findings-ledger verifier, repairs and `ack-protected-paths` do not support. A crash at the wrong moment would make every later `implement` fail.
- The early-stop fix for item 37 goes into the outer wave loop. The task 08 file list shows that the repeats happened inside the fix runner.
- `finalChecks` never run in the baseline, so an already broken slow check shows up only at the end and uses up repair rounds.
- The final gate after a clean-up is described in contradictory ways, and its integration review is not specified.

There are also moderate problems: runtime.json heartbeats trigger UI reloads, `stop` is refused with an outdated server, detach registration has no PID match or deadline, and `open` does not say it disables git hooks.

P01 handles most of these points better. The master plan should take P01's `coveredWaves`, clean-up in scope `W<last>`, fingerprint hand-over and activity file. From P02 it should take the detailed contracts, the Linux stdin-EOF sleep inhibitor, the standalone inspection copy and the start-dialog details.

## Findings

### `P02-R01-F01` [MAJOR] `multi-and-final` widens the review diff but not the author list, so agents can review their own code
- **Category:** `correctness` · **Anchor:** `P02 → 3.3 `integration.reviewWaves: 'multi-and-final'` (Item 26)`
- **Evidence:** §3.3 changes `findWaveStart` so that the next integration review also covers skipped waves. It never mentions `collectAuthors`. In `src/engine/implementation/waveGate.ts:330-346`, `collectAuthors` only collects builders whose landings belong to `W<wave>` or to subtasks of that one wave, and that list is passed as `authorAgentIds`. An agent that built a skipped wave 0 is therefore a legal reviewer of a diff that contains wave 0. The defect exists today for `reviewWaves: 'final'`, which the `quick-build` preset uses (`src/schemas/presets.ts:284`), and P02 spreads it to a mode meant for wide use. Brief item 22 says an agent must never review its own work. `previewImplement` (`configLoader.ts:1113`) has the same single-wave author list, and `findMissingAgent` checks only code review passes, so a run could pause at the last gate after hours.
- **Suggested Fix:** Use one helper that returns the waves covered by a review, and derive the diff base, the authors, the preview and the state from it (P01's `coveredWaves`). Let preflight check that somebody can review each integration pass with the wider author list. Add a test in which the wave 0 builder is never chosen as the final reviewer.

### `P02-R01-F02` [MAJOR] The new `cleanup` record scope breaks landing recovery, ledger checks, repairs and acknowledgements
- **Category:** `correctness` · **Anchor:** `P02 → 3.8 Open Non-Blocking Findings (`MODERATE`/`MINOR`) & Optional Clean-Up Pass (Item 28)`
- **Evidence:** §3.8 runs one work item with `scopeId: 'cleanup'`. Several places cannot handle that scope, and the plan does not list them.
1) `recoverCommit` (`landing.ts:279-281`) picks `integration-fix` only for `/^W\d+$/` and otherwise `subtask`. A clean-up commit has a null spec hash, and `LandingRecordSchema` rejects a subtask landing without one. If the process dies between `updateRef` and the landing record, `recoverLandings` throws. `implementTask` and `collectLandedSubtaskIds` both call it first, so later runs fail.
2) `verifyCodeFindingsLedger` (`codeReview.ts:207-212`) looks findings up by the build's own scope and silently drops entries for others. All clean-up findings come from `T<NN>` or `W<N>` scopes, so every answer would be discarded.
3) `checkLedger` (`subtaskRunner.ts:455-466`) verifies only if the scope has BLOCKER or MAJOR findings, so it would be skipped here.
4) `buildFrom` refills `openFindings` from `listOpenCodeFindings(scopeId)`, so the first repair round loses the clean-up list.
5) `nextCommand` treats any scope other than `baseline` and `W<N>` as a subtask and would print `ack-protected-paths --subtask cleanup`, which `acknowledgeProtectedPaths` refuses as unknown.
- **Suggested Fix:** Run the clean-up as an integration fix in scope `W<last>`, as P01 does, so that recovery, authorship and the final gate already work. Store the targeted finding IDs on the build record. Extend the verifier to accept and require exactly those foreign findings for that build, and carry them through every repair round. Add crash tests at `commit-created`, `branch-updated` and before the landing record.

### `P02-R01-F03` [MAJOR] The wave early stop is added in the outer loop, but the repeats of task 08 happened inside the fix runner
- **Category:** `root-cause` · **Anchor:** `P02 → 3.6 Deterministic `failureFingerprint` & Wave-Gate Early Stop (Item 37)`
- **Evidence:** P02 names the missing `lastFingerprint` in `runWaveGate` as root cause (a) and adds the comparison there. A wave fix runs through `createSubtaskRunner`, whose `runGates` checks the tree before landing and calls `repair()` on failure. `runWaveGate` sees a second red round only if the fix passed its checks and landed. The tracked files listed in `00-context.json` show that wave 5 of task 08 had `check-01..04`, `build-01` and `build-02`, but no `landing-01`. No fix landed there, so the proposed outer comparison would never have run. Inside the runner, `lastFingerprint` starts as `null` (`subtaskRunner.ts:177`), and P02 does not pass the gate's fingerprint into the `fix` request. Even with stable fingerprints, one repair round is wasted.
- **Suggested Fix:** Pass the red round's fingerprint into the runner, for example as `fix.fingerprint`, and initialise `lastFingerprint` with it. Keep the comparison in `runWaveGate` as a second guard for fixes that did land. Test the wave 5 shape: gate red, the fix fails with the same assertion, and the run pauses after one fix.

### `P02-R01-F04` [MAJOR] `finalChecks` never run in the baseline, so an already broken check fails only at the very end
- **Category:** `missing-edge-case` · **Anchor:** `P02 → 3.1 Final-Wave Checks & Gate Config Hashing (`src/engine/implementation/hashing.ts`, `waveGate.ts`, `state.ts`, `service.ts`)`
- **Evidence:** §3.1 keeps the baseline on `implementation.checks` and the old hash, and runs `finalChecks` only in the last wave. The baseline exists to find failures that no builder caused: `runBaselineChecks` turns them into `baseline-red`, which is not repairable and needs a human (`checks.ts:182-206`). With P02, a `pnpm test:browser` that is already red on the base, or cannot run on the machine, appears after all waves have been built. It is then a repairable `checks-failed`, so builders spend the wave's repair rounds on a failure that is not theirs.
- **Suggested Fix:** Run `checks` plus `finalChecks` in the baseline, with its own binding so that editing `finalChecks` repeats only the baseline and the final gate. If the extra time is unwanted, make that an explicit human decision, and classify a final check with no green baseline as non-repairable.

### `P02-R01-F05` [MAJOR] The final gate after a clean-up is contradictory and may skip the integration review
- **Category:** `consistency` · **Anchor:** `P02 → Edge Cases & Failure Modes`
- **Evidence:** §3.8 says the clean-up runs `codeReviewPasses`, or `integrationReviewPasses` only if there are none, then lands and 'writes a new final `WaveGateRecord`'. The final gate needs every integration pass in `approvedPassIds` (`state.ts:364`), and `evaluatePasses` marks the old integration approval stale once the tip has moved. So either the gate claims an approval that nobody gave for this tree, or a second review is needed that the plan and its preview do not mention. The Edge Cases section also claims that landing and gate happen together, so the tip 'is never left unverified'. In the code, landing (`landing.ts:78`) and the gate round (`withWaveBoundary` in `waveGate.ts:116`) take the landing lock separately. A crash or a red gate in between leaves the branch not ready.
- **Suggested Fix:** State the flow plainly: the clean-up lands, then the normal `runWaveGate` of the last wave runs again with `finalChecks` and all integration passes. Count those runs in the preview. Document that a failure before landing leaves the task `READY_TO_MERGE` at the old tip, while a failure after landing pauses it, and that `status` names the last verified commit.

### `P02-R01-F06` [MODERATE] `lastOutputAt` heartbeats in `runtime.json` reload the task page every few seconds
- **Category:** `performance` · **Anchor:** `P02 → 4.1 Live Subtask/Wave Phase & Builder Silence Tracking (Items 29, 30, 35)`
- **Evidence:** §4.1 writes `lastOutputAt` to `runtime.json` up to once every 5 seconds per scope. `runtime.json` is the one runtime file on the watcher's allowlist (`projectWatcher.ts:56-57`), and each change is reported as a task change after 300 ms. Every heartbeat therefore makes open pages refetch the task, which reads all records and runs git again. Parallel subtasks multiply this. The comment at the top of `projectWatcher.ts` says that agents write logs all the time, so only allowlisted files count. Each heartbeat also takes `task.lock`.
- **Suggested Fix:** Write activity only when a phase changes. Derive the last output from data that already exists: the modification time of `.smartflows/logs/<agentRunId>.jsonl`, or the in-memory `LiveRuns` for runs owned by the server. Add a test that agent output causes no task reload.

### `P02-R01-F07` [MODERATE] An outdated server would block `smartflows stop`
- **Category:** `missing-edge-case` · **Anchor:** `P02 → 1.3 CLI <-> Server Build Compatibility (`src/buildInfo.ts`, `src/server/app.ts`, `src/cli/serverClient.ts`, `tsup.config.ts`)`
- **Evidence:** §1.3 puts the build check into `delegateActionToServer`, and the Edge Cases section lets delegated actions fail fast. `smartflows stop` goes through `quickAction` and that function (`implementCommands.ts:881`). A user whose old server is running a build could then not stop it with the normal command. The suggested message makes this worse: it advises restarting `serve`, which kills the build, or using `--direct` only 'if no server run is active on this task'. `stopImplementation` can work directly, because it only writes a stop request file that the runner reads.
- **Suggested Fix:** Exempt `stop-implementation` from the refusal and run it directly when the builds differ. Decide the same for `cancel`. Test both with a mismatched and with a missing `buildId`.

### `P02-R01-F08` [MODERATE] Detach accepts any new lease, has no deadline, and `wait` can still return between steps
- **Category:** `concurrency` · **Anchor:** `P02 → 4.2 Reliable `--detach` Registration (Item 10)`
- **Evidence:** §4.2 returns as soon as 'a new `inFlight` entry' appears or the history grows. The conflict matrix lets several planning commands run on one task, so a parallel `propose` or `review` could satisfy the check before this child has registered. The spawned child always runs with `--direct` (`bin.ts:140-142`), so its lease carries the child's own PID and can be matched exactly. The plan also gives no upper bound for the poll loop, while today's `startDetached` stops after 180 seconds. Finally, `wait` returns on the first poll without runs (`bin.ts:989`), and `run` has short gaps without a lease between its steps.
- **Suggested Fix:** Match the lease by the child's PID, keep a deadline with a clear warning, and let `wait` require two idle polls in a row.

### `P02-R01-F09` [MODERATE] `smartflows open` does not say that the branch worktree is created without git hooks
- **Category:** `security` · **Anchor:** `P02 → 4.4 Opening Results & Restoring Paused Subtasks (`src/engine/implementation/openWorktree.ts`, `src/cli/implementCommands.ts`, Items 31 & 32)`
- **Evidence:** §4.4 uses `HardenedGit` to resolve the tip and then describes a plain `git worktree add --detach`. The security section promises disabled hooks and filters only for `--subtask`. `git worktree add` runs `post-checkout`. In a repository with a relative `core.hooksPath`, such as a tracked hooks folder, that hook comes from the new worktree and can be model-written code that runs on the host as soon as the user opens the result. The `--close` rules also disagree: §4.4 never forces a removal, while Edge Cases mention `--force`, which is not among the options.
- **Suggested Fix:** Create, move and remove the worktree only through `HardenedGit`, which sets an empty `core.hooksPath` (`gitPlumbing.ts:248`). Test with a planted `post-checkout` hook. Accept only a new folder or a worktree that `open` made, and drop the `--force` remark.

### `P02-R01-F10` [MODERATE] The fingerprint still changes with test totals, and its cause was not checked against the records
- **Category:** `correctness` · **Anchor:** `P02 → 3.6 Deterministic `failureFingerprint` & Wave-Gate Early Stop (Item 37)`
- **Evidence:** §3.6 keeps the whole output apart from passing lines and timing lines. Summary lines such as `Tests 1 failed | 900 passed` remain. A repair builder that adds or removes a test changes them, so the same assertion gets a new fingerprint. P02 states the volatile parts as fact, but the task 08 records that would prove it (`W5/check-01..04.json`) are not in this planning snapshot, and the plan has no step to look at them.
- **Suggested Fix:** Build the fingerprint from recognised failure lines only, without totals, durations and line numbers, and fall back to today's normalised output if none is found. Make reading the task 08 `W5` records the first step of this work, and use short excerpts as fixtures: the same failure gives the same value, another assertion a different one.

### `P02-R01-F11` [MODERATE] With `finalChecks` set, the last wave repeats all normal checks
- **Category:** `performance` · **Anchor:** `P02 → 3.2 Reusing Passing Subtask Checks on Identical Code Trees (Item 24)`
- **Evidence:** §3.2 requires an equal config hash and that the source record ran every required command. For the last wave with non-empty `finalChecks`, the hash comes from `computeFinalGateConfigHash`, so reuse is 'automatically skipped'. The last wave often has one subtask, and `finalChecks` is meant for exactly the slow projects that need reuse. The full normal suite then runs twice on the same tree, which is what brief item 24 wants to avoid.
- **Suggested Fix:** Reuse the passed results for `checks` and run only the missing `finalChecks`. Record both the reused part and the new results. Document that `finalChecks` must not depend on files created by `checks`, because they may run in their own copy.

### `P02-R01-F12` [MINOR] The flaky repeat has no time budget and loses the output of earlier commands
- **Category:** `missing-edge-case` · **Anchor:** `P02 → 3.5 One-Shot Flaky Test Re-Run on Untouched Test Files (Item 36)`
- **Evidence:** §3.5 repeats failed commands 'on a fresh clean tree copy' without a limit. `checkTimeoutMinutes` is the budget of one whole check run (`checks.ts:34`), and this repository sets it to 40 minutes, so a repeat could double it. In a fresh copy, a command that needs files from an earlier command, such as a build, fails for that reason alone. The repeat then never helps, and its output could confuse the repair.
- **Suggested Fix:** Give the repeat only the time that is left from the first run, and skip it if too little remains. If the repeat fails, keep the first result and fingerprint for the repair. Document that commands must not depend on each other's files.

### `P02-R01-F13` [MINOR] No-op landings also cover subtasks, and their builders still count as authors
- **Category:** `scope` · **Anchor:** `P02 → 3.7 No-Op Landings Without Empty Commits (Item 38)`
- **Evidence:** Brief item 38 is about repairs without changes. §3.7 skips the commit for every landing whose tree equals the tip, including subtasks. Recovery and the start of a wave rely on commit trailers (`recoverLandings`, `findWaveStart`), so a subtask without a commit is a new case for both. `collectAuthors` also counts every landed build, so an agent that changed nothing would be barred from reviewing. With a single configured reviewer, that can pause the run.
- **Suggested Fix:** Skip the commit only for integration fixes and clean-ups. Leave builds with a no-op landing out of the author list.

### `P02-R01-F14` [MINOR] No work order, although most items change the same few files
- **Category:** `planning` · **Anchor:** `P02 → Proposed Architecture & Data Flow`
- **Evidence:** P02 covers about 25 items and gives no packages or dependencies. `waveGate.ts`, `state.ts`, `service.ts`, `subtaskRunner.ts` and `implementCommands.ts` are each changed by several sections. Subtasks that own the same files cannot build in parallel without conflicts, and brief item 27 asks for short dependency chains.
- **Suggested Fix:** Add a short table of work packages with owned files and dependencies: contracts first, then checks, prompts and split, activity, and CLI and server in parallel, then clean-up, UI and docs.

## Must-Adopt Ideas

- **`P02-R01-A01` (P01) — One `coveredWaves` helper for diff base, authors, state and preview:** It keeps the skipped-wave review complete and also stops an agent from reviewing its own earlier work, including the existing defect with `reviewWaves: 'final'`. Preflight can use it to pause at the start instead of after hours.
- **`P02-R01-A02` (P01) — Run the clean-up in scope `W<last>` and store its finding IDs on the build:** Recovery, trailers, authorship and the final gate already understand wave scopes. The stored IDs let the verifier demand an answer to every listed finding and survive repair rounds.
- **`P02-R01-A03` (P01) — Hand the wave's failure fingerprint to the fix runner:** This is where the repeated failures of task 08 happened. Without it, one needless repair round remains even with stable fingerprints.
- **`P02-R01-A04` (P01) — Separate activity file, written only on phase changes, with silence taken from the agent log:** It avoids page reloads from heartbeats, needs no extra lock traffic, and is ignored without a live lease, so a crash leaves nothing misleading.
- **`P02-R01-A05` (P01) — `stop` works directly when the server runs another build:** Stopping must always be possible, above all for a build that an outdated server still owns.
- **`P02-R01-A06` (P01) — Match the detached lease by the child's PID, and let `wait` need two idle polls:** It closes the race with other commands on the same task and the short gaps between the steps of `run`.
- **`P02-R01-A07` (P02) — Separate gate hash for the final wave:** Editing `finalChecks` then leaves the checks of subtasks and earlier waves valid, and an empty list keeps all existing records valid. A check made by a wave fix cannot satisfy the final gate by accident.
- **`P02-R01-A08` (P02) — Strict conditions for reusing a passed check, with a link to its source:** Tree, graph, config, environment, image digest and every command must match, and a corrupt later record blocks reuse. `reusedFrom` keeps the evidence traceable.
- **`P02-R01-A09` (P02) — Sleep inhibitor on Linux that ends when its stdin closes:** Closing the pipe releases the lock even after `SIGKILL`, like `caffeinate -w` on macOS, and it does not depend on `tail --pid`. A missing program never blocks a build.
- **`P02-R01-A10` (P02) — Standalone inspection copy of a paused subtask with its own small git repository:** `git diff` shows exactly the failing edits against the base, without linking model-written files to the user's real repository.
- **`P02-R01-A11` (P02) — Start dialog that names builder, effort, overrides, longest chain, check time and place:** It answers brief items 16, 23, 27 and 33 in one view, before the consent question. The check time comes from baseline records that already exist.
- **`P02-R01-A12` (P02) — Ask the split for short, targeted `verifyCommands`:** The builder prompt lists these commands and they run for every subtask. Without this, builders keep running the full suite even with the new prompt text.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| `detachCurrentCommand` in `bin.ts` returns right after `spawn()`, before the worker has registered its lease. | **verified** | `src/cli/bin.ts:162-176` spawns the child and prints JSON at once, without a log file. `wait` only has a grace period of 400 ms (`bin.ts:984-985`). `implement` already waits, through `startDetached` in `implementCommands.ts:653-705`. |
| `resolveCallableAgentId` reports 'unavailable (excluded)' when an explicit reviewer is also the builder and no fallback is callable. | **verified** | `src/engine/pairing.ts:116-120` uses `primaryCheck.reason ?? 'excluded'` and adds 'no configured fallback agent is authenticated'. |
| `landLocked` always calls `git.commitTree`, even when the tree equals the tip. | **verified** | `src/engine/implementation/landing.ts:118-129` has no comparison with `tipTreeSha`. `LandingRecordSchema.patchId` is already nullable, with the comment 'Null for a no-op landing'. |
| `runWaveGate` never compares failure fingerprints between rounds. | **verified** | `src/engine/implementation/waveGate.ts:98-166` only counts repair rounds and has no fingerprint variable. |
| The missing comparison in `runWaveGate` is a root cause of the repeated failures in task 08. | **incorrect** | The file list in `00-context.json` shows W5 with `check-01..04`, `build-01` and `build-02`, but no landing record. The repeats therefore happened inside `createSubtaskRunner`, which has its own comparison (`subtaskRunner.ts:225-228`) that starts from `null` for each fix. |
| The volatile parts named in §3.6 are what changed the fingerprints in task 08. | **unverified** | The `VOLATILE` list and the cut before removing duplicates exist as described in `setup.ts:39-71`. The task 08 check records are deleted in this worktree, so the real difference could not be checked. |
| `/api/health` returns a fixed version, and the CLI delegates to any process that answers as `smartflows`. | **verified** | `src/server/app.ts:419` returns `version: '0.3.0'`. `isLocalServerOnline` in `serverClient.ts:24-36` checks only `ok` and `service`. `bin.ts:191` has the same fixed version. |
| `prepareImplement` prints the run counts only after the local consent. | **verified** | `src/cli/implementCommands.ts:616-629`: the consent check returns early, and the 'Runs: at least …' line follows it. |
| `scheduler.test.ts` and `service.test.ts` no longer expect T02 before T03. | **verified** | `scheduler.test.ts:32-33` and `service.test.ts:41-42` sort the two parallel builds. `scenarios.e2e.test.ts:80-83` and `193-200` also accept either order. |
| The implementation guide says that an agent never reviews its own family's code. | **verified** | `docs/dev-guide/implementation-factory.md:30` contains that sentence. `assignReviewers` in `codeReview.ts:496-508` lets a listed reviewer of the same family review. |
| For a final wave with non-empty `finalChecks`, a normal wave-fix check does not satisfy the final gate. | **verified** | P02 gives the final gate its own hash. `evaluateChecks` compares `configHash` (`state.ts:80-87`), and the fix runner records `ctx.configHash`. The check runner also always writes `ctx.configHash` (`checks.ts:153`), so it needs a new input for the final hash. |
| The integration branch tip is never left unverified by a clean-up, because landing and the final gate happen together. | **incorrect** | `createLander` and `withWaveBoundary` take the landing lock separately. After a landing, `state.ts:365` treats the final gate as stale until a new gate record exists. |
| A detached HEAD worktree does not block `implement --resume`. | **verified** | `integrationBranch.ts:173` only refuses when a worktree holds the branch. `isolation.e2e.test.ts:101` already uses a detached worktree of the build branch. |
| None of the items in scope needs a change in `@iserter/cli-agents`. | **unverified** | All files named in the plan are in this repository and P01 reaches the same conclusion, but the package itself was not inspected. |

## Incompatible Design Forks

### Record scope of the clean-up pass
- **`P02`:** A new scope `cleanup` with its own landing kind and build cause, reviewed by the code review passes.
- **`P01`:** One builder run in scope `W<last>`, followed by the normal final gate with checks and integration review.
- **Recommendation:** Take P01. Landing recovery, authorship and the final gate already support wave scopes, while a new scope breaks recovery after a crash. Keep P02's `selection.cleanup` on the run record and its refusal rules.

### Where live activity and silence are stored
- **`P02`:** `activeSteps` in the lease in `runtime.json`, with `lastOutputAt` updated up to every 5 seconds.
- **`P01`:** A separate `.smartflows/implement-activity.json`, written on phase changes only. The last output is the modification time of the agent's log.
- **Recommendation:** Take P01. `runtime.json` is watched, so heartbeats there reload the page all the time. P02's lease would also work if it held phase changes only, but the log file already gives the last output for free.

### Checks of the last wave: baseline and reuse
- **`P02`:** `finalChecks` run only in the last wave. With a non-empty list, nothing is reused there and all commands run again.
- **`P01`:** `finalChecks` run in the baseline and in the last wave. Passed `checks` are reused, and only the missing commands run.
- **Recommendation:** Take P01's behavior, because it finds a broken slow check before any builder starts and saves the most time. Combine it with P02's separate final hash, so that a changed `finalChecks` list does not invalidate the other checks.

### Reuse of a passed check across runs
- **`P02`:** Reuse in any run if tree, graph, config, environment and image digest match.
- **`P01`:** Reuse only within the same run, as a simple test for the same machine and tools.
- **Recommendation:** Take P01's same-run rule for now. For local builds the image digest says nothing about changed tools on the machine, and the cost is one repeated check after a resume.

### Which landings skip the empty commit
- **`P02`:** Every landing whose tree equals the tip, including subtasks, marked with `noOp`.
- **`P01`:** Only integration fixes. Subtasks keep their commit, because state and recovery use its trailers.
- **Recommendation:** Take P01. It fixes exactly what brief item 38 describes and leaves subtask recovery unchanged. P02's explicit `noOp` field is still useful for display.

### How the CLI recognises an outdated server
- **`P02`:** A build ID injected by `tsup`, with a hash of a few source files when running from source. All delegated actions are refused on a mismatch.
- **`P01`:** Hash of the running entry file, taken at server start. From source only the version is compared. `stop` still works directly.
- **Recommendation:** Use P02's injected build ID, because the server and the CLI may be started from different bundles, but derive it from the source content so that identical builds match. Add P01's exception for `stop`. For runs from source, compare the version only, because a hash of a few files gives false confidence.

### Form of `smartflows open --subtask`
- **`P02`:** A standalone copy with its own small git repository, based on the build's base tree.
- **`P01`:** A detached worktree of the user's repository at the checkpoint commit.
- **Recommendation:** Take P02 for paused subtasks, because it separates failing model-written code from the real repository and shows a clean diff. Use a detached worktree, created through `HardenedGit`, for the finished branch, as both proposals suggest.

### Rough duration in the start dialog (item 23)
- **`P02`:** Show an estimate of the check time from the baseline record.
- **`P01`:** Leave it out and add it later.
- **Recommendation:** Include P02's small version if it stays limited to check time and is labelled as such. It uses existing records and must not suggest a total build time.
