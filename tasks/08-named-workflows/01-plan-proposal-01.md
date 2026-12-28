# Plan Proposal P01: Named workflows and working task presets

**In one paragraph.** A task stores only a workflow name. One pure resolver turns `smartflows.json` plus that name into the existing `EffectiveSmartFlowsConfig`. The engine gets two separate accessors, `getProjectConfig()` and a per-task one, and the ambiguous `getConfig()` disappears, so the compiler points at every place that must decide between them. No name stored means "the project's default". That covers all existing tasks without a migration.

## 1. Problem & Constraints

### Root causes, checked in the code

| Symptom | Cause |
| --- | --- |
| A task's preset has no effect | `SmartFlowsEngine.getConfig()` (`src/engine/workflows.ts:402`) takes no task. 24 call sites in that file use it. |
| CLI run counts ignore the task | `plan`, `propose`, `review` and `master` in `src/cli/bin.ts` use `loadProjectConfig(repoRoot).effective`. |
| `--preset nonsense` creates an unreadable task | `createTask` casts and never validates. `TaskManifestSchema.preset` is a strict enum, so the next read fails. |
| The form and the task page start different runs | `NewTaskSheet.tsx` always sends its own `reviewsPerPlan` and `agents`. "Start planning" sends nothing. |
| The preview differs from the real task | `POST /preview` lays the preset over project overrides, but the engine ignores the preset. |
| The preview can count wrongly | `previewBatchCost` has its own reviewer arithmetic instead of `assignCrossReviewers`. It also counts Clarify when it was already answered. |

### Decisions already made by the human

- The chosen workflow wins for the process. The project supplies the repository facts.
- Workflows are read live, and the task stores only the name.
- The old `manifest.preset` is ignored.
- A task may change its workflow until its implementation starts, after a preview of the effects.

### Constraints

- An existing `version: 1` file and existing manifests keep working. Unknown keys are still refused.
- Zod and `schemas/smartflows.schema.json` stay in sync. State stays computed.
- Approval, local consent and the GitHub checks are not weakened. Subscriptions only.
- `smartflows.json`, `AGENTS.md` and `CLAUDE.md` are protected, and this plan changes none of them.

### Answers to the brief's questions

| Question | Answer |
| --- | --- |
| Which override wins? | Section 3.2 |
| What may a workflow contain? | Section 3.1 |
| Workflow edited, renamed or deleted? | Read live. A missing workflow blocks work with a clear message (section 3.4). |
| Change after creation? | Yes, until the first implementation run is recorded (section 3.5). |
| Existing tasks? | They have no `workflow` field, so they follow the project's default as today. |
| `preset` or `workflow`? | In the project, `preset` stays as the simple way to choose a built-in default. In the task, `workflow` replaces it. |

## 2. Existing Repo Primitives to Reuse

| Primitive | Use |
| --- | --- |
| `resolveEffectiveConfig` and `getPresetTemplate` (`src/schemas/presets.ts`) | Stay the only code that fills slots and defaults. The new code only prepares their input. |
| `computePreviewEffective` (`web/src/model/settingsModel.ts`) | The browser's mirror of the resolver. It takes the same prepared input. |
| `githubSafety.ts`, `subtaskSizing.ts` | Pattern for a pure module without imports that Node and the browser share. |
| `ConfigValidationError`, `toIssues`, `parseConfigIssues` | Readable errors with a path. |
| `evaluateTaskState` (synchronous) | Run once per config to show what a workflow change would do. |
| `withTaskLock`, `registerInFlightCommand`, `loadLiveRuns` | Atomic change of the name, and refusal while something runs. |
| `TaskOperations.token` | Refuses starts from a page that shows an older workflow. |
| Worktree delegates | They already read `smartflows.json` from the user's checkout through `configRoot`. |
| `assignCrossReviewers`, `selectMasterPassReviewers` | Real reviewer selection, now also for run counts. |
| `findAgentReferences`, `SettingsView` draft handling | Pattern for "used by" lists, and saving through the existing `PUT /api/config`. |
| Recursive parity test in `implementationConfig.test.ts` | Covers the new keys automatically. Its expected object count changes. |

## 3. Proposed Architecture & Data Flow

### 3.1 Configuration

