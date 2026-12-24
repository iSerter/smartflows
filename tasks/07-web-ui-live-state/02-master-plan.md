# Master Plan: Reliable Live State in the Web UI

## Problem & Constraints

The Web UI shows old, wrong or missing state until the user refreshes. While the page is stale, a second click can start the same paid work again. This plan fixes the bugs in the brief at their shared causes and adds browser tests.

The plan is based on reading the code at `bfa070e` plus the reproductions in the brief. Nothing else was run.

### Root Causes

| # | Cause | Brief items |
|---|---|---|
| R1 | **The server does not record accepted work.** Queued routes answer before the engine registers a lease (`src/server/app.ts:878`). The lease comes after context building and `detectAll()`, and no event marks it. `runPlanBatch` also has no lease between its phases. | 3.1, 3.2 |
| R2 | **Client state has no key.** One slot holds "the current task" and another "the current project", so old data stays until new data arrives. | 3.3, 3.8 |
| R3 | **Errors turn into empty values.** | 3.4, silent undo |
| R4 | **Only engine events from the server process reach the browser.** Disk edits, `--direct` runs and notes send nothing. | 3.5 |
| R5 | **Effects reset forms when background data changes identity.** | 3.6 |
| R6 | **Each tab holds its own SSE connection.** | 3.7 |

### Status of the Suspected Bugs

All six items in section 4 of the brief are real, confirmed from the code:

| Item | Evidence |
|---|---|
| Every task detail failure is a 404 | `app.ts:610` |
| Events before the first SSE connection are lost | `liveEvents.ts:386` resyncs only after an error |
| A late `/api/runs` response revives a finished run | `liveEvents.ts:151` spreads `...prev, ...run` |
| Undo failures are silent | `AppShell.tsx:246`, `TaskWorkspace.tsx:384` and `:596` |
| A slow Doctor probe can overwrite another repository's report | `SettingsView.tsx:105` has no key or abort |
| `liveRuns` grows without limit | `app.ts:124` |

### Additional Bugs With the Same Causes

These were found in the wider search and are fixed here.

**Wrong task or repository**

- An unknown `projectId` falls back to another repository, also for writes (`app.ts:223`). Only the implementation routes guard against this.
- `TaskWorkspace` has no `key`, and its reset effect skips `activeSheet` (`TaskWorkspace.tsx:138`). A sheet or typed note for task A can be submitted to task B.
- Callbacks that finish after an `await` navigate with an old route and can pull the user back.
- `refreshAlerts` has no project guard (`projectData.ts:127`), so repository A's alerts can land on B.
- `FindingsTab`, `GitHubTab` and `SettingsView` keep the previous task's or repository's data while loading.

**Hidden failures**

- Failed alerts become `[]`, which looks healthy (`projectData.ts:76`).
- A failed `/api/projects` request is unhandled.
- `GitHubTab` swallows load errors, and `Sidebar` shows a blank area while loading or after most errors.
- Saving the master plan answers 409 for every failure (`app.ts:671`), and the client treats any 409 as an edit conflict.

**Lost or stale input**

- `ReviewSheet` resets when a master plan appears.
- `ClarifySheet` resets when the number of questions changes.
- `ApproveSheet` keeps its acknowledgements between openings and tasks.
- `BatchPreviewBox` and `NewTaskSheet` can show the cost of an earlier selection.

**Missing updates**

- Removing a GitHub worktree task, requesting an implementation stop and starting `check` send no event.
- `SubtaskDiffSheet` never refreshes while open.
- "Approve & split" holds its request open for the whole split, because `approve` is treated as a fast action.

### Constraints That Shape the Design

- **Status reads write to disk.** `getTaskStatus` calls `reapStaleInFlightRuns`, which creates and deletes `.smartflows/task.lock`. An unfiltered watcher would loop.
- **`task-updated` has a side effect.** `GithubPollerManager.onBroadcast` (`src/github/manager.ts:418`) starts a GitHub sync for it.
- **The command conflict matrix must not change**, and parallel `propose` runs must stay possible.
- **Engine badges must stay truthful.** `runPlanBatch` reads its final badge before it returns, and callers and GitHub sync depend on it.
- **Plain HTTP on a Tailscale address is a documented setup**, so browser features that need a secure context are not available everywhere.
- CAS, drafts, session cookie, `Host` and `Origin` checks, CSP and `web/src/guards.test.ts` stay in force.
- No busy polling, and at least 10 open tabs.

