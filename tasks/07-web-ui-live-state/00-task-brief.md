# Task Brief: Reliable Live State in the Web UI

## 1. Objective

The Web UI must always show the real state of a task. After any click, and after any change made elsewhere, the page updates by itself. The user never needs to refresh.

Fix the confirmed bugs below, fix the causes they share, and add browser tests so they do not come back.

## 2. Why

The user clicks a button and the page does not change until they refresh it. This was reproduced on 2026-12-24 with the UI built from `bfa070e`, a temporary repository and fake agents. It also costs quota: during the stale period the same button starts the work a second time.

## 3. Confirmed Bugs

Each of these was reproduced in Chrome.

### 3.1 The page stays stale after an action starts

"Start planning" returns `queued` at once, and the page refetches before the engine has registered the run. No later event triggers a refetch until the first agent finishes. For all that time the server says `RUNNING` and the page still offers "Start planning". With real agents this can take minutes.

- `web/src/state/liveEvents.ts:338`: only `task-updated`, `agent-run-finished` and `implementation-updated` cause a refetch. `agent-run-started` does not.
- `src/engine/workflows.ts`: no `task-updated` event is sent when a command registers its in-flight run.
- All queued actions use the same path in `src/server/app.ts` or `implementationRoutes.ts`, so check each one: plan, propose, review, master, split, merge conflict, clarify and continue, implement, check.
- The gap between proposals and cross-reviews inside one plan batch needs the same check.

### 3.2 A second click starts a second batch

Clicking "Start planning" again during the stale period started a second full batch: 4 proposals instead of 2. Parallel `propose` runs are allowed on purpose, so the fix must not forbid those. It must prevent an accidental duplicate, including from a second tab.

### 3.3 Another task's or repository's data is shown

- Opening task B while A is on screen shows A's status and buttons under B's URL until B has loaded. Actions use B's slug, so the user can act on B while looking at A (`web/src/state/taskDetail.ts:72`).
- If loading B fails, A stays on screen and no error appears (`TaskWorkspace.tsx:644` shows an error only when there is no detail at all).
- Switching repositories shows the previous repository's tasks under the new name until the list has loaded.

### 3.4 A failed task list looks like an empty repository

When `/api/tasks` fails, Home says "Create your first planning task" and shows no error. `AppShell` does not pass `projectData.error` or `projectData.loading` to `HomeView`.

### 3.5 Changes made outside the page do not appear

- Editing `00-task-brief.md` on disk changes nothing in the open page, not even when the window gets focus. Editing plans in an IDE is a supported workflow.
- A note added elsewhere does not appear, because `addHumanNote` (`workflows.ts:800`) sends no event.
- CLI commands that run with `--direct` have the same problem by design, because the server does not see their events. This one follows from the code and was not run.

### 3.6 The New Task form resets itself

Any background update replaces the `config` object, and the effect at `NewTaskSheet.tsx:54` then resets the preset and agents. A chosen `plan-deep` went back to `plan-standard` when an unrelated task changed.

### 3.7 The UI hangs with six open tabs

Each tab holds one `/api/events` connection, and browsers allow about six HTTP/1.1 connections per host. With six tabs, every other request hangs.

### 3.8 The loading bar never stops

Leaving a task while it is loading aborts the request without resetting `refreshing`. The bar in the top bar then stays on.

## 4. Suspected Bugs

Found by reading the code, not reproduced. Confirm each one before fixing it, and drop it if it is not real.

- `GET /api/tasks/:slug` answers every failure with 404 (`app.ts:610`). The UI then says "not found" and leaves the task, even for a temporary read error.
- Events sent between the first fetch and the first SSE connection are lost, because only a reconnect refetches (`liveEvents.ts:386`).
- A late `/api/runs` response can turn a finished run back into "running" (`mergeHydratedRuns`).
- "Undo" in toasts has no error handling, so a failed undo is silent (`AppShell.tsx:246`, `TaskWorkspace.tsx:384` and `:596`).
- A slow Doctor probe of the previous repository can overwrite the report of the current one (`SettingsView.tsx:105`).
- The server never removes entries from `liveRuns` (`app.ts:124`), so memory grows while it runs.

Also look for other cases of the same causes, mainly in the sheets, the Settings tabs and the GitHub and implementation views. Report what was found. Fix it here if it is about stale, wrong or missing state.

## 5. Requirements

- After a click, the control reacts at once and cannot start the same work twice by accident.
- When a run starts, changes phase, finishes, fails or is cancelled, Home, the sidebar and the task page show it within about 1 second.
- Changes on disk, from the CLI or from another tab appear within a few seconds, or at the latest when the window gets focus.
- The page never shows data of one task or repository under the name of another.
- Loading, empty and failed are three different, visible states. A failed load can be retried.
- A background update never discards what the user is typing or has selected, and never closes an open form.
- At least 10 tabs can be open at the same time.

## 6. Constraints

- Prefer one shared way to refetch over a separate fix in each component. The plan should compare a small extension of the current stores with a library such as TanStack Query, and give a reason for the choice.
- Server and engine changes are allowed where the cause is there, for example missing events.
- Keep the security model: session cookie, `Host` and `Origin` checks, CSP, and the rules in `web/src/guards.test.ts`.
- Keep the CAS protection of the brief and master plan editors, and the saved drafts.
- Do not poll in a way that keeps the machine busy. The server may watch several repositories.

## 7. Relevant Code

- State: `web/src/state/` (`liveEvents.ts`, `projectData.ts`, `taskDetail.ts`), `web/src/api.ts`
- Views: `web/src/app/AppShell.tsx`, `web/src/features/workbench/TaskWorkspace.tsx`, `web/src/features/home/`, `web/src/features/settings/`, `web/src/features/clarify/`
- Server: `src/server/app.ts`, `src/server/implementationRoutes.ts`, `src/schemas/wireTypes.ts`
- Engine: `src/engine/workflows.ts`, `src/engine/locks.ts`, `src/engine/implementation/service.ts`

## 8. Verification

- `pnpm typecheck && pnpm test && pnpm build` pass.
- Each bug in section 3 has a test that fails before the fix and passes after it.
- The repository has only `node` tests for the web code today. Add a small set of browser tests that run the real server and UI with `FakeProvider`, a temporary repository and a temporary home directory. They use no tokens and never touch `~/.smartflows`. The plan decides on the tool and whether they are part of `pnpm test`.
- Browser tests cover at least: starting a plan and following it to the end without a refresh, a double click, switching task and repository on a slow connection, a failed load, an edit on disk, and many open tabs.

## 9. Non-Goals

- A visual redesign or new features.
- Changes to planning, review, approval or implementation behavior.
- Support for remote or multi-user use.