```json
{
  "version": 1,
  "defaultWorkflow": "feature",
  "workflows": {
    "feature": { "extends": "full-factory", "description": "New features" },
    "bugfix": { "extends": "quick-build", "planning": { "masterReviewPasses": [] } }
  },
  "github": {
    "workflow": "bugfix",
    "workflowLabels": { "workflow:feature": "feature" }
  }
}
```

**Names.** `^[a-z0-9][a-z0-9-]{0,39}$`, and not the name of a built-in preset. Lookups use `Object.hasOwn`, because `constructor` matches the pattern.

**`extends`.** Required, and only a built-in preset. Workflows based on other workflows would need cycle checks and make renames harder. They can be added later without breaking files.

**`defaultWorkflow`.** Names an entry of `workflows`. To make a built-in preset the default, set `preset` as today. If both are present, `defaultWorkflow` wins. The settings UI writes only one of them.

| A workflow may contain | Project only |
| --- | --- |
| `description`, `agents`, `fallbacks` | `tasksDir`, `server`, `concurrency`, `git`, `safety`, `github` |
| All five `planning` slots | `implementation.sandbox` |
| `implementation.enabled`, `builder`, `checks`, `codeReviewPasses`, `integrationReviewPasses` | `implementation.setup`, `worktreeSetupCmd` |
| `implementation.integration.reviewWaves` | `integration.branchPrefix`, `integration.hotFiles` |

`sandbox` is excluded so that no workflow, and therefore no GitHub label, can move a build out of a sandbox. The workflow schema is strict, so such a key is refused with its path.

### 3.2 The precedence rule

> **Preset, then project, then workflow. For any workflow other than the default, the project contributes only repository facts.**

| Layer (later wins) | Task uses the default | Task uses another workflow or preset |
| --- | --- | --- |
| 1. Base preset | all slots | all slots |
| 2. Project, facts: `agents`, `fallbacks`, `checks`, `worktreeSetupCmd`, `setup`, `builder`, `sandbox`, `branchPrefix`, `hotFiles` | applied | applied |
| 3. Project, process: `planning.*`, `enabled`, both review pass lists, `reviewWaves` | applied | **ignored** |
| 4. The workflow's own slots | applied | applied |

- Slots are replaced as a whole. The one split is `integration`, because `reviewWaves` is process while its other two fields are facts.
- An agent keeps its model and effort together.
- "Default" depends only on the name. Choosing the default by name gives the same result as choosing nothing.
- Accepted consequence: a project that enables builds at the top level does not build a task with `plan-deep`.

### 3.3 Resolver

New pure module `src/schemas/workflowLayers.ts`, without imports:

```ts
/** Reduces a config with workflows to the plain form that both resolvers already understand. */
flattenWorkflow(raw, name: string | null, presetReviewWaves): PlainRawConfig
defaultWorkflowName(raw): string
```

It returns an ordinary raw config: `preset` is set to the base, and `agents`, `planning` and `implementation` are already layered. `resolveEffectiveConfig` and the browser's `computePreviewEffective` then work as before, so there is one precedence implementation instead of two.

In `src/schemas/presets.ts`:

- `resolveWorkflow(raw, name | null)` returns `{ name, kind: 'preset' | 'project', basePreset, isDefault, config }`, or throws `UnknownWorkflowError` with all valid names.
- `resolveEffectiveConfig(raw)` becomes `resolveWorkflow(raw, null).config`. Without new keys the result is identical to today's.
- `listWorkflows(raw)` returns the catalog for forms and the CLI. Each entry has a name, description, base, default flag, short summary (planners, reviews, passes, builds or not), and `available` with a reason.

**Validation when a config is loaded or saved**

- Every entry in `workflows` must resolve, including its agent references. Errors carry a path such as `workflows.bugfix.planning.proposals.agents`.
- `defaultWorkflow` must exist.
- A built-in preset can be unusable with a project's own `agents`, for example `plan-deep` without `opencode`. That must not break an existing file, so the preset is listed as unavailable with the reason, and choosing it is refused.
- An invalid `github.workflow`, `github.preset` or `workflowLabels` target is a GitHub safety issue. Saving is refused. On load, automation is off with an alert, and local work continues.

### 3.4 Engine

**Two accessors**