## Existing Repo Primitives to Reuse

| Primitive | Use |
|---|---|
| `broadcast()` and `sseSubscribers` (`app.ts:125`, `:163`) | Carry the new event types. Watcher events go to `sseSubscribers` only. |
| `registerInFlightCommand` (`src/engine/locks.ts:368`) | Stays the durable record of a run. The engine wraps it to send events. |
| `COMMAND_CONFLICT_MATRIX` | Unchanged. |
| `CasConflictError` | Model for the new typed errors with a `code`. |
| `findProject`, `requireTaskDir`, `refuseEarly` (`implementationRoutes.ts`) | The first two move to shared server code. `refuseEarly` stays. |
| `validateIndex` and `indexPath` (`src/engine/taskWorktrees.ts`) | Find the task directories of GitHub worktrees. |
| `deriveNextAction` and `isRunningBadge` | Already handle a `RUNNING` badge without listed runs. |
| `EventSourceLike` and the injected scheduler, probe and factory in `LiveEventsStore` | Basis for a connection class that runs in a worker or a tab. |
| `REFETCH_COALESCE_MS` (250 ms) | Stays the burst limit in the client. |
| `editorSessionReducer` with `EXTERNAL_DISK_UPDATE` | Already handles disk changes during editing. It only needs fresh data. |
| `src/schemas/wireTypes.ts` | Holds the new event and activity types, without imports. |
| `startSmartFlowsServer` options and `FakeProvider` | Isolated browser tests in one process. |

## Proposed Architecture & Data Flow

```
click ── POST + expectedActivity ──► server: compare token, record operation (one synchronous step)
                                        │        └─ mismatch → 409, nothing starts
engine lease start and end ─────────────┤
file watcher (disk, --direct) ──────────┤
                                        ▼
                          SSE event: "this changed", never state
                                        ▼
                     SharedWorker: one EventSource for all tabs
                                        ▼
              each tab: sync.ts → keyed query cache → Home, sidebar, task page
```

Events only say what to refetch. A lost or repeated event therefore cannot produce wrong data.

### Design Decisions

| Question | Decision | Reason |
|---|---|---|
| Record of accepted work | In-memory operation record plus activity token | A batch-wide `plan` lease would make the final badge `RUNNING`, suppress the GitHub gate sync and block commands that may overlap today. It would also not stop a stale tab. |
| Client data layer | TanStack Query v5, with `liveEvents.ts` kept for the stream | About ten places fetch by hand with different gaps. The library gives keyed isolation during render, separate loading and error states, and stable identity for equal data. Extending the stores saves a dependency but means maintaining a small query library. |
| One stream for many tabs | `SharedWorker` | Leader election with Web Locks needs a secure context, which the Tailscale setup lacks. HTTP/2 needs TLS in browsers. |
| Signal for "something changed" | New event type `task-activity` | GitHub sync ignores it by type. New badge strings on `task-updated` would need a filter list that is easy to forget. |
| Browser tests | Vitest with the `playwright` library | Server, fakes and file system share one process, without a second test runner. |

### Operation Tracker for Accepted Work

New file `src/server/operations.ts`:

```ts
start({ projectId, slug, action, expectedActivity?, status }): Operation   // may throw a 409 error
track({ projectId, slug, action }): Operation                              // never refuses
list(projectId, slug): Array<{ id: string; action: string; startedAt: string }>
// Operation: { id: string; end(): void }
```

- All long actions use `start`: `plan`, `propose`, `review`, `master`, `split`, conflict merge, clarify and continue, `implement` and `check`. CLI calls with `wait: true` use it too.
- GitHub intake calls `engine.runPlanBatch` directly (`src/github/intake.ts:622`). It gets an optional `trackOperation` dependency that uses `track`, so its batches also show without gaps.
- An operation spans the whole batch, including the gap between proposals and cross-reviews.
- `start` and `end` each send `task-activity`. `end` runs in a `finally`.
- **A second `plan` is refused** while a `plan` operation is active for the same task, with `409 ALREADY_RUNNING`. Clarify and continue counts as `plan`. This holds with or without a token, because two simultaneous batches have no useful purpose.

**Only the routes decorate state.** A helper adds `activity: { token, operations }` to `GET /api/tasks`, `GET /api/tasks/:slug` and `POST /api/tasks`, and sets the badge while an operation is active:

