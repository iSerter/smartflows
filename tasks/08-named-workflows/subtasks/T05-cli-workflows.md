# T05: CLI: workflow commands, --workflow, and previews with the task's config

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T03`, `T04`
- **Owned Paths:** `src/cli/**`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test --maxWorkers=4 --minWorkers=1`

---

# T05: CLI

This is subtask 5 of the Master Plan.

## Read in the Master Plan

- `### CLI`
- `### The precedence rule` (old `preset` inputs, and the hint when following and naming differ)
- `### Engine accessors and one configuration per command`
- `## Security & Policy Guardrails` (`--yes`)

## Deliverables

### 1. New commands and options

Implement every row of the table in `### CLI`:

- `workflows [--json]` prints the catalog from `describeWorkflows`.
- `new <slug> --workflow <name>`. `--preset` stays as an alias through `choiceFromLegacyPreset`. Two different values are an error.
- `workflow <slug>` shows the workflow. `workflow <slug> <name>` and `--follow-project` show the effects and ask. Without a terminal, the command needs `--yes`.
- `init` and `install --init` validate `--preset` before writing anything. Help lists all four presets.
- `status` shows the workflow and any problem with it, with the valid names.

If a named workflow is also the current default and the two results differ, say so in `new` and `workflow`.

A larger group of commands fits better in its own file, for example `src/cli/workflowCommands.ts`, following `implementCommands.ts`.

### 2. The task's config everywhere

- Replace `loadProjectConfig(repoRoot).effective` in the task commands of `bin.ts` (`plan`, `propose`, `review`, `master`, `split`, `run` and the rest) and `getProjectConfig()` in `implementCommands.ts` with `requireTaskConfig(slug)` for previews and early refusals. Use `getTaskConfig` only for reading.
- Keep the project config for project settings such as the server address and `tasksDir`.
- Pass `detections` from the cached `registry.detectAll()` and `skipClarify` to `previewBatchCost`.

### 3. Preview and change through a running server

Without `--direct`, use the running server, like the other delegated commands in `serverClient.ts`. T06 builds these routes in parallel. The contract is:

| Route | Body | Answer |
| --- | --- | --- |
| `POST /api/tasks/:slug/workflow/preview` | target fields, `workflow: string \| null` | `{ ok, preview: WorkflowChangePreviewWire }` |
| `POST /api/tasks/:slug/actions/set-workflow` | target fields, `workflow: string \| null`, `token`, `expectedActivity?` | `{ ok, state, activity }` |

The target fields are `projectId` and `repoRoot`, as in the other action bodies. A refused change is 409, and an unknown name is 400 with the code `UNKNOWN_WORKFLOW` and `validNames`. With `--direct`, call `previewTaskWorkflow` and `setTaskWorkflow`.

## Boundaries

- `--yes` confirms run counts and workflow changes. It never gives the consent for local builds.
- Do not edit `src/server/` or `.agents/skills/smartflows/SKILL.md`. The skill file is updated by hand after T10, so an outdated one is expected.

## Tests

- the `plan-deep` proof through the CLI: `new --workflow plan-deep`, then `plan`, in a `plan-standard` project
- an unknown name leaves no folder and lists the valid names
- `--preset` equal to the default stores no workflow; another preset stores its name; conflicting `--preset` and `--workflow` fail
- the preview of each task command uses the task's config
- `workflow` without a terminal and without `--yes` changes nothing
- a stale token shows the new effects instead of writing
- delegation to a server (with a fake server for the contract above) and `--direct`
- `init --preset nonsense` writes nothing

## Acceptance criteria

- No task command uses the project's config for a run count or a refusal.
- CLI help describes the new commands and options.
- Typecheck and all unit tests pass.
