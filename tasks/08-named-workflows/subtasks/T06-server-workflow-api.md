# T06: Server API: catalog, task workflow, previews and the set-workflow route

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T03`, `T04`
- **Owned Paths:** `src/server/**`, `src/schemas/wireTypes.ts`, `src/schemas/wireTypes.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test --maxWorkers=4 --minWorkers=1`

---

# T06: Server API

This is subtask 6 of the Master Plan.

## Read in the Master Plan

- `### Server API`
- `### Changing the workflow of a task`
- `### Engine accessors and one configuration per command`
- `### The precedence rule` (old `preset` inputs)

## Deliverables

### 1. Config and tasks

- `GET` and `PUT /api/config` also return the catalog as `workflows: WorkflowCatalogEntryWire[]`.
- Task list and detail return `workflow: TaskWorkflowWire`.
- `POST /api/tasks` gets a strict body: `projectId`, `slug`, `briefContent`, `workflow` (name or `null`) and the alias `preset`. Two different values are refused.

### 2. `POST /api/tasks/:slug/preview`

- Extend `PreviewRequestSchema` with `workflow` (name or `null`). `preset` stays as an alias and accepts what `github.preset` and the old form send. Two different values are refused.
- A given value, including `null`, wins and must not touch the task, so it also works for a slug that does not exist yet. Without a value, use `requireTaskConfig(slug)`, and the project's config for `_new`.
- Pass cached `detections` and `skipClarify` to `previewBatchCost`.
- Replace the ad-hoc `resolveEffectiveConfig({ ...raw, preset })`.

### 3. Changing the workflow

T05 builds the CLI against this contract in parallel, so keep it exact:

| Route | Body | Answer |
| --- | --- | --- |
| `POST /api/tasks/:slug/workflow/preview` | target fields, `workflow: string \| null` | `{ ok, preview: WorkflowChangePreviewWire }` |
| `POST /api/tasks/:slug/actions/set-workflow` | target fields, `workflow: string \| null`, `token`, `expectedActivity?` | `{ ok, state, activity }` |

- The target fields are `projectId` and `repoRoot`, as in `TargetSchema`. Both bodies are strict.
- `set-workflow` is a dedicated route that is registered before the general `/actions/:action` route, because short actions bypass `TaskOperations`.
- It checks `expectedActivity` and refuses while any operation of the task is active. Record it as an operation while it runs, so that two requests cannot both win. Keep `start` free of `await`.

### 4. Operations and errors

- `TaskOperations.token` includes `manifest.workflow`.
- `UnknownWorkflowError` maps to 400 with the code `UNKNOWN_WORKFLOW` and `validNames`. `WorkflowUnavailableError` maps to 400 with its reason. `WorkflowChangeRefusedError` maps to 409. Put this into `errorResponse`.

### 5. Implementation routes

`refuseEarly` and `loadImplementationPreview` use `requireTaskConfig`. Stop, dismiss, details and diff stay usable with a missing workflow.

## Boundaries

- SSE events only say what to load again. Do not put workflow data into them.
- Do not edit `src/cli/`, `src/github/` or `web/`.

## Tests

- the `plan-deep` proof through `POST /api/tasks` and `plan`
- the request sequence of the form (create with `workflow`, then `plan` with an empty payload) and of the task page starts the same runs, also after a Clarify pause
- an unknown name: 400, `UNKNOWN_WORKFLOW`, valid names, and no folder
- preview: a given workflow, `null`, the alias, two different values, no value, and `_new`
- `set-workflow`: success, stale token, stale `expectedActivity`, an active operation, and a started implementation
- list and detail of a task with a missing workflow
- the catalog contains an unavailable workflow with its reason

## Acceptance criteria

- Unknown fields in the new bodies are refused.
- Requests of the current web client keep working until T08 changes it.
- Typecheck and all unit tests pass.