- `IMPLEMENTING` for `implement`, otherwise `RUNNING`.
- `COMPLETED`, `CANCELLED` and an existing `IMPLEMENTING` badge are kept.

`engine.getTaskStatus` stays undecorated, so engine results, CLI output and GitHub sync see the same badges as today.

`deriveNextAction` keeps its order with one exception: an active conflict merge shows "Watch live" instead of "Resolve conflict".

### Activity Token Against Accidental Duplicates

`activity.token` is a hash of:

- operation IDs and in-flight run IDs
- proposal and review IDs with their status
- master plan revision, approval, conflict, clarification and task graph hashes
- a per-task count of operations started since the server started

Brief text and notes are not part of it.

- The UI sends the token it is showing as `expectedActivity` with every action that starts agents or checks.
- The route reads the task status first. `start` then builds the current token, compares it and records the operation **without an `await` in between**. Of two simultaneous requests, only one can win.
- On a mismatch the server answers `409 STALE_ACTIVITY` and starts nothing.
- A deliberate parallel `propose` works, because an up-to-date page sends the current token.
- A request without a token is not compared, so CLI and older clients work as before.
- The strict `implement` and `check` schemas get the field through `TargetSchema`. Clarify and continue checks it before saving the answers.

### Start Handshake for Queued Actions

A queued route answers only after the start is registered, and early failures return in the response.

1. The route records the operation. Other tabs already see the task as running.
2. It calls the engine with an optional `onStarted` callback, which fires when the first lease is registered. `runPlanBatch` passes it to its first phase, and worktree delegates forward it.
3. It waits for the first of three results:
   - **Lease registered:** answer `{ ok: true, queued: true }`.
   - **Work failed:** end the operation and return the real HTTP error. No `ERROR` event is sent, so the user sees one message.
   - **3 seconds passed:** answer `queued`, because context building or agent detection can be slow and the operation is already visible.
4. A failure after the answer ends the operation first and then sends the existing `ERROR` event, so the refetch sees the final state.

### Approve and Split

The UI sends `approve` with `split: true` and without `wait`. The server then:

1. Checks the token and records one operation, before any `await`. Two requests cannot queue two splits.
2. Runs `runApprove({ split: false })` and returns refusals directly to the sheet.
3. Answers with the approval result and `queued: true`, and runs `runSplit` in the background under the same operation.

If the split fails, the approval stays valid and the failure arrives as an `ERROR` event. CLI calls with `wait: true` behave as today.

### Engine Lease and Note Events

A private `startCommand()` in `SmartFlowsEngine` wraps every `registerInFlightCommand` call. It sends `task-activity` when a lease starts and **after every completion**, whatever the outcome. Existing `task-updated` events stay where they are.

`addHumanNote` and `stopImplementation` send `task-activity` too.

New wire events:

| Event | Meaning | Payload |
|---|---|---|
| `task-activity` | A task changed in some way | project ID, slug, short reason |
| `project-updated` | Config or the set of tasks changed | project ID |
| `projects-updated` | A repository was added or removed | project ID |

`DELETE /api/github/tasks/:slug` sends `project-updated`.

### Typed Errors and Status Codes

| Error | Status | Code |
|---|---|---|
| `ProjectNotFoundError` | 404 | `PROJECT_NOT_FOUND` |
| `TaskNotFoundError`, only when neither manifest nor brief exists | 404 | `TASK_NOT_FOUND` |
| Stale token | 409 | `STALE_ACTIVITY` |
| Second plan batch | 409 | `ALREADY_RUNNING` |
| `CommandConflictError` from `registerInFlightCommand` | 409 | `COMMAND_CONFLICT` |
| `CasConflictError` | 409 | `CAS_CONFLICT`, as today |
| Invalid input or a refused action | 400 | none |
| Any other read or parse failure | 500 | none |

- `ImplementRefusedError` keeps its 409.
- Master plan saves return 409 only for a real CAS conflict, and the client decides by `code`, not by status.
- Task writes check that the task exists before taking a lock, because the lock would create the directory of an unknown task.

### Strict Project Lookup on Every Route

`getEngineForProject` throws `ProjectNotFoundError` when an explicit ID is unknown. This covers all reads and writes in `app.ts`, `githubRoutes.ts` and `implementationRoutes.ts`. Requests without an ID still use the default repository, and `repoRoot` from the CLI still registers its repository.

