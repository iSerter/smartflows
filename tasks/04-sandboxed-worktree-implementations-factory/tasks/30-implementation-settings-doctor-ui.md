# T36: Implementation settings tab and sandbox doctor section

- **Wave:** 5
- **Depends On:** `T01`, `T02`, `T03`, `T14`, `T26`
- **Owned Paths:** `web/src/features/settings/ImplementationTab.tsx`, `web/src/features/settings/SettingsView.tsx`, `web/src/features/settings/DoctorTab.tsx`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run web/src`
  - `pnpm build:web`

---

## Goal
Configure the factory and see whether this machine can run it.

## Implementation tab
- Add the tab to `SettingsView` using the `implementation` route from T14, next to the planning and passes tabs.
- Provide the enable toggle, builder agent, wave and task overrides, `autoRepairRounds`, checks, setup command and cache settings, ordered code and integration review passes, sandbox backend and limits, allowed hosts, branch prefix, hot files and `reviewWaves`.
- Edit raw config through the T14 helpers with whole-slot semantics. Show whether each slot comes from the preset or an override, and allow resetting a slot.
- Reuse the existing pass editing and reordering patterns from `PassesTab`. Do not edit that file; if a shared piece is needed, compose existing primitives.
- Keep advanced sandbox limits collapsed by default.
- Bubblewrap and RelayRunner appear as not available in this version. Selecting `unsafe-local` permission needs a clear warning that builder code would run on the host.
- Surface server validation errors next to the relevant field where possible. Preserve unsaved-change protection and unknown raw fields.

## Doctor tab
- Add a sandbox section with the selected backend, readiness and image state per backend, git version, per-provider login availability for building, disk usage and recently reaped resources.
- Each problem shows one concrete fix, such as `smartflows sandbox build` or the one-time macOS Claude Code token setup. Never display credential values or paths beyond what doctor reports.
- Handle an older report without the `sandbox` field.
- When implementation is disabled, present missing sandboxes as information, not an error.

## Quality
Use existing UI primitives and tokens, with labels, keyboard support and both themes. Respect `web/src/guards.test.ts`. Verify manually that toggling a preset, overriding only `checks` and resetting it produce the expected JSON in the JSON tab.
