# T07: Exact path matcher and diff audit classes

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `src/engine/implementation/diffAudit.ts`, `src/engine/implementation/diffAudit.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/diffAudit.test.ts`

---

## Goal
Classify each changed path with an exact matcher. Do not reuse `doOwnedPathsOverlap`, which is deliberately coarse.

## Implementation
- `matchPathGlob(pattern, path)`: anchored, case-sensitive, POSIX separators. Support literals, `?`, `*` within one segment, `**` across segments, braces, and a trailing `/` meaning the subtree. Normalize a leading `./`. Reject absolute patterns and `..`.
- `parseRawDiff(bytes)`: parse `git diff --raw -z --no-renames` output, including modes and object IDs. A rename arrives as a delete plus an add.
- `auditDiff({ entries, task, config, trackedHooksDir, readSymlinkTarget, acknowledgements })` puts each path in the first matching class:
  1. **Forbidden:** `tasksDir`, any `.git` path segment, submodule mode `160000`, symlinks resolving outside the repository.
  2. **Protected:** `PROTECTED_PATH_GLOBS` plus any tracked hooks directory. Allowed only with exact ownership **and** a recorded acknowledgement for that path and task.
  3. **Owned:** matches `ownedPaths`.
  4. **Hot:** matches `integration.hotFiles`; allowed and flagged for serial landing.
  5. **Out of scope:** everything else.
- Return a `DiffAuditResult` with class lists, `ok`, the pause reason (`scope-violation` or `protected-path`) and a deterministic repair message listing paths in sorted order.
- Accept an explicit owned-path union for integration fix attempts.
- Keep the module pure; the caller supplies diff bytes and symlink targets.

## Tests
Table tests for globs, paths with spaces and newlines, renames, deletes, mode changes, escaping and internal symlinks, submodules, and class precedence. Include a protected file that is owned but not acknowledged, an owned hot file, and `**/package.json` matching at the root and in subdirectories.