On `PROJECT_NOT_FOUND`, the client reloads the project list, which leads to the existing "Unknown repository" redirect.

### Bounded Run Lists

- Server and client each keep **all running runs** and the latest 200 finished ones.
- The 100-entry limit of `/api/runs` applies to finished runs only.
- A finished run never becomes `running` again. A late response may only fill in missing details.
- After a full refresh, a local running run that the server no longer lists is marked failed with "Interrupted". This applies only if the run was known before the request began.

### File Watcher for Disk and CLI Changes

New file `src/server/projectWatcher.ts`, using `fs.watch` without polling.

**What is watched**

- `tasksDir`, recursively.
- The repository root, not recursively, for `smartflows.json` and for a `tasksDir` that appears later. For a nested `tasksDir`, the nearest existing parent is watched as well.
- The task directory of every valid entry in the worktree index. `<home>/worktrees/<repoId>/index.json` is watched too, so new worktree tasks are attached and removed ones detached.

**Allowlist**

- Under `.smartflows/`, only `runtime.json` counts. It makes `--direct` runs visible.
- Elsewhere in a task, only `.md` and `.json` files count.
- Lock files, agent logs, staging files and `.<name>.<pid>.<uuid>.tmp` files are ignored. So are events without a file name.

**Timing and delivery**

- Changes are grouped per task: 300 ms of quiet, 1 second at most.
- Task changes send `task-activity`. A changed config or task list sends `project-updated`, and a config change also clears the alerts cache.
- These events go **only to SSE subscribers**, so an IDE save cannot start a GitHub sync.

**Lifetime**

- A repository is watched after the UI has read it, while at least one SSE client is connected.
- Watchers close 60 seconds after the last client leaves, when the repository is removed, and on shutdown.

### Shallow Watcher Fallback on Linux

If the recursive watcher cannot start or fails later (`ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`, `ENOSPC`, `EMFILE`), the server switches that repository to shallow watchers on:

- `tasksDir`
- each task directory
- its `data/`, `subtasks/` and `.smartflows/` directories

Same allowlist and grouping. New task directories are attached when they appear. If this fails too, the server logs one warning and relies on the focus resync.

### Keyed Query Cache

`web/src/state/queries.ts` holds pure key and fetch definitions. Thin hooks sit beside it.

```
['projects']
['project', pid, 'tasks' | 'config' | 'alerts' | 'github' | 'doctor']
['project', pid, 'task', slug]
['project', pid, 'task', slug, 'implementation']
['project', pid, 'task', slug, 'diff', subtaskId]
['project', pid, 'preview', params]
```

| Setting | Reason |
|---|---|
| `networkMode: 'always'` | The server is local, so the browser's offline state must not pause requests. |
| `retry: false` | A failure shows at once, with a **Retry** button. |
| No `placeholderData` | It would bring back data from another key. |
| `refetchOnWindowFocus: false` | The built-in version follows visibility only. With an IDE beside the browser, only `focus` fires. |

- `useProjectData` and `useTaskDetail` remain as wrappers, so most components keep their props.
- Tasks, config and alerts load and fail separately.
- Fetchers reject a response whose `projectId` differs from the key.
- All views named above move to this cache: Settings with Doctor, GitHub, findings, subtask diff and cost previews.

### Central Invalidation and Resync

`web/src/state/sync.ts` is the only place that reacts to changes.

**One request in flight plus one follow-up per key.** An event during a request marks the key, and one more request follows. Cancelling on each event could starve a slow request, and ignoring the event could keep an old answer. TanStack Query cancels by default, so `sync.ts` uses `cancelRefetch: false` and starts the follow-up itself.

| Event | Refetched |
|---|---|
| `agent-run-started`, `task-updated`, `task-activity` | tasks, open task, implementation, diff |
| `agent-run-finished`, `ERROR` | the same, plus alerts |
| `implementation-updated` | tasks, open task, implementation, diff |
| `project-updated` | everything of that repository except Doctor and previews |
| `projects-updated` | project list |

**Resync** refetches all active keys and the runs list:

- on every `connected` event, including the first
- on `focus`, `pageshow` and when the tab becomes visible

It runs at most once per second, and a skipped call runs at the end of that second. Doctor and previews are excluded because they are slow.

**Hidden tabs** only mark keys as stale and refetch when they become visible. Ten tabs therefore do not multiply every event by ten. Refetches after the user's own action always run.

