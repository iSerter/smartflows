# T02: Browser test harness with tests that reproduce the confirmed bugs

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `vitest.browser.config.ts`, `web/e2e/**`, `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `.gitignore`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test`
  - `pnpm test:browser`

---

## Goal

Run the real server and the built UI in a real browser, and prove each confirmed bug before it is fixed.

Master Plan sections: "Browser Test Setup", "Browser Tests". Brief: section 3.

## Setup

- Add `playwright` as a dev dependency, the library and not `@playwright/test`.
- `vitest.browser.config.ts` includes `web/e2e/**/*.e2e.ts`. Add it to the `include` of the root `tsconfig.json`.
- `pnpm test:browser` builds the web bundle first, then runs Vitest with this config. File arguments after the command must reach Vitest. It is not part of `pnpm test` or `prepublishOnly`.
- `web/e2e/tsconfig.json` is added to `pnpm typecheck`.
- One environment variable selects an installed Chrome. Without any browser, the run fails with a message that names `pnpm exec playwright install chromium` and the variable. It must not skip silently.

## Harness (`web/e2e/harness.ts`)

**Check first:** the `FakeProvider` interface in `@iserter/cli-agents`. Existing uses are in `src/engine/worktreeFacade.test.ts` and `src/engine/implementation/testing/engineKit.ts`.

- Create a temporary directory with two Git repositories and a home directory. Start `startSmartFlowsServer` on port 0.
- Always pass `homeDir` and set `SMARTFLOWS_HOME` to the temporary directory. Stop if the resolved path is the real `~/.smartflows`.
- Use fakes for every provider. A wrapper holds each run until the test releases it, and can make a run fail.
- Pass extra server options through, because later subtasks add some.
- Provide helpers to sign in, open several tabs in one browser context, delay or fail a route, block events, count provider runs and count open `/api/events` connections.
- Clean up browser, server and files after every test, also after a failure.

## Test files

Each file belongs to a later subtask, so keep these names and contents. Cover every row of the table in "Browser Tests".

| File | Rows | Fixed in |
|---|---|---|
| `isolation.e2e.ts` | 3.3 (both rows), 3.8 | T05 |
| `failures.e2e.ts` | 3.4 | T05 |
| `start-and-duplicates.e2e.ts` | 3.1 and 3.2 (all rows) | T06 |
| `forms.e2e.ts` | 3.6 | T06 |
| `external-changes.e2e.ts` | 3.5, Drafts | T08 |
| `shared-stream.e2e.ts` | 3.7, CSP | T09 |

Add `smoke.e2e.ts`, a normal passing test that signs in, opens Home and opens a task.

## Expected failures

- Mark a test that fails today with `it.fails`, so the suite stays green. The subtask that fixes the bug changes it to `it`.
- `it.fails` also accepts a broken setup. Put the setup in hooks, whose errors are not inverted. Run each test once as plain `it` and confirm that it fails at the assertion about the bug. List the observed failures in your report.
- A row that cannot be written yet, such as the worker under the CSP or the watcher switched off, becomes `it.todo` with a precise title.
- Do not use fixed sleeps to wait for state. Use the held runs and polling assertions with a limit.

## Acceptance criteria

- `pnpm test:browser` passes, with every confirmed bug present as `it.fails` or `it.todo`.
- No test uses tokens or a real agent CLI, or reads or writes `~/.smartflows`.
- `pnpm test` does not run the browser tests.
