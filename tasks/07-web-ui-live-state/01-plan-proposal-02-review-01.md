# Cross-Review `P02-R01` of Plan Proposal `P02`

- **Reviewer:** `claude-opus` (`claude-opus-5-6`, family: `anthropic`, source: `reported`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `25df62316db3`
- **Sibling Plans Compared:** `P01`

## Executive Summary

P02's diagnosis is strong: almost all of its bug claims match the code. Its lease-acquired handshake, typed errors and monotonic run merge are worth keeping. The design is not safe to adopt as written.

- **Blocker:** `runPlanBatch` computes its final status while the new top-level `plan` lease is still held. The batch therefore reports `RUNNING`, which breaks existing assertions in `engine.test.ts` and suppresses the GitHub gate sync.
- **Major:**
  - The `plan` lease changes which commands may overlap.
  - Cross-tab duplicates of `propose` and `review`, and stale-tab `plan` starts after a batch ends or pauses, are not prevented.
  - The watcher does not ignore agent logs, so it causes constant refetching during runs.
  - The unknown-project fallback and open sheets that carry over to another task are missed.
- **Moderate:** GitHub worktree tasks are not watched, and the Web Locks leader needs a secure context that the documented direct Tailscale bind does not provide.

Recommendation: use P01's operation tracker, activity token, separate event type and allowlist watcher, combined with P02's lease handshake and its regression tests. This review is based on reading the code; nothing was run.

## Findings

### `P02-R01-F01` [BLOCKER] Final plan status is computed while the plan lease is held, so batches report RUNNING and GitHub gate sync is lost
- **Category:** `correctness` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** P02 acquires a `plan` lease first and releases it in a `finally`. `runPlanBatch` calls `getTaskStatus` and emits its final event before returning, at `src/engine/workflows.ts:1014-1015` (Clarify Gate) and `:1057-1058` (batch completed), so both would run with the lease still in `inFlight[]`. `src/engine/state.ts:250-259` gives `RUNNING` for any in-flight lease, ahead of `NEEDS_CLARIFICATION` and `WORKBENCH_READY`. Consequences: (1) `src/engine/engine.test.ts:777` and `:788` assert `NEEDS_CLARIFICATION` and `WORKBENCH_READY` on the returned state and would fail; CLI and `runUntilPause` callers get the wrong state. (2) P02 also makes `GithubPollerManager.onBroadcast` ignore `badge === 'RUNNING'`, so the final event never enqueues a sync. The earlier `WORKBENCH_READY` event from `runPropose` (`:1522`) is skipped too, because `src/github/sync.ts:590` returns `in-flight` while any lease exists. GitHub-triggered tasks would not get their status comment, ping or draft PR at the first gate. (3) `acquireCommandLease` emits on completion only for `failed` or `cancelled`, so no later event corrects this.
- **Suggested Fix:** Do not hold a batch-wide lease; use an in-memory operation record as in P01. If the lease is kept, complete it before the final `getTaskStatus` and `emitTaskUpdated` on both the clarify-pause and success paths, and always emit after `complete()` whatever the outcome. Add tests that the returned badge is correct and that a GitHub gate sync is enqueued after a plan batch and after a clarify pause.

### `P02-R01-F02` [MAJOR] The batch-wide plan lease changes which commands may overlap, despite the stated non-goal
- **Category:** `behavior-change` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** `runPlanBatch` holds no `plan` lease today, so the `plan` row and column of `COMMAND_CONFLICT_MATRIX` are not exercised by it. Once the lease exists, `synthesisRow('plan')` (`src/engine/locks.ts:140-151`) blocks a plan start while `clarify`, `review-master`, `master`, `approve`, `split`, `implement` or `check` is in flight, and while `propose` or `review-proposal` is in flight unless forced. `runPlanBatch` has no `force` parameter. In the other direction, `master` with `force` is allowed during a batch's propose phase today, but `master` against `plan` is an unconditional block. The brief's non-goals exclude changes to planning behavior. P02 presents the matrix only as already supporting the design and does not mention these new refusals.
- **Suggested Fix:** Prevent duplicates at the server start boundary without a new durable lease. Otherwise list every newly blocked pair, justify it against the brief, and test that `master --force` during a batch and `plan` during a parallel `propose` keep working.

### `P02-R01-F03` [MAJOR] Accidental duplicates remain possible from a stale tab and for propose and review
- **Category:** `concurrency` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** The server-side guard is only the conflict matrix. `propose` against `propose` and `review-proposal` against `review-proposal` are ALLOW (`src/engine/locks.ts:174,190`), so a second tab can repeat either start and spend quota twice; `busyActionRef` and `startingSlugs` protect a single tab only. For `plan`, the lease disappears when the batch ends or pauses at the Clarify Gate. A stale tab that still shows "Start planning" can then start a second full batch. The brief requires that a control "cannot start the same work twice by accident", including from a second tab, while deliberate parallel `propose` stays possible. P02 has no way to tell those two cases apart.
- **Suggested Fix:** Adopt P01's `expectedActivity` token: the UI sends the state token it is showing, and the server compares it and records the start in one synchronous step, answering 409 on mismatch. Add tests for a stale second tab after a finished batch and for a two-tab duplicate `propose`.

### `P02-R01-F04` [MAJOR] The watcher denylist omits agent logs, so every run causes continuous refetching
- **Category:** `performance` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** P02 ignores `task.lock`, `.tmp*`, `.smartflows/staging/` and `node_modules/`. Agents append to `.smartflows/logs/<agentRunId>.jsonl` during a run (`src/engine/workflows.ts:3540-3551`, `src/engine/implementation/builder.ts:286-291`, `codeReview.ts:756-761`), and a recursive watch on `tasksDir` sees those writes. Each quiet period then broadcasts `DISK_CHANGED`, which refetches the task list, config, alerts and open detail in every tab. With a trailing 300 ms debounce and no maximum wait, steady log output can instead delay real disk changes indefinitely. Temp files are named `.<file>.<pid>.<uuid>.tmp` (`src/engine/utils.ts:25`), so a literal `.tmp*` prefix pattern does not match them either. The brief forbids keeping the machine busy.
- **Suggested Fix:** Use an allowlist: under `.smartflows/` react only to `runtime.json`, and elsewhere only to known artifacts. Add a maximum wait (for example 300 ms quiet, 1 s at most). Test that a status GET and an agent log append cause no event.

### `P02-R01-F05` [MAJOR] An unknown projectId still falls back to another repository, including for writes
- **Category:** `data-isolation` · **Anchor:** `P02 → 1. Problem & Constraints`
- **Evidence:** `getEngineForProject` replaces an unknown ID with the first registered project or the default (`src/server/app.ts:218-225`). A tab open on a repository that was removed elsewhere gets another repository's tasks, and `POST /api/tasks`, the brief and master plan saves, and the actions run there. Only the implementation routes guard against this, through `findProject` (`src/server/implementationRoutes.ts:190-201`). P02's audit does not list it. A client check on `detail.projectId` does not cover the task list or any write.
- **Suggested Fix:** Move `findProject` into shared server code and use it on every route, returning a distinct 404 such as `PROJECT_NOT_FOUND` when an explicit ID is unknown. Keep the default only for requests without an ID.

### `P02-R01-F06` [MAJOR] An open action sheet survives a task switch
- **Category:** `data-isolation` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** The reset effect at `web/src/features/workbench/TaskWorkspace.tsx:138-144` clears the editor, build scope, diff target, acknowledgement and findings scope, but not `activeSheet`. `AppShell.tsx:413` renders `TaskWorkspace` without a `key`, so its state survives a route change, for example through browser back. A Master, Approve or Conflict sheet opened for task A can stay open and submit with B's `route.slug`. P02 fixes the fields inside some sheets but neither closes them nor remounts the workspace, so the cause of 3.3 remains.
- **Suggested Fix:** Give `TaskWorkspace` a key of project ID plus slug and `SettingsView` a key of project ID, and flush a pending editor draft on unmount because its write is debounced by 300 ms. Add a browser test that opens a sheet on A, navigates to B with browser back, and checks that the sheet is gone.

### `P02-R01-F07` [MODERATE] Tasks in GitHub worktrees are not watched
- **Category:** `coverage-gap` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** P02 watches only each registered project's `tasksDir` and `smartflows.json`. GitHub tasks live under `<home>/worktrees/<parentRepoId>/<slug>` (`src/engine/taskWorktrees.ts:70,210,252`) and are shown in the same list through `resolveTaskLocation`. Disk edits and `--direct` runs on them would appear only on focus.
- **Suggested Fix:** Also watch the task directory of each valid worktree index entry, and add or remove those watchers when the index changes.

### `P02-R01-F08` [MODERATE] The Web Locks leader is unavailable on the documented plain-HTTP Tailscale bind
- **Category:** `browser-compatibility` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** `navigator.locks` exists only in secure contexts. `docs/dev-guide/dev-server-tailscale.md:82-84` documents Option A, which binds `server.host` directly to a Tailscale IP or MagicDNS name; the server speaks plain HTTP, so that origin is not a secure context. P02 then falls back to one direct `EventSource` per tab, which brings back the six-tab hang of 3.7. P02 describes this fallback as relevant to Node tests and does not mention the case.
- **Suggested Fix:** Use a `SharedWorker`, which does not need a secure context, or make the fallback close the stream while the tab is hidden and resync when it becomes visible. Test 10 tabs with the primary mechanism disabled.

### `P02-R01-F09` [MODERATE] Overloading task-updated with new badge strings leaves GitHub sync dependent on a string denylist
- **Category:** `side-effects` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** `onBroadcast` enqueues a sync and calls `rt.worker.kick()` for every `task-updated` (`src/github/manager.ts:423-430`). P02 adds `DISK_CHANGED` and `NOTE_ADDED` as badges, which are not lifecycle states, and filters them plus `RUNNING` by name. Its new `IMPLEMENTING` events for lease start and stop requests, and the worktree removal event, are not filtered. Any later event kind must be added to the list or it reaches GitHub sync.
- **Suggested Fix:** Add a separate event type for "something changed, refetch", such as P01's `task-activity`, which the GitHub manager ignores by type. Keep `task-updated` for real lifecycle changes and test that the new type never enqueues a sync.

### `P02-R01-F10` [MODERATE] Clearing state inside load() still allows one render of the old key's data
- **Category:** `state-management` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** `KeyedResourceController` clears data when `load(nextKey)` is called. Today's hooks call `load` from `useEffect` (`web/src/state/taskDetail.ts:123-132`, `projectData.ts:119-125`), so the first render after a route change still pairs the old data with the new key. P02 adds a render-time identity check only in `TaskWorkspace`; Home, Sidebar, Settings, GitHub and Findings have none. The brief says the page never shows one repository's data under another's name.
- **Suggested Fix:** Have `useKeyedResource(key)` compare the snapshot key with the requested key during render and return an empty loading state on mismatch, so that every consumer is covered. Unit test that first render.

### `P02-R01-F11` [MINOR] A follower tab that joins late has no stated resync
- **Category:** `concurrency` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** P02 resyncs on every `connected` event, but a new follower only sends `hello` and receives the leader's current `status`. Events between its first fetch and its channel subscription are then lost until focus or another event, which is the 4.2 gap again for followers.
- **Suggested Fix:** Treat the leader's `hello` reply as a synthetic `connected` event that triggers the follower's resync, and add this to the multiplexing unit test.

## Must-Adopt Ideas

- **`P02-R01-A01` (P02) — Answer queued only after the start is registered, and return early failures in the response:** Racing lease acquisition against the work promise means a conflict, missing task or validation error reaches the clicking user as a real HTTP error instead of a later toast, and the next fetch already shows the run. It combines well with P01's operation record.
- **`P02-R01-A02` (P02) — Typed `TaskNotFoundError` and `CommandConflictError` with 404, 409 and 500 kept apart:** This fixes the false "not found" redirect at its cause and lets the client react to a conflict by refetching. P01 has the not-found half; P02 adds the typed conflict error.
- **`P02-R01-A03` (P02) — Finished runs stay finished, and run lists are bounded on server and client without evicting running runs:** It closes suspected bugs 4.3 and the `liveRuns` memory growth with a small change that is easy to test.
- **`P02-R01-A04` (P02) — Include the additional same-cause bugs from the audit:** The `ApproveSheet` acknowledgements, stale `FindingsTab` and `GitHubTab` data, the unguarded `refreshAlerts` and the missing broadcast on worktree removal are concrete. The brief asks for exactly this wider search.
- **`P02-R01-A05` (P01) — Activity token checked in the same synchronous step that records the start:** It is the only proposed mechanism that stops a stale second tab from repeating a start while still allowing a deliberate parallel `propose`, and it leaves the conflict matrix unchanged.
- **`P02-R01-A06` (P01) — Allowlist watcher with a maximum wait, covering worktree tasks and sending events only to SSE clients:** Status reads create and delete `task.lock`, and agents append logs throughout a run. An allowlist prevents both feedback loops, and limiting events to SSE keeps an IDE save from starting a GitHub sync.
- **`P02-R01-A07` (P01) — Refuse unknown project IDs on every route, and remount views by project and task key:** Together these close the remaining ways to act on the wrong repository or task: the server fallback in `getEngineForProject` and sheets that survive a task switch.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| `liveEvents.ts:338` refetches on `task-updated`, `agent-run-finished` and `implementation-updated`, but not on `agent-run-started`. | **verified** | `web/src/state/liveEvents.ts:325-340` schedules a refetch only for those three types. |
| `runPlanBatch` never acquires a top-level `plan` lease, leaving gaps before clarify or propose and between proposals and cross-reviews. | **verified** | `src/engine/workflows.ts:937-1065` has no `registerInFlightCommand` call. The propose lease completes at `:1502` before cross-reviews start at `:1039`. |
| The conflict matrix lets `clarify`, `propose` and `review-proposal` start while `plan` is in flight and blocks a second `plan`. | **verified** | `src/engine/locks.ts:140-151,160,172,187`. It also blocks `plan` against most other commands, which P02 does not discuss (see F02). |
| P02 changes no planning workflow semantics, only lease lifecycle, event emission and conflict enforcement. | **incorrect** | Holding the lease through the final `getTaskStatus` makes `state.badge` `RUNNING` (`src/engine/state.ts:258-259`), contradicting `src/engine/engine.test.ts:777,788`. It also newly refuses overlaps that are possible today. |
| `GET /api/tasks/:slug` returns 404 for every failure and the UI then leaves the task. | **verified** | `src/server/app.ts:609-611`; `web/src/state/taskDetail.ts:93-99`; `web/src/app/AppShell.tsx:105-114`. |
| Only a reconnect rehydrates runs, tasks and detail. | **verified** | `web/src/state/liveEvents.ts:380-395` is guarded by `wasErrored`. |
| A late `/api/runs` response can overwrite a finished run's status. | **verified** | `web/src/state/liveEvents.ts:151-155` spreads `...prev, ...run`. |
| The three toast Undo handlers swallow failures. | **verified** | `web/src/app/AppShell.tsx:246-254` and `web/src/features/workbench/TaskWorkspace.tsx:384-391,596-602` use `.then` without `.catch`. |
| `liveRuns` is never evicted. | **verified** | `src/server/app.ts:124,163-195` only sets and updates entries. |
| `HomeView.tsx:266` renders "Create your first planning task" when `tasks.length === 0`. | **incorrect** | The behavior is real, but the condition is at `web/src/features/home/HomeView.tsx:307` and the title at `:310`. |
| `ReviewSheet` resets its form when a master plan appears while it is open. | **verified** | The effect at `web/src/features/workbench/sheets/ReviewSheet.tsx:34-45` depends on `state.masterPlanState.exists`. |
| `DELETE /api/github/tasks/:slug` does not broadcast an update. | **verified** | The route is at `src/server/githubRoutes.ts:196`, and the file contains no `broadcast` reference. |
| `runCheck` and `stopImplementation` emit no `task-updated` at lease start or on a stop request. | **verified** | `src/engine/workflows.ts:3374-3394`: `runCheck` emits only after it finishes, and `stopImplementation` emits nothing. |
| Web Locks with `BroadcastChannel` solves the six-connection limit cleanly. | **incorrect** | It works on loopback and HTTPS, but `navigator.locks` needs a secure context. The direct Tailscale bind in `docs/dev-guide/dev-server-tailscale.md:82-84` is plain HTTP, and P02's fallback there is one connection per tab. |
| `FakeProvider` supports configurable deterministic delays per agent run. | **unverified** | `@iserter/cli-agents` is not installed in this worktree, so its interface could not be checked. P01 plans a wrapper and says the interface must be checked first. |

## Incompatible Design Forks

### How accepted work is recorded and accidental duplicates are prevented
- **`P02`:** Hold a durable `plan` lease for the whole batch, let the conflict matrix refuse a second plan, and answer `queued` only after the lease exists.
- **`P01`:** Keep leases and the matrix unchanged. Record an in-memory operation in the server before responding, and refuse starts whose `expectedActivity` token no longer matches.
- **Recommendation:** P01. The batch-wide lease makes the final status `RUNNING`, suppresses GitHub gate sync, blocks overlaps that work today, and does not cover `propose`, `review` or a stale tab after the batch ends. Add P02's handshake on top so that early failures return in the HTTP response. The accepted cost is that a `--direct` run in another process can briefly leave `RUNNING` between its phases.

### One SSE connection for many tabs
- **`P02`:** Elect a leader tab with Web Locks and relay events over `BroadcastChannel`; otherwise open one direct connection per tab.
- **`P01`:** A same-origin `SharedWorker` owns the only `EventSource`; otherwise use a direct connection that closes while the tab is hidden.
- **Recommendation:** P01. `SharedWorker` also works on the documented plain-HTTP Tailscale bind, and its fallback still limits open connections. Verify that the worker file loads under the existing CSP and that silent ports are cleaned up.

### Client data layer
- **`P02`:** Extend the current stores with a small `KeyedResourceController` and no new dependency.
- **`P01`:** Adopt TanStack Query v5 for keyed resources and keep `liveEvents.ts` custom.
- **Recommendation:** P01, by a small margin. Keyed isolation at render time, separate loading, empty and error states, deduplication and stable identity for equal data are the behaviors that fail today in many places, and the library provides them. P02's option is workable if its hook checks the key during render (F10) and keeps object identity stable. Whichever is chosen, migrate all listed views to it.

### How disk and activity changes are signalled
- **`P02`:** Reuse `task-updated` with badges such as `DISK_CHANGED` and `NOTE_ADDED`, and filter them by name in the GitHub manager.
- **`P01`:** Add a separate `task-activity` event that GitHub sync ignores by type, and send watcher events only to SSE subscribers.
- **Recommendation:** P01. A separate type cannot start a GitHub sync by mistake and keeps `badge` limited to real lifecycle states.

### Browser test runner
- **`P02`:** `@playwright/test` with its own configuration, run by `pnpm test:browser` and kept out of `prepublishOnly`.
- **`P01`:** Vitest with the `playwright` library in a separate config, run by `pnpm test:browser` and also by `prepublishOnly`.
- **Recommendation:** Either runner works, and both keep browser tests out of `pnpm test`. Prefer P01's Vitest setup because it reuses the existing runner, and its release gate because the tracked files contain no CI workflow for this repository. Take P02's scenario list, and hold agents until the test releases them instead of using timed delays.
