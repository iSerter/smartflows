# T07: Persistent task worktree index and provisioning (taskWorktrees.ts)

- **Wave:** 1
- **Depends On:** `T02`, `T01`
- **Owned Paths:** `src/engine/taskWorktrees.ts`, `src/engine/taskWorktrees.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/taskWorktrees.test.ts`

---

## Goal
Manage the persistent worktree namespace described in §3.2 and §3.5 step 5.

## `src/engine/taskWorktrees.ts`
- **`getWorktreesRoot(homeDir, parentRepoId)`** returns `<home>/.smartflows/worktrees/<parentRepoId>`. Dirs are created `0o700`, lazily, and only by `ensure`.
- **`indexPath(...)`** is `<root>/index.json`.
- **`readIndex({ homeDir, parentRepoId })`:**
  - When `index.json` does not exist, use a cheap `fs.existsSync` check and return `{version:1, entries:[]}` **without creating anything**.
  - Otherwise validate with `TaskWorktreeIndexSchema`.
- **`addEntry`, `removeEntry`** use `writeJsonAtomic(..., 0o600)` under an in-process mutex.
- **`validateIndex(...)`** returns `{ valid: TaskWorktreeEntry[]; missing: TaskWorktreeEntry[] }`. An entry is missing when its `worktreeDir` or its `.git` file is absent. The caller decides whether to prune missing entries and alert.
- **`ensureTaskWorktree({ primaryRepoRoot, homeDir, parentRepoId, slug, branch, remote, baseBranch, issueNumber, signal })`.** The cwd is the primary repo. Steps:
  1. Run `git check-ref-format --branch <branch>`. Reject on failure.
  2. `git fetch <remote> <baseBranch>`.
  3. Resolve `baseSha = git rev-parse <remote>/<baseBranch>`.
  4. If `worktreeDir` already exists and is a registered worktree on `branch`, return it (idempotent resume).
  5. Otherwise `git worktree add -b <branch> <worktreeDir> <remote>/<baseBranch>`. **Never `-B`.**
  6. Add the index entry and return the entry.
  - Never run checkout, switch, stash, reset or commit in the primary checkout.
- **`branchExists({ primaryRepoRoot, remote, branch })`** checks locally (`show-ref --verify refs/heads/<b>`) and on the remote-tracking ref after a fetch, or via `git ls-remote --heads <remote> <branch>`. Used for slug collision checks.
- **`removeTaskWorktree({ ..., slug })`:**
  - Runs `git worktree remove <dir>` (non-force), which refuses when the worktree is dirty. Return a typed `dirty` error in that case.
  - On success, remove the index entry and run `git worktree prune`.
  - Never deletes the branch.

## Tests (temp primary repo plus bare remote via `src/github/testing/gitFixtures.ts`)
- `readIndex` on a fresh home creates no dirs.
- `ensure` creates a worktree on `smartflows/<slug>` from `origin/main`. Index and dir modes are `0600` and `0700`.
- The primary-state snapshot is identical before and after, including with a dirty `feature-x` checkout.
- An existing branch causes `ensure` to fail with no reset, and recorded argv never contains `-B`.
- Calling `ensure` twice is idempotent.
- `validateIndex` reports a manually deleted dir as missing.
- `remove` refuses a dirty worktree and succeeds on a clean one.
