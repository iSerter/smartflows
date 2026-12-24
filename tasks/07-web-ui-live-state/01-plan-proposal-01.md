# Plan P01: Reliable Live State in the Web UI

## Problem & Constraints

I read the code at `bfa070e` but did not run anything. "Confirmed" below means confirmed by reading.

### Root causes

| # | Cause | Brief items |
|---|---|---|
| R1 | **The server has no record of accepted work.** `app.ts:878` answers `queued` while the engine is still building context or running `detectAll()`. The lease comes later (`workflows.ts:1080`, `:1344`, `:1673`, `:2136`, `:2791`), and no event marks it. | 3.1, 3.2 |
| R2 | **Client state is not keyed.** One slot holds "the current detail" and another "the current project", so old data stays until new data arrives. | 3.3, 3.8 |
| R3 | **Errors turn into empty values.** | 3.4, silent undo |
| R4 | **Only in-process engine events reach the browser.** Disk edits, `--direct` runs and notes send nothing. | 3.5 |
| R5 | **Effects reset forms when background data changes identity.** | 3.6 |
| R6 | **Each tab holds its own SSE connection.** | 3.7 |

### Suspected bugs (brief section 4)

| Item | Verdict |
|---|---|
| Every detail failure is a 404 | Real (`app.ts:610`) |
| Events lost before the first SSE connection | Real. `connected` resyncs only when `wasErrored` (`liveEvents.ts:386`) |
| A late `/api/runs` response revives a finished run | Real. `{...prev, ...run}` overwrites the status (`liveEvents.ts:151`) |
| Silent undo | Real, in all three places |
| Doctor report from the previous repository | Real. `probeDoctor` has no abort or key |
| `liveRuns` grows without limit | Real |

### More cases of the same causes

1. **An unknown `projectId` falls back to the default repository** (`app.ts:223`). A tab open on a removed repository shows the default repository's tasks, and `POST /api/tasks` creates the task there. `findProject` in `implementationRoutes.ts:191` already guards against this, but only for its own routes.
2. **Open sheets and a typed note survive a task switch.** The reset effect (`TaskWorkspace.tsx:138`) skips `activeSheet`, and `NotesTab` keeps its text, so a note written for A can be saved to B.
3. **Late callbacks navigate back.** `handleSaveEditor` and `runAction` use a captured route after an `await`, which can return the user to the old task or undo a tab change.
4. **Failed alerts look like "All systems healthy".** `projectData.ts:76` turns the error into `[]`.
5. **A failed `/api/projects` request is unhandled**, and `projectsLoaded` stays false.
6. **`ReviewSheet` resets while open** when a master plan appears (`ReviewSheet.tsx:45`).
7. **Cost previews can belong to the previous selection.** `BatchPreviewBox` and `NewTaskSheet` keep the old preview while the new one loads, and that preview decides whether confirmation is needed.
8. **`SubtaskDiffSheet` never refreshes while open.** `GitHubTab` ignores load errors.
9. **"Approve & split" holds its request open for the whole split**, because `approve` is a "fast" action but `runApprove({split: true})` runs an agent.

### Constraints that shape the design

- **Reads write to disk.** `getTaskStatus` calls `reapStaleInFlightRuns`, which creates and deletes `.smartflows/task.lock`. An unfiltered watcher would loop: event, refetch, lock file, event.
- **`task-updated` has a side effect.** `GithubPollerManager.onBroadcast` starts a GitHub sync for each one, so new "something changed" signals need another event type.
- **Parallel `propose` runs must stay possible**, and the command conflict matrix must not change.
- CAS, drafts, CSP, the `Host`/`Origin` checks and `guards.test.ts` stay as they are.

## Existing Repo Primitives to Reuse

