# T04: Host-local GitHub state store (atomic 0600, mutex, ring cap)

- **Wave:** 1
- **Depends On:** `T02`, `T01`
- **Owned Paths:** `src/github/state.ts`, `src/github/state.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/github/state.test.ts`

---

## Goal
The durable host-local mutable state described in §3.4 and D03.

## `src/github/state.ts`
- **`getGithubStateDir(homeDir)`** returns `<home>/.smartflows/github`. Reuse `getSmartFlowsHomeDir` from `src/engine/utils.ts`, and honour an injected `homeDir` for tests. The dir is created lazily with mode `0o700`, **only** when the first write happens.
- **`getOrCreateInstanceId(homeDir)`** reads or creates `~/.smartflows/instance-id` with `crypto.randomUUID()`, mode `0o600`. It never embeds the hostname.
- **`class GithubStateStore`:**
  - Constructor `{ homeDir, parentRepoId, repo }`. The path is `<dir>/<parentRepoId>.json`.
  - `read()` uses `readJsonIfExists`, validates with `GithubStateSchema`, and falls back to a fresh state (`version:1`, `instanceId`, empty endpoints and maps) when the file is missing or invalid. When it is invalid, it backs up the bad file to `.corrupt-<ts>` and surfaces a warning.
  - `update(mutator: (s) => void | Promise<void>): Promise<GithubState>` uses an in-process async mutex (promise chain), so read, mutate, validate and `writeJsonAtomic(path, s, 0o600)` happen as one step. Always pass `0o600` explicitly.
  - `pruneProcessedTriggers(s)` trims to `PROCESSED_TRIGGERS_CAP`, dropping the oldest by `at`.
  - `pruneIntakeWindow(s, now)` drops timestamps older than 1 h.
  - `flush()` resolves when pending writes finish. The manager's `stopAll` waits on it for up to 5 s.
  - Helpers: `recordBatch(s, { endpoint, outcomes[], newEtag?, newLastId?, seededAt? })` writes the outcomes, accepted `issues[n]={stage:'queued',...}`, cursor and ETag **in the same mutation**. `setIssueStage(n, stage, patch)`.
- Nothing is created on disk unless `update` is called. Constructing a store and calling `read()` must not create dirs.

## Tests
- `read()` on an empty home creates no dirs.
- `update` writes a file with mode `0600` and a dir with `0700` (`fs.statSync().mode & 0o777`).
- Concurrent `update` calls serialize, so there are no lost increments.
- A corrupt file is backed up and replaced with a fresh state.
- The ring cap trims the oldest entries.
- `recordBatch` atomicity: the cursor and the outcomes appear together.
- The instance ID is stable across reads and is not the hostname.