| Method | Returns |
| --- | --- |
| `getProjectConfig()` | The project's default. Renamed from `getConfig()`, so that every caller must be looked at. |
| `getTaskConfig(slug)` | `{ config, workflow, issue? }`. Never throws for a missing workflow. |
| `requireTaskConfig(slug)` | The same, but throws `WorkflowUnavailableError`. |

Both task methods find the folder with the project config, because `tasksDir` is project only. They read the manifest there, also in a GitHub worktree, and resolve the name live.

**Who uses which**

| Accessor | Callers |
| --- | --- |
| Project | Paths, task lists, server, GitHub settings, `safety`, `git`, sandbox registry |
| `requireTaskConfig` | Plan, clarify, propose, reviews, master, approve, split, implement, check, `openArtifactGates`, conflict strategies `accept-candidate` and `merge` |
| `getTaskConfig` | `getTaskStatus`, implementation details and diff, stop, dismiss |
| No task config needed | Notes, brief and plan edits, complete, cancel, reopen, archive, `keep-human` |

**One command, one configuration.** `runPlanBatch` resolves once and passes the result to its proposals, cross-reviews and snapshots. Today these re-read the file in the middle of a batch. A live edit therefore applies from the next command.

**Race with a workflow change.** `startCommand` passes the workflow name it resolved. `registerInFlightCommand` compares it with the manifest under `task.lock` and refuses on a difference, before any agent starts.

**Manifest.** `workflow: z.string().optional()` is added. `preset` becomes an optional plain string that nothing reads and new tasks no longer write. This also makes tasks readable again that `--preset nonsense` had broken.

**Creating a task.** `createTask({ slug, workflow? })` resolves the name before the first `mkdir`. Without a choice it stores nothing, so the task follows the project's default. An explicit choice stores the name.

**Missing workflow.** `evaluateTaskState` gets an optional `workflowIssue`:

- It sets `canApproveDirectly`, `canSplit` and `canImplement` to false, and no pass counts as verified.
- `nextRunStep` becomes `pause` with the message.
- The task stays visible and editable. No new badge is added, because the UI and GitHub sync switch over all badges.

**Pass identity.** Two workflows may use the pass ID `security` with different rubrics. `evaluatePassProvenance` will therefore also compare the rubric, using the rubric already stored in each review record.

### 3.5 Changing the workflow of a task

```text
preview(slug, name) → effects + token → human confirms → change(slug, name, token)
                                                    └─ under task.lock: recompute, compare token, write name
```

`previewWorkflowChange` evaluates the task with both configurations and returns:

- passes that become open, stay verified or disappear
- whether the approval is withdrawn
- the badge and next step before and after
- notes, for example "builds are now off", or "the split did not know the hot files, so consider splitting again" when builds are switched on after a split

**Approval rule.** If the new workflow has a master pass that this plan has not passed, and that was not already open before, the approval record is removed. This applies to human and automatic approvals. Otherwise it stays. Proposals, reviews, the plan and the task graph are always kept. Removing the record means every consumer sees it, including `requireApprovedGraph`, without a new rule in each place.

**Refused when** a run or accepted server operation is active, the task is closed, an implementation run record exists, or implementation records are corrupt. After the implementation has started, a missing workflow can only be restored in `smartflows.json`, and the message says so.

### 3.6 CLI

| Command | Behavior |
| --- | --- |
| `smartflows workflows [--json]` | Lists the catalog, marks the default, and shows why an entry is unavailable |
| `smartflows new <slug> --workflow <name>` | `--preset` stays as an alias. Using both is an error. |
| `smartflows workflow <slug>` | Shows the task's workflow |
| `smartflows workflow <slug> <name>` or `--default` | Shows the effects and asks. Without a terminal it needs `--yes`. |
| `init` and `install --init` | Validate `--preset` before writing anything. Help lists all four presets. |
| `plan`, `propose`, `review`, `master`, `implement`, `run`, `check` | Preview and run with the task's config |
| `status` | Shows the workflow name and any problem with it |

### 3.7 Server

