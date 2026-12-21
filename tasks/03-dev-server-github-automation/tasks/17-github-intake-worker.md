# T14: Intake worker: caps, author check, claim protocol, snapshot, worktree, createTask, run

- **Wave:** 3
- **Depends On:** `T03`, `T04`, `T05`, `T07`, `T12`, `T01`, `T02`
- **Owned Paths:** `src/github/intake.ts`, `src/github/intake.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/github/intake.test.ts`

---

## Goal
The stage-ordered, resumable intake pipeline in §3.5, shared by the poller and `/api/github/trigger`.

## `src/github/intake.ts`
- **`class IntakeWorker`:** constructor `{ projectId, parentEngine: SmartFlowsEngine, primaryRepoRoot, parentRepoId, homeDir, coords, transport, store, getConfig, onAlert, clock?, countInFlightIssueTasks: () => Promise<number> }`.
- **`kick()`** schedules `drain()`, single-flight.
- **`drain(signal)`** processes `issues[n]` records whose stage is not terminal and not `running`/`paused`/`push-blocked`/`diverged`, FIFO by `queuedAt`.
- **Stage writes come before side effects.** Each stage transition is persisted with `store.update` **before** the next side effect. Resuming from any stage must be idempotent.
- **Steps:**
  0. **Caps.**
     - Prune `intakeTimestamps` to the last hour.
     - If the count is ≥ `maxIntakesPerHour`, or `countInFlightIssueTasks()` ≥ `maxConcurrentIssueTasks`, keep the record `queued`.
     - If `queuedNoteCommentId` is unset, post `renderQueuedNote` once and store its ID.
     - Stop draining the remaining records for this pass. Re-kick on the next tick or event.
  1. **Author.**
     - `GET /repos/{o}/{r}/issues/{n}`. If the issue is a PR, record `not-a-trigger`.
     - If `!isAuthorAllowed(issue.user.login)`, set the outcome `rejected-author`, close the record, and raise an `info` alert (`source:'automation'`). **Nothing is posted to GitHub.**
  2. **Claim.**
     - `POST` the claim comment with `claimMarker`, and store `claimCommentId`.
     - List `/issues/{n}/comments` (paginated) and filter to `user.login === ghLogin` with a parsed claim marker for this issue.
     - The lowest comment ID wins. A loser `DELETE`s its own claim, records `lost-claim` and closes.
     - The winner sets stage `claimed`.
     - On resume when already `claimed`, skip.
  3. **Snapshot.** Use the issue from step 1 plus the triggering comment (when `comment:` trigger, `GET /issues/comments/{id}`). Call `renderIssueBrief` and keep the brief and SHAs in memory. Set stage `snapshotted`. On resume, re-fetch: the snapshot is taken at intake time, and a re-fetch after a crash is acceptable. Document this.
  4. **Slug and branch.** Use `deriveSlugBase` + `nextFreeSlug`, where the taken predicate is: primary `tasks/<slug>` exists, OR the index has it, OR `branchExists(prefix+slug)`. Persist `slug` on the record.
  5. **Worktree.** Resolve the base as `config.baseBranch ?? state.defaultBranch`, using `resolveDefaultBranch` and caching it. Call `ensureTaskWorktree(...)` and set stage `worktree-ready`.
  6. **Task.**
     - `parentEngine.createTask({ slug, preset: config.preset ?? undefined, briefContent })`. It routes to the delegate via the index. If the task already exists on resume, skip.
     - Write `data/00-github-intake.json` (provenance, `GithubIntakeProvenanceSchema`) into the delegate task dir once. Never overwrite it.
     - Push `intakeTimestamps`, record the processed-trigger outcome `ingested`, and set stage `task-created`.
  7. **Run.**
     - Set stage `running`, then call `parentEngine.runPlanBatch({ slug, includeWorkingTree:false })` without awaiting completion inside the store mutex.
     - Errors are surfaced as an alert. The task's ERROR badge is handled by the UI.
- **`submitExternalTrigger(candidate)`**, used by `/api/github/trigger` through the manager. It runs `classifyCandidates` and records in one `store.update`, then kicks. Returns `{ queued, deduplicated, slug? } | { rejected }`.
- **GitHub failures:** 404 or 410 on the issue or comments sets `githubPostingDisabled` and raises one alert. Comment writes are serialized per repo through a small queue.

## Tests (`FakeGhTransport`, temp primary repo + bare remote, `FakeProvider`)
- **Happy path:**
  - A queued record goes through claim, worktree on `smartflows/gh-1-...`, task created in the worktree with the untrusted fence in the brief, and provenance written. The run starts with `includeWorkingTree:false`.
  - The primary-state snapshot is unchanged when the primary checkout is dirty.
- **Author:** an outsider-authored issue gives `rejected-author`, an info alert, and zero POSTs.
- **Lost claim:** a pre-existing lower claim by `ghLogin` gives `lost-claim`, and our claim is deleted. A forged lower claim by another user is ignored, so we win.
- **Caps:** with `maxIntakesPerHour:1`, the second record stays queued with exactly one note. Advancing the fake clock 61 min lets it proceed.
- **Resume:** a crash simulated after `worktree-ready` resumes in a new worker, producing one task and one claim comment.
- **Slug collision:** an existing branch `smartflows/gh-1-x` on the remote gives slug `gh-1-x-2`.
- **Argv:** no `-B`, `--force` or `--no-verify`.
