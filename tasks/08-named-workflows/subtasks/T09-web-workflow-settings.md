# T09: Web Settings: Workflows tab, scoped implementation settings and GitHub mapping

- **Wave:** 5
- **Depends On:** `T01`, `T06`, `T08`
- **Owned Paths:** `web/src/features/settings/**`, `web/src/model/settingsModel.ts`, `web/src/model/settingsModel.test.ts`, `web/src/model/workflowSettings.ts`, `web/src/model/workflowSettings.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test --maxWorkers=4 --minWorkers=1`

---

# T09: Web Settings

This is subtask 9 of the Master Plan.

## Read in the Master Plan

- `### Web UI` (**Settings**)
- `### Configuration schema and workflow contents`
- `### The precedence rule`
- `### Validation and the workflow catalog`

## Deliverables

### 1. Workflows tab

Add `WorkflowsTab.tsx` and register it in `SettingsView.tsx` for the tab id `workflows`, which T08 has added.

- List, add, duplicate, edit, rename, remove and set as default. Built-in presets can be duplicated and set as default, but not edited.
- Show the source of each slot: preset, project or workflow. Resetting a slot removes it from the workflow.
- Edit only what a workflow may contain. Reuse the existing planning, passes and agent editors where they fit.
- Broken entries stay visible with their reason, so that they can be repaired.

### 2. Config operations

Write them as pure functions (`web/src/model/workflowSettings.ts`) on the raw draft:

- **Set as default:** a built-in default writes `preset` and removes `defaultWorkflow`. A named one writes `defaultWorkflow`.
- **Rename:** updates `defaultWorkflow`, `github.workflow` and `github.workflowLabels` together.
- **Remove:** is blocked while one of these refers to the workflow, and names the references.
- **Names:** check the pattern, built-in names, `constructor`, `prototype` and duplicates before saving. Use `Object.hasOwn` for every lookup.

### 3. Affected tasks

- Rename and removal list the open tasks that use the name, and say that tasks are not rewritten.
- Changing the default lists the open tasks that follow the project, before saving.
- Take the tasks from the already loaded task list.

### 4. Existing tabs

- `ImplementationTab` gets `scope: 'project' | 'workflow'` and an issue prefix. In workflow scope, it hides the project-only cards and writes only `reviewWaves` for `integration`. A write of the whole `integration` slot would be refused by the strict schema.
- Project tabs mark a slot that the default workflow overrides.
- `findAgentReferences` also covers all workflows, with paths such as `workflows.bugfix.planning.proposals.agents`, so `AgentsTab` blocks removing an agent they need. A workflow that defines its own `agents` does not depend on the project's.
- `GitHubTab` gets a workflow select and an editor for the label mapping. It keeps an existing `github.preset` visible and writes `github.workflow` from then on, without leaving two different values.
- The header's "Project preset" becomes "Default workflow" and lists presets and project workflows.
- Server issues with a path under `workflows.<name>` appear at that workflow.

## Boundaries

- Do not change `web/src/lib/router.ts` or `web/src/api.ts`. If something is missing there, escalate.
- Keep `ConfigDraft` semantics: unsaved edits, changes on disk and the JSON tab work as before. Never drop unknown keys from the draft.
- Do not edit `web/e2e/` and do not run `pnpm test:browser`.

## Tests

- every config operation above, including a rename that touches all references and a blocked removal
- switching between a named and a built-in default leaves no stale key
- `ImplementationTab` in workflow scope: no project-only cards, and only `reviewWaves` in the written object
- slot sources for preset, project and workflow, and the mark for overridden project slots
- `findAgentReferences` across workflows
- every draft that these functions produce passes `RawSmartFlowsConfigSchema`
- the existing tests of `ImplementationTab` in project scope still pass

## Acceptance criteria

- A workflow can be created, used as default, renamed and removed without the JSON tab.
- Typecheck and all unit tests pass.
