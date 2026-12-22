# T14: Web API client and pure UI models for implementation

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `web/src/api.ts`, `web/src/model/taskPresentation.ts`, `web/src/model/taskPresentation.test.ts`, `web/src/model/findings.ts`, `web/src/model/findings.test.ts`, `web/src/model/implementationModel.ts`, `web/src/model/implementationModel.test.ts`, `web/src/model/settingsModel.ts`, `web/src/model/settingsModel.test.ts`, `web/src/state/liveEvents.ts`, `web/src/state/liveEvents.test.ts`, `web/src/lib/router.ts`, `web/src/lib/router.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run web/src/model web/src/state web/src/lib`

---

## Goal
Put all browser-side logic in pure, tested modules before components change. Import only types from `wireTypes.ts` on the shared side, plus existing browser-safe schema imports.

## API client
- Optional `implementation` on the task state DTO.
- Preview actions `implement` and `check`, with `wave`, `taskId` and `builder` inputs.
- `fetchImplementation(slug)` for `GET /api/tasks/:slug/implementation`, and `fetchImplementationDiff(slug, taskId)` for `/implementation/diff?task=T01`, including its truncated flag.
- Task actions keep using `triggerTaskAction`.

## Presentation
- Add the `implement` stage after `approved`. Show it only when implementation is enabled or records exist, so planning-only tasks keep exactly today's five stages.
- `deriveNextAction()` covers all four badges. `IMPLEMENTING` means watch live. A pause gets a reason-specific title and one primary action. `PLAN_INVALIDATED` leads to **Revise Master Plan**. `READY_TO_MERGE` shows merge instructions. A completed split offers starting the build only when implementation is enabled.
- An `implement` lease must win over the generic in-flight branch. CONFLICT and clarification precedence stay as they are.
- Provide plain-language labels for every pause reason through an exhaustive `Record`.

## Other models
- `findings.ts`: `plan_invalidated` gets its own bucket and filter, `rejected_false_positive` is matched explicitly, and unknown values count as open rather than rejected. Carry an optional `file:line` anchor.
- `implementationModel.ts`: map wire state to Wave Board cards with one status, audit and check results, pass badges, one primary action and menu actions.
- `settingsModel.ts`: get, set and reset implementation slots with whole-slot semantics; include builder, override and reviewer IDs in agent references.
- `liveEvents.ts`: bind `implementation-updated` and trigger the coalesced refetch.
- Router: add the `implementation` settings tab.

## Tests
Every badge and reason, unchanged planning-only steppers, finding buckets, board action rules, slot editing, event refetch and tab routing.
