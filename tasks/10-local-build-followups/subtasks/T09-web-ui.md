# T09: Web UI: settings, start dialog, live activity, findings and clean-up

- **Wave:** 4
- **Depends On:** `T01`, `T06`, `T07`, `T08`
- **Owned Paths:** `web/**`
- **Verification Commands:**
  - `pnpm test web/src`
  - `pnpm test:browser`

---

# T09: Web UI

This is work package **H**. Read `Start dialog and consent`, `Live activity and silence`, `Open findings and optional clean-up`, `HTTP and preview` and `Wire types`. The server and engine already deliver all data. Do not change `src/`.

## Deliverables
- **Types:** extend `BatchCostPreviewDto` in `web/src/api.ts` with the new preview fields and the `cleanup` parameter, matching `BatchCostPreview`.
- **Settings:** an editor for `implementation.finalChecks` in `ImplementationTab.tsx`, next to `checks`, and in the workflow override as far as `checks` is offered there. The help text says that these commands run only on the integrated result and must not depend on files created by `checks`. Label `multi-and-final` in `WorkflowsTab.tsx`.
- **Start dialog (`ImplementSheet.tsx`):** show place, branch, folder of the copies, run counts, builders with model, effort and source, longest chain and the measured check time (labelled as check time, not as a build estimate) **before** the consent text. "As configured" names the agent. Changing the builder still needs a new confirmation.
- **Workbench and Wave Board:** phase, agent and elapsed time of active subtasks and waves, the active builder, flaky checks as warnings, and a line that says where the work happens and that the checkout does not change. A subtask with activity does not read "ready".
- **Silence:** warn after 5 minutes without output that the agent may be thinking or the machine may have slept. Before showing the warning, `sync.ts` reloads once, so that stale data causes no false warning. Never stop anything.
- **Findings and manual work:** with `READY_TO_MERGE`, list `minorFindings` (with "may already be fixed") and `manualWork`. Show `manualWork` after the split as well. All of it is untrusted text and is rendered as text only.
- **Clean-up:** a button that opens the start dialog for a clean-up with its run counts and consent. It is offered only when the task is ready and the list is not empty. A stopped clean-up (`cleanup` in the state) shows as a warning next to the ready state, with reason, evidence and, for open protected paths, the acknowledge sheet for `W<N>`.
- Show `lastVerifiedCommitSha` when a landed clean-up left the task paused.

## Rules
- Only `web/src/state/sync.ts` decides on refetches, and SSE events carry no page state. Start buttons go through the guard in `web/src/state/actions.ts`.
- `web/src/guards.test.ts` limits imports, storage and rendering. `src/schemas/waves.ts` and `wireTypes.ts` may be used, engine modules may not.
- Elapsed times update in the page and cause no request.
- Existing hand-written state fixtures lack the new fields, so treat all of them as optional.

## Acceptance criteria
- Model tests for the new presentation logic (activity labels, silence threshold, builder source, clean-up availability) and for the single reload before the warning.
- Browser tests for the start dialog content, the clean-up button and its warning state, and that agent output causes no task reload.
- `pnpm typecheck` covers web, web tests and e2e.
