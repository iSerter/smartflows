# T06: Covered waves in the gate, early stop, no-op landing and live activity

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T03`, `T05`
- **Owned Paths:** `src/engine/implementation/waveGate.ts`, `src/engine/implementation/waveGate.test.ts`, `src/engine/implementation/subtaskRunner.ts`, `src/engine/implementation/subtaskRunner.test.ts`, `src/engine/implementation/subtaskRunner.resume.test.ts`, `src/engine/implementation/builder.ts`, `src/engine/implementation/builder.test.ts`, `src/engine/implementation/builder.failures.test.ts`, `src/engine/implementation/landing.ts`, `src/engine/implementation/landing.test.ts`, `src/engine/implementation/landing.recovery.test.ts`, `src/engine/implementation/scheduler.ts`, `src/engine/implementation/scheduler.test.ts`, `src/engine/implementation/service.ts`, `src/engine/implementation/service.test.ts`, `src/engine/implementation/codeReview.ts`, `src/engine/implementation/codeReview.test.ts`, `src/engine/implementation/codeReview.rounds.test.ts`, `src/engine/implementation/codeReview.findingsLedger.test.ts`, `src/engine/implementation/reviewerAssignment.ts`, `src/engine/implementation/reviewerAssignment.test.ts`, `src/engine/implementation/checks.ts`, `src/engine/implementation/checks.test.ts`, `src/engine/implementation/state.ts`, `src/engine/implementation/state.test.ts`, `src/engine/implementation/activity.ts`, `src/engine/implementation/activity.test.ts`, `src/engine/implementation/testing/**`, `src/engine/implementation/scenarios.e2e.test.ts`, `src/engine/implementation/recovery.e2e.test.ts`, `src/engine/workflows.ts`, `src/server/liveRuns.ts`, `src/server/liveRuns.test.ts`, `src/server/projectWatcher.ts`, `src/server/projectWatcher.test.ts`
- **Verification Commands:**
  - `pnpm test src/engine/implementation/waveGate.test.ts src/engine/implementation/subtaskRunner.test.ts src/engine/implementation/subtaskRunner.resume.test.ts src/engine/implementation/landing.test.ts src/engine/implementation/landing.recovery.test.ts`
  - `pnpm test src/engine/implementation/activity.test.ts src/engine/implementation/scheduler.test.ts src/engine/implementation/service.test.ts src/engine/implementation/scenarios.e2e.test.ts src/engine/implementation/recovery.e2e.test.ts src/server/liveRuns.test.ts src/server/projectWatcher.test.ts`
  - `pnpm test:browser`

---

# T06: Gate, runner, landing and activity

This is work package **E**. Read `Defects found while planning`, `Covered waves: one source for diff, authors and ownership`, `Final checks and their own gate hash`, `Separate baseline for final checks`, `Reusing passed checks`, `Early stop for repeated failures`, `Landing without an empty commit`, `Live activity and silence` and `Keeping the machine awake`.

No clean-up behavior yet. T08 adds it on top. T07 runs in parallel and owns the CLI, `configLoader.ts`, `app.ts` and `implementationRoutes.ts`, so do not edit those.

## Wave gate (`waveGate.ts`)
- Use `coveredWaves` for the diff base, the authors, the subtask specs shown to the reviewer and the owned paths of a wave fix. `createFixItem`, `collectAuthors` and `findWaveStart` work on the covered waves. Use `shouldReviewWave` for the passes.
- **Authors:** all agents that wrote any part of a landed build chain in these waves, including fallbacks, earlier repairs and wave fixes. An agent whose build changed nothing counts only if it submitted findings-ledger entries.
- **Last wave:** run `checks` and `finalChecks` with the final hash and write the gate record with it. Pass the result of `findReusableCheck` as `reuse`, and pass `changedPaths` (the whole build diff when `finalChecks` is set, otherwise the changes since the wave start).
- Before starting a repair of the final gate, compare with the accepted final baseline using the helper from T02. When all failures are known, pause with `checks-failed` and the plan's message, without a repair.

## Early stop
- Pass the per-command fingerprints of the red round into `fix.fingerprints`, which initialises `lastFingerprint` in the runner. Compare per command: a failure is repeated when all commands that failed before fail again with the same fingerprint. Failures without per-command fingerprints keep today's comparison.
- Keep a second comparison in `runWaveGate` for fixes that landed.
- Test with the shape of wave 5 of task 08: red gate, one fix with the same failure, pause after **one** fix.

## Subtask runner
Pass the subtask's own diff as `changedPaths`. Checks inside a wave fix keep the normal gate hash.

## Landing (`landing.ts`)
Only integration fixes may land without a commit, as described in the plan (`noOp: true`, `commitSha = parentSha = tip`, `patchId: null`). `findLandedBuild` looks in the landing records by scope and build first and checks ancestry. `recoverLandings` matches commit, scope **and** build. A normal no-op fix keeps today's rule in `runRound` that the pass has to run again after a fix without code changes.

## Reviews (`codeReview.ts`)
Pass all authors to `selectPassReviewers` through the parameter from T05, so that the message of item 8 appears. The prompt gets the specs of all covered waves.

## Activity (`activity.ts`)
- `ActivityReporter` with one in-memory map per run. Write complete snapshots atomically, only on phase changes, and remove the file at the end of the run. The phases and the file format are in the plan.
- Wire it through the runner, builder, reviewer, checks, hooks, setup and lander. No engine decision may read it.
- The overlay runs only where state is read for the CLI or UI: `getTaskStatus` and `getImplementation` in `workflows.ts`. It ignores a file without a live `implement` lease of the same ID, turns `ready` into `in-progress`, fills `activity` including `lastActivityAt` from the modification time of `.smartflows/logs/<agentRunId>.jsonl`, and sets `workDir`. `writeSummary` keeps rendering the pure state.
- `LiveRuns` fills `lastActivityAt`. `projectWatcher.ts` adds exactly `.smartflows/implement-activity.json` to its allowlist.

## Keep awake
Wrap the schedule with `keepAwake.ts` for every backend. Its warning goes into the run's warnings. Engine tests inject a launcher and never start a real program.

## Acceptance criteria
- The rows **Covered waves** (except the preview), **Final checks**, **Reuse** on the last wave, **Early stop**, **Landing** and **Activity** of `Automated tests` are covered here.
- With `reviewWaves: 'final'`, the wave 0 builder is never the final reviewer, and a fix can change a file of a skipped wave.
- `04-implementation.md` has the same bytes with and without an activity file, and agent output causes no task reload.
- Lock order stays: landing lock first, then `task.lock`.
