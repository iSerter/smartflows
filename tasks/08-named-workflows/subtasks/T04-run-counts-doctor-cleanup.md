# T04: Real run counts, Doctor warnings per workflow, and startup sandbox cleanup

- **Wave:** 2
- **Depends On:** `T01`, `T02`
- **Owned Paths:** `src/engine/configLoader.ts`, `src/engine/configLoader.implementation.test.ts`, `src/engine/configLoader.workflows.test.ts`, `src/engine/previewBatchCost.test.ts`, `src/engine/alerts.ts`, `src/engine/alerts.test.ts`, `src/engine/clarifyGate.ts`, `src/engine/pairing.ts`, `src/engine/pairing.implementation.test.ts`, `src/engine/sandboxCleanup.ts`, `src/engine/sandboxCleanup.test.ts`, `src/server/app.ts`, `src/server/*.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test --maxWorkers=4 --minWorkers=1`

---

# T04: Run counts, Doctor and startup cleanup

This is subtask 4 of the Master Plan, together with the startup cleanup described in the same section.

## Read in the Master Plan

- `### Run counts, Doctor and startup cleanup`
- `### Validation and the workflow catalog`
- `## Verification Strategy` (first bullet of **Run counts, CLI, server and GitHub**)

## Deliverables

### 1. `previewBatchCost` (`src/engine/configLoader.ts`)

- It stays synchronous and gets the optional inputs `detections` (default `{}`) and `skipClarify`.
- `plan`, `propose` and `master` count with `resolveCallableAgentId`, `assignCrossReviewers` and `selectMasterPassReviewers` from `pairing.ts`, instead of the arithmetic of today. Resolve agents the same way as the engine does before it starts them, so that fallbacks count for the agent that really runs.
- `AgentUnavailableError` and `NoReviewerAvailableError` become notes. The preview never fails because of them.
- `skipClarify` removes the Clarify run. Its value comes from the helper in `src/engine/clarifyGate.ts`, which `runPlanBatch` already uses. Callers pass it in T05 and T06.
- `split`, `implement` and `check` keep their results, and `skipInitialSynthesis` still removes exactly the two synthesis turns.

### 2. Doctor and alerts

- Overall health is judged by the project's default, as today.
- Add a warning for each named workflow that is broken or whose agents cannot be called.
- Check sandbox readiness when the default or any named workflow builds, in `runDoctor` and in `collectAlertsForProject`. `sandbox` is project-only, so one registry is enough.
- Unknown GitHub targets already arrive through `githubSafetyIssues`. Make sure that the alert names the setting and lists the valid names.

### 3. Startup cleanup

- Create `src/engine/sandboxCleanup.ts` with a function that decides whether a project needs the cleanup. It is true if the project's default, a named workflow or an existing task's workflow builds, or if a task has implementation records (use the exported `hasRecords`).
- Use it in `reapSandboxes` in `src/server/app.ts` instead of `implementation.enabled`. A task that cannot be read must not stop the cleanup of the others.

## Boundaries

- T03 runs in the same wave and owns `workflows.ts`, `state.ts` and `engine.test.ts`. Do not edit them. In `src/server/app.ts`, change only the startup cleanup.
- Do not pass task configs or detections in the CLI or in `POST /preview`. T05 and T06 do that.

## Tests

- `src/engine/previewBatchCost.test.ts`: for each of the four presets, the previewed count of `plan` equals the number of fake agent starts when Clarify asks nothing
- the same comparison for `master` without revisions, and for `propose` with automatic reviews
- a missing reviewer or agent produces a note, not an exception
- `skipClarify` after answers for the current brief, and again counted after the brief changed
- Doctor: a broken named workflow gives a warning while the project stays healthy; a named workflow that builds triggers the sandbox check
- cleanup: each of the four reasons triggers it, and a project without any of them is skipped

## Acceptance criteria

- No separate reviewer arithmetic is left for `plan`, `propose` and `master`.
- Existing preview tests pass, or are changed only where the old count was wrong.
- Typecheck and all unit tests pass.
