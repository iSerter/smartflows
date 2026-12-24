# T10: Documentation and acceptance of the complete live state

- **Wave:** 4
- **Depends On:** `T01`, `T06`, `T07`, `T08`, `T09`
- **Owned Paths:** `README.md`, `docs/dev-guide/architecture.md`, `web/e2e/idle.e2e.ts`
- **Verification Commands:**
  - `pnpm typecheck && pnpm test && pnpm build`
  - `pnpm test:browser && pnpm test:browser && pnpm test:browser`

---

## Goal

Document the new behavior, and check the result of all parallel subtasks together.

Master Plan sections: "Order of Work" (step 7), "Final Checks", "Browser Test Setup".

## Documentation

Describe the code as it was built, not as it was planned.

- **`docs/dev-guide/architecture.md`:**
  - the event types, what each one refetches, and that events never carry state
  - why GitHub sync ignores the new types
  - operations, the activity token and the start handshake
  - the file watcher with its allowlist, lifetime and fallback
  - the query cache, `sync.ts` and the shared worker with its fallback
- **`README.md`:** the test commands, how to install Chromium or select an installed Chrome, and `pnpm test:browser` as a required step before a release, because the repository has no CI workflow.

## Acceptance checks

- Search `web/e2e/` for `it.fails`, `it.todo`, `skip` and `only`. None may remain. Every row of the table in "Browser Tests" needs a real test.
- Add `web/e2e/idle.e2e.ts`: three repositories and an open, idle page, where the server gets no repeated task requests after the first load. Keep the automated wait short, about 20 seconds. Register the third repository through the API.
- Do the full five-minute idle check once, and report the request count.
- The browser suite passes three times in a row.
- List the two manual checks in "Final Checks": 10 tabs in Safari and Firefox, and 10 tabs over plain HTTP on a Tailscale or LAN address. Do them if the environment allows it. Otherwise report them clearly as **not done**, so the user can do them.

## If a check fails

Do not weaken a test or add a retry. Report the failing check with its output and the subtask that owns the code. Fix it only if the cause is in an owned file.

## Acceptance criteria

- All commands pass, and the report separates checks that were run from those that were not.
- The documentation names only files, options and events that exist.
