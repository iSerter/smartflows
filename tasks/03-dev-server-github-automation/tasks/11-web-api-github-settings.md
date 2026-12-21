# T19: Web API client additions and GitHub Settings tab

- **Wave:** 1
- **Depends On:** `T01`, `T02`
- **Owned Paths:** `web/src/api.ts`, `web/src/features/settings/GitHubTab.tsx`, `web/src/features/settings/SettingsView.tsx`, `web/src/model/settingsModel.ts`, `web/src/model/settingsModel.test.ts`, `web/src/lib/router.ts`, `web/src/lib/router.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run web/src/model/settingsModel.test.ts web/src/lib/router.test.ts`
  - `pnpm build:web`

---

## Goal
The web-side data layer and Settings UI for GitHub automation (§3.1 Settings UI, §3.8 Web UI). It is built against the T02 wire types and T01 config shape.

## `web/src/api.ts`
- Add `fetchAlerts(projectId, { refresh?, signal? }): Promise<AlertsResponseWire>`, which calls `GET /api/alerts?projectId=&refresh=1`.
- Add `fetchGithubStatus(projectId, signal): Promise<GithubStatusWire>`, which calls `GET /api/github/status?projectId=`.
- Add `retryGithubSync(projectId, slug)`, which calls `POST /api/github/tasks/:slug/sync?projectId=`.
- Add `removeGithubTask(projectId, slug)`, which calls `DELETE /api/github/tasks/:slug?projectId=`.
- Optionally add a `usage` option to `fetchDoctor`, keeping the existing call signature compatible.
- Add `origin?: TaskOriginWire` (type-imported from `src/schemas/wireTypes`) to the task summary and detail types if they are declared here.
- **`PUT /api/config` 400 handling.** Surface `{ issues: [{ path, message }] }` as a typed `ConfigValidationError`, so the tab can show inline errors.

## Router and settings model
- **`web/src/lib/router.ts`:** add `'github'` to `SettingsTabId` and `VALID_SETTINGS_TABS`. `formatRoute` and the parser accept `tab=github`.
- **`web/src/model/settingsModel.ts`:** add `github` slot accessors over `rawDraft`: `getGithubDraft(raw)` returns the effective defaults merged with the raw partial, and `setGithubField(raw, path, value)` writes only into `raw.github`, preserving unknown keys. Also add `validateGithubDraft(draft)`, a client-side mirror of the T01 rules for instant feedback. Import it from `src/schemas/githubSafety.ts` if web tsconfig allows a type-safe import of pure code; otherwise duplicate minimal rules and note it.
- **`SettingsView.tsx`:** register `{ id:'github', label:'GitHub', component: GitHubTab }` in `TABS`.

## `web/src/features/settings/GitHubTab.tsx`
Controls:
- An enable toggle.
- `repo`, with a placeholder "auto-detected from origin".
- `allowedActors` as a tag input, with the ToS note: "List only the subscription owner. SmartFlows runs agents on your personal subscription."
- A `requireAllowlistedAuthor` toggle.
- `pollerHosts` as a tag input. The hint "this host: <hostname>" comes from `fetchGithubStatus`/doctor when available, rendered locally only.
- `maxIntakesPerHour` and `maxConcurrentIssueTasks` as numbers.
- Trigger label and slash command (each nullable), `branchPrefix`, `baseBranch`, a `createDraftPr` toggle, and `preset`.
- `workbenchBaseUrl`, with a live deep-link preview `<base>/#/p/<projectId>/t/gh-123-example`.

Behaviour:
- Inline errors come from both client validation and the server 400 path.
- Save goes through the existing settings save flow (`rawDraft` / `JsonTab`).
- Use the existing `web/src/ui` primitives. No new dependencies.

## Tests
- `settingsModel` round-trips `raw.github`, and setting a field leaves other raw keys untouched.
- Client validation flags empty actors when enabled.
- The router parses and formats `tab=github` and still rejects unknown tabs.
