# T16: GithubPollerManager: reconcile, multi-host standby, event routing, status, stopAll

- **Wave:** 4
- **Depends On:** `T08`, `T13`, `T14`, `T15`, `T01`, `T02`
- **Owned Paths:** `src/github/manager.ts`, `src/github/manager.test.ts`, `src/github/index.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/github/manager.test.ts src/github`

---

## Goal
The orchestration layer described in §3.4 Reconcile/Multi-host and §3.6 Trigger & serialization.

## `src/github/manager.ts`
- **`class GithubPollerManager`:** constructor `{ homeDir, getEngineForProject(projectId), listProjects(), transportFactory: () => GhTransport, hostname = os.hostname(), clock?, workbenchDefaultBaseUrl: () => string }`.
- **`createGithubManagerIfNeeded(...)`** is a factory used by the server. It is called lazily the first time any project has `effectiveGithubEnabled`, and returns null otherwise. A fully disabled setup constructs nothing, creates no dirs and starts no timers. The factory must be spy-able in tests.
- **`reconcileProject(projectId)`:**
  - Load the config through the engine.
  - **Disabled or unsafe:** stop and remove any poller, worker and syncer, keeping the state file. Status is `disabled`.
  - **Enabled:**
    1. Resolve coords with `resolveRepoCoords`. On failure, raise an alert and set status to `disabled` with a reason.
    2. **Duplicate repo:** if another project already owns `owner/repo`, status is `duplicate-repo` and an alert is raised.
    3. Build the store, `IntakeWorker` and `GateSyncer`.
    4. **pollerHosts:** if `pollerHosts` is non-empty and the hostname is not in it, the status is `standby (pollerHosts)` and no poller timer starts. The worker and syncer still exist, so `/trigger` and already-created tasks keep working.
    5. Otherwise start or retune a `ProjectPoller` with `onQueued → worker.kick()`.
  - Register an origin enricher on the engine (T12 `setOriginEnricher`) that maps the slug to `prUrl` and `syncState` from the store.
  - On first enable, kick the worker so queued records resume after a restart.
- **`reconcileAll()`** runs at boot. **`removeProject(projectId)`** handles DELETE.
- **`onBroadcast(event)`:** for `task-updated` events whose `projectId` is managed and whose slug is in the worktree index, call `syncer.enqueue(slug)`. Also re-kick the worker when a run finishes, which frees a concurrency slot.
- **`countInFlightIssueTasks(projectId)`** counts indexed slugs whose `getTaskStatus` reports in-flight runs.
- **`submitTrigger(projectId, req: TriggerRequest)`.** Re-derive the actor from GitHub; **never trust the caller**.
  - **`commentId`:** `GET /repos/{o}/{r}/issues/comments/{id}`. The `issue_url` must end in `/issues/<n>`, `matchesSlashCommand` must pass, and the candidate is `comment:<id>`.
  - **`eventId`:** `GET /repos/{o}/{r}/issues/events/{id}`. Check `event === 'labeled'`, the label name and the issue number. The candidate is `label:<id>`.
  - **Neither:** paginate `GET /issues/{n}/events` and take the most recent matching `labeled` event. If none exists, return `{ rejected:'unattributable' }` (422).
  - Then call `worker.submitExternalTrigger(candidate)`. `rejected-actor` maps to `{rejected:'actor'}`, `rejected-author` (evaluated later) to `{rejected:'author'}`, and disabled to `{rejected:'disabled'}`.
  - `pollerHosts` does not block this path.
- **`retrySync(projectId, slug)`** calls `syncer.syncNow(slug, { force:true })`.
- **`removeTask(projectId, slug)`** calls `removeTaskWorktree` and marks the record `closed`. On dirty, it raises an alert and returns a typed refusal.
- **`getStatus(projectId): GithubProjectStatus`** and **`getAutomationAlerts(projectId): DoctorAlert[]`**. The latter is live and uncached: `push-blocked`, `diverged`, `poll-gap`, `auth-error`, backoff, `rejected-author`, duplicate repo and missing worktree.
- **`stopAll()`:** stop all pollers (abort ticks and `gh` children), stop the workers from starting new stages, then await `store.flush()` with a 5 s timeout. Resolves within that bound.

## `src/github/index.ts`
A barrel export of the public API (manager, types, transports).

## Tests (`manager.test.ts`)
- **Inert:** a disabled config gives a factory return of null, no `~/.smartflows/github` dir, and no transport calls.
- **Live reconcile:** going from enabled to disabled stops the timer, and toggling the interval retunes it.
- **Standby:** `pollerHosts:['other']` gives `standby` and zero poll calls. `submitTrigger` still works.
- **Multi-host:** two managers with separate `homeDir`s share one `FakeGhTransport` and both poll the same label event. Exactly one task is ingested and the loser's claim is deleted.
- **Duplicate repo:** two projects with the same `owner/repo` produce one poller and one alert.
- **`submitTrigger`:**
  - A comment by an allowlisted user gives queued; an outsider gives `actor`.
  - An `eventId` mismatching the issue gives `actor`/`unattributable`.
  - A fallback scan with no labeled event gives `unattributable`.
  - A duplicate gives deduplicated.
- **Event routing:** a `task-updated` event for an indexed slug triggers a sync, and a non-indexed slug is ignored.
- **`stopAll`:** while a tick is in progress, it resolves within 1 s and the state file is valid JSON.
