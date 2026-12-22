# T18: Git hook discovery and routing

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T03`, `T06`, `T09`
- **Owned Paths:** `src/engine/implementation/hooks.ts`, `src/engine/implementation/hooks.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/hooks.test.ts`

---

## Goal
Honour project and company hooks without running builder code on the host (*Git hook routing*). `--no-verify` is never used.

## Implementation
- `discoverHooks()` finds the single effective hooks location and its config scope, using `git config --show-origin --show-scope`. Handle the default `.git/hooks`, a local or worktree `core.hooksPath`, a tracked directory such as `.husky`, and global or system scope. Expand `~` and relative paths as git does.
- Return the tracked hooks directory so the diff audit can protect it.
- **Repository scope:** run in a sandbox hooks session against the guest repository. For untracked `.git/hooks`, copy only the hook files into the guest as read-only input.
- **Global or system scope outside the repository:** run on the host from an empty working directory with an explicit git directory and private index. Verify the resolved path is outside the repository and every build tree; otherwise treat it as repository scope.
- Operations:
  - `runCommitHooks()` performs a real guest `git commit`, then returns the resulting tree, any changed message (validated and size-capped) and output. If files changed, tell the caller to capture and audit again.
  - `runArtifactCommitHooks()` for `tasks/<slug>/` commits.
  - `runPrePushHooks({ commitSha, remote, ref })`, which supplies git's normal arguments and stdin and records the pass against the exact SHA.
- Hooks have no network unless `hookAllowedHosts` is set, and never receive credentials.
- Map a failure to `hook-blocked` with output and guidance on image extension or `hookAllowedHosts`. Timeouts and out-of-memory kills map to `resource-limit`.

## Tests
Real repositories and the fake driver. Prove that repository hooks go only to the sandbox, a global hook runs on the host and cannot see builder files, a tracked directory is reported, a hostile hook creates no host sentinel, a reformatting hook signals re-audit, an oversized message is rejected, and a networked `pre-push` fails clearly.
