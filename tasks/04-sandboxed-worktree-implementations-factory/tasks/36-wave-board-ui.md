# T35: Wave Board, escalation banner and code findings UI

- **Wave:** 8
- **Depends On:** `T01`, `T02`, `T03`, `T14`, `T31`
- **Owned Paths:** `web/src/features/workbench/TaskDagView.tsx`, `web/src/features/workbench/WaveTaskCard.tsx`, `web/src/features/workbench/EscalationBanner.tsx`, `web/src/features/workbench/TaskWorkspace.tsx`, `web/src/features/workbench/ReaderCanvas.tsx`, `web/src/features/workbench/NextActionCard.tsx`, `web/src/features/workbench/LifecycleStepper.tsx`, `web/src/features/workbench/sheets/ImplementSheet.tsx`, `web/src/features/workbench/inspector/FindingsTab.tsx`, `web/src/features/home/HomeView.tsx`, `web/src/app/Sidebar.tsx`, `web/src/app/TopBar.tsx`, `web/src/model/docCatalog.ts`, `web/src/model/docCatalog.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run web/src`
  - `pnpm build:web`

---

## Goal
Let a human follow and steer a build at a glance. Keep logic in the T14 models and components thin.

## Wave Board (`TaskDagView`)
- Each card shows one status, check and audit results, pass badges and **one** primary action. Other actions sit in a menu: run task, re-run checks, view diff and findings, retry, rebuild fresh.
- Each wave header shows progress, its gate result and a run-wave action when allowed.
- With no implementation data, keep today's DAG content and spec links.
- Run-level controls: start, resume and stop. Keep stop clearly separate from cancelling the whole task.

## Starting a build
`ImplementSheet` shows minimum and worst-case runs, backend, dirty-path warnings and the `unsafe-local` warning, then confirms. Never start a build automatically after approval.

## Escalation and pauses
- `EscalationBanner` appears in `HomeView` and `TaskWorkspace` with evidence, affected plan sections and **Revise Master Plan**, which opens the existing master flow with the escalation included. Dismissal needs a rationale of at least 20 characters.
- Protected-path and baseline acknowledgements list exactly what is being accepted and need an explicit confirmation.
- `READY_TO_MERGE` shows branch, SHA and copyable merge commands.

## Findings
`FindingsTab` shows code ledger entries with `file:line` anchors linked to the task diff, marks unresolved anchors, and offers the new `plan_invalidated` filter. Reuse `DiffView`, and state clearly when a diff is truncated.

## Quality
- Handle `IMPLEMENTING` in the Sidebar, TopBar and Home running indicators.
- Use existing tokens and UI primitives, support light and dark themes, keyboard operation and visible focus, and never rely on colour alone.
- Render agent text as text or through the existing safe Markdown path.
- Respect `web/src/guards.test.ts`.

## Checks
Planning-only tasks must look the same as before. Verify loading, empty, error, paused and completed states manually in both themes.