| Primitive | Use |
|---|---|
| `broadcast()` and the SSE hub (`app.ts:163`) | Carry the new event types |
| `registerInFlightCommand` (`locks.ts:368`) | Remains the durable record of a run. The engine wraps it to send events |
| `deriveNextAction` and `isRunningBadge` | Already handle a `RUNNING` badge with no listed runs |
| `CasConflictError` and its 409 with a `code` | Model for the duplicate-start check |
| `findProject` | Moves to shared code and is used by every route |
| `EventSourceLike` and the injected `createEventSource` | The seam for a shared connection; the store's backoff and auth probe stay |
| `REFETCH_COALESCE_MS` | Remains the client burst limit |
| `editorSessionReducer` with `EXTERNAL_DISK_UPDATE` | Already handles disk changes during editing; it only needs fresh data |
| `startSmartFlowsServer` options (`homeDir`, `registry`, `port: 0`, `staticWebDir`) | Enough to run isolated browser tests |
| `FakeProvider` | Fake agents |

## Proposed Architecture & Data Flow

```
click ──POST + activityToken──► server: compare token, record operation (one synchronous step)
                                   │            └─ mismatch → 409 STALE_ACTIVITY
engine lease start/end ────────────┤
file watcher (disk, --direct) ─────┤
                                   ▼
                        SSE event (no data, only "changed")
                                   ▼
             SharedWorker: one EventSource for all tabs
                                   ▼
        each tab: invalidate(key) ─► keyed query cache ─► Home, sidebar, task page
```

Events never carry state. They only say which key to refetch, so a lost or duplicate event cannot produce wrong data.

### Decision: TanStack Query or an extension of the current stores

**Use `@tanstack/react-query` v5.**

| Need | Extended stores | TanStack Query |
|---|---|---|
| State per key, never another key's data | Must be written | Built in |
| Loading, empty and failed states | Must be written for each resource | Built in |
| Same object identity when data is equal | Must be written | Built in |
| Abort and deduplication | Exists twice, in different forms | Built in |
| Cost | No dependency, but we maintain a small query library | One bundled dev dependency |

About ten places fetch data by hand today, each with different gaps. `liveEvents.ts` stays custom because it holds a stream, not a resource.

Settings that matter here:

- `networkMode: 'always'`. The server is local, so the browser's offline state must not pause queries.
- `retry: false`, so a failure is visible at once with a **Retry** button.
- No `placeholderData` or `keepPreviousData`, because they would bring back 3.3.
- `refetchOnWindowFocus: false`. The v5 default follows visibility, but with an IDE beside the browser the page stays visible and only `focus` fires. Our own resync handles both.

### Phase 1: The server knows about accepted work

**New `src/server/operations.ts`**, an in-memory `OperationTracker`:

```ts
begin({ projectId, slug, action }): { id: string; end(): void }
list(projectId, slug): Array<{ id: string; action: string; startedAt: string }>
```

- All long actions use it: `plan`, `propose`, `review`, `master`, `split`, conflict merge, clarify and continue, `implement` and `check`. CLI calls with `wait: true` use it too.
- `begin()` runs before the response is sent, and `end()` in a `finally`. On failure, `end()` comes before the `ERROR` broadcast, so the refetch sees the final state.
- One `decorateState()` helper is used by `GET /api/tasks`, `GET /api/tasks/:slug` and `POST /api/tasks`. It adds `operations` and `activityToken`. With an active operation it sets the badge to `RUNNING`, unless the badge is `IMPLEMENTING`, `COMPLETED` or `CANCELLED`.
- An operation spans the whole batch, so it also covers the gap between proposals and cross-reviews.
- `deriveNextAction` keeps its order, except that an active `resolve-conflict` operation shows "Watch live" instead of "Resolve conflict".

*Alternative rejected:* holding a `plan` lease for the whole batch. The matrix would then block `master --force` and other commands that work today, which changes planning behavior.

**Duplicate-start check.** `activityToken` is a hash of the operation IDs, in-flight run IDs, proposal and review IDs, master plan revision, approval, conflict, clarifications and task graph hashes. Brief text and notes are not included.

- The UI sends the token it is showing as `expectedActivity`. If it no longer matches, the server answers `409 STALE_ACTIVITY` and starts nothing.
- The server reads the task status first. It then hashes, compares and calls `begin()` **without an `await` in between**, so only one of two simultaneous requests can win.
- A deliberate parallel `propose` works, because an up-to-date page sends the current token.
- Without a token there is no check, so CLI and older clients behave as before.
- Clarify and continue checks the token before it saves the answers.
- The strict `implement` and `check` schemas get the field in `TargetSchema`.

