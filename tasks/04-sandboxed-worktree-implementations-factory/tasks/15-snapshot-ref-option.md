# T15: Planning snapshots from an integration tip with protected-path restoration

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T03`, `T06`
- **Owned Paths:** `src/engine/snapshots.ts`, `src/engine/snapshots.ref.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/snapshots.ref.test.ts src/engine/engine.test.ts src/engine/worktreeFacade.test.ts`

---

## Goal
Revision and amend runs must see code that has landed, without letting built files steer the host-side planner.

## Implementation
- Add an optional `source` to `CreateScrubbedSnapshotOptions`: `{ commit, restoreFrom, protectedGlobs }`.
- Without `source`, behaviour stays exactly as it is, including the `git worktree add` route and dirty overlay.
- With `source`:
  - materialize the commit using the hardened helpers from T06, so hooks, filters and fsmonitor never run;
  - ignore the dirty overlay;
  - replace every protected path with its version from `restoreFrom` (the run's base commit), and delete protected paths that did not exist there;
  - apply the usual `tasksDir` scrubbing and copy only authorized task artifacts from the primary task directory;
  - keep the same owner-file, `0700` and cleanup contract, removing the directory without `git worktree remove`.
- Match protected paths against `PROTECTED_PATH_GLOBS` and any tracked hooks directory passed by the caller. Use the exact matcher via an injected `matches(path)` function rather than importing T07 internals.
- Never follow symlinks while restoring. Replace a symlink at a protected path with the base object.
- Fail with a clear message if either commit cannot be resolved.

## Tests
With a real repository whose integration branch adds `.claude/settings.json`, edits `AGENTS.md`, adds a hostile `.gitattributes` and changes source files, prove that source changes are visible, protected paths match the base, no sentinel is created, the primary checkout is untouched, and cleanup is complete. Existing snapshot behaviour must be unchanged.