### Shared Event Stream for All Tabs

- **`web/src/state/sseConnection.ts`** is a class without React. It owns the `EventSource`, the reconnect delay with random jitter and the session probe. This logic moves out of `LiveEventsStore`.
- **`web/src/state/eventsWorker.ts`** is a `SharedWorker` that runs one `SseConnection` and sends events and status to all tabs: `connecting`, `connected`, `reconnecting` or `unauthorized`.
- **`LiveEventsStore`** only consumes events and status. After a restart or an expired session there is one probe and one reconnect, not one per tab.
- A tab that joins an open stream gets a synthetic `connected` message and resyncs.
- After sign-in in any tab, that tab asks the worker to reconnect. The new `connected` status lets all tabs resync and close their sign-in sheet if the session is valid.
- Tabs send `bye` on `pagehide` and a heartbeat every 30 seconds. The worker drops a port after 3 minutes of silence, since browsers slow timers in hidden tabs to about one per minute. A dropped tab that speaks again is attached and resynced. The stream closes when no port is left.
- **Types:** `web/tsconfig.json` has no `WebWorker` library, and adding it conflicts with `DOM`. The worker file declares the few interfaces it needs.
- **Without `SharedWorker`:** the tab runs `SseConnection` itself, closes it while hidden and resyncs when visible.

### Action Guard and Click Feedback

`web/src/state/actions.ts` provides one `useTaskAction()` for all start buttons, menu items and undo actions, on Home and on the task page.

- A synchronous map keyed by project, slug and action blocks a second click before React renders.
- The button reacts at once and stays busy until the request **and** the following refetch are done. By then the server reports the run.
- `STALE_ACTIVITY` and `ALREADY_RUNNING` refetch and show "This task just changed. Check its state and start again." The sheet stays open with its input.
- `COMMAND_CONFLICT` refetches and shows the reason from the server.
- Undo uses the same path, so a failed undo shows an error.

### View Identity and Guarded Navigation

- `TaskWorkspace` gets ``key={`${projectId}::${slug}`}`` and `SettingsView` gets `key={projectId}`. Sheets, typed notes, filters and Doctor results cannot move to another task or repository.
- The editor writes a pending draft when it unmounts and on `pagehide`, because the normal write waits 300 ms. It does this only for unsaved changes, so a saved draft is not restored.
- A new `patchRoute(expected, patch)` in `router.ts` reads the current URL and does nothing if the user is now on another task or repository. All code that navigates after an `await` uses it.

### Loading, Empty and Failed States

- `HomeView`, `Sidebar`, `TaskWorkspace`, `GitHubTab` and `FindingsTab` show three separate states. "Create your first planning task" appears only after a successful, empty response.
- If a refresh fails while data is on screen, the data stays under a banner: "Could not refresh. Showing the last loaded state." with **Retry**. Query status is `error` in this case although data exists, so views check the data first.
- Failed alerts show "Could not check system health".
- A failed project list shows an error with **Retry**.
- Only `TASK_NOT_FOUND` returns the user to Home. With unsaved edits, the page stays open and says that the task is gone.
- The top bar reads the state of active queries, so an aborted request cannot leave it on.

### Forms That Keep User Input

- A form reads its defaults once, when it opens. Later data only fills fields the user has not touched.
- This applies to `NewTaskSheet`, `ReviewSheet` and `ClarifySheet`. `ClarifySheet` adds new questions by ID and keeps existing answers.
- `ApproveSheet` clears its acknowledgements each time it opens.
- If a selected agent disappears from the config, the form marks it instead of changing the selection.
- A cost preview counts only for the exact parameters on screen. Until it arrives, the client estimate decides on confirmation, as today.
- Settings adopt a changed `smartflows.json` if there are no unsaved edits. Otherwise a banner offers to reload or keep the draft.

### Order of Work

1. Browser test harness with failing tests for section 3 of the brief
2. Server and engine: strict lookup, typed errors, operations, token, handshake, events, bounded runs
3. Query cache, `sync.ts`, view keys and guarded navigation
4. Action guard, visible states and forms
5. File watcher with its fallback
6. Shared event stream
7. Documentation: event types, watcher and worker in `docs/dev-guide/architecture.md`, and test commands in the README

Steps 2 to 4 fix the costly bugs and can ship before the rest.

## Edge Cases & Failure Modes