**Engine events.** A private `startCommand()` wraps the `registerInFlightCommand` calls and sends a new `task-activity` event when a lease starts and when it completes, including on failure. `addHumanNote` sends it too. GitHub sync ignores this type.

**Other server fixes**

- An unknown `projectId` returns `404 PROJECT_NOT_FOUND` on every route. Requests without an ID still use the default.
- A new `TaskNotFoundError` maps to `404 TASK_NOT_FOUND`. Other read errors return 500.
- `approve` with `split` and without `wait` approves synchronously, so refusals still reach the sheet. The split is then queued as an operation.
- `liveRuns` keeps all running runs and the latest 200 finished ones. The 100-entry limit of `/api/runs` never drops a running run.
- Adding or removing a repository sends `projects-updated`.

### Phase 2: Changes on disk

**New `src/server/projectWatcher.ts`**, using `fs.watch` without polling:

- One recursive watcher on `tasksDir`, plus one non-recursive watcher on the repository root for `smartflows.json` and for a `tasksDir` that appears later. Tasks in GitHub worktrees get a watcher on their own task directory.
- **Allowlist filter.** Under `.smartflows/` only `runtime.json` counts, so `task.lock`, logs, staging and `*.tmp` files are ignored. This prevents the read loop. `runtime.json` is also what makes `--direct` runs visible.
- Changes are grouped per task: 300 ms quiet time, 1 s at most.
- It sends `task-activity` for a task and `project-updated` for the config or an unknown path, **only to SSE subscribers**. An IDE save must not start a GitHub sync.
- A repository is watched only after the UI has read it and while an SSE client is connected. Watchers close 60 s after the last client leaves, on repository removal and on shutdown.
- If a watcher fails, the server logs it once and tries again on the next read. Focus resync is the fallback.

### Phase 3: Keyed client state

**`web/src/state/queries.ts`** defines every key and hook:

```
['projects']                          ['project', pid, 'tasks' | 'config' | 'alerts' | 'github' | 'doctor']
['project', pid, 'task', slug]        ['project', pid, 'task', slug, 'implementation']
['project', pid, 'task', slug, 'diff', subtaskId]
['project', pid, 'preview', params]
```

- Each fetcher checks that the returned `projectId` and slug match the key, and fails otherwise.
- `useProjectData` and `useTaskDetail` stay as thin wrappers, so most components keep their props. `TaskDetailController` is removed and its race test moves to the new hook.
- Tasks, config and alerts fail separately. A broken config no longer hides the task list.

**`web/src/state/sync.ts`** is the only way to refetch:

- `invalidate(key)` allows one request in flight per key plus one follow-up. Cancelling on every event could starve a slow request, and dropping the event could keep an answer from before the change.
- Events are grouped for 250 ms and mapped to keys, now including `agent-run-started`.
- `resync()` refreshes all active keys and the runs list on **every** `connected` event, on `focus`, on `visibilitychange` to visible and on `pageshow`. It is limited to once per second.
- Doctor and previews are left out of `resync()`, because Doctor probes are slow.

**Live runs**

- A finished run never becomes `running` again.
- A full refresh marks a local running run as interrupted if the server no longer lists it and it was known before the request began.
- The local list has the same size limit as the server's.

### Phase 4: One connection for all tabs

- **New `web/src/state/eventsWorker.ts`**, a `SharedWorker` that owns the only `EventSource`. `SharedEventSource` implements `EventSourceLike` over its port, so `LiveEventsStore` barely changes.
- A tab that joins later gets a synthetic `connected` message, which triggers its resync.
- Tabs send `bye` on `pagehide` and a heartbeat. The worker drops silent ports and closes the stream when none are left. A dropped tab that speaks again is reconnected and resynced.
- Vite emits the worker as a same-origin file, so the CSP needs no change.
- **Fallback without `SharedWorker`:** a direct connection that closes while the tab is hidden and resyncs when it is visible.

*Alternatives rejected:* HTTP/2 needs TLS in browsers. Electing a leader tab with Web Locks needs a secure context, which plain HTTP on a LAN address is not.

### Phase 5: Views, actions and forms

**`web/src/state/actions.ts`**, one `useTaskAction()` for every start button, menu item and undo:

