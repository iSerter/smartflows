# T04: Build ID, outdated-server probe, reliable detach and wait

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/buildInfo.ts`, `src/buildInfo.test.ts`, `tsup.config.ts`, `src/server/app.ts`, `src/server/server.test.ts`, `src/cli/bin.ts`, `src/cli/serverClient.ts`, `src/cli/serverClient.test.ts`, `src/cli/workflowCommands.ts`, `src/cli/workflowCommands.test.ts`, `src/cli/implementCommands.ts`, `src/cli/implementCommands.test.ts`, `src/cli/detach.ts`, `src/cli/detach.test.ts`, `src/cli/waitForTask.ts`, `src/cli/waitForTask.test.ts`
- **Verification Commands:**
  - `pnpm test src/buildInfo.test.ts src/cli src/server/server.test.ts`
  - `pnpm build:node`
  - `pnpm test:browser`

---

# T04: Server probe, detach and wait

This is the first half of work package **D**. Read `Detecting an outdated server`, `Reliable detach and wait`, `Processes and activity` and the notes about package D under `Tests that a package must also own`. T05 does the other half in parallel.

## Build ID
- `src/buildInfo.ts` provides the version from one source and `buildId`, a content hash over all non-test files in `src/`. It contains no paths or user data and does not depend on file order or on the machine.
- `tsup.config.ts` injects it as `__SMARTFLOWS_BUILD_ID__` into **both** entry points of the first config. From source, the same function computes it once at process start.
- Replace the two hard-coded `0.3.0` strings (`bin.ts`, `app.ts`). `/api/health` returns version and `buildId`, and nothing else new.

## Probe (`serverClient.ts`)
- `probeLocalServer` replaces the online check in the three helpers here: `delegateActionToServer`, `delegateWorkflowPreviewToServer` and `delegateSetWorkflowToServer`. Export it for `delegateLongAction`, which T07 moves over.
- **Keep exporting `isLocalServerOnline`** until then, or the typecheck fails.
- Follow the behavior table of the plan. `delegateActionToServer` decides by action name: `stop-implementation` reports "not delegated", so `quickAction` runs it directly; `cancel` is still sent with a warning, and a failure says to restart the server; every other action is refused with the plan's message. A missing ID counts as a mismatch.
- `status`, `wait` and `trigger` are not checked.

## Detach (`src/cli/detach.ts`)
- One shared helper following the four steps of `Reliable detach and wait`. Its registration test is a parameter, because `implement` keeps waiting for its new run record while the planning commands match the child's PID.
- Match a live lease with the child's PID, or a new history entry with that `pid` and a `startedAt` not earlier than the spawn. An entry without `pid` never matches.
- Use it for `plan`, `propose`, `review`, `master` and `run` in `bin.ts`. It runs **after** task validation and the batch confirmation, so `maybeDetachCurrentCommand` at the top of each action goes away. An unknown task must create no folder.
- Log file mode `0600`. The printed end of the log goes through `redactAndBound`.
- `startDetached` in `implementCommands.ts` is moved to the helper by T07. Here, change `implementCommands.ts` only as far as `runAction` needs it, so that `run --detach` waits for an async `detachPlanning`.

## Wait (`src/cli/waitForTask.ts`)
Move the loop of the `wait` command out of `bin.ts` so that it can be tested. It needs two idle polls in a row. Exit codes, `--json` output and the timeout stay as they are.

## Existing tests
The fake servers in `serverClient.test.ts`, `workflowCommands.test.ts` and `implementCommands.test.ts` get the current `buildId` in their health answer. **Existing assertions stay as they are.** Tests for a different or missing ID are new.

## Acceptance criteria
- The rows **Detach and wait** and **Server build** of `Automated tests` are covered, except for the `delegateLongAction` helper (T07).
- `pnpm build:node` works, and both bundles report the same ID.
- `--detach` and `--yes` never record a consent or an acceptance.