| Case | Behavior |
|---|---|
| Two tabs click at the same moment | One synchronous check: one start, one 409 |
| A stale tab clicks after the batch finished or paused | Proposals, clarifications and the operation count changed the token, so 409 |
| A start failed, and another tab still shows the old state | 409 once, then the refetched page can start |
| A run finishes while the user fills in a sheet | The token refreshes in the background and the start works. In the short gap the user gets a 409 and keeps the input. |
| The start fails before any lease | The error is in the HTTP response and the button returns |
| Agent detection takes longer than 3 seconds | The answer is `queued`, and a later failure arrives as an `ERROR` event |
| The approval succeeds but the split fails | The task stays approved, and the user sees the split error |
| Plan batch pauses at the Clarify Gate | The engine returns `NEEDS_CLARIFICATION`, GitHub sync runs as today, and the page updates when the operation ends |
| Task cancelled while agents stop | `CANCELLED` wins over the operation |
| Server restarts during a run | Operations end with the process, dead leases are reaped as today, and tabs resync on reconnect |
| `--direct` run in another process | Visible through `runtime.json`. The badge can briefly leave `RUNNING` between phases. |
| `--direct` start at the same time as a UI start | The token covers it only once its lease is on disk. The conflict matrix applies as today. |
| Steady events and a slow server | One request in flight and one follow-up, so the page keeps updating |
| Fast switching from A to B and back | Each key has its own entry, and late answers go to their own key |
| Damaged `manifest.json` | 500, so the page stays on the task with the error and **Retry** |
| Disk edit during editing | Draft and base hash stay, and the editor shows the conflict |
| Editor saves through a temporary file and rename | The grouped event fires after the final rename |
| Steady writes to agent logs | Ignored, and the maximum wait keeps real changes from being delayed |
| `fs.watch` misses a change, for example on a network drive | Focus resync corrects it |
| Session expires with 10 tabs | One probe in the worker, then the sign-in sheet in every tab with drafts kept |
| Tab crashes or freezes | Its port is dropped after 3 minutes and attached again if it returns |
| Server upgraded while old tabs are open | The new worker has another file name, so there are two streams for a while |
| Repository removed in another tab | `projects-updated` leads to the existing redirect, and writes are refused |

## Security & Policy Guardrails

- **No new endpoint and no new authentication.** The worker's `EventSource` is same-origin and uses the existing `HttpOnly` cookie. No token travels in a URL or a worker message.
- **The CSP stays unchanged.** The worker is a same-origin file under `script-src 'self'`. No `blob:` or inline worker is used.
- **`guards.test.ts` stays as it is** and also covers the worker file. No new `localStorage` key is added, and query data is never persisted.
- **The strict project lookup closes a real gap**, because writes can no longer land in another repository.
- **`expectedActivity` is not a security control.** It is an opaque hash that can only refuse a start.
- **Watcher events carry only a project ID, a slug and a short fixed reason**, never file contents or absolute paths. Paths are resolved before watching, and links that leave the repository or worktree are not followed.
- **CAS is unchanged.** Refetches update the disk version the editor knows about, never its base hash.
- **Quota.** No refetch, resync, reconnect or watcher event can start an agent.
- **GitHub.** `task-activity`, `project-updated` and `projects-updated` never enqueue a sync.
- **Dependencies.** `@tanstack/react-query` and `playwright` are dev dependencies pinned in `pnpm-lock.yaml`. The first is bundled into the web build, like React.

## Verification Strategy

### Browser Test Setup

- `vitest.browser.config.ts` runs `web/e2e/**/*.e2e.ts` through `pnpm test:browser`, which builds the web bundle first.
- It is **not** part of `pnpm test` or `prepublishOnly`, so publishing does not fail on a machine without Chromium. The README lists it as a required step before a release, because the repository has no CI workflow.
- An environment variable can select an installed Chrome instead of the Playwright download.
- `web/e2e/` gets its own `tsconfig.json`, which is added to `pnpm typecheck`.

`web/e2e/harness.ts`:

- Creates a temporary directory with two Git repositories and a home directory, and starts the real server on port 0.
- Always passes `homeDir`, and points `SMARTFLOWS_HOME` to the temporary directory. A guard stops the run if the path is the real `~/.smartflows`.
- Uses fakes for all providers. A small wrapper holds each run until the test releases it, so tests do not depend on timing.
- **Check first:** the `FakeProvider` interface. `@iserter/cli-agents` is not installed in this workspace, so it could not be verified.