- `GET /api/config` also returns the catalog. Task list and detail return `workflow: { name, assigned, isDefault, problem? }`. The types go into `wireTypes.ts`.
- `POST /api/tasks` gets a strict Zod body with `workflow` and the alias `preset`. An unknown name returns 400 with the code `UNKNOWN_WORKFLOW`.
- `POST /preview` accepts `workflow`. A given name, or `null` for the default, wins. Otherwise the task's own config is used, and the project's for `_new`.
- `POST /actions/preview-workflow` and `/actions/set-workflow` expose section 3.5.
- `refuseEarly` in `implementationRoutes.ts` uses the task's config.
- The activity token includes `manifest.workflow`.
- Sandbox cleanup at startup currently runs only when the project config enables builds. It will also run when a named workflow or an existing task's workflow does.

### 3.8 Run counts and Doctor

- `previewBatchCost` builds its `plan`, `propose` and `master` counts with `assignCrossReviewers` and `selectMasterPassReviewers`, using cached agent detection. Clarify is counted only if it would run.
- Doctor keeps judging overall health by the default. It adds a warning per named workflow whose agents cannot be called, and checks sandbox readiness when any named workflow builds.

### 3.9 GitHub

- `github.workflow` sets the workflow for issue tasks. `github.preset` stays as an alias for existing files. Setting both to different values is a safety issue.
- `github.workflowLabels` maps exact label names to workflows. These labels only select. They never trigger an intake.
- During intake, if the issue carries a mapped label, the worker reads the issue's `labeled` events. It takes the newest event whose label is still present and whose actor is in `allowedActors`. Otherwise `github.workflow` applies, and then the project's default.
- Slash command arguments and issue text are never read for a workflow name.

### 3.10 Web UI

**New Task form**

- A "Workflow" select shows the catalog, with the default preselected and unavailable entries disabled with their reason. Below it is a read-only summary: planners, reviews, passes, and whether it builds.
- The agent picker and the `reviewsPerPlan` override are removed from this form. Planning then starts exactly as from the task page, also after a pause at Clarify, where the form's choices are lost today. One-off agents remain available in the Propose sheet and with `plan --agents`.
- Leaving the default selected stores no name.

**Task page.** The Info tab shows the workflow with a "Change" button that opens a sheet with the effects. It uses `useTaskAction`. A missing workflow shows a banner with the same action.

**Settings.** A new "Workflows" tab can list, add, duplicate, edit, remove and set the default.

- The editor uses the existing Planning, Passes, Agents and Implementation editors through an adapter that presents one workflow as a raw config. Project-only fields are hidden.
- Each slot shows its source: preset, project or workflow.
- Remove and rename list what refers to the workflow. References in the config must be changed first. Open tasks produce a warning with their names.
- The "Project preset" select in the header becomes "Default workflow".

### 3.11 Suggested subtasks

| # | Subtask | Depends on |
| --- | --- | --- |
| 1 | Schemas, `workflowLayers.ts`, resolver, catalog, JSON schema, wire types | none |
| 2 | Engine: accessors, manifest, creation, state issue, lease check, rename at all call sites | 1 |
| 3 | Engine: preview and change of a task's workflow, rubric in pass identity | 2 |
| 4 | Run counts, Doctor and alerts | 2 |
| 5 | CLI | 3, 4 |
| 6 | Server | 3, 4 |
| 7 | GitHub intake and labels | 2 |
| 8 | Web: form, task page, change sheet | 6 |
| 9 | Web: settings tab | 6 |
| 10 | **Final integration:** `web/e2e` tests, README, `docs/dev-guide/`, `SKILL.md` | all others |

Only subtask 10 has `pnpm test:browser` among its verify commands. `SKILL.md` lies under `.agents/`, which reviewers see in its base version, so that change may need a human look.

## 4. Edge Cases & Failure Modes

