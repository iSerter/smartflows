# Master Plan: Local build follow-ups

This plan fixes wrong behavior in local builds, cuts repeated work, and shows what a build is doing. It delivers brief items 8, 10–16, 22 and 24–38, plus small versions of 6 and 23. Item 9 is already fixed at HEAD and only needs verification.

Code facts below come from reading the source at `6d7f47a`. No tests, typecheck or builds were run while planning.

**This revision resolves escalation E01.** Package A also owns the four test files whose scripted split answers its schema change breaks. The design of the split output does not change. The same check found a similar gap in package D. See [Tests that a package must also own](#tests-that-a-package-must-also-own).

## Problem & Constraints

### What is wrong today

| Area | Problem | Items |
|---|---|---|
| Build time | Waves repeat checks that just passed on the same code. Builders run the full suite, which the engine then runs again. Waves with one subtask get an integration review of code that was just reviewed. Splits produce long chains. | 24–27 |
| Checks | There is no list for slow checks on the integrated result only. A flaky test costs repair rounds. The early stop for repeated failures does not trigger. | 11, 36, 37 |
| Findings | `MODERATE` and `MINOR` findings are recorded and nobody is told. Non-blocking plan review notes never reach the split. | 13, 28 |
| Visibility | A subtask shows `ready` while it is being built. Silence, the chosen builder and the place of work are not shown. | 16, 29, 30, 33, 35 |
| Commands | `--detach` returns before the run is registered. An outdated server fails with an unclear error. Run counts appear only after the consent. | 10, 14, 15 |
| Other | An empty commit per repair without changes, a misleading reviewer message, wrong docs, no way to open the result, and a machine that falls asleep. | 8, 12, 22, 31, 32, 34, 38 |

### Defects found while planning

- **Self-review with `reviewWaves: 'final'`.** The review diff covers all waves, but `collectAuthors` (`src/engine/implementation/waveGate.ts:330`) counts only the last wave. The builder of wave 0 can therefore review its own code. The `quick-build` preset uses this mode.
- **Findings in skipped waves cannot be fixed.** `createFixItem` (`waveGate.ts:78`) owns only the paths of its own wave, so a fix in an earlier, unreviewed wave ends as `scope-violation`.
- **Authors are missed after a fallback.** Only the agent of the landed build record counts, not the agents of earlier builds in the same chain.

### Human decisions

1. **Scope:** core reliability, speed and visibility. The agent settings redesign (17–21) and CLI research (1–5) are deferred.
2. **`@iserter/cli-agents`** may be changed and released. No item in this plan needs that, so there is no release dependency.
3. **Smaller findings** are listed with `READY_TO_MERGE`. The human may start an optional clean-up from there. It never starts by itself.
4. **`.agents/` stays protected.** The split says that such files cannot be built locally and lists them as manual work.

### Invariants that must hold

- Subscriptions only. Planning and reviews are read-only.
- State is computed from records and git. No "current step" field drives a decision.
- Builder code runs only through a driver. Neither `--yes` nor an agent gives the local consent.
- Landing lock first, then `task.lock`, held for milliseconds.
- SSE events carry no page state. Only `web/src/state/sync.ts` decides on refetches, and start buttons go through the guard in `web/src/state/actions.ts`.
- `src/schemas/wireTypes.ts` imports nothing from `node:*`, Zod or Node-coupled engine modules.
- Records are written once. **Existing records must stay valid, and configuration hashes must not change for projects that do not use the new settings.**

## Existing Repo Primitives to Reuse

| Primitive | Location | Used for |
|---|---|---|
| `evaluateChecks`, `matchesBinding`, `evaluatePasses` | `src/engine/implementation/state.ts` | Final-gate binding, command coverage, clean-up cut-off |
| `computeGateConfigHash` | `hashing.ts` | Unchanged; base of the final hash |
| `createCheckRunner`, `runBaselineChecks` | `checks.ts` | Final checks, reuse, flaky repeat |
| `VOLATILE`, `normalizeFailureOutput` | `setup.ts:37` | Stable fingerprints |
| `createSubtaskRunner`, `repair()` | `subtaskRunner.ts` | Early stop and clean-up build |
| `runWaveGate`, `createFixItem`, `findWaveStart` | `waveGate.ts` | Covered waves and final gate |
| `landLocked`, `findLandedBuild`, `recoverLandings` | `landing.ts` | Landing without a commit. `LandingRecord.patchId` is already nullable |
| `verifyCodeFindingsLedger`, `assignReviewers`, `prepareRound` | `codeReview.ts` | Clean-up answers, reviewer choice, finding context |
| `sinceFreshStart`, `writeImplementationRecordWithId`, `writeStopRequest` | `records.ts` | Findings list, new records, direct `stop` |
| `HardenedGit`, `checkoutTreeInto`, checkpoint refs | `gitPlumbing.ts`, `buildTrees.ts` | `smartflows open` |
| Leases with `pid` and `processStartTime` | `src/engine/locks.ts` | Matching a detached child |
| `previewImplement`, `previewBatchCost` | `src/engine/configLoader.ts` | Start dialog |
| `startDetached` | `src/cli/implementCommands.ts:653` | Base of the shared detach helper |
| `LiveRuns` | `src/server/liveRuns.ts` | Silence of server-managed runs |
| `subtaskSizing.ts` | `src/schemas/subtaskSizing.ts` | Pattern for a browser-safe helper without imports |
| `sizeJustification` in both split output schemas | `src/schemas/jsonSchemas.ts:274`, `:366` | Pattern for a required key that may be empty |
| `fenceUntrusted` | `prompts.ts` | Review notes in the split prompt |

## Proposed Architecture & Data Flow

### Contracts and configuration

These contracts are the first work package. Everything else depends on them.

#### Configuration

- `implementation.finalChecks: string[]`, default `[]`. A named workflow may override it, like `checks`.
- `implementation.integration.reviewWaves` gets a third value, **`multi-and-final`**: review waves with several subtasks, and always the last one. The default stays `every`.
- These places change together, because parity tests compare them: `src/schemas/config.ts`, `presets.ts` (`buildImplementationDefaults`), `workflowLayers.ts`, `schemas/smartflows.schema.json`, `web/src/model/settingsModel.ts`, `web/src/model/workflowSettings.ts`, and the types and `reviewWaves` options in `web/src/features/settings/ImplementationTab.tsx`.

A new file, `src/schemas/waves.ts`, has no imports, so the engine, CLI and browser share it. It holds `shouldReviewWave`, `coveredWaves` and `longestChain`.

#### Records

All new fields are optional. Records without them still parse.

| Record | Fields |
|---|---|
| run | `selection.builder`, `selection.cleanup` |
| build | `cleanupFindingIds: string[]` |
| check | `final`, `reused: { scopeId, checkId, commands }[]`, `flaky: { command, files, firstResult }[]`, per-command `failureFingerprint` |
| landing | `noOp` |
| task graph | `manualWork: { path, instructions }[]` |
| run history (`RunHistoryEntrySchema` in `artifacts.ts`) | `pid: number`, written in both places in `src/engine/locks.ts`: when a lease completes and when stale runs are removed |

**`ack-baseline` does not change.** Its `checkPath` already names one check record. `final` on that record says which baseline the human accepted.

#### Engine interfaces

| Interface | New optional fields |
|---|---|
| `ImplementOptions` | `cleanup?: boolean` |
| `BuildRequest` | `cleanupFindingIds?: string[]` |
| `CheckRunner.run` input | `configHash`, `final`, `reuse`, `changedPaths` |
| `SubtaskRunRequest.fix` | `fingerprints` (command → fingerprint), `cleanupFindingIds` |
| `GateFailure` | `fingerprints` |

#### Wire types

New types in `src/schemas/wireTypes.ts`:

```ts
interface ImplementationActivityWire {
  phase: 'setup' | 'building' | 'hooks' | 'checking' | 'reviewing' | 'landing'
  agentId?: string
  agentRunId?: string
  startedAt: string
  lastActivityAt?: string
}
interface FlakyCheckWire { scopeId: string; command: string; files: string[]; recordPath: string }
interface MinorFindingWire {
  id: string
  sourceId: string
  scopeId: string
  severity: 'MODERATE' | 'MINOR'
  title: string
  evidence: string
  suggestedFix: string
  file: string
  startLine?: number
  endLine?: number
  maybeFixed: boolean
}
interface ManualWorkWire { path: string; instructions: string }
interface CleanupStateWire {
  wave: number
  buildId?: string
  reason: PauseReasonWire
  message: string
  evidencePaths: string[]
}
```

New fields on existing types. All are optional, because hand-written state fixtures exist in several tests:

| Type | Fields | Filled by |
|---|---|---|
| `ImplementationSubtaskStateWire` | `flakyChecks` | Pure evaluation |
| | `activity` | Overlay |
| `ImplementationWaveStateWire` | `unacknowledgedProtectedPaths`, `flakyChecks` | Pure evaluation |
| | `activity` | Overlay |
| `ImplementationStateWire` | `activeBuilder`, `minorFindings`, `manualWork`, `cleanup`, `lastVerifiedCommitSha` | Pure evaluation |
| | `workDir` | Overlay |
| `LiveRunSummaryWire` | `lastActivityAt` | `LiveRuns` |

The overlay runs after the evaluation and only when state is read for the CLI or the UI. `writeSummary` renders from the pure state. `04-implementation.md` therefore contains no activity times and no local paths, and stays byte-deterministic.

#### HTTP and preview

- `cleanup?: boolean` is added to `ImplementBodySchema` and `PreviewRequestSchema`, both strict. This happens in the package that handles the flag, so that no version accepts and ignores it. `refuseEarly` rejects it together with `wave`, `subtaskId` or `fresh`, and when the task is not ready or has no open findings.
- `BatchCostPreview` and its browser copy `BatchCostPreviewDto` (`web/src/api.ts`) get:

```ts
builders?: {
  scopeId: string
  wave: number
  agentId: string
  model: string
  effort?: string
  source: 'default' | 'wave' | 'subtask' | 'override'
  fallbackFor?: string
}[]
longestChain?: string[]
checkDuration?: { checksMs: number; finalChecksMs?: number; recordPath: string }
place?: { backend: string; branch: string; workDir: string }
cleanupFindingCount?: number
```

#### Split output

| Place | Rule for `manualWork` | Package |
|---|---|---|
| `TaskGraphArtifactSchema` | Optional, so that old graphs parse | A |
| `AmendSplitPayloadSchema` | `.default([])` | A |
| `TASK_GRAPH_OUTPUT_JSON_SCHEMA`, `AMEND_SPLIT_OUTPUT_JSON_SCHEMA` | **Required** array, possibly empty, with closed items `{ path, instructions }`. Strict structured output needs every key to be required. | A |
| Scripted split answers in tests | Every complete answer gets `manualWork: []`, see below | A |
| Zod payload in `runSplit` | `.default([])`, and the list is saved in the graph | C |
| `applyAmendSplit` | Merged by path. A returned entry replaces the one with the same path, and a missing one is kept, so nothing disappears silently. | C |
| New split | Starts a new list | C |

Between packages A and C, an answer may contain `manualWork`, but the engine does not save it yet. This is intended, and no test in package A may expect it to be saved.

**Effect on existing tests (E01).** `jsonSchemas.test.ts` already demands that both schemas list every property as required, so an optional key is not a way out. The fake provider validates each answer against the JSON schema. An answer without `manualWork` triggers a repair call, which uses up the next scripted step or finds none. The answers are in exactly four files:

| File | Scripted answers |
|---|---|
| `src/engine/engine.test.ts` | Initial splits in the end-to-end test and in `split sizing` |
| `src/engine/implementation/isolation.e2e.test.ts` | One amend answer |
| `src/engine/implementation/scenarios.e2e.test.ts` | One amend answer, and the shared `everything` object |
| `src/engine/implementation/service.replan.test.ts` | The shared `amended` object, and one separate answer |

Rules for this change:

- Only `manualWork: []` is added. **No assertion changes.**
- Add it to every scripted split answer, not only to those whose test fails. "rejects the subtask ID" expects any error, so without the field it would still pass, but for the wrong reason.
- In "recovers an omitted field through the repair attempt", both answers get the field. The missing `sizeJustification` then stays the only reason for the repair.

### Covered waves: one source for diff, authors and ownership

`coveredWaves(config, graph, wave)` returns the wave and all directly preceding waves that were not reviewed. It decides:

1. the diff base of the integration review,
2. the authors who may not review,
3. the subtask specs shown to the reviewer,
4. the paths a wave fix may change,
5. the wave state, the run preview and the preflight check.

**Authors** are all agents that wrote any part of a landed build chain in these waves, including fallbacks, earlier repairs and wave fixes.

**Preflight** checks every integration pass that the run can reach, using the real authors of landed work and the planned builders of the rest. For a clean-up, that includes the clean-up builder. It uses the same selection code as `assignReviewers`. A run that nobody could review pauses before the first builder starts.

### Final checks and their own gate hash

- `computeGateConfigHash` does not change.
- `computeFinalGateConfigHash` returns the same value when `finalChecks` is empty. Otherwise it hashes `[gateHash, finalChecks]`.
- The final hash is used for the last wave's gate checks, the final gate record, the final baseline, and `smartflows check` when it covers the last wave. The check runner takes the hash as an optional input, because today it always writes `ctx.configHash`.
- Subtask checks and the checks inside a wave fix keep the normal gate hash.
- For wave scopes, `evaluateChecks` also requires that a passed record covers **every required command**. A wave fix that ran only `checks` can therefore not satisfy the final gate, also when both hashes are equal.

Editing `finalChecks` during a build makes only the final gate and the final baseline stale.

### Separate baseline for final checks

The reviews disagreed. P02-R01-F04 wants these checks in the baseline, because otherwise an already broken slow check appears only at the end and uses up repair rounds. P01-R01-F06 wants to keep small runs fast. Both are met:

- `finalChecks` run once in a **separate** baseline record with `final: true`, bound to the final hash, before any builder starts. The normal baseline runs first.
- This happens only when the run can reach the last wave. `--wave 0` or `--subtask T01` does not pay for it.
- It uses the tip tree if nothing has landed, and otherwise the tree of the run's base commit.
- A red final baseline pauses with `baseline-red`.
- `checkBaseline` and `findRedBaseline` evaluate the two kinds separately. An acceptance counts only for the kind of the record that its `checkPath` names, so accepting one never covers the other.

**A known failure in the final gate.** The gate compares its failed commands one by one with the accepted final baseline:

| Failed commands | Result |
|---|---|
| All were accepted and have the same fingerprint | Pause with `checks-failed` and **no repair**, because no builder caused it. The message says to fix the check on the branch or change `finalChecks`, then use `--resume`. It is not `baseline-red`, because there is nothing left to accept. |
| At least one other command, or another fingerprint | Normal repair |

### Reusing passed checks

`findReusableCheck` decides **per command group**, because the last wave has a different hash when `finalChecks` is set:

| Commands from | Accepted source | Hash the source must have |
|---|---|---|
| `checks` | Passed record of one of the wave's subtasks, or of `W<N>` | `computeGateConfigHash`. An earlier final record of `W<last>` with the current final hash also counts, since that hash includes the gate hash. |
| `finalChecks` | Only an earlier final record of `W<last>` | `computeFinalGateConfigHash` |

**All** of these must match as well:

- code tree, task graph and environment,
- image digest for sandbox builds; for `local`, the **same run**, because nothing proves that the tools on the machine are unchanged,
- every reused command passed, in the required order,
- no corrupt later record in that scope.

The wave writes its own record with `reused` pointing to the sources. The reused command results are copied into its `results`, so command coverage can be checked within this one record. The record of the last wave always carries the **final** hash, also when parts of it were reused from records with the normal hash. Only missing commands run. On the last wave these are normally just `finalChecks`.

A `W<N>` record that already matches the current tree, hash and commands keeps counting as it does today, also in a later run. The same-run rule only limits reuse from other records.

`finalChecks` must not depend on files that `checks` created, because they may run in another copy. The docs say so.

### Repeating a possibly flaky test once

This applies to subtask and wave checks after an ordinary failure, not after a timeout, memory limit or setup error.

1. Read the failing test files from the failure lines and keep those that exist in the tree.
2. Continue only if at least one was found and the scope changed none of them. The caller passes `changedPaths` to `CheckRunner.run`: the subtask's own diff, or the changes since the wave start. For the last wave with `finalChecks` it is the whole build diff.
3. Run only the failed commands again, once, in a fresh copy. Skip this unless the time left of `checkTimeoutMinutes` covers the **first duration of these commands plus 30 seconds**.
4. If they pass, record `passed` with a `flaky` entry. `results` holds the passing repeat and `flaky.firstResult` the first failure, because `CheckRecordSchema` allows no failed command in a passed record. CLI, UI and summary show a warning.
5. If they fail, keep the first result and fingerprint for the repair.

Baseline and manual checks are never repeated.

### Early stop for repeated failures

In task 08, wave 5 had four checks and two builds but no landing. The repeats therefore happened **inside the fix runner**, whose `lastFingerprint` starts as `null` for each fix.

1. **First step:** read `tasks/08-named-workflows/data/04-implementation/W5/check-01..04.json` in the working tree, find the parts that changed, and add short excerpts as fixtures. Do not look for them in the git history, because the builder's copy has only one commit. Their content was not inspected while planning. If they are missing in the copy, write the fixtures from the rules in step 2 and say so in the build result.
2. Remove passing and slow-test lines, totals, timings, epoch milliseconds, work folder IDs, sizes and temporary names. Remove duplicates and sort **before** the limit of 2,000 lines.
3. **Keep line numbers.** Without them, two different errors in one file look equal and a build that makes progress would pause. The opposite mistake costs one bounded round.
4. Compare per command. A failure is repeated when all commands that failed before fail again with the same fingerprint. The gate and the fix runner run different command lists, so a hash over the whole record is not comparable.
5. Pass the fingerprints of the red round into the fix request, which initialises `lastFingerprint`.
6. Keep a second comparison in `runWaveGate` for fixes that did land.

### Landing without an empty commit

This applies only to integration fixes, including clean-ups. If the tree equals the tip, the lander writes a record with `noOp: true`, `commitSha = parentSha = tip` and `patchId: null`, and creates no commit. Subtasks keep their commit, because state and recovery use its trailers.

- `findLandedBuild` looks in the landing records by scope and build first, checks ancestry, and only then scans trailers.
- `recoverLandings` matches commit, scope **and** build. A no-op record at the tip then cannot hide a real commit that needs recovery.
- An agent whose build changed nothing counts as an author only if it submitted findings-ledger entries. It may not judge its own rationale.

### Prompts and split

**Builder prompt (25).** Run the typecheck and the tests of the changed files. The engine runs the full suite on a clean copy. In a repair, run the failing test first.

**Split prompt (12, 13, 27).**

- Ask for short, targeted `verifyCommands` rather than the full suite.
- Ask for a short longest dependency chain. The result shows the chain.
- Include `nonBlockingNotes` and smaller findings from master plan reviews whose target hash is the approved plan. They are fenced as untrusted, limited to about 12,000 characters, and must not extend the scope.
- Files matching `AGENT_SETTINGS_GLOBS` go into `manualWork`, not into a subtask. Split and preflight warn if a subtask still owns one. The list appears after the split and with `READY_TO_MERGE`.
- Explain `manualWork` next to `sizeJustification`: always return it, and use an empty array when there is nothing to list.

### Open findings and optional clean-up

**Listing.** `listMinorFindings(records)` returns `MODERATE` and `MINOR` findings since the last fresh start of their scope that no ledger entry answers. If the reviewed tree differs from the tree that landed, the finding is marked "may already be fixed". The list appears with `READY_TO_MERGE` in the CLI, the UI and `04-implementation.md`.

**Starting.** `smartflows implement <slug> --cleanup`, or a button in the UI. It requires `READY_TO_MERGE` and a non-empty list, and cannot be combined with `--wave`, `--subtask` or `--fresh`. It shows its run counts, which always include all integration passes, and uses the normal local consent. Today `service.ts`, `prepareImplement` and `refuseEarly` return early when a task is ready; each needs a branch for clean-ups.

**Scope.** The clean-up runs as an integration fix in scope `W<last>`. A new `cleanup` scope was rejected: `recoverCommit` accepts a landing without a spec hash only for `W<N>`, so a crash at the wrong moment would make every later run fail. The gaps of the wave scope are closed as follows:

| Gap | Solution |
|---|---|
| Ownership | The clean-up owns the paths of all subtasks. Once one has landed, later fixes of the last wave do too. |
| Which findings | `cleanupFindingIds` on the build, kept through repairs, hook and lockfile builds, and used to refill the open findings each round |
| Ledger | `checkLedger` runs whenever the IDs are set. The verifier accepts and requires exactly these foreign findings. |
| Reviewer context | `prepareRound` and `judge` in `codeReview.ts` look up severity, evidence and location **across all scopes**, not only in `W<last>`. The specs come from all covered waves. |
| Old approvals | A landed clean-up makes earlier approvals of `W<last>` invalid, see below |
| Protected paths | `ack-protected-paths --subtask W<N>` is accepted, and the wave state lists open paths in `unacknowledgedProtectedPaths`. Earlier acceptances do **not** carry over, because the human has not seen the new change. The lookup in `candidates.ts` therefore ignores acceptances of `W<N>` that are older than its latest landing. |
| Resume | A run resumes only builds of its own kind: clean-up or normal fix |
| Escalation | A clean-up never writes an `EscalationRecord`, see below |

**Flow.**

```text
builder → audit, hooks, checks, ledger → land on the branch (or no-op landing)
        → earlier W<last> gate and integration reviews no longer count
        → normal gate of the last wave: checks and finalChecks (reused if still valid),
          ALL integration passes, including every clean-up answer
        → READY_TO_MERGE at the verified commit
```

**Every clean-up is reviewed, also one without a code change.** Otherwise a builder could dismiss all findings as `rejected_false_positive` and nobody would check its reasons.

- When a build with `cleanupFindingIds` has landed, the `W<last>` gate and all `W<last>` integration reviews created **before that landing** stop counting. This holds for no-op landings too.
- The cut-off is computed from the landing record. It applies in `state.ts` (gate and `evaluatePasses`), `waveGate.ts`, and the standing rejections in `assignReviewers`.
- Check results are not affected by the cut-off. On an unchanged tree, `checks` and `finalChecks` stay valid and do not run again.
- The integration prompt lists every answered finding and asks the reviewer to verify each answer. If the reviewer disagrees, it reopens the finding.
- A reopened finding returns to the list. A new `BLOCKER` or `MAJOR` finding leads to a normal wave fix.
- A normal no-op fix keeps today's behavior. Old records are not affected, because none has `cleanupFindingIds`.

**Failure before landing.** The branch has not moved, so the task **stays `READY_TO_MERGE`** and `pause` stays `null`.

- State derives `cleanup: { wave, buildId, reason, message, evidencePaths }` from the newest clean-up run that has no landing. This covers runs that paused and runs that were interrupted.
- The run must still end with outcome `paused` and its reasons. Today `scheduler.ts` reports `ready-to-merge` whenever the branch is ready, which drops the reasons and sends a milestone. A stopped clean-up needs its own branch there.
- The CLI and UI show it as a warning next to the ready state. The exit code is `0`, and no GitHub milestone is sent.
- `nextCommand` prints `implement <slug> --cleanup`, **not** `--resume`, which would return at once because the task is ready.
- With open protected paths it first prints `ack-protected-paths <slug> --subtask W<N>`, then `implement <slug> --cleanup`. A normal wave fix prints `--resume` as the second command.
- One exception: if checks fail on the unchanged tip tree itself, the final gate is stale as today, because that is evidence about the tip.

**Plan problems found by a clean-up.** An `EscalationRecord` would set `PLAN_INVALIDATED` and block a branch that is ready. The clean-up prompt therefore does not offer `escalation` or `plan_invalidated`. If an agent returns one anyway, the run stops before landing with `review-blocked` and shows the evidence. The next `--cleanup` continues with feedback to fix or reject that finding. Normal wave fixes can still escalate.

**Failure after landing.** The run pauses like any wave, and `--resume` continues it. `status` shows `lastVerifiedCommitSha`, the `tipSha` of the newest passed final gate, which can still be merged.

Answers count only if their build landed.

### Live activity and silence

An `ActivityReporter` keeps an in-memory map by scope and writes the complete snapshot atomically to `.smartflows/implement-activity.json`:

```json
{ "leaseRunId": "…", "items": [{ "scopeId": "T02", "phase": "building", "agentId": "…", "agentRunId": "…", "startedAt": "…" }] }
```

- Phases are `setup`, `building`, `hooks`, `checking`, `reviewing` and `landing`. It writes **only when a phase changes** and removes the file at the end.
- The file is ignored unless a live `implement` lease has the same ID, so a crash leaves nothing misleading.
- No engine decision reads it. The overlay in the read path turns `ready` into `in-progress`; `evaluateImplementationState` stays pure.
- `projectWatcher.ts` adds this one file to its allowlist.

**Silence** comes from data that already exists. The overlay fills `activity.lastActivityAt` from the modification time of `.smartflows/logs/<agentRunId>.jsonl`, so the CLI and the UI also see it for `--direct` runs. Server runs additionally get `lastActivityAt` in `LiveRuns`. After 5 minutes a warning says that the agent may be thinking or the machine may have slept. It never stops anything. Before the UI warns, `sync.ts` reloads once, so that stale data does not cause a false warning.

The run record stores the chosen builder. The UI shows the active builder, the branch, the folder of the copies, and that the checkout does not change.

### Start dialog and consent

CLI and UI show the following **before** the consent text. Without a terminal, both are printed together.

- the place of the build and the run counts,
- builders with model and effort, and where each comes from: default, wave, subtask or override,
- the longest dependency chain,
- the measured time of one check run from the baseline records, if there are any. It is labelled as check time, not as an estimate of the build.

All of this comes from the new `BatchCostPreview` fields, so CLI and UI cannot disagree.

### Reliable detach and wait

One shared helper serves `plan`, `propose`, `review`, `master`, `run` and `implement`.

1. It runs after task validation and **after the batch confirmation**, because the child always gets `--yes`. Today, planning commands with `--detach` skip that confirmation. This is a visible behavior change and goes into the docs.
2. The child's output goes to a log file with mode `0600`.
3. The parent waits for a lease with the **child's PID**. If the command was very short, it accepts a new history entry with that `pid` and a `startedAt` not earlier than the spawn, which rules out a reused PID. `implement` keeps waiting for its new run record.
4. If the child exits first, the parent prints the end of the log and returns its exit code. After 180 seconds it returns with a warning.

`wait` needs **two idle polls in a row**, which covers the gaps between the steps of `run`.

### Detecting an outdated server

`src/buildInfo.ts` provides the version from one source and a `buildId`. The ID is a content hash over all non-test files in `src/`. `tsup` injects it as `__SMARTFLOWS_BUILD_ID__` into both entry points; when running from source, the same function computes it once at process start. `/api/health` returns both.

One `probeLocalServer` replaces the separate checks in all four delegation helpers: three in `serverClient.ts`, and `delegateLongAction` in `implementCommands.ts`. If the ID differs or is missing:

| Command | Behavior |
|---|---|
| Actions that start or change work | Refused: "The running server is from another build. Restart it, or use `--direct`." |
| `stop` | Works directly by writing the stop request that the runner reads |
| `cancel` | Still sent to the server with a warning, because only that process can abort its agents. If it fails, the error says to restart the server. |
| `status`, `wait` | Read from disk as before |

`delegateActionToServer` decides by action name. For `stop-implementation` on a mismatch it reports "not delegated", and `quickAction` then already runs the command directly. `stop` therefore works as soon as package D lands.

`trigger` to a remote server is not checked. `doctor` warns about a mismatch.

### Opening the result

`smartflows open <slug> [--subtask T03] [--path <dir>] [--remove]`

- **Finished branch:** a detached-HEAD worktree under `~/.smartflows/open/<repoId>/<slug>`. Detached, it does not block `implement --resume`. A clean worktree moves to a new tip, and one with changes is refused. For GitHub tasks the command prints the existing worktree.
- **Paused subtask:** a standalone copy with its own small git repository whose first commit is the build's base tree. `git diff` shows exactly the failing edits, and nothing links to the real repository. It is restored from the checkpoint ref; if that is gone, the command refuses.
- It runs no project code. It prints the setup command, the failed checks and a warning that model-written code will run on this machine.
- The target must be new or made by `open`. An index file under `~/.smartflows/open/<repoId>/` records which folders `open` created, also for `--path`. Nothing is written into the opened folder, so its `git status` stays clean.
- Removal is never forced.

Pause messages and the merge message mention the command.

### Keeping the machine awake

`src/engine/implementation/keepAwake.ts` wraps the schedule for every backend.

- **macOS:** `/usr/bin/caffeinate -i -s -w <pid>`, also ended with the run, because a server process outlives it.
- **Linux:** `systemd-inhibit --what=idle:sleep --who=SmartFlows --why=… --mode=block cat` with a stdin pipe. The pipe closes even after `SIGKILL`, which releases the lock.

No shell is used. A missing program causes one warning and never blocks a build. Closing the lid can still put a laptop to sleep, and the docs say so.

### Reviewer message and documentation

- **Item 8:** when an agent is excluded as an author, the message says "`X` wrote this work, and an agent cannot review its own work". An agent that is excluded because it failed earlier keeps a different message.
- **Item 22:** correct `docs/dev-guide/implementation-factory.md:30`. A different family is the default. A reviewer named in the config may share the family. An author never reviews its own work.
- **Item 6:** note in `sandboxing.md` that local builds share pnpm's global store with other projects.
- Update the implementation guide, quickstart, architecture guide and README. `.agents/skills/smartflows/SKILL.md` is updated by hand.

### Work packages

**Every package must pass `pnpm typecheck && pnpm test` on its own.** Package A therefore includes the browser copies of the config, because `settingsModel.test.ts` compares them with the presets.

| # | Package | Main files | Needs |
|---|---|---|---|
| A | Contracts: config, records, wire types, hashes, `waves.ts`, output JSON schemas, `pid` in the run history, config copies in `web/`, `manualWork: []` in scripted split answers | `src/schemas/`: `config.ts`, `presets.ts`, `workflowLayers.ts`, `implementation.ts`, `artifacts.ts`, `jsonSchemas.ts`, `wireTypes.ts`, `waves.ts`; `schemas/smartflows.schema.json`; `hashing.ts`, `contracts.ts`, `locks.ts`; `web/src/model/settingsModel.ts`, `web/src/model/workflowSettings.ts`; types, defaults and the third `reviewWaves` option in `ImplementationTab.tsx`; their parity tests; **the four test files of E01**, see below | – |
| B | Checks: final checks, baseline, reuse, flaky repeat, fingerprints, preflight | `checks.ts`, `setup.ts`, `preflight.ts`, `state.ts`, `service.ts` | A |
| C | Prompts and split, including saving and merging `manualWork` | `prompts.ts`, `rubrics.ts`, `amendSplit.ts`, split part of `workflows.ts` | A |
| D | Host tools: build ID, server probe, detach helper, `wait`, open and keep-awake modules, reviewer message | `buildInfo.ts`, `serverClient.ts`, `bin.ts`, `app.ts`, `tsup.config.ts`, `pairing.ts`, new modules | A |
| E | Gate, runner, landing, activity, covered-wave specs in reviews | `waveGate.ts`, `subtaskRunner.ts`, `builder.ts`, `landing.ts`, `scheduler.ts`, `codeReview.ts`, `liveRuns.ts`, `projectWatcher.ts` | B |
| F | Preview fields, start text, `open` command, detach and probe in `implement` (`delegateLongAction`), `doctor` warning about an outdated server | `configLoader.ts`, `implementCommands.ts` | B, D |
| G | Findings list and clean-up, including the cut-off, `cleanup` in the route schemas and the next commands | `codeReview.ts`, `diffAudit.ts`, `candidates.ts`, `builder.ts`, `state.ts`, `service.ts`, `waveGate.ts`, `subtaskRunner.ts`, `scheduler.ts`, `prompts.ts`, `render.ts`, `implementCommands.ts`, `implementationRoutes.ts` | C, E, F |
| H | Web UI: `finalChecks` editor, Workbench and Wave Board, start dialog, clean-up button, silence warning, label for `multi-and-final` in `WorkflowsTab.tsx` | `web/`, including `BatchCostPreviewDto` in `web/src/api.ts` | G |
| I | Docs | `docs/`, `README.md` | G |

B, C and D can run in parallel, as can E and F, and H and I. The longest chain has five steps: A → B → E → G → H. Files listed in several packages are changed in sequence, never in the same wave.

#### Tests that a package must also own

A package owns the tests next to its files. Some changes also break tests of other modules. A builder may edit only owned paths, so **the split must list these files in `ownedPaths` too**:

| Package | Additional test files | Why |
|---|---|---|
| A | `src/engine/engine.test.ts`, `src/engine/implementation/isolation.e2e.test.ts`, `src/engine/implementation/scenarios.e2e.test.ts`, `src/engine/implementation/service.replan.test.ts` | Their scripted split answers lack the new required `manualWork` (E01) |
| A | `src/schemas/implementation.test.ts` | It compares the parsed empty amend payload exactly, and the new default adds `manualWork: []` |
| C | `src/engine/engine.test.ts`, `src/engine/implementation/service.replan.test.ts`, `src/engine/implementation/prompts.test.ts` | New tests for the saved and merged `manualWork`, and the prompt texts |
| D | `src/cli/serverClient.test.ts`, `src/cli/workflowCommands.test.ts`, `src/cli/implementCommands.test.ts` | Their fake servers answer `/api/health` without a `buildId`. The new rule treats that as a mismatch and refuses the action. |

- In package D, the fake servers return the current `buildId`, and existing assertions stay as they are. Tests for a different or missing ID are new.
- `serverClient.ts` keeps exporting `isLocalServerOnline` until package F moves `delegateLongAction` to `probeLocalServer`. Otherwise package D would not pass the typecheck.
- `engine.test.ts` and `service.replan.test.ts` are changed by A and then C, and `implementCommands.test.ts` by D, F and G. These packages run in sequence, so no two parallel packages share a file in this table.

**Rule for the split:** when a subtask changes a required field, a protocol answer or a shared fixture, search all tests for scripted data of that kind and add those files to its owned paths. Such edits may only complete the test data. They must not weaken an assertion.

## Edge Cases & Failure Modes

### Checks and gates

| Case | Behavior |
|---|---|
| Records from older versions | Parse unchanged. With empty `finalChecks` the hash is identical, so green gates stay green. |
| `finalChecks` edited during a build | Only the final baseline and final gate are stale |
| Last wave with one subtask and non-empty `finalChecks` | `checks` are reused from the subtask's record with the normal hash. Only `finalChecks` run, and the new record has the final hash. |
| Local build resumed in a new run | Results of other records are not reused, so the wave check runs again once. A matching `W<N>` record still counts. |
| Same assertion with other test totals | Same fingerprint, so it pauses |
| Two type errors in one file, one fixed | Different line numbers, so the repair continues |
| Accepted final check fails again, and another command is newly broken | Normal repair |
| Failing test file cannot be recognised | No repeat; normal repair |
| Test really broken in an untouched file | The repeat fails, and the first result goes to the builder |
| All configured reviewers are authors of covered waves | Preflight pauses before any builder runs |

### Split answers

| Case | Behavior |
|---|---|
| A real agent omits `manualWork` | The provider's existing repair attempt asks for it, as for `sizeJustification` |
| Nothing has to be done by hand | Empty array, and no list is shown |
| Graph from before this change | Parses without `manualWork` |
| Split between packages A and C | The field is accepted but not saved |

### Landing and clean-up

| Case | Behavior |
|---|---|
| Crash after `commit-created` | The branch has not moved, so the landing is repeated |
| Crash after `branch-updated`, before the record | Recovered from the trailers as an integration fix |
| Crash after a no-op decision, before its record | Repeated without a commit |
| Crash after a clean-up landing, before its gate | The old gate no longer counts, so the task is not ready. `--resume` runs the gate. |
| Clean-up rejects every finding and changes nothing | No commit and no repeated checks, but all integration passes run and judge the reasons |
| Reviewer rejects a clean-up answer | The finding returns to the list. A blocking finding starts a normal wave fix. |
| Clean-up landed, final gate red | Paused. Fixes may touch all subtasks' paths, and `status` names the last verified commit. |
| Clean-up abandoned | Its answers do not count, and the findings stay open. The branch can be merged. |
| Clean-up touches a protected path | Stops before landing until a human accepts it for `W<N>`. The task stays ready, and the next command is `--cleanup`. |
| Clean-up reports a plan problem | No escalation record. The evidence is shown, and the task stays ready. |

### Processes and activity

| Case | Behavior |
|---|---|
| Run crashes with an activity file left | Ignored, because no live lease matches |
| Parallel subtasks change phase together | One in-memory map and full snapshots, so no entry is lost |
| Parallel `propose` while another command detaches | The PID match prevents a false registration |
| History entry without `pid`, or an old entry with a reused PID | Not accepted as the detached child |
| Server older than `buildId` | Treated as a mismatch |
| Machine sleeps anyway | The silence warning mentions it, and the run continues after waking |
| `open` target has local changes | Refused; nothing is overwritten |

## Security & Policy Guardrails

### Reviews and human decisions

- An author never reviews its own work. This now covers skipped waves, fallback builders and submitted ledger answers.
- The clean-up has no shortcut. Audit, hooks, checks, final checks, integration review and protected-path acceptance all apply, **also when it changes no code**. Approvals from before the clean-up never cover its answers.
- `--cleanup`, `--detach` and `--yes` never record a local consent, a baseline acceptance or a protected-path acceptance.
- `.agents/` and the other agent settings stay protected and are restored before every repair.
- Wider test ownership only covers scripted test data. Reviewers check that no assertion was removed or loosened.

### Untrusted content and host execution

- Review notes, findings and test output remain untrusted. They are fenced and limited in prompts. File names taken from test output are only compared with paths in the tree and are never executed.
- `manualWork` comes from a model. It is shown as text and never executed.
- `open` creates, moves and removes worktrees only through `HardenedGit`, which uses an empty `core.hooksPath` and disables filters. A plain `git worktree add` could run a model-written `post-checkout` hook.
- Standalone copies have no remote, alternates or link to the real repository.
- `caffeinate` and `systemd-inhibit` are started with argument lists, without a shell.
- `buildId` is a content hash and contains no paths or user data. `/api/health` reveals nothing else new.
- `workDir` is a local path. It appears only in the CLI and the local UI, not in `04-implementation.md` or on GitHub.
- Stored check output, flaky results and detach log excerpts go through `redactAndBound`.

## Verification Strategy

### Automated tests

Run `pnpm typecheck && pnpm test` for every package, and `pnpm test:browser` for changes in `web/` or `src/server/`. Tests use the `fake` provider and a temporary `SMARTFLOWS_HOME`.

| Area | Tests that must exist |
|---|---|
| Compatibility | Old record, history and state fixtures parse. The hash with empty `finalChecks` equals today's value. Config, JSON schema, presets and browser copies match after package A alone. |
| Contracts | Both split output schemas require `manualWork`, and its items are closed. An amended split keeps entries that were not returned. Route schemas accept `cleanup` and still refuse unknown keys. |
| Scripted split answers | The four files of E01 pass after package A with only `manualWork: []` added and no changed assertion. The repair test still fails its first answer only because of `sizeJustification`. |
| Covered waves | A table over all three `reviewWaves` values. The wave 0 builder is never the final reviewer. A fix can change a skipped wave's file. Preview, state and engine agree. |
| Final checks | A wave fix cannot satisfy the final gate. Accepting one baseline does not cover the other. `--wave 0` does not run them. A known red final check causes no repair, but a second broken command does. |
| Reuse | One test per condition that blocks reuse. **With non-empty `finalChecks`**, a last wave with one subtask runs only `finalChecks` and records the final hash. `finalChecks` are never taken from a record with the normal hash. |
| Flaky | Passes on repeat, fails on repeat, touched file, too little time |
| Early stop | Task 08 excerpts: same failure, same value; other assertion, other value. Wave 5 shape: red gate, a fix with the same failure, pause after **one** fix. |
| Landing | No-op without a commit, retry finds it, a real commit at the same tip is still recovered |
| Clean-up answers | All answers required, IDs survive repairs. **A no-op clean-up that rejects every finding still runs all integration passes, without running checks again.** The reviewer prompt contains severity and evidence of findings from other scopes. A reopened finding returns to the list. |
| Clean-up pauses | Before landing: still `READY_TO_MERGE`, run recorded as `paused` with its reasons, no milestone, exit code `0`, next command `--cleanup`. After landing: paused, next command `--resume`. Acceptance for `W<N>`, and an acceptance from before the latest landing does not count. No `EscalationRecord`. Resume of the right kind. |
| Crash points | `commit-created`, `branch-updated` and before the landing record, each for a clean-up |
| Activity | Agent output causes **no** task reload. A file without a live lease is ignored. Parallel phases are kept. `04-implementation.md` has the same bytes with and without a live run's activity file. |
| Detach and wait | Every command, early child exit, match through the history `pid`, unknown task creates no folder, batch limit still asks, short gaps in `run` |
| Server build | Matching, different and missing ID, for start actions, `stop` and `cancel`, in all four helpers |
| Open | Planted `post-checkout` hook does not run, dirty worktree refused, folder not made by `open` refused, `git status` clean, missing checkpoint, `--resume` still works |
| Keep awake | Injected launcher: start, end, missing program |

Item 9: confirm that `scheduler.test.ts` and `service.test.ts` still accept both orders of the parallel builds.

### Manual checks

1. Run a small local build with two waves and look at status, activity and the start text.
2. While it runs, `pmset -g assertions` shows the assertion. After the run it is gone.
3. Rebuild the CLI while `serve` runs, then try `approve` and `stop`.
4. Start a clean-up from `READY_TO_MERGE` and merge the printed commit.
5. Update `SKILL.md` by hand.
6. In the next builds, watch whether targeted tests lead to more repair rounds.

Smoke scripts use real CLIs and run only when asked. The Linux sleep inhibitor stays marked as untested until someone tries it there.

### Escalation E01

| Claim of T01 | Result of the check |
|---|---|
| Both schemas must require `manualWork` | Confirmed. `jsonSchemas.test.ts` demands that every property is required. |
| Four files outside package A contain scripted split answers without it | Confirmed by a search of the tests. There are no others. |
| The fake provider validates answers and uses up further steps | Confirmed in the source of `@iserter/cli-agents`: one repair call, which takes the next matching step |
| 17 failures, and all 1725 tests pass after adding `manualWork: []` | Reported by the builder of T01, not repeated while planning |

**Decision:** adopted as proposed. The rule to complete every scripted answer, `implementation.test.ts` for package A, and the test files for packages C and D are additions of this plan.

### Coverage of review findings

| ID | Handled in |
|---|---|
| M-R01-B01 | Reusing passed checks; Final checks and their own gate hash |
| M-R01-B02 | Open findings and optional clean-up; Landing and clean-up |
| M-R01-B03 | Contracts and configuration |
| M-R01-B04 | Work packages |
| P02-R01-F01, P02-R01-A01, P01-R01-A01 | Covered waves |
| P02-R01-F02, P02-R01-A02, P01-R01-F01 | Open findings and optional clean-up |
| P02-R01-F03, P02-R01-A03 | Early stop for repeated failures |
| P02-R01-F04 | Separate baseline for final checks |
| P02-R01-F05 | Open findings and optional clean-up, "Flow" |
| P02-R01-A04 | Live activity and silence |
| P02-R01-A05, P01-R01-A04, P01-R01-F03 | Detecting an outdated server |
| P02-R01-A06, P01-R01-A07 | Reliable detach and wait |
| P02-R01-A07, P01-R01-A02, P01-R01-F02 | Final checks and their own gate hash |
| P02-R01-A08, P01-R01-A03 | Reusing passed checks |
| P02-R01-A09 | Keeping the machine awake |
| P02-R01-A10, P01-R01-A05 | Opening the result |
| P02-R01-A11 | Start dialog and consent |
| P02-R01-A12 | Prompts and split |
| P01-R01-F04 | Landing without an empty commit |
| P01-R01-A06 | Final checks and their own gate hash; Open findings and optional clean-up |

The five non-blocking notes of M-R02 are included as well: `BuildRequest` and `builder.ts`, the run outcome in `scheduler.ts`, acceptances in `candidates.ts`, the label in `WorkflowsTab.tsx`, and copied results for reused checks.

Two suggestions are changed on purpose. P01-R01-F01 offers to inherit protected-path acceptances; this plan asks again, because the content is new. P02-R01-F10 suggests dropping line numbers from fingerprints; this plan keeps them, for the reason given under the early stop.

## Explicit Non-Goals

### Deferred brief items

- **1–5, CLI research and `@iserter/cli-agents`:** `--mode plan` in Antigravity, detached background processes, `codex_apps`, Claude Code's own command sandbox, and other settings files that CLIs read. They become a separate task, which may include a release of that package.
- **7:** `pnpm smoke:local` on Linux.
- **17–21, agent settings redesign:** effort per stage, agents for proposal reviews, the overview of all stages, builder choices stored with the task, and suggested builder strength.

### Not part of this design

- No estimate of the total build time, only the measured check time.
- No automatic clean-up, and no passing of smaller findings to later subtasks.
- No relaxed protection for `.agents/`.
- No automatic stop of a silent builder.
- No change of the default `reviewWaves`, and no automatic merge.
- No reuse of local checks from other records across runs.
- No optional `manualWork` in the split output schemas, and no change to the fake provider to avoid the test edits of E01.
- No new sandbox backends, and no changes to named workflows beyond allowing `finalChecks`.
