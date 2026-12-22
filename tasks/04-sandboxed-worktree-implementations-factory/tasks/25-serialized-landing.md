# T25: Serialized landing, rebase re-checks and crash recovery

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T03`, `T06`, `T07`, `T08`, `T17`, `T18`
- **Owned Paths:** `src/engine/implementation/landing.ts`, `src/engine/implementation/landing.test.ts`, `src/engine/implementation/integrationBranch.ts`, `src/engine/implementation/integrationBranch.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/landing.test.ts src/engine/implementation/integrationBranch.test.ts`

---

## Goal
Advance the integration branch safely, once per task, in both local and GitHub mode.

## `integrationBranch.ts`
- Local tasks use `<branchPrefix><slug>`. GitHub tasks use the indexed branch from `readIndex`. Never add an index entry for a local task.
- Record the base once: the primary checkout's committed `HEAD`, or the indexed tip. Refuse a repository with no commits.
- Stop if a local branch exists without a matching run record, or if the branch is checked out somewhere SmartFlows does not own. Never reset a branch.
- Export a cross-process, per-slug landing mutex with dead-owner recovery. T33 shares it.
- GitHub mode: check `isRebaseOrMergeInProgress` and that nothing outside `tasksDir` is dirty, then fast-forward the worktree with hooks disabled and refresh its index.

## `landing.ts`
1. Under the mutex, re-read approval, graph SHA and stop requests using `task.lock`. A change yields `approval-changed`. Do not hold `task.lock` during long checks.
2. If the tip equals the task base, use the verified tree directly.
3. Otherwise use `merge-tree --write-tree`. A conflict yields `rebase-conflict`; never auto-resolve.
4. After any rebase, repeat audit, hooks and checks through injected gate callbacks. Re-run setup first if a manifest or lockfile changed.
5. Carry review approval only when the stable patch ID is unchanged. Otherwise call the injected last-pass review.
6. Re-check approval just before the update, create the commit with trailers, compare-and-swap the ref, then write the landing record.
- If the tip only gained commits, retry on the new tip. If history was rewritten, yield `branch-diverged`.
- `recoverLandings()` rebuilds a missing record from trailers after verifying ancestry, spec hash and build, and never lands twice.
- Provide `withWaveBoundary()` so a milestone callback runs before the mutex is released.

## Tests
Real repositories: fast path, rebased hot file with re-checks, conflict, carryover and re-review, CAS race, rewritten history, a crash at each boundary with no duplicate commit, dirty GitHub worktree, signing failure, no remote, and an untouched primary checkout.