| Case | Behavior |
| --- | --- |
| Unknown name in the CLI, API or config | Refused with the list of valid names. No folder is created. |
| Workflow deleted while a command runs | The command finishes with its config. The next one is refused. |
| Workflow deleted during a build | The run continues. Later runs pause until the workflow is restored. |
| Agent removed that a named workflow uses | Saving is refused with the workflow's path. |
| Agent removed that only a built-in preset needs | The preset becomes unavailable. Tasks that use it show the reason. |
| Default changed | Tasks without a name follow it. Tasks with a name keep that name, but gain or lose the project's process overrides. The settings page says this before saving. |
| Workflow edited so that a new pass appears | Same as editing `masterReviewPasses` today: the pass is open, and an existing approval stays. Only an explicit change of the task's workflow withdraws it. |
| Two browser tabs change the workflow | The second token no longer matches. The user sees the new effects first. |
| CLI and server act at the same time | The check under `task.lock` lets only a consistent start through. |
| `checks` differ between workflows | The existing gate hash covers `checks`, so earlier results no longer count. |
| Two tasks with different workflows run together | Each holds its own config. Queue limits and sandbox slots stay shared, because both are project settings. |
| Planning label is set before the workflow label | The issue may be taken in with the default. The docs say to set the workflow label first, and the task can still be changed. |
| Label events cannot be loaded | The intake stops and is retried. It does not guess. |
| Older SmartFlows version reads a new manifest | It fails, because it requires `preset`. The release notes tell teams to upgrade together. |
| `github.preset` in an existing file | It takes effect for new issue tasks. This is the described bug being fixed, and the release notes mention it. |

## 5. Security & Policy Guardrails

- **Human approval before a build.** `requireApprovedGraph` is unchanged. A workflow may set `allowAutoApproveForSplit`, but builds still need a human `APPROVED`.
- **Local builds.** `sandbox` cannot be part of a workflow. The recorded consent lives outside the repository and is still checked per project and per GitHub task.
- **GitHub.** An issue can only select a name that the project owner mapped, through a label set by an allowed actor. Author checks, caps and claims stay as they are, and intake still never implements.
- **Manifest content is untrusted.** A pull request could change `workflow` in a committed manifest. It can only name an existing entry, never carry settings.
- **No new providers.** Agents in a workflow use the existing `AgentConfigSchema` with `requireSubscriptionAuth`.
- **`--yes`** confirms run counts and the effects of a workflow change. It never gives local consent.
- **Browser boundary.** `workflowLayers.ts` and `wireTypes.ts` import neither `node:*` nor Zod.

## 6. Verification Strategy

**Unit**

- A table test for every row of section 3.2, for the default and another workflow, including `integration` and agents with effort.
- Property check: for configs without new keys, the resolver returns exactly what it returned before, for all four presets.
- The browser preview equals the server's result for a set of configs with workflows.
- JSON Schema parity, refused project-only keys, and names such as `constructor` and `plan-deep`.

**Engine, with fake agents**

- In a `plan-standard` project, a `plan-deep` task starts three planners with high effort, all peer reviews and both master passes.
- Two tasks with different workflows run at the same time and record different agents and passes.
- An old manifest with `preset: "plan-deep"` still behaves like the project's default. One with `preset: "nonsense"` can be read.
- Missing workflow: status works, commands refuse, and restoring the entry fixes it.
- Workflow change: approval kept and withdrawn, refused after the first run record, stale token, and a race against a starting command.

**CLI, server and GitHub**

- The same `plan-deep` proof through the CLI, `POST /api/tasks` with `plan`, and an issue task in its own worktree.
- For each preset, the previewed run count equals the number of agent starts with fake agents, when Clarify asks nothing.
- An unknown name leaves no folder in the CLI and API.
- Labels: allowed actor, other actor, removed label, two mapped labels, and a name written in the issue text.

**Browser, only in the final subtask**

- The form lists presets and project workflows, preselects the default, and starts the same runs as the task page.
- Settings: add, edit, set as default, blocked removal, and an open task that uses the workflow.
- The change sheet shows its effects before it saves.
- `forms.e2e.ts` is adapted to the new label. In its test project a `plan-deep` task now runs Clarify, because the project's `clarify` override no longer applies to it.

**Commands:** `pnpm typecheck && pnpm test` for every subtask, and `pnpm test:browser` once at the end.

## 7. Explicit Non-Goals

- Workflows that extend other workflows, or that are shared between projects.
- Storing a copy of the workflow in the task, or versioning workflows.
- Changing the workflow after the implementation has started.
- Updating tasks automatically when a workflow is renamed.
- A shorter lifecycle without master plan, approval or split.
- Choosing a workflow with a slash command or from issue text.
- Per-workflow `safety`, `concurrency`, `git`, `server` or sandbox settings.
- New rubrics, or Codex and Antigravity as reviewers in a sandbox.
- Changing this repository's own `smartflows.json`.
