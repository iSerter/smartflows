# T08: Web: New Task form, task page, attention list, change sheet and shared client additions

- **Wave:** 4
- **Depends On:** `T01`, `T06`
- **Owned Paths:** `web/src/api.ts`, `web/src/App.tsx`, `web/src/lib/router.ts`, `web/src/lib/router.test.ts`, `web/src/app/**`, `web/src/features/home/**`, `web/src/features/clarify/**`, `web/src/features/runs/**`, `web/src/features/workbench/**`, `web/src/model/**`, `web/src/state/**`, `web/src/ui/**`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test --maxWorkers=4 --minWorkers=1`

---

# T08: Web tasks and shared client additions

This is subtask 8 of the Master Plan. It owns every addition to `router.ts` and `api.ts`, including those that only Settings (T09) uses.

## Read in the Master Plan

- `### Web UI` (**New Task form** and **Task page**)
- `### Missing workflow state and recovery`
- `### Changing the workflow of a task`
- `### Subtasks and order` (bullet on subtask 8)

## Deliverables

### 1. Shared client files

- `web/src/lib/router.ts`: add the settings tab id `workflows` to the type and to `VALID_SETTINGS_TABS`. Until T09 lands, it opens Settings without a section.
- `web/src/api.ts`: add types and helpers for the catalog in the config answer, `workflow` in task list and detail, `workflowIssue` in the task state, creating a task with `workflow`, previewing with `workflow`, and previewing and setting a task's workflow. Use the types from `wireTypes.ts`. Surface `UNKNOWN_WORKFLOW` with its valid names.

### 2. New Task form (`NewTaskSheet.tsx`)

- A select labelled "Workflow" shows "Project default (name)" first and preselected, then project workflows, then built-in presets. Unavailable entries are disabled and show their reason.
- A read-only summary from the catalog shows what will run. If a named workflow is also the default and the results differ, say so.
- Remove the agent picker, `reviewsPerPlan` and the client's own run arithmetic that contradicts the server preview.
- Create the task with `workflow` (name or `null`), and start planning with an **empty** payload, exactly like the task page.
- Keep the retry behavior: a task that exists already is not created again when only the start failed.
- `AgentPicker` stays for the Propose sheet.

### 3. Task page and list

- `InfoTab` shows the workflow, any issue, and a "Change" button. Disable it with a reason when a change is not possible.
- The new `ChangeWorkflowSheet` lists the catalog, shows the effects of the server preview first, and submits through `useTaskAction` with the token. After a stale token, load and show the new effects and ask again.
- `HomeView` shows the workflow name instead of `manifest.preset`.

### 4. Attention and next action (`web/src/model/taskPresentation.ts`)

- `needsAttention(state)` replaces the direct badge lookup in `HomeView`, `Sidebar` and `AppShell`. Tasks with a workflow issue appear under "Needs your attention" with a "Missing workflow" pill. A task with a live run is not listed because of the issue.
- `deriveNextAction` gets one branch directly after the closed tasks and before `CONFLICT`. It applies only if `inFlightRuns` is empty and the badge is neither `RUNNING` nor `IMPLEMENTING`.
- The branch offers `change-workflow`, or `restore-workflow` when `canChange` is false, which opens Settings → Workflows. Handle both kinds in `TaskWorkspace`.
- Do not reorder the existing priorities. The order tests in `taskPresentation.test.ts` pass **unchanged**; only add tests.

### 5. The `plan` lease

The UI does not count the `plan` lease as an agent run, in the number of runs on the next-action card, the runs dock and the runs panel. For the question whether a run is live, it still counts.

## Boundaries

- Only `web/src/state/sync.ts` decides on refetches. Starts go through the guard in `actions.ts`.
- Respect `web/src/guards.test.ts`: no value imports from the engine and no new `localStorage` keys.
- Do not edit `web/src/features/settings/` or `web/e2e/`. The label in `forms.e2e.ts` changes in T10. Do not run `pnpm test:browser`.

## Tests

- `deriveNextAction` with a workflow issue: closed task, live run, only a `plan` lease, conflict, and started implementation
- `needsAttention` for each case
- the number of runs with and without a `plan` lease
- the router accepts `tab=workflows`
- the model of the form: order of entries, preselection, disabled entries, and the values that are sent. Put the logic into a model file such as `web/src/model/workflowModel.ts`, so that it can be tested without a browser.

## Acceptance criteria

- The form and the task page send the same start request.
- `router.ts` and `api.ts` contain everything that T09 needs.
- Typecheck and all unit tests pass.