- A synchronous map keyed by project, slug and action blocks a second click before React renders again.
- The button stays busy until the POST **and** the following refetch are done. By then the server reports `RUNNING`.
- `STALE_ACTIVITY` refetches and shows "This task just changed. Check its state and start again." The sheet stays open with its input.
- Undo uses the same path, so a failed undo shows an error.

**Identity**

- `TaskWorkspace` gets `key={projectId + slug}` and `SettingsView` gets `key={projectId}`, so sheets, notes, filters and drafts cannot move to another task or repository. The editor saves a pending draft when it unmounts.
- A new `patchRoute(expected, patch)` in `router.ts` reads the current URL and does nothing if the user has moved on. Code that runs after an `await` uses it.

**Loading, empty and failed**

- `HomeView`, `Sidebar` and `TaskWorkspace` get an explicit status. "Create your first planning task" appears only after a successful, empty response.
- If a refresh fails while data is shown, the data stays under a banner: "Could not refresh. Showing the last loaded state." with **Retry**.
- Alerts show "Could not check system health" instead of "healthy".
- Only `TASK_NOT_FOUND` returns the user to Home. With unsaved edits, the page stays open and explains that the task is gone.
- The top bar reads the state of the active queries, so an aborted request cannot leave it on.

**Forms**

- A form reads its defaults once, when it opens. Later data only fills fields the user has not touched.
- This applies to `NewTaskSheet`, `ReviewSheet` and `ClarifySheet`. `ClarifySheet` adds new questions by ID and keeps existing answers.
- If a selected agent disappears from the config, the form marks it instead of silently changing the selection.
- A preview counts only for the exact parameters on screen. Until it arrives, the client estimate decides on confirmation, as it does today.
- Settings adopt a changed `smartflows.json` if there are no unsaved edits. Otherwise a banner offers to reload or keep the draft.

### Order of work

1. Test harness, with failing tests for section 3
2. Phase 1
3. Phase 3, together with the task and settings keys
4. Phase 5
5. Phase 2
6. Phase 4
7. Documentation: `docs/dev-guide/architecture.md` (event types, watcher, worker) and the README test commands

Phases 1 and 3 fix the most costly bugs and can ship before the rest.

## Edge Cases & Failure Modes

| Case | Behavior |
|---|---|
| Two tabs click at the same moment | Same token, one synchronous check: one start, one 409 |
| A second tab is stale and the first run has already finished | The proposal IDs changed the token, so 409 |
| A proposal finishes while the user fills in `ProposeSheet` | The token refreshes in the background and the start works. In the short gap the user gets a 409 and keeps the input |
| The start fails before any lease exists | The operation ends, then the error toast appears and the button returns |
| The server restarts during a run | Operations are lost with the process, dead leases are reaped as today, and tabs resync on reconnect |
| `--direct` run in another process | Visible through `runtime.json`. Between its phases the badge can briefly leave `RUNNING` |
| `--direct` start at the same time as a UI start | The token covers it only once its lease is on disk. The conflict matrix applies as today |
| Task cancelled while agents stop | `CANCELLED` wins over the operation |
| Steady events with a slow server | One request in flight and one follow-up, so the page keeps updating |
| Editor writes through a temporary file and rename | The grouped event fires after the final rename |
| `tasksDir` is missing, deleted or renamed | The root watcher notices and attaches again |
| `fs.watch` misses an event, for example on a network drive | Focus resync corrects it |
| Session expires | The worker reports a closed stream, each tab checks its session, and drafts stay mounted under the sign-in sheet |
| Server upgraded while old tabs are open | The new worker has a new file name, so for a while there are two connections |
| Repository removed in another tab | `projects-updated` leads to the existing "Unknown repository" redirect |

## Security & Policy Guardrails

- **No new endpoint and no new authentication.** The worker's `EventSource` is same-origin and uses the existing `HttpOnly` cookie. No token goes through a URL or a worker message.
- **The CSP stays unchanged.** A test checks that the worker loads under it. No `blob:` or inline worker is used.
- **`guards.test.ts` stays as it is** and also covers the worker file. No new `localStorage` key is added, and query data is never persisted.
- **`expectedActivity` is not a security control.** It is an opaque hash that prevents accidents and can only refuse a start.
- **Watcher events carry only a project ID and a slug**, never file contents or absolute paths. The watcher does not follow symbolic links out of the task directory.
- **The strict project lookup closes a real gap**, because writes can no longer land in the wrong repository.
- **CAS is unchanged.** Refetches update the disk version the editor knows about, but never its base hash.
- **Quota.** No refetch, resync or watcher event can start an agent.
- New packages are dev dependencies pinned in `pnpm-lock.yaml`. `@tanstack/react-query` is bundled into the web build like React.

