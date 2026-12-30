# T07: Preview fields, start text, status output, `open` command and doctor warning

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T03`, `T04`, `T05`
- **Owned Paths:** `src/engine/configLoader.ts`, `src/engine/configLoader.implementation.test.ts`, `src/engine/previewBatchCost.test.ts`, `src/cli/implementCommands.ts`, `src/cli/implementCommands.test.ts`, `src/cli/bin.ts`, `src/cli/serverClient.ts`, `src/cli/serverClient.test.ts`, `src/cli/detach.ts`, `src/cli/detach.test.ts`, `src/server/implementationRoutes.ts`, `src/server/implementationRoutes.test.ts`, `src/server/app.ts`, `src/server/server.test.ts`
- **Verification Commands:**
  - `pnpm test src/engine/configLoader.implementation.test.ts src/engine/previewBatchCost.test.ts src/cli src/server/implementationRoutes.test.ts src/server/server.test.ts`
  - `pnpm test:browser`

---

# T07: Preview and CLI

This is work package **F**. Read `HTTP and preview`, `Start dialog and consent`, `Opening the result`, `Reliable detach and wait`, `Detecting an outdated server` and the last paragraph of `Live activity and silence`.

T06 runs in parallel and owns the engine files, including `workflows.ts` and `service.ts`. Use existing public engine methods only, and treat all new state fields as optional.

## Preview (`configLoader.ts`, `implementationRoutes.ts`, `app.ts`)
- Add the optional fields of `BatchCostPreview` from the plan. `cleanupFindingCount` and the `cleanup` option are filled in T08; the browser copy of the type belongs to T09.
- `builders`: agent, model, effort and `source` for every scope that this run builds, with `fallbackFor` when a fallback is used.
- `longestChain` from `waves.ts`, `place` (backend, branch, folder of the copies), and `checkDuration` from the newest matching baseline records, with `finalChecksMs` from the final one. Without records the field is missing. Never estimate the total build time.
- `previewImplement` uses `shouldReviewWave` and `coveredWaves` for passes and authors, and the shared selection code in `reviewerAssignment.ts` instead of its own copy. Counts for `every` stay the same, so existing assertions stay.
- `previewBatchCost` stays pure. Its callers in the CLI and in `loadImplementationPreview` load records and paths.

## Start text (`implementCommands.ts`)
Print place, run counts, builders with their source, longest chain and measured check time **before** the consent text. Without a terminal, both are printed together, also when the command then pauses with `local-consent`. `--yes` still never gives the consent.

## Status and split output
- `describeImplementation` shows for active scopes the phase, agent and elapsed time, and the time since the last output. After 5 minutes of silence it warns that the agent may be thinking or the machine may have slept. It also shows the active builder, the branch, the folder of the copies, flaky checks as warnings, and `lastVerifiedCommitSha` when the task is not ready.
- `smartflows split` prints the longest chain and the `manualWork` list. The list also appears with the merge message. All of it is untrusted text, so use `plain`/`indent`.

## `open`
Register `smartflows open <slug> [--subtask T03] [--path <dir>] [--remove]` on top of `openResult.ts`. For GitHub tasks print the existing worktree. Print the setup command, the failed checks and the warning that model-written code will run on this machine. Pause messages and the merge message mention the command.

## Detach and probe
- `startDetached` uses the shared helper and keeps waiting for the new run record.
- `delegateLongAction` uses `probeLocalServer`, with the refusal message for a mismatch. Then remove `isLocalServerOnline`.
- An interrupt during a delegated run still works when it asks the server to stop.

## Doctor
`smartflows doctor` warns when a running server has another or no `buildId`. It stays a warning and does not change `overallHealthy`.

## Acceptance criteria
- The preview part of **Covered waves**, the `delegateLongAction` part of **Server build** and the `implement` part of **Detach and wait** in `Automated tests` are covered, plus CLI tests for `open`, including that `implement --resume` still works afterwards.
- CLI and API return the same preview for the same task.
