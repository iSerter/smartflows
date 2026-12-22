# T17: Worktree setup, dependency cache and deterministic checks

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T03`, `T06`, `T07`, `T08`, `T09`
- **Owned Paths:** `src/engine/implementation/setup.ts`, `src/engine/implementation/setup.test.ts`, `src/engine/implementation/checks.ts`, `src/engine/implementation/checks.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/setup.test.ts src/engine/implementation/checks.test.ts`

---

## Goal
Produce trustworthy zero-token gate results on the captured tree.

## `setup.ts`
- Run `worktreeSetupCmd` in a setup session with `setupAllowedHosts`, no credentials and `setup.timeoutMinutes`.
- Cache `cachePaths` by a hash of the setup command, key-file contents, image digest and architecture.
- Write the shared cache only from a tree with no builder changes. If the builder changed a key file, use a task-private cache.
- When a key file changed and `lockfileCmd` is set, run it in a credential-free setup session and return a signal that the tree must be captured and audited again before setup re-runs.
- Populate caches atomically, reject cached symlinks that escape the cache, and give each session its own copy or a read-only view so checks cannot poison it. Provide size reporting and eviction for `sandbox prune`.

## `checks.ts`
- Combine `implementation.checks` and the node's `verifyCommands[]`, removing exact duplicates and keeping order.
- Materialize a clean copy of the captured tree with only the dependency cache added. Never run in the build directory, so ignored or leftover files cannot cause a false pass.
- Run in a session with no network, no credentials and `checkTimeoutMinutes`. Verify commands are shell strings and run through a shell only inside the guest.
- Write a check record bound to tree, `codeTreeSha`, graph SHA, config hash and image digest. Record every run, including flaky repeats.
- Separate failures from timeouts and out-of-memory kills (`resource-limit`). Provide a normalized failure fingerprint so the caller can detect the same failure twice in a row.
- `runBaselineChecks()` runs the configured checks once on the base tree and yields `baseline-red` on failure.
- Expose the target resolver for `smartflows check`: the integration tip for landed tasks, the latest checkpoint otherwise.

## Tests
With the fake driver: phase specs, ignored-file false pass, cache isolation, lockfile re-capture signal, timeout and out-of-memory typing, stable fingerprints, dedupe, and no command run on the host.
