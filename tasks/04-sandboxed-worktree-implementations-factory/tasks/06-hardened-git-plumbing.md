# T06: Hardened git plumbing, build trees and checkpoint refs

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `src/engine/implementation/gitPlumbing.ts`, `src/engine/implementation/gitPlumbing.test.ts`, `src/engine/implementation/buildTrees.ts`, `src/engine/implementation/buildTrees.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/gitPlumbing.test.ts src/engine/implementation/buildTrees.test.ts`

---

## Goal
Provide the only host-side git path that touches built code (*Git model*, *The host never executes builder-authored code*).

## `gitPlumbing.ts`
A runner compatible with `GitAsyncRunner`, using argument arrays only. Every call uses an explicit git directory, a private `GIT_INDEX_FILE`, `core.hooksPath` pointing at an empty directory, `core.fsmonitor=false` and an empty attribute source. Diffs add `--no-ext-diff --no-textconv`. Strip inherited `GIT_*` variables.

Export helpers for:
- resolving the common git directory (including linked worktrees), refs, trees and ancestry;
- `computeCodeTreeSha(tree, tasksDir)`, which removes `tasksDir`;
- raw `-z --no-renames` diff bytes and bounded patch text;
- listing tree paths;
- `mergeTreeWrite` with a typed conflict result;
- stable patch IDs;
- `commitTree` with `SmartFlows-Task`, `SmartFlows-Build` and `SmartFlows-Spec` trailers, honouring `commit.gpgSign` with `-S` and failing rather than producing an unsigned commit;
- parsing trailers in a commit range;
- compare-and-swap `updateRef(ref, new, old)` with a typed stale result;
- private refs `refs/smartflows/<slug>/<task>/build-NN`: create, list, delete;
- branch validation with `git check-ref-format`, and detecting whether a branch is checked out in any worktree;
- a minimum git version check (2.41, or the version recorded by T03).

## `buildTrees.ts`
- `materializeTree()` writes the owner file first, then creates a `0700` directory under `~/.smartflows/work/<repoId>/<runId>/` using `read-tree` and `checkout-index`. Use the `.owner-<runId>.json` format from `snapshots.ts`. Do not run `git worktree add`.
- `captureTree()` stages a build directory into a private index with the real git directory and returns a tree SHA. It ignores any guest `.git`, honours ignore rules, and never follows symlinks out of the tree.
- `cleanup()` is idempotent. Support per-run test roots.

## Tests
Use real temporary repositories. Prove that a hostile hook, `.gitattributes` filter and fsmonitor setting never create a sentinel file; the primary `HEAD`, index, stash and dirty files are unchanged; CAS detects a moved ref; a pruned tree can be rebuilt from its checkpoint; and trailers survive a round trip. Cover repos with no remote and with no commits.
