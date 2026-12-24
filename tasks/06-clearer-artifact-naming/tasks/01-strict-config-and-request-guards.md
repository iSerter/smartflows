# T01: Strict config, readable config errors and strict implementation request bodies

- **Wave:** 1
- **Depends On:** _None_
- **Owned Paths:** `src/schemas/config.ts`, `src/schemas/presets.ts`, `src/schemas/zodIssues.ts`, `src/schemas/*.test.ts`, `src/engine/configLoader.ts`, `src/engine/*.test.ts`, `src/server/app.ts`, `src/server/implementationRoutes.ts`, `src/server/*.test.ts`, `src/cli/**`, `web/src/api.ts`, `web/src/features/settings/**`, `web/src/model/settingsModel.ts`, `web/src/model/settingsModel.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test`

---

## Goal
Add the behavior guards before the renames start, while all names are still the old ones. The later rename tasks then only change names, and old names fail loudly as soon as they are replaced.

Master Plan sections: **Configuration keys and strictness** (strictness only, not the key table), **Readable configuration errors**, **Strict implementation request bodies**, **Config parity test**.

## Work
1. **Strict config.** Make every fixed-shape object in `src/schemas/config.ts` strict, including `EffectiveSmartFlowsConfigSchema`, `AgentConfigSchema`, `ReviewPassConfigSchema` and all GitHub objects.
   - Put `.strict()` on the object inside `TargetTasksSchema` before `.refine()`.
   - Apply it to base schemas, because `.partial()` and `.extend()` keep it.
   - Free-key maps (`agents`, `fallbacks`, `perWave`, `perTask`) stay open, but object values in them are strict.
   - Fix any preset or test config that carries unknown keys.
2. **Readable errors.** Follow the five numbered steps of the plan section.
   - Move `toIssues` from `implementationRoutes.ts` to `src/schemas/zodIssues.ts`.
   - `loadProjectConfig` has two paths that call `resolveEffectiveConfig` (file present and file absent). Cover both, and `saveProjectConfig`.
   - Keep the GitHub safety behavior of the loader and of save unchanged.
   - `GET /api/config` returns 400 with `issues`, in the shape `PUT` uses.
   - `SettingsView.loadConfigAndPresets` sets `serverIssues` on a caught `ConfigValidationError` and clears them after a successful load.
3. **Settings saves.** Make sure `settingsModel.ts` never writes transient keys that strict parsing would reject.
4. **Strict action bodies.** For `implement`, `check` and `ack-protected-paths`, merge the body schema with `TargetSchema`, make it strict and parse once. Strip `projectId`, `repoRoot` and `wait` before passing options to the engine. `stop-implementation`, `dismiss-escalation` and `ack-baseline` keep their current non-strict parsing.
5. **Strict preview body.** Add `PreviewRequestSchema` with exactly the fields listed in the plan, but with the current names `taskId` and `action: 'suggest'`. Parse the whole body before resolving config. `loadImplementationPreview` receives validated options, not `unknown`. Check every `previewBatchApi` caller, because the browser serializes all its parameters, including `slug`.

## Edge cases
- A root-level issue has an empty path. Do not print a leading `: `.
- Broken JSON in implementation action bodies is still refused with 400.
- An unknown field must be refused before a lock is taken or a run starts.

## Tests and acceptance criteria
- The parity test runs from the config root, `unwrap` handles `ZodEffects`, each compared Zod object is asserted strict, and the expected object count is updated.
- An unknown key in `planning`, a misplaced top-level key and an unknown nested agent key each fail with the key name. The message starts with `Invalid configuration:` and is not JSON.
- `GET` and `PUT /api/config` both return `issues` for an invalid config.
- This repository's `smartflows.json` loads, and all presets resolve.
- An unknown field returns 400 on all three actions and starts no run. Bodies as sent by the current CLI and Web UI are accepted.
- A preview with an unknown field or unknown action returns 400. A body with `slug` is accepted.

## Out of scope
No renames of any kind.
