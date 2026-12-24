# T04: Operation tracker, activity token, start handshake and background split

- **Wave:** 2
- **Depends On:** `T01`, `T03`
- **Owned Paths:** `src/server/**`, `src/engine/workflows.ts`, `src/engine/engine.test.ts`, `src/engine/engineEvents.test.ts`, `src/engine/worktreeFacade.test.ts`, `src/github/intake.ts`, `src/github/intake.test.ts`, `src/github/manager.ts`, `src/github/manager.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/server src/github`
  - `pnpm exec vitest run src/engine/engine.test.ts src/engine/engineEvents.test.ts src/engine/worktreeFacade.test.ts`

---

## Goal

The server knows about accepted work from the first moment, and refuses an accidental second start. This protects paid work, so it is kept apart from T03.

Master Plan sections: "Operation Tracker for Accepted Work", "Activity Token Against Accidental Duplicates", "Start Handshake for Queued Actions", "Approve and Split". Decisions D01 and D02.

## Operations and token

- Create `src/server/operations.ts` with the interface in the plan, plus the token and decoration helpers.
- Use `start` for every long action listed in the plan, also with `wait: true`. `end` runs in a `finally` and is safe to call twice.
- Read the task status first. `start` then builds the token, compares it and records the operation with **no `await` in between**.
- A second active `plan` for a task gives `409 ALREADY_RUNNING`, with or without a token. Clarify and continue counts as `plan`. If both problems apply, either 409 is fine, but nothing may start.
- The token uses exactly the inputs listed in the plan. Brief text and notes must not change it. The operation count per task survives the end of an operation.
- Decorate only in `GET /api/tasks`, `GET /api/tasks/:slug` and `POST /api/tasks`, with the badge rules in the plan. Do not mutate the object from the engine. `engine.getTaskStatus` stays undecorated.
- Use the slug as the engine cleans it, so two spellings of one task share an operation.

## Routes

- `expectedActivity` is an optional string. Add it to `TargetSchema`, and take it out in `parseAction` so it never reaches engine options. In `app.ts`, read it from the action body and the clarify body.
- Clarify and continue checks the token and records the operation before it saves the answers.
- Queued actions, including `implement` and `check`, use one shared handshake with the three results in the plan. Make the 3 second limit injectable for tests.
- The existing `unrecorded` results of `implement` and `check` count as a failure: an HTTP error before the answer, an `ERROR` event after it.
- After the answer, end the operation first and then send the `ERROR` event.
- `approve` with `split: true` and without `wait` follows the three steps in "Approve and Split". Any other `approve` stays as today.

## Engine and GitHub intake

- Long engine methods accept an optional `onStarted`, called once when the first lease is registered. `runPlanBatch` passes it to its first phase, which is the clarify check or the proposals. Worktree delegates forward it.
- An error thrown by `onStarted` must not break the run.
- `IntakeWorker` gets an optional `trackOperation` that uses `track`, passed in through `GithubPollerManager`. It wraps the whole `runPlanBatch` call.

## Tests

The "Operations", "Token", "Handshake" and "Unchanged behavior" items of "Engine and Server Tests". Also cover the server rows of "Edge Cases & Failure Modes", from two tabs clicking at once to a task cancelled while agents stop.

## Acceptance criteria

- Two simultaneous requests with one token start one run.
- A deliberate second `propose` with a fresh token works.
- The first `GET` after `queued` shows the running task, and it stays running between proposals and cross-reviews.
- An early failure gives one HTTP error and no `ERROR` event.
- Engine badges, GitHub gate syncs and CLI calls without a token behave as before.