### Browser Tests

Each test for a confirmed bug must fail before its fix.

| Bug | Test |
|---|---|
| 3.1 | Start a plan with agents held. Home, sidebar and task page show it within 1 second. Release step by step, through the cross-review gap, to the end without a reload. |
| 3.1 | A failing run and a cancelled run both appear without a reload |
| 3.2 | Double click, and a click in a second tab whose events are blocked: exactly 2 proposals. Repeat with the stale tab after the batch has finished. |
| 3.2 | Two tabs with the same token start `propose`: one run. A deliberate second `propose` works. |
| 3.3 | With slow responses, switch task and repository. Old names, status and buttons never appear under the new URL. If B fails, an error and **Retry** appear. |
| 3.3 | Open a sheet on A and go to B with browser back: the sheet is gone |
| 3.4 | `/api/tasks` returns 500: an error, not the empty state. **Retry** recovers. |
| 3.5 | Edit the brief on disk, add a note through the API and run a `--direct` command: each appears within 3 seconds. With the watcher off, it appears on focus. |
| 3.6 | Choose `plan-deep` and change another task: the selection stays |
| 3.7 | Open 10 tabs. All load and show a change, and the server has one SSE client. Repeat with `SharedWorker` disabled and only one tab visible. |
| 3.8 | Leave a task while it loads: the bar stops |
| Drafts | Edit the brief in the UI while it changes on disk: the draft stays and the conflict is shown |
| CSP | The worker loads under the real CSP without violations |

### Engine and Server Tests

- **Operations:** each long action, simultaneous requests with one token, a second `plan` without a token, two simultaneous "Approve & split" requests, and cleanup after every failure.
- **Token:** changes for each listed input, but not for brief text or notes.
- **Handshake:** the first `GET` after `queued` shows the run. Conflict, missing task and early failure return 409, 404 and 400 without an `ERROR` event. The time limit works.
- **Unchanged behavior:** `runPlanBatch` still returns `NEEDS_CLARIFICATION` and `WORKBENCH_READY`, a GitHub sync still follows both gates, and `master --force` during a batch still works.
- **Routes:** an unknown project is refused on every read and write. A missing task gives 404 and a damaged manifest 500.
- **Events:** lease start and every kind of completion, notes, stop requests and worktree removal. None of the new types enqueues a GitHub sync.
- **Runs:** the limits never drop a running run.
- **Watcher:** a status `GET` and an agent log append cause no event. Also grouping, maximum wait, rename saves, a late `tasksDir`, new worktree tasks, forced shallow mode, and closing on shutdown. Run on macOS and Linux.

### Client Unit Tests

These stay in the existing Node environment, without React hooks or a DOM library.

- Query definitions and races through `QueryClient` and `QueryObserver`, imported from `@tanstack/react-query`. The existing `TaskDetailController` race test moves here.
- `sync.ts`: follow-up request, event mapping, resync on the first connection, hidden tabs.
- `SseConnection` and the worker's port handling with fakes: one probe and one reconnect for many tabs, late joiners, silent ports.
- Finished runs stay finished, and interrupted runs are marked.
- `patchRoute` after navigation, and the synchronous action guard.

### Final Checks

1. `pnpm typecheck && pnpm test && pnpm build` pass, including `guards.test.ts` and `security.test.ts`.
2. `pnpm test:browser` passes three times in a row.
3. With three repositories and an idle page for five minutes, the server gets no repeated task requests.
4. Manual check with 10 tabs in Safari and Firefox, because the automated tests use Chromium.
5. Manual check with 10 tabs over plain HTTP on a Tailscale or LAN address.

## Explicit Non-Goals

- No redesign and no new features. The only new UI is loading, error, retry and "changed on disk" messages.
- No change to planning, review, approval or implementation behavior, or to the command conflict matrix. There are two deliberate exceptions at the server boundary: a second `plan` batch for a task is refused while one is active, and "Approve & split" from the UI no longer holds its request open.
- No batch-wide `plan` lease.
- No other duplicate protection for CLI commands, and none for `--direct` runs beyond the conflict matrix.
- No state inside SSE events, no event replay and no WebSocket.
- No polling, and no removal of the lock that status reads take today.
- No CAS for `smartflows.json`. The page warns about an outside change, but saving still overwrites it.
- No offline mode, no persisted cache, and no remote or multi-user support.
- No component test setup beyond the browser suite.
