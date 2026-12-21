# T20: Web Home System health strip, Doctor cards, issue/PR pill, Workbench sync actions

- **Wave:** 2
- **Depends On:** `T02`, `T19`, `T01`
- **Owned Paths:** `web/src/features/home/HomeView.tsx`, `web/src/features/settings/DoctorTab.tsx`, `web/src/model/taskPresentation.ts`, `web/src/model/taskPresentation.test.ts`, `web/src/model/alertsModel.ts`, `web/src/model/alertsModel.test.ts`, `web/src/features/workbench/inspector/InfoTab.tsx`, `web/src/app/TopBar.tsx`, `web/src/state/projectData.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run web/src/model/alertsModel.test.ts web/src/model/taskPresentation.test.ts`
  - `pnpm build:web`

---

## Goal
The M4A/M4B UI surfaces in §3.8 Web UI.

## `web/src/model/alertsModel.ts` (new, pure)
- `sortAlerts(alerts)` sorts by severity and then by `id`.
- `summarizeAlerts(alerts)` returns `{ critical, warning, info }` counts.
- `alertPresentation(sev)` returns `{ tone, icon, label }`.
- `doctorLink(projectId)` returns `#/p/<id>/settings?tab=doctor`, built through `formatRoute`.

## `web/src/state/projectData.ts`
- Load alerts with `fetchAlerts(projectId)` in parallel with the existing loads. A failure must never block task rendering; show an empty strip and log.
- Refresh on a manual "Refresh" (`refresh: true`).
- Expose `alerts` and `criticalCount`.

## `HomeView.tsx`
- Show a "System health" strip above "Needs your attention". It is hidden or collapsed when there are no alerts and shows an "All systems healthy" mini-state.
- Each alert shows its title, detail, a copyable remediation, and a "View in Doctor" link.

## `TopBar.tsx`
Add the critical alert count to the existing attention count.

## `DoctorTab.tsx`
- Add `gh` to Host Binaries.
- Add a GitHub CLI card (installed, auth, account, repo, poller host match, effective safe).
- Add a Headless card (headless, D-Bus, systemd, linger).
- Show structured `alerts[]` with copy buttons for remediation.
- The data still comes from `/api/doctor`. Handle older payloads without these fields gracefully.

## `taskPresentation.ts`
- `originPill(task)` returns `{ label: 'Issue #n', href: issueUrl, prHref?: prUrl } | null`, guarded on `origin?.kind === 'github'`.
- Wire the pill into the task list and card rendering wherever the existing badges render. If that lives in HomeView, keep the change inside the owned files.

## `InfoTab.tsx`
For tasks with `origin`:
- Show the branch, the issue and PR links, `syncState` and `syncError`.
- **"Retry sync"** calls `retryGithubSync`.
- **"Remove worktree"** calls `removeGithubTask`. It asks for confirmation, explaining that the branch and PR are kept, and shows the server's dirty-refusal message.

## Tests
- `alertsModel`: ordering, counts, and the doctor link.
- `taskPresentation`: the origin pill is null without origin and correct with origin and a PR.
- Existing web tests still pass.
