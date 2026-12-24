# T07: Move Settings, Doctor, GitHub, findings and subtask diff to the query cache

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T05`
- **Owned Paths:** `web/src/features/settings/**`, `web/src/features/workbench/inspector/FindingsTab.tsx`, `web/src/features/workbench/sheets/SubtaskDiffSheet.tsx`, `web/src/model/settingsModel.ts`, `web/src/model/settingsModel.test.ts`, `web/e2e/secondary-views.e2e.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run web/src`
  - `pnpm test:browser web/e2e/secondary-views.e2e.ts`

---

## Goal

The remaining views that fetch by hand use the shared cache, so they cannot show data of another task or repository or hide a failure.

Master Plan sections: "Additional Bugs With the Same Causes", "Keyed Query Cache", "Loading, Empty and Failed States", "Forms That Keep User Input" (Settings part).

Use the keys, fetchers and hooks from T05. Do not edit `web/src/state/`. Report a missing definition instead of fetching by hand.

## Changes

- **`SettingsView` and `DoctorTab`:** config and Doctor use their keys. A slow Doctor probe of one repository must not reach another. Doctor is not part of resync, so keep the button that runs it again, and show when a probe is running.
- **Settings draft:** adopt a changed `smartflows.json` if there are no unsaved edits. Otherwise keep the draft and show a banner that offers to reload or keep it. After the user's own save, the saved config is the new base and no banner appears. Compare by content, not by object identity. Put this decision in `settingsModel.ts` as a pure function.
- **Settings tabs:** `PlanningTab` and `ImplementationTab` copy saved values into local text through effects. Make sure a background update does not overwrite text the user is typing.
- **`GitHubTab`:** separate loading, failed and loaded states with **Retry**. Load errors are no longer swallowed.
- **`FindingsTab`:** the implementation query gives it separate states, without findings of the previous task.
- **`SubtaskDiffSheet`:** uses the diff query and refreshes while open. A refresh keeps the scroll position and the sheet. If it fails, the last diff stays under the banner from the plan.

There is no compare-and-swap for `smartflows.json`. Saving after "keep the draft" overwrites the file, as listed in "Explicit Non-Goals".

## Tests

- Unit tests for the Settings draft decision: no edits, unsaved edits, own save, equal content with a new identity.
- `web/e2e/secondary-views.e2e.ts`: a slow Doctor probe of A does not appear in B, a failed GitHub status shows an error and recovers with **Retry**, an open subtask diff updates after a change, and an unsaved Settings draft survives a config change. Send changes through the API or a window focus, because the file watcher arrives in T08.

## Acceptance criteria

- No component in the owned paths fetches in its own effect.
- Switching task or repository never shows the earlier data, not even for one render.
