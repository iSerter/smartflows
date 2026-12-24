# T06: Shared action guard and forms that keep user input

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T04`, `T05`
- **Owned Paths:** `web/src/state/actions.ts`, `web/src/state/actions.test.ts`, `web/src/api.ts`, `web/src/app/AppShell.tsx`, `web/src/features/home/HomeView.tsx`, `web/src/features/home/NewTaskSheet.tsx`, `web/src/features/clarify/ClarifySheet.tsx`, `web/src/features/workbench/TaskWorkspace.tsx`, `web/src/features/workbench/NextActionCard.tsx`, `web/src/features/workbench/sheets/AcknowledgeSheet.tsx`, `web/src/features/workbench/sheets/ApproveSheet.tsx`, `web/src/features/workbench/sheets/BatchPreviewBox.tsx`, `web/src/features/workbench/sheets/ConflictSheet.tsx`, `web/src/features/workbench/sheets/ImplementSheet.tsx`, `web/src/features/workbench/sheets/MasterSheet.tsx`, `web/src/features/workbench/sheets/ProposeSheet.tsx`, `web/src/features/workbench/sheets/ReviewSheet.tsx`, `web/src/model/taskPresentation.ts`, `web/src/model/taskPresentation.test.ts`, `web/src/model/formDefaults.ts`, `web/src/model/formDefaults.test.ts`, `web/e2e/start-and-duplicates.e2e.ts`, `web/e2e/forms.e2e.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run web/src`
  - `pnpm test:browser web/e2e/start-and-duplicates.e2e.ts web/e2e/forms.e2e.ts web/e2e/isolation.e2e.ts`

---

## Goal

A click reacts at once and cannot start the same work twice. Background updates never change what the user has typed or selected.

Master Plan sections: "Action Guard and Click Feedback", "Activity Token Against Accidental Duplicates" (client part), "Forms That Keep User Input".

## Action guard

- `web/src/state/actions.ts` provides `useTaskAction()`. Keep the map of running actions in a plain class or functions, so it can be tested without React.
- Use it for every caller of `triggerTaskAction` and `submitClarificationsApi`: `AppShell` (start, resolve, undo), `TaskWorkspace` (all actions and both undo paths), `NewTaskSheet` and `ClarifySheet`.
- Send the token on screen as `expectedActivity` with every action that starts agents or checks. This includes `approve` with `split`, a conflict merge and clarify with `continuePlan`. The token must be the one of the data the user saw, not one fetched after the click.
- `NewTaskSheet` uses the token from the `POST /api/tasks` answer when it starts planning. If the task was created but the start failed, a retry must not try to create it again.
- A button stays busy until the request and the following refetch are done.
- Handle `STALE_ACTIVITY`, `ALREADY_RUNNING` and `COMMAND_CONFLICT` as described in the plan. Never retry a start automatically. The sheet stays open with its input on any failure.
- An undo that fails shows an error.
- `deriveNextAction` shows "Watch live" instead of "Resolve conflict" while a conflict merge is active. Its order is otherwise unchanged.

## Forms

- `NewTaskSheet`, `ReviewSheet` and `ClarifySheet` read defaults once when they open. Later data only fills fields the user has not touched. `ClarifySheet` adds new questions by ID.
- Check `ProposeSheet`, `MasterSheet` and `ImplementSheet` for the same kind of reset effect, and fix what you find.
- `ApproveSheet` clears its acknowledgements each time it opens.
- A selected agent that disappears from the config is marked, and the selection stays.
- `NewTaskSheet`, `BatchPreviewBox` and `ImplementSheet` read previews through the preview query of T05. A preview counts only for the exact parameters on screen. Keep the debounce and the client estimate.

## Tests

- Unit tests: the synchronous guard, release after success and failure, the reaction to each error code, and the rules for touched fields.
- Change every `it.fails` in the two owned browser files to `it`, and complete each `it.todo`. All rows for 3.1, 3.2 and 3.6 must be real tests.

## Acceptance criteria

- A double click and a click in a stale second tab give exactly 2 proposals.
- Home, sidebar and task page show a started run within 1 second and follow it to the end without a reload.
- A chosen `plan-deep` survives changes to other tasks.
