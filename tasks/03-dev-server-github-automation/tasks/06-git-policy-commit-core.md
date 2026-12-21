# T06: Extract commitTaskDirectory and worktree-aware rebase detection

- **Wave:** 1
- **Depends On:** `T01`, `T02`
- **Owned Paths:** `src/engine/gitPolicy.ts`, `src/engine/gitPolicy.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/gitPolicy.test.ts src/engine/engine.test.ts`

---

## Goal
Implement the commit-core extraction described in §3.6 without changing local behaviour.

## `src/engine/gitPolicy.ts`
- **`commitTaskDirectory({ repoRoot, taskDir, slug, message, config })`** (exported). Move today's body of `maybeAutoCommitTask` into it, minus the `git.autoCommit` gate. It keeps:
  - the rebase/merge guard
  - `applyTaskGitignorePolicy`
  - `git add -- <rel>`
  - skip when there is no staged diff for `<rel>`
  - `git commit --only -m <message> -- <rel>`, with hooks enabled
- **Return value.** It returns a structured result `{ committed: boolean; skippedReason?: 'no-diff'|'rebase-in-progress'; error?: { kind: 'hook'|'git'; stderr } }`, so callers can tell hook failures apart. Keep the existing return shape for `maybeAutoCommitTask` callers, adapting if needed.
- **Forbidden flags.** Never pass `--no-verify`, `--force` or `-B`.
- **`maybeAutoCommitTask`** becomes `if (!config.git.autoCommit) return <existing no-op result>; return commitTaskDirectory(...)`. Its output and side effects must be **byte-identical** to before.
- **`isRebaseOrMergeInProgress(repoRoot)`** resolves the real git dir with `git -C repoRoot rev-parse --git-dir`, made absolute relative to `repoRoot`, then checks `rebase-merge`, `rebase-apply`, `MERGE_HEAD` and `CHERRY_PICK_HEAD` there. This is correct for linked worktrees, whose `.git` is a file.
- **`git` commands.** All use `execFile` with argv arrays and `--` separators.

## Tests (`src/engine/gitPolicy.test.ts`)
Use a temp repo.
- `maybeAutoCommitTask` with `autoCommit:false` is a no-op: HEAD is unchanged and the index is unchanged (regression).
- `commitTaskDirectory` commits only `tasks/<slug>/**`, even when other staged files exist (`--only` scope). Those other staged files stay staged.
- A second call with no changes gives `no-diff`.
- In a linked worktree created with `git worktree add`, write a fake `rebase-merge` dir inside that worktree's git dir. Detection returns true for the worktree and false for the primary.
- A failing `pre-commit` hook gives `error.kind === 'hook'`, and the recorded argv has no `--no-verify`.
