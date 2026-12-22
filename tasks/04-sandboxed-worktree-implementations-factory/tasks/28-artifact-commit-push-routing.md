# T28: Hook-safe artifact commits and exact-SHA pushes

- **Wave:** 4
- **Depends On:** `T01`, `T02`, `T03`, `T06`, `T08`, `T18`, `T25`
- **Owned Paths:** `src/engine/implementation/artifactCommit.ts`, `src/engine/implementation/artifactCommit.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/artifactCommit.test.ts src/engine/gitPolicy.test.ts`

---

## Goal
Provide the replacement commit and push paths that `GateSyncer` uses once built code is on a GitHub branch. The synchronous `commitTaskDirectory` stays unchanged for branches without landings.

## `commitTaskArtifacts()`
- Build the candidate tree from the branch tip plus `tasks/<slug>/` only, using a private index and the task `.gitignore` policy. Refuse if the resulting diff touches anything else.
- Return `no-diff` when nothing changed, and respect rebase or merge guards.
- Run hooks through T18 routing. If a hook changes files, accept only changes inside `tasks/<slug>/`; otherwise report `hook-blocked`.
- Create the commit with signing rules from T06, compare-and-swap the branch, and refresh the worktree index without running hooks or filters.
- Retry when the tip only gained commits. Report divergence when history was rewritten.
- Require the caller to hold the landing mutex. Express this through a lock token parameter rather than acquiring it again.

## `pushVerifiedCommit()`
- Run `pre-push` through T18 for the exact commit SHA and record the pass against that SHA.
- Push `<sha>:refs/heads/<branch>` from the git directory with hooks disabled for that call. Never push a moving branch name, never use force, and refuse the base branch.
- Authentication uses the host's normal git remote setup. Nothing from the build tree is executed.
- Return typed results for success, non-fast-forward, hook blocked and remote failure. A blocked hook includes a copy-paste push command with safely quoted values.

Export `hasLandedCode()` so callers can choose between old and new paths.

## Tests
Real repositories with a local bare remote: artifact-only commits, hostile repository hook not run on the host, global hook run on the host, SHA push while the branch advances, non-fast-forward, base branch refusal, hook that edits code, no-diff, and a clean worktree status afterwards.
