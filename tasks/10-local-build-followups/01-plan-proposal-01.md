# Plan Proposal P01: Local build follow-ups (reliability, speed, visibility)

## Problem & Constraints

Local builds work, but task 08 showed four kinds of problems: wasted time, wrong or missing status, lost findings, and no easy way to look at the result.

**Scope, from the clarifications**

| Items | Decision |
|---|---|
| 8, 10–16, 22, 24–38 | In this plan |
| 9 | Already fixed at `HEAD`. Both `scheduler.test.ts:31-33` and `service.test.ts:40-42` sort the parallel builds. Verify only |
| 1–7, 17–21, 23 | Deferred, see [Explicit Non-Goals](#explicit-non-goals) |

**Decisions already made by the human**
- Smaller findings are listed with `READY_TO_MERGE`. The human may start a clean-up step from there.
- `.agents/` stays protected. The split names such files as manual work.
- `@iserter/cli-agents` may be changed and released. **No item in scope needs it**, so this plan has no release dependency.

**Causes found in the code**

| Item | Cause |
|---|---|
| 8 | `resolveCallableAgentId` (`pairing.ts:118`) falls back to the word "excluded" when an agent is callable but is the author |
| 10 | Only `implement` waits for its child (`startDetached`). `plan`, `propose`, `review` and `master` use `detachCurrentCommand` (`bin.ts:162`), which returns at once and discards the child's output |
| 14 | `/api/health` returns a hardcoded `0.3.0`, so a rebuild is invisible |
| 24 | `evaluateChecks` only looks at records of its own scope, so `W0` never sees the passed check of `T01` |
| 29 | `state.ts:443` says `ready` while no build record exists, and that record is written only when the builder ends |
| 37 | Two causes. `runWaveGate` never compares fingerprints, and each fix starts with `lastFingerprint = null`. The fingerprint also covers the whole output, including passing tests and totals |
| 38 | `landLocked` always calls `commitTree`, even when the tree equals the tip |

**Two related defects that this work must handle**
- With `reviewWaves: 'final'`, the last review covers all waves, but `collectAuthors` only collects authors of the last wave. An agent can therefore review its own earlier work. Item 26 would spread this.
- A wave fix writes its check record under `W<N>`. With a separate list for the last wave (item 11), that record would wrongly satisfy the final gate.

**Not verified:** the records of task 08 are not in this planning snapshot. The exact text that changed the fingerprints must be confirmed from `tasks/08-named-workflows/data/04-implementation/W5/check-01..04.json`.

**Constraints:** state stays computed, records stay write-once, new record fields are optional, lock order is unchanged, `wireTypes.ts` stays browser-safe, and builder code runs only through a driver.

## Existing Repo Primitives to Reuse

| Need | Reuse |
|---|---|
| Check binding | `evaluateChecks`, `matchesBinding`, `sameEnvironment` (`state.ts`), `computeGateConfigHash` |
| Clean copy for a repeated check | `withPhaseTree` and `execute` in `checks.ts` |
| Repairs and clean-up | `createFixItem`, `runWaveGate`, `createSubtaskRunner` with `fix` |
| Answers to findings | `verifyCodeFindingsLedger`, `sinceFreshStart`. Finding IDs already contain scope and build |
| State of a paused subtask | Checkpoint refs under `refs/smartflows/<slug>/`. They are commits, so no copy has to be kept |
| Git without hooks | `HardenedGit` (empty `core.hooksPath`) |
| Live runs | Leases in `runtime.json`, `loadLiveRuns`, `reapStaleInFlightRuns` |
| Last output of an agent | Modification time of `.smartflows/logs/<agentRunId>.jsonl`, which grows with every CLI event |
| Waiting for a background start | `startDetached` in `implementCommands.ts` |
| Run counts | `previewBatchCost` and its `builderFor` |
| Browser-safe graph helpers | `src/schemas/subtaskSizing.ts` |

## Proposed Architecture & Data Flow

### A. Contracts

**Config** (`config.ts`, `smartflows.schema.json`, `workflowLayers.ts`, Settings UI)
- `implementation.finalChecks: string[]`, default `[]`. A workflow may set it, like `checks`.
- `integration.reviewWaves` gets a third value, `multi-subtask`: waves with several subtasks, plus the last wave. The default stays `every`, because reviews of later waves found real problems in task 08.
- `computeGateConfigHash` adds `finalChecks` only when it is not empty. Existing green checks stay valid.

**Records** (all optional)
- `run.selection`: `builder`, `cleanup`
- `check`: `reused: { scopeId, checkId, commands }` and `flaky: [{ command, files, firstResult }]`
- `build`: `cleanupFindingIds`

**Task graph:** optional `manualWork: [{ path, instructions }]`, also in the amend payload.

**Wire state:** `activity[]`, `minorFindings[]`, `manualWork[]`, `flakyChecks[]`, `workDir`.

### B. Checks (11, 24, 36, 37)

1. **Required commands.** One helper returns the commands of a wave: `checks`, plus `finalChecks` for the last wave. `evaluateChecks` accepts a *passed* record only if it covers them.
2. **Reuse.** Before a wave check, look for a passed record that has:
   - the same run, code tree, graph, gate config, image and environment
   - results that start with the wanted commands, in the same order

   Then write a wave record with `reused` and run only what is missing, normally `finalChecks`. Requiring the same run is a deliberate, simple test for "same machine and tools".
3. **`finalChecks`** run in the baseline and in the last wave. They must not depend on files that `checks` created, because they may run in their own copy. Document this.
4. **Repeat before repair.** After a normal failure:
   - Find test files on failure lines (`FAIL`, `×`, `✕`, `✗`, `--- FAIL`, `FAILED`) that exist in the checked tree.
   - If there is at least one, and the scope changed none of them, run only the failed commands once more in a fresh copy, within the remaining time budget.
   - If they pass, the record passes with `flaky` set, and `status`, the UI and the summary say so.
   - If no file can be identified, such as for a type error, nothing is repeated.
5. **Fingerprint.** Build it from failure lines only, without passing tests, totals, durations and line numbers. If no failure line is recognised, use today's normalised output. Sort before cutting to 2,000 lines.
6. **Early stop in waves.** `runWaveGate` remembers the last fingerprint and passes it to the fix through `fix.fingerprint`. The same failure twice in a row pauses the wave.

### C. Wave gate and landing (26, 38)

- `coveredWaves(config, graph, wave)` returns the waves that a review covers: this wave and all directly preceding waves that were not reviewed. It decides the diff base **and** the authors, in `waveGate.ts`, `state.ts` and `configLoader.ts`. This also fixes the author defect of `final`.
- Preflight also checks that somebody can do the integration reviews with this wider author list. The run then pauses at the start, not after hours.
- If an integration fix produces the tree of the tip, write a landing record with `commitSha = parentSha = tip` and `patchId: null`, without a commit. Such builds do not count as authors. Subtasks without changes keep their commit, because state and recovery use its trailers.
- `findLandedBuild` matches scope and build as well as the commit, because two records can now name the same commit.

### D. Prompts and split (12, 13, 25, 27)

- **Builder:** run the type check and the tests for the changed files. Leave the complete suite to the engine, which runs all listed commands on a clean copy. In a repair, run the failing test first.
- **Split, parallel work:** keep the longest dependency chain short, and add a dependency only when a subtask needs the other's output. `longestChain(graph)` is shown after the split, in the start dialog and in the subtask graph.
- **Split, review notes:** pass `nonBlockingNotes` and smaller findings of master reviews whose `targetSha256` is the approved plan. They are fenced as untrusted, limited in size, and must not extend the scope.
- **Split, manual work:** paths in `AGENT_SETTINGS_GLOBS` go to `manualWork`, not to a subtask. Preflight warns if a subtask still owns one. The list appears after the split and with `READY_TO_MERGE`.

### E. Smaller findings and clean-up (28)

`listMinorFindings(records)` returns every `MODERATE` and `MINOR` finding since the last fresh start that no ledger entry answers. It appears with `READY_TO_MERGE` in the CLI, in the UI and in `04-implementation.md`.

The human can then run `smartflows implement <slug> --cleanup`, or use a button:

```text
READY_TO_MERGE → --cleanup → one builder run in scope W<last>, with these findings
  → audit, hooks, checks → land → final gate again (checks + integration review)
  → READY_TO_MERGE, answered findings are gone
```

- It is allowed only when the branch is ready, and cannot be combined with `--wave`, `--subtask` or `--fresh`.
- It may edit the owned paths of all subtasks.
- Every listed finding needs a ledger entry: fixed, or rejected with a reason. The verifier accepts findings of other scopes for this build only.
- If it fails before landing, the tip has not moved, so the task **stays** ready at the verified commit. The command reports the failure as a warning.
- An unfinished clean-up build is never picked up by a normal wave fix.
- It never starts by itself, and new small findings do not start another round.

### F. Status and activity (16, 29, 30, 33, 35)

**Activity is runtime information, not state.** The running process writes `.smartflows/implement-activity.json` only when a phase changes:

`{ leaseRunId, items: [{ scopeId, phase, agentId?, agentRunId?, startedAt }] }`

Phases are `building`, `hooks`, `checking`, `reviewing` and `landing`.

- An injected `ActivityReporter` is called by the builder, hook runner, check runner, reviewer and lander.
- Readers ignore the file unless a live `implement` lease has the same ID. A crash therefore leaves nothing misleading.
- No engine decision may read it. It only turns `ready` into `in-progress` for display.
- `projectWatcher` gets this one file on its allowlist. Agent output does not touch it, so it causes no extra reloads.

**Silence:** the last output is the modification time of the agent's log. After 5 minutes, `status` and the run card show "No output for 6 min. The agent may be thinking, or the machine may have slept." Nothing is stopped automatically.

**Start dialog:** the preview returns the builder per subtask with model, effort and source (default, wave, subtask or override). "As configured" becomes, for example, "As configured: claude-sonnet, medium effort. T04: claude-opus". The run record stores an override.

**Where the work happens:** the implementation view shows the branch, the folder of the copies, and that the checkout does not change.

### G. CLI and server (8, 10, 14, 15, 22, 31, 32, 34)

- **`--detach`:** all commands use one helper. It returns when a lease with the child's PID exists, or when the child has exited, and then prints the end of its log and its exit code. `wait` needs two idle polls in a row, because `run` has short gaps between steps.
- **Outdated server:** at start, the server hashes its own entry file and returns it as `buildId` from `/api/health`. If the CLI's hash differs or the server sends none, delegation is refused: "`smartflows serve` runs another build. Restart it, or use `--direct`." `stop` works directly instead, because stopping must always be possible. When running from source, only the version is compared. Version strings come from one constant.
- **Consent:** print the place and the run counts first, then the notice and the question. Without a terminal, the pause contains both.
- **Reviewer message:** "`claude-opus` wrote this work, and an agent cannot review its own work." An agent that failed earlier in the run keeps a different message.
- **`smartflows open <slug> [--subtask T03] [--path <dir>] [--remove]`**
  - Creates a worktree with a **detached** HEAD at the tip, or at the checkpoint of an unlanded subtask. The default folder is `~/.smartflows/open/<repoId>/<slug>[-T03]`.
  - Detached, because the engine moves the branch and a checked-out branch would then show false changes.
  - A second call moves a clean worktree to the new tip and refuses a changed one.
  - It prints the setup command and any failed checks, but runs neither. This also covers item 32.
- **Keep awake:** `src/engine/keepAwake.ts` holds one process while an `implement` runs: `/usr/bin/caffeinate -i -s -w <pid>` on macOS, or `systemd-inhibit --what=sleep:idle … tail --pid=<pid> -f /dev/null` on Linux. A failure is one warning and never stops a build. Closing the lid can still put a laptop to sleep.
- **Docs:** another family is the default for reviews, but a reviewer named in the config may be of the same family. An agent never reviews its own work.

### H. Suggested work packages

| Package | Content | Needs |
|---|---|---|
| 1 | Contracts (A) and pure helpers | – |
| 2 | Checks (B) | 1 |
| 3 | Wave gate and landing (C) | 1, 2 |
| 4 | Prompts and split (D) | 1 |
| 5 | Activity, `state.ts`, records (F, engine part) | 1 |
| 6 | CLI, server, `open`, keep awake (G) | 1 |
| 7 | Clean-up (E) | 3, 5 |
| 8 | Web UI and browser tests | 4, 5, 7 |
| 9 | Docs and final integration | all |

Packages 2, 4, 5 and 6 can run in parallel. Only package 5 changes the wiring in `service.ts` before package 7.

## Edge Cases & Failure Modes

| Case | Behavior |
|---|---|
| Wave with one subtask that was rebased | The landed tree has its own recheck record. Reuse applies only if the trees match |
| Resume in a new run | No reuse across runs, so one check is repeated |
| Fix in the last wave | Its record does not cover `finalChecks`, so the gate runs them |
| `finalChecks` changed during a build | The final gate becomes stale and runs again |
| A repeated check fails again | Normal repair. The cost is one extra run of the failed commands |
| The change really breaks an untouched test | The repeat fails too, so it is repaired as today |
| The change makes an untouched test unstable | It can pass on the repeat. The flaky notice stays visible until the merge |
| Repeat runs out of time | The first failure counts |
| All agents wrote part of the covered waves | Preflight pauses with `agent-unavailable` and the new message |
| Crash after a landing without a commit | The next run finds no record and lands again, without effect |
| Finding in a file that a later subtask changed | Still listed, with its review ID. The clean-up builder can reject it with evidence |
| Clean-up lands, then the final gate fails | Not ready any more. It pauses like any wave, and `status` names the last verified commit |
| Activity file is missing or unreadable | Status falls back to "in progress" |
| Detached child finishes very quickly | Its exit is noticed, and the log and exit code are printed |
| Checkpoint is gone | `open --subtask` refuses and names `--fresh` |
| `caffeinate` or `systemd-inhibit` is missing | One warning, and the build goes on |

## Security & Policy Guardrails

- **`.agents/` stays protected.** `AGENT_SETTINGS_GLOBS`, the restore step and the review tree do not change.
- **Consent is unchanged.** `--yes` never gives it, and showing the counts first does not weaken the question.
- **`open` runs no project code.** It uses `HardenedGit`, so a hook written by a builder cannot run. It warns that starting the code runs model-written code as the user, which matters most after a sandbox build. The target must be a new folder or a worktree that `open` made. It never forces a removal.
- **Clean-up has no shortcut.** Audit, hooks, checks, integration review and protected-path acknowledgement all apply. A finding cannot be dropped silently.
- **Untrusted text:** review notes, findings and manual work come from models. They are fenced in prompts and stripped of control characters in the terminal.
- **Flaky checks cannot hide a failure:** at most one repeat, only for test files the scope did not change, and always recorded.
- **`buildId`** is only a hash of published code, so the public health route reveals nothing private.
- **Subscriptions only:** no model API, provider or key is added.
- **Keep awake** starts fixed programs with fixed arguments and without a shell.

## Verification Strategy

Run `pnpm typecheck && pnpm test`, and `pnpm test:browser` for UI and server changes. Tests use the `fake` provider and a temporary `SMARTFLOWS_HOME`. They inject the keep-awake process and never start the real one.

| Area | Main tests |
|---|---|
| Reuse | Wave with one subtask runs no command and writes `reused`. Another tree, run, config, order or environment runs all |
| `finalChecks` | Run in the baseline and last wave only. The record of a wave fix does not satisfy the final gate |
| Repeat | Untouched test passes the second time: no repair, `flaky` recorded. Changed test or type error: no repeat |
| Fingerprint | Short excerpts from the task 08 records as fixtures: same failure gives the same value, another assertion gives another |
| Early stop | Two equal wave failures pause after one fix |
| `reviewWaves` | Table over all three values: reviewed waves, diff base, authors and run counts agree in state, gate and preview |
| Own work | With `final`, a builder of wave 0 is never chosen as the last reviewer |
| Landing | A fix without changes adds no commit, and recovery still works at every crash point |
| Clean-up | Success, rejected finding, failure before landing (still ready), interruption, protected path |
| Activity | `building` before the first build record, ignored without a live lease, no reload caused by agent output |
| Detach | Each command returns only after its lease exists. Early failure prints the log |
| Server | Same build, other build, no `buildId`, and `stop` with an outdated server |
| `open` | Detached at the tip, tip moved, local changes, checkpoint, planted `post-checkout` hook does not run |
| Compatibility | Records and graphs without the new fields still parse. Old config keeps its gate hash |
| UI | Builder names, clean-up through the action guard, silence warning, location notice |

**Manual checks by the human**
1. `pmset -g assertions` shows the assertion during a build and not after it.
2. A small real local build. Compare build time and repair rounds with task 08, because item 25 may cause more repairs.
3. Update `.agents/skills/smartflows/SKILL.md` by hand: `open`, `--cleanup`, `finalChecks`, `multi-subtask`, manual work and the outdated-server message. A local build cannot change this file.

**Docs to update:** `implementation-factory.md`, `sandboxing.md`, `architecture.md` (activity file, watcher allowlist), `quickstart.md` (workflow keys), README and CHANGELOG.

## Explicit Non-Goals

- **CLI research (1–5)** and any release of `@iserter/cli-agents`. A later task should cover the `--mode plan` conflict of Antigravity, a way to turn off `codex_apps`, and detached processes.
- **pnpm store (6)** and **testing `local` on Linux (7)**.
- **Agent settings redesign (17–21)**: effort per stage, agents for proposal reviews, the overview of all stages, builder choice per task, and suggested builder strength.
- **Duration estimate (23).** The baseline and the new activity data make it easier later.
- Changing the default of `reviewWaves`, or this repository's own `smartflows.json`.
- Passing smaller findings to later subtasks, or starting a clean-up automatically.
- Allowing builds to change `.agents/`.
- Stopping silent agents automatically.
- Moving subtasks to earlier waves in code. The split is only asked for shorter chains.
- An "open" button in the web UI. It shows the command instead.
- New sandbox backends and changes to named workflows beyond the two config keys.