## Verification Strategy

### Tool

**Vitest with the `playwright` library**, in its own `vitest.browser.config.ts`, run by `pnpm test:browser`.

- The tests need the server, `FakeProvider` and the file system in the same process. Vitest already runs this TypeScript, so a second test runner would add setup without a benefit.
- It is **not part of `pnpm test`**, because it needs a browser and a built UI. The script builds first, and `prepublishOnly` runs it. An environment variable can select an installed Chrome.
- The repository has no CI configuration, so release is the enforced gate.

### Harness

`web/e2e/harness.ts` creates a temporary directory with two Git repositories and a home directory, and starts the server on port 0.

- `homeDir` is always passed, and `SMARTFLOWS_HOME` also points to the temporary directory. A guard fails the run if the path is the real `~/.smartflows`.
- All five providers are fakes. A small wrapper holds each run until the test releases it, which makes "agents are still running" deterministic. The exact `FakeProvider` interface must be checked first, because the package was not installed in this workspace.
- New TypeScript files are added to `pnpm typecheck`.

### Browser tests

Each must fail before the fix.

| Bug | Test |
|---|---|
| 3.1 | Start a plan with agents held. Home, the sidebar and the task page show it running within 1 s. Release step by step, through the cross-review gap, to the end without a reload |
| 3.1 | A failing run and a cancelled run both appear without a reload |
| 3.2 | Double click, and a click in a second tab whose events are blocked: exactly 2 proposals. A deliberate parallel `propose` still works |
| 3.3 | With slow responses, switch task and repository. The old name, status and buttons never appear under the new URL. If B fails, an error and **Retry** appear |
| 3.4 | `/api/tasks` returns 500: an error is shown, not the empty state. **Retry** recovers |
| 3.5 | Edit the brief on disk, add a note through the API and run a `--direct` command: each appears within 3 s. With the watcher off, it appears on focus |
| 3.6 | Choose `plan-deep`, change another task: the selection stays |
| 3.7 | Open 10 tabs. All load, and all show a change |
| 3.8 | Leave a task while it loads: the bar stops |
| Drafts | Edit the brief in the UI while it changes on disk: the draft stays and the conflict is shown |

### Unit and server tests

- **Operations:** simultaneous requests with one token, each long action, failure before the lease, and requests without a token.
- **Token:** changes for each listed input, but not for brief text or notes.
- **Watcher:** a `GET` causes no event. This is the regression test for the read loop. Also grouping, rename saves, a late `tasksDir`, and closing on shutdown. Run it on macOS and Linux, because recursive `fs.watch` differs between them.
- **GitHub:** `task-activity` and watcher events never enqueue a sync.
- **Routes:** an unknown project is refused on every read and write, and 404 differs from 500.
- **Client:** follow-up refetch, resync on the first connection, finished runs stay finished, `patchRoute` after navigation, and worker port cleanup.

### Final checks

1. `pnpm typecheck && pnpm test && pnpm build`, then `pnpm test:browser` three times in a row to find unstable tests.
2. With three repositories and an idle UI for five minutes, the server handles no repeated task requests.
3. A manual check in Safari and Firefox with 10 tabs, because the automated tests use Chromium.

## Explicit Non-Goals

- No redesign and no new features. The only new UI is loading, error and "changed on disk" messages.
- No change to planning, review, approval or implementation behavior, or to the command conflict matrix. "Approve & split" from the UI only stops holding its request open.
- No duplicate protection for CLI commands.
- No state inside SSE events, no event replay and no WebSocket.
- No polling, and no removal of the lock that reads take today.
- No CAS for `smartflows.json`. The page warns about an outside change, but saving still overwrites it.
- No offline mode, no persisted cache, and no remote or multi-user support.
- No general component test setup beyond the small browser suite.
