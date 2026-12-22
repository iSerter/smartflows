# T29: Wave scheduler, preflight and wave gates

- **Wave:** 5
- **Depends On:** `T01`, `T02`, `T03`, `T08`, `T09`, `T17`, `T19`, `T24`, `T25`, `T27`
- **Owned Paths:** `src/engine/implementation/preflight.ts`, `src/engine/implementation/preflight.test.ts`, `src/engine/implementation/waveGate.ts`, `src/engine/implementation/waveGate.test.ts`, `src/engine/implementation/scheduler.ts`, `src/engine/implementation/scheduler.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/preflight.test.ts src/engine/implementation/waveGate.test.ts src/engine/implementation/scheduler.test.ts`

---

## Goal
Run ready work in wave order, stop cleanly for a typed reason, and never lose progress.

## Preflight
- Require enabled implementation, a current graph, and human `APPROVED` on the current master SHA. The disabled message names the exact setting to change.
- Probe the sandbox, git version, builder and reviewer availability. Warn about dirty paths that intersect any `ownedPaths`, submodules and Git LFS.
- Run recovery for missing landings, then baseline checks once per base. A red baseline pauses as `baseline-red` until a human acknowledgement exists.

## Scheduler
- Open a wave only after the previous wave has landed and passed its gate. `--wave` and `--task` refuse when dependencies have not landed.
- Run ready tasks concurrently within `sandbox.maxConcurrent`; provider slots still apply inside `RunQueue`. Landings are serial, lowest ready task ID first.
- After an escalation or pause, start nothing new. Running siblings finish their current step and checkpoint.
- Poll the stop request file so another process can stop the run. Honour abort, `safety.batchPauseAfterMinutes` (`batch-time-limit`), and approval or graph changes.
- Always try to write a run-end record with all stop reasons and evidence. A crash leaves none, which the evaluator reads as `interrupted`.
- When several reasons occur, record all and choose a deterministic primary one.

## Wave gate
- Run `implementation.checks` on the integration tip, then `integrationReviewPasses[]`. With `reviewWaves: 'final'`, earlier waves run checks only.
- Findings go to a fix attempt whose owned paths are the union of that wave's tasks. It passes the same gates and lands as its own commit.
- The final gate must bind to the current code tree, so later human commits require it again.
- Await `onMilestone` at wave completion inside T25's wave boundary, and also on pause, escalation and `READY_TO_MERGE`. A failing milestone callback is reported but does not undo a landing.

## Tests
Three waves, Wave 1 containing Wave 0 commits, concurrency caps, landing order, sibling behaviour, selection refusals, external stop, time limit, baseline acknowledgement, integration fix, `final` mode, and resume with zero builder calls for landed work.
