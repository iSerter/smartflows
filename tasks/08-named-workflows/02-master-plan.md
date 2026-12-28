# Master Plan: Named workflows and working task presets

**In short.** A task either *follows the project* (no workflow stored) or *names a workflow* (a built-in preset or an entry of `workflows` in `smartflows.json`). One import-free layering module reduces `smartflows.json` plus that choice to an ordinary raw config, which the two existing resolvers already understand. The engine gets separate accessors for the project and for a task. The ambiguous `getConfig()` disappears, so the compiler points at every caller that has to decide.

## Problem & Constraints

### Root causes, checked in the code

| Symptom | Cause |
| --- | --- |
| A task's preset has no effect | `SmartFlowsEngine.getConfig()` (`src/engine/workflows.ts:402`) takes no task, and nothing reads `manifest.preset` |
| CLI previews and run counts ignore the task | `plan`, `propose`, `review` and `master` in `src/cli/bin.ts` use `loadProjectConfig(repoRoot).effective`; `implementCommands.ts` uses `engine.getConfig()` |
| `--preset nonsense` creates an unreadable task | `createTask` never validates the name, but `TaskManifestSchema.preset` is a strict enum on the next read |
| The form and the task page start different runs | `NewTaskSheet.tsx` always sends its own `agents` and `reviewsPerPlan` |
| The preview differs from the real task | `POST /preview` lays the preset under the project's overrides, while the engine ignores the preset |
| Run counts can be wrong even with the right config | `previewBatchCost` has its own reviewer arithmetic and always counts Clarify when it is enabled |

### Decisions already made by the human

- The chosen workflow wins for the process. The project supplies the repository facts.
- Workflows are read live, and the task stores only a name. A missing workflow stops the task with a clear message.
- The old `manifest.preset` is ignored. Existing tasks keep using the project's configuration.
- A task may change its workflow until its implementation starts, after a preview of the effects. Artifacts are kept.

### Constraints

- An existing `version: 1` file and existing manifests keep working. Unknown keys are still refused.
- Zod and `schemas/smartflows.schema.json` stay in sync. State stays computed.
- Human approval, local build consent and the GitHub checks are not weakened. Subscriptions only.
- `smartflows.json`, `AGENTS.md` and `CLAUDE.md` of this repository are not changed.
- No subtask changes `.agents/skills/smartflows/SKILL.md`. It is updated by hand before the merge. See "Subtasks and order".
- Typecheck and all unit tests pass after every single subtask.
- Only one final integration subtask touches `web/e2e` and runs `pnpm test:browser`.

### Where the proposals disagreed

| Question | Decision |
| --- | --- |
| Do project process overrides apply to a named default? | Yes for tasks that *follow the project*, never for tasks that *name* a workflow. See "The precedence rule". |
| What does a task store when nothing was chosen? | No `workflow`. It follows the project, like every existing task. |
| Can a workflow extend another workflow? | No, only a built-in preset. This can be added later without breaking files. |
| May a workflow set sandbox or setup fields? | No, they stay project-only. |
| Do mapped GitHub labels start an intake? | No, they only select a workflow. |
| Does the New Task form keep its agent picker? | No. Its choice is lost today when planning pauses at Clarify. |
| Which values may `defaultWorkflow` have? | Built-in presets and project workflows. |
| Does one broken workflow block the project? | Not on load. That entry becomes unavailable. Saving is strict. |

**To confirm at approval:** the first row interprets the answer "Project process overrides apply in full only when the task uses the project's default". This plan reads "uses the default" as "names no workflow". A task that explicitly names the workflow that happens to be the default does not get those overrides.

## Existing Repo Primitives to Reuse

| Primitive | Use |
| --- | --- |
| `resolveEffectiveConfig`, `getPresetTemplate` (`src/schemas/presets.ts`) | Remain the only Node code that fills slots and defaults |
| `computePreviewEffective`, `getImplementationDraft` (`web/src/model/settingsModel.ts`) | Remain the browser's resolver and get the same prepared input |
| `githubSafety.ts`, `subtaskSizing.ts` | Pattern for a pure module that Node and the browser share |
| `ConfigValidationError`, `toIssues`, `errorResponse`, `parseRequest` | Readable errors with a path, and one place that maps errors to responses |
| `requireTask`, `adoptExistingTaskFolder` | Run before the task config is resolved, so folders with only a brief still work |
| `withTaskLock`, `registerInFlightCommand`, `COMMAND_CONFLICT_MATRIX` | Lease check and atomic change. The matrix already has rules for `plan`, which nothing registers today |
| `evaluateTaskState`, `evaluatePassProvenance` (synchronous) | Run with two configs to show what a change would do |
| `loadImplementationRecords`, `hasRecords` (`implementation/service.ts`) | Decide whether the implementation has started. `hasRecords` gets exported |
| `assignCrossReviewers`, `selectMasterPassReviewers`, `resolveCallableAgentId` | Real reviewer selection, now also for run counts |
| `TaskOperations`, `useTaskAction` | Refuse starts from outdated pages |
| Worktree delegates with `configRoot` | GitHub tasks already read `smartflows.json` from the user's checkout |
| `isActorAllowed` and the event pagination in `src/github/manager.ts` | Label attribution |
| `findAgentReferences`, `ConfigDraft`, `useForm` | Settings and form handling |

## Proposed Architecture & Data Flow

```text
smartflows.json ─┐
                 ├─ flattenWorkflow(raw, choice, presets) ─ plain raw config ─┬─ resolveEffectiveConfig (Node)
manifest.workflow┘        src/schemas/workflowLayers.ts                       └─ computePreviewEffective (browser)
```

### Configuration schema and workflow contents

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

| A workflow may contain | Project-only |
| --- | --- |
| `extends` (required), `description` | `tasksDir`, `server`, `concurrency`, `git`, `safety`, `github` |
| `agents`, `fallbacks` | `implementation.sandbox` |
| All five `planning` slots | `implementation.setup`, `implementation.worktreeSetupCmd` |
| `implementation.enabled`, `builder`, `checks`, `codeReviewPasses`, `integrationReviewPasses` | `implementation.integration.branchPrefix` |
| `implementation.integration.reviewWaves` | `implementation.integration.hotFiles` |

- **Strictness.** `WorkflowConfigSchema` is strict at every level, so a project-only key is refused with its path. Its `integration` object has only `reviewWaves`, which is required there, so no schema default can slip in.
- **Names.** `^[a-z0-9][a-z0-9-]{0,39}$`. Built-in preset names, `constructor` and `prototype` are refused. Every lookup also uses `Object.hasOwn`, including the browser and the label map.
- **`defaultWorkflow`** wins over `preset`. When Settings selects a built-in default, it writes `preset` and removes `defaultWorkflow`.
- **`preset` and `workflow`.** In the project, `preset` stays the simple way to choose a built-in default. For tasks, `workflow` replaces it.

### The precedence rule

> **A task that follows the project gets everything the project says. A task that names a workflow gets that workflow, plus the project's repository facts.**

| Layer (later wins) | Follows the project | Names a workflow |
| --- | --- | --- |
| 1. Base preset | `preset`, or the default workflow's `extends` | the named preset, or the workflow's `extends` |
| 2. Project facts: `agents`, `fallbacks`, `checks`, `worktreeSetupCmd`, `setup`, `builder`, `sandbox`, `branchPrefix`, `hotFiles` | applied | applied |
| 3. Project process: `planning.*`, `enabled`, both review pass lists, `reviewWaves` | applied | **ignored** |
| 4. The workflow's own slots | those of the default workflow, if it is a named one | applied |

- Slots are replaced as a whole. An agent keeps its model and effort together. If neither the project nor the workflow sets `agents`, those of the base preset apply.
- **A named workflow always means the same thing.** Changing the default never alters a task that names a workflow.
- **A named default still receives the project's process overrides**, for the tasks that follow it. No top-level setting silently stops working, except where the default workflow sets the same slot. Settings marks that case.
- Accepted consequence: in a project that enables builds at the top level, a task that names `plan-deep` does not build.
- If a named workflow is also the current default and the two results differ, the CLI and the form say so.

**Old `preset` inputs.** `--preset`, the API field `preset` and `github.preset` are aliases for a workflow name, with one exception. If the value equals the project's current default, the task follows the project, which is what it has done so far. One function, `choiceFromLegacyPreset`, implements this.

### Shared layering module and resolver

`src/schemas/workflowLayers.ts` has no imports:

```ts
type WorkflowChoice = string | null            // null: follow the project
flattenWorkflow(raw, choice, presets): PlainRaw // no workflows or defaultWorkflow left
defaultWorkflowName(raw): string
workflowNames(raw, presets): string[]
choiceFromLegacyPreset(raw, preset): WorkflowChoice
```

Rules for `implementation.integration`, whose `reviewWaves` has a Zod default:

- **Follows the project:** the project's object passes through verbatim. This keeps today's tested behavior, where a partial object gets `reviewWaves: 'every'`. A default workflow's own `reviewWaves` is then laid over it.
- **Names a workflow:** the object is built from the base preset, then `branchPrefix` and `hotFiles` of the project if present, then the workflow's `reviewWaves`. The project's `reviewWaves` is never read.

In `src/schemas/presets.ts`:

- `resolveWorkflow(raw, choice)` returns `{ choice, name, basePreset, config }`. It throws `UnknownWorkflowError` with `validNames`, or `WorkflowUnavailableError` when the definition cannot be resolved.
- `resolveEffectiveConfig(raw)` becomes `resolveWorkflow(raw, null).config`. Without new keys its result is identical to today's.
- `EffectiveSmartFlowsConfig` does not change. The workflow name travels next to it.
- `computePreviewEffective` also gets the missing `maxAutoRevisionsPerInvocation` fallback, so that browser and server agree.

### Validation and the workflow catalog

| Problem | On save | On load |
| --- | --- | --- |
| Unknown key, bad name, wrong type | refused | refused, as today |
| `defaultWorkflow` unknown or unusable | refused | refused, like a broken project config today |
| Broken named workflow, such as an unknown agent | refused with a path like `workflows.bugfix.planning.proposals.agents` | only this workflow is unavailable |
| Unknown target in `github.workflow` or `workflowLabels` | refused | GitHub automation off with an alert; local work continues |
| Built-in preset that needs an agent the project removed | allowed | listed as unavailable; choosing it is refused |

`describeWorkflows(raw)` builds one catalog for the form, Settings and the CLI. It contains an entry for "follow the project" and one for each preset and project workflow. Each entry has the name, description, base, default flag, `available` with a reason, and a summary of the *resolved* config: Clarify, planners, reviews, passes, and whether it builds. The UI promises nothing else.

### Engine accessors and one configuration per command

| Method | Behavior |
| --- | --- |
| `getProjectConfig()` | Renamed from `getConfig()`. Follows the project. |
| `getTaskConfig(slug)` | `{ config, workflow, issue? }`. Never throws because of a workflow. With an issue, `config` is the project's config, for reading only. |
| `requireTaskConfig(slug)` | The same, but throws when there is an issue. |

| Accessor | Callers |
| --- | --- |
| Project | Paths, task lists, `server`, `github`, sandbox registry, and the check timeout in `src/github/sync.ts`, which is a sandbox setting |
| `requireTaskConfig` | Clarify, plan, propose, review, master, approve, split, implement, check, `acknowledgeBaseline`, `acknowledgeProtectedPaths`, conflict strategies `accept-candidate` and `merge`, and the early refusals and previews in the CLI and server |
| `getTaskConfig` | `getTaskStatus`, implementation details and diff, stop, dismiss, local consent, `openArtifactGates` |
| Neither | Notes, brief and plan edits, saving Clarify answers, archive, complete, cancel, reopen, `keep-human` |

`openArtifactGates` uses only project-only fields, so GitHub sync keeps working for built branches when a workflow is missing.

**Order.** Load the project config, find the task, call `requireTask` (which may adopt a folder with only a brief), and only then read the manifest and resolve the task config.

**One command, one configuration.** Public methods resolve once and pass the result to their nested steps: `executeClarifyCheck`, `runPropose`, `runCrossReviewsForProposals`, `runReview`, `runSplit` and `createPlanningSnapshot`. An edit of `smartflows.json` therefore applies from the next command. A running build keeps its config.

**Lease check.** `registerInFlightCommand` receives the workflow choice that the command resolved. It compares it with `manifest.workflow` under `task.lock` and refuses on a difference, before any agent starts. This also works across processes.

**The `plan` lease.** `runPlanBatch` registers `plan` before `buildDeterministicContext` and holds it across Clarify, proposals and cross-reviews.

- It ends before `getTaskStatus` and the `task-updated` event on **both** ways out: when the batch is complete, and when it pauses early at the Clarify Gate. Otherwise the returned badge would be `RUNNING` instead of, for example, `NEEDS_CLARIFICATION`, and GitHub sync would skip the task.
- It also ends when a step fails.
- `onStarted` stays with the first nested step, so an unavailable agent is still reported as the direct answer.
- The matrix rules for `plan` now take effect: a second batch, or `master` during a batch, is refused even with `--force`. The release notes mention this.
- The UI does not count the `plan` lease as an agent run.
- `smartflows wait` and the GitHub task limit no longer see gaps between the steps.

**Approve and split.** `runApprove` with `split` passes its resolved workflow on to `runSplit`. If the workflow changes in between, the lease check refuses the split. The server's separate `runSplit` call resolves again and is checked the same way.

### Manifest and task creation

- `workflow: z.string().min(1).optional()` is added. Absent means "follow the project".
- `preset` becomes `z.string().optional()` on read and is never used for resolution. Tasks broken by `--preset nonsense` become readable again.
- Creating, adopting and changing still write `preset: basePreset`, so v0.2.0 can read new manifests.
- `createTask({ slug, workflow? })` resolves the workflow and reads `--brief-file` before the first `mkdir`. Adopted folders store no workflow.

### Missing workflow state and recovery

`EvaluatedTaskState` gets an optional `workflowIssue: { name, reason, validNames, canChange }`. For tasks that are not closed it means:

- `canApproveDirectly`, `canSplit` and `canImplement` are false, no pass counts as verified, and the task never claims to be ready to merge.
- `evaluateTaskState` gates `allPassesVerified` and `readyToMerge` explicitly with `!workflowIssue`. Marking each pass as unverified is not enough: the fallback config may have no passes, and an empty list would otherwise count as verified. The gated `readyToMerge` is also the one in the returned implementation state, so the badge, the CLI and the merge instructions agree.
- `nextRunStep` is `pause` with the message. `COMPLETED` and `CANCELLED` tasks keep `done` and stay fully viewable.
- No new badge is added. In the UI, `needsAttention(state)` replaces the direct badge lookup in `HomeView`, `Sidebar` and `AppShell`, so blocked tasks appear under "Needs your attention" with a "Missing workflow" pill.
- `deriveNextAction` gets one new branch, directly after closed tasks and before `CONFLICT`. It applies only when no run is live, which means no entry in `inFlightRuns` and neither the `RUNNING` nor the `IMPLEMENTING` badge. While a run is live, the existing order applies.
- The existing priorities are not reordered. `taskPresentation.test.ts` asserts them, and those tests stay unchanged.
- The branch offers `change-workflow`. If the implementation has started, it offers `restore-workflow`, which opens Settings → Workflows.

### Rubric as part of pass identity

`evaluatePassProvenance` accepts a review only if its `passId` **and** `rubric` match the pass, both for the exact SHA and for provenance. A later pass that caused a revision must match by rubric too. The rubric is already stored in every review record.

Effect on existing projects: a pass whose rubric was changed in the config after its review becomes open. This is correct and goes into the release notes.

### Changing the workflow of a task

```text
preview(slug, choice) → effects + token → human confirms → set(slug, choice, token)
                                             └─ under task.lock: check, recompute, compare token, write
```

`src/engine/workflowChange.ts` evaluates the task with both configs and returns:

- passes that become open, stay verified or disappear, compared by `(id, rubric)`
- whether the approval is withdrawn
- badge, next step, `canSplit` and `canImplement` before and after, including an `APPROVED_AUTO` plan that may no longer be split
- notes, such as "builds are now off", or "the split did not know the hot files, so consider splitting again"

**Token.** A hash of both choices, both resolved configs, the plan, ledger and review hashes, the approval, and the effects.

**Approval rule.** The approval is withdrawn only if the new workflow has an unverified pass that was not already open under the old one. A human-edited plan that was approved with open passes therefore keeps its approval when the passes stay the same. If the old workflow is missing, there is nothing to compare with, and any unverified pass withdraws the approval. Removing the record means that every consumer, including `requireApprovedGraph`, sees it. All artifacts stay.

**Refused when** a run is live, the server has accepted another operation, the task is closed, or any implementation record exists or is corrupt.

### Run counts, Doctor and startup cleanup

`previewBatchCost` stays synchronous and gets two optional inputs:

- `detections`: from the cached `registry.detectAll()`, default `{}`
- `skipClarify`: from a helper shared with `runPlanBatch`, which checks whether Clarify was already answered for the current brief

`plan`, `propose` and `master` count with `resolveCallableAgentId`, `assignCrossReviewers` and `selectMasterPassReviewers`. `AgentUnavailableError` and `NoReviewerAvailableError` become notes, not a failed preview.

Doctor judges overall health by the project's default, and adds a warning for each named workflow that is broken or whose agents cannot be called. It checks sandbox readiness when any named workflow builds.

Startup cleanup of old sandboxes runs if the project's default, a named workflow or an existing task's workflow builds, or if a task has implementation records. Because `sandbox` is project-only, one registry and one slot limit cover all tasks.

### CLI

| Command | Behavior |
| --- | --- |
| `workflows [--json]` | Lists the catalog, the default, and why an entry is unavailable |
| `new <slug> --workflow <name>` | `--preset` stays as an alias. Two different values are an error. |
| `workflow <slug>` | Shows the task's workflow |
| `workflow <slug> <name>` or `--follow-project` | Shows the effects and asks. Without a terminal it needs `--yes`. Preview and change go through a running server unless `--direct` is set. |
| `init`, `install --init` | Validate `--preset` before writing. Help lists all four presets. |
| `plan`, `propose`, `review`, `master`, `split`, `implement`, `check`, `run` | Preview and run with the task's config |
| `status` | Shows the workflow and any problem with it |

### Server API

- `GET` and `PUT /api/config` also return the catalog. Task list and detail return `workflow: { choice, name, issue? }`. The types go into `wireTypes.ts`.
- `POST /api/tasks` gets a strict body with `workflow` (name or `null`) and the alias `preset`.
- `POST /preview` accepts `workflow` and the alias `preset`, and refuses two different values. A given value, including `null`, wins without touching the task. Otherwise the task's config is used, and the project's for `_new`.
- `POST /api/tasks/:slug/workflow/preview` and `/actions/set-workflow` expose the change. The second one is a dedicated route, because short actions currently bypass `TaskOperations`. It checks `expectedActivity` and refuses while any operation is active.
- `TaskOperations.token` includes `manifest.workflow`.
- `UnknownWorkflowError` maps to 400 with the code `UNKNOWN_WORKFLOW` and the valid names. A refused change maps to 409.

### GitHub workflow selection

- `github.workflow` sets the workflow for issue tasks. `github.preset` stays as its alias. Two different values are a safety issue.
- `github.workflowLabels` maps exact label names to workflows. These labels only select. `triggers.label` and the slash command remain the only triggers.
- `validateGithubSafety` and `effectiveGithubEnabled` get a **required** list of valid names, so the compiler finds every caller: `configLoader.ts`, `alerts.ts`, `manager.ts` and `settingsModel.ts`. The file stays import-free.

During intake, after the author check and before the claim, the worker does this only if the issue carries a mapped label:

1. Read `/issues/{n}/events` page by page through `Link rel="next"` to the end. GitHub returns the oldest events first.
2. For each mapped label still on the issue, take its **latest** `labeled` event. An earlier event by an allowed person does not count if someone else applied the label again.
3. Keep it only if `actor.type === 'User'` and the actor is in `allowedActors`. With several left, the newest wins.
4. Otherwise use `github.workflow`, then `github.preset`, then follow the project.

Once the result has passed the check below, it is stored in the issue record, so a resumed intake does not decide again. If the events cannot be read completely, the worker raises an alert and leaves the issue `queued`. The poller already retries queued issues.

**Unknown or unavailable workflow.** The worker checks the chosen workflow right after the selection and, while no task exists yet, again directly before `ensureTaskWorktree`. If the workflow cannot be used:

- It raises an alert with the issue, the name, the reason and the valid names, and stops. No worktree, branch or task is created.
- The issue stays `queued`, or returns to `queued` if it was already claimed, so the poller retries it. An existing claim comment is reused. The refused choice is not kept, so the next attempt selects again and a corrected config takes effect. The alert is cleared once an attempt gets past the check.
- **It never blocks later issues.** `processOne` returns `false` in this case. An exception would end the whole `drain`, and `true` means that a limit was reached. Label events that cannot be read are handled the same way.

### Web UI

**New Task form.** A "Workflow" select shows "Project default (name)" first and preselected, then project workflows, then built-in presets. Unavailable entries are disabled with their reason, and a read-only summary shows what will run. The agent picker and `reviewsPerPlan` are removed. Planning starts with an empty payload, exactly as from the task page, also after a Clarify pause. One-off agents remain in the Propose sheet and in `plan --agents`.

**Task page.** The Info tab shows the workflow with a "Change" button. `ChangeWorkflowSheet` shows the effects first and submits through `useTaskAction`. The task list shows the workflow instead of `manifest.preset`.

**Settings.**

- A new "Workflows" tab lists, adds, duplicates, edits, renames, removes and sets the default. It shows the source of each slot: preset, project or workflow.
- `ImplementationTab` gets `scope: 'project' | 'workflow'` and an issue prefix. In workflow scope it hides project-only cards and writes only `reviewWaves` for `integration`.
- Renaming updates `defaultWorkflow`, `github.workflow` and `github.workflowLabels` together. Removal is blocked while one of them refers to the workflow. Both list the open tasks that use the name, because tasks are not rewritten.
- Changing the default lists the open tasks that follow the project, before saving.
- The project tabs mark a slot that the default workflow overrides.
- `findAgentReferences` also covers all workflows, so `AgentsTab` blocks removing an agent they need.
- `GitHubTab` gets a workflow select and a label mapping editor. The header's "Project preset" becomes "Default workflow".

### Subtasks and order

| # | Subtask | Depends on |
| --- | --- | --- |
| 1 | Schemas, `workflowLayers.ts`, resolver, catalog, load and save validation, JSON schema, wire types | none |
| 2 | Engine: accessors, manifest, creation, `workflowIssue`, lease check, `plan` lease, rename at **all** call sites in `src/engine`, `src/cli`, `src/server` and `src/github`, with their tests | 1 |
| 3 | Engine: rubric identity, preview and change of a workflow | 2 |
| 4 | Run counts, Doctor, alerts | 2 |
| 5 | CLI | 3, 4 |
| 6 | Server | 3, 4 |
| 7 | GitHub selection and labels | 2 |
| 8 | Web: form, task page, attention, change sheet, and all shared client additions in `web/src/lib/router.ts` and `web/src/api.ts` | 6 |
| 9 | Web: Settings | 6, 8 |
| 10 | **Final integration:** `web/e2e`, README, `docs/dev-guide/`, release notes | all others |

**Every subtask leaves the repository green.** `pnpm typecheck` and all unit tests pass after each one, including 1 and 2. A subtask that changes a signature, a type or a behavior therefore owns every caller and every existing test that its change breaks, also outside its main folder.

- **Subtask 1** also adapts the callers and tests of `validateGithubSafety` and `effectiveGithubEnabled`, the test fixtures that build a full `GithubConfig`, and the object count in `implementationConfig.test.ts`.
- **Subtask 2** owns every caller of `SmartFlowsEngine.getConfig()`:
  - `src/engine/workflows.ts`
  - `src/cli/implementCommands.ts` and `sandboxCommands.ts`
  - `src/server/app.ts` and `implementationRoutes.ts`
  - `src/github/intake.ts`, `manager.ts` and `sync.ts`
  - the tests `implementCommands.test.ts` and `worktreeFacade.test.ts`
- **Subtask 2** also owns the callers of the changed `createTask` in `src/cli/bin.ts`, `src/server/app.ts` and `src/github/intake.ts`. Outside the engine it only keeps today's inputs working. Subtasks 5, 6 and 7 then add the new behavior there.
- The `getConfig` option of the GitHub intake worker, poller and syncer returns only the `github` section. It is a different function and keeps its name.
- **Subtask 8** adds the `workflows` settings tab id, its route, and all new API helpers and client types, including those that only Settings uses. Subtask 9 uses them and changes neither `router.ts` nor `api.ts`. Until subtask 9 lands, the new tab id opens Settings without a section.

**`SKILL.md` is updated by hand.** No subtask may change `.agents/skills/smartflows/SKILL.md`:

- Local builds undo changes under `.agents/` before every repair (`restoreAgentSettings` in `src/engine/implementation/builder.ts`).
- Code reviewers see the base version of that folder, so a builder's edit would be lost or reported as missing.

A human updates the file on the finished branch, after subtask 10 and before the merge. Until then, an outdated `SKILL.md` is expected and is not a finding against any subtask.

## Edge Cases & Failure Modes

| Case | Behavior |
| --- | --- |
| Unknown name in the CLI, API or config | Refused with the valid names. No folder is created. |
| Workflow deleted while a command or build runs | The run finishes with its config. Stop, details and diff keep working. The next step is refused. |
| Workflow deleted after the build started | It can only be restored in `smartflows.json`. The message says so. |
| Workflow deleted for a closed task | The task stays viewable. The issue appears only after reopening. |
| Missing workflow, and the project's config has no master review passes | The plan does not count as verified, and the task is not ready to merge. |
| Missing workflow and an edit conflict at the same time | Without a live run, the workflow issue is shown first. The conflict stays and is offered next. |
| Workflow edited so that a new pass appears | As when editing `masterReviewPasses` today: the pass is open and an existing approval stays. Only an explicit change of the task's workflow can withdraw it. |
| New workflow drops a later pass | An earlier pass whose verification relied on a revision by that later pass becomes open. The preview shows it. |
| Withdrawn approval on an agent-written plan | Badge `MASTER_NEEDS_REVISION` |
| Withdrawn approval on a human-edited plan with valid headings and ledger | Badge `HUMAN_EDITED_DIFF_READY` |
| Two tabs change the workflow | The second token no longer matches. The user sees the new effects first. |
| Change races with a starting command | Either the change sees the lease and is refused, or the command sees another workflow and is refused. |
| Planning pauses at the Clarify Gate | The `plan` lease has already ended, so the badge is `NEEDS_CLARIFICATION` and GitHub sync posts the pause. |
| Two tasks with different workflows run together | Each holds its own config. Queue and sandbox limits stay shared. |
| `checks` differ between workflows | The gate hash covers `checks`, so earlier results no longer count. |
| Folder with only a brief | Adopted first, then follows the project. |
| Workflow label is set after the planning label | The issue may already be taken in. The docs say to set the workflow label first. The task can still be changed. |
| Workflow of a queued GitHub issue is unknown or unavailable | An alert, no worktree, and the issue waits in the queue. Later issues are processed normally. |
| `github.preset` differs from the project's default | It now takes effect for new issue tasks. This is the described bug being fixed, and the release notes say so. |
| v0.2.0 saves a new manifest | It drops the unknown `workflow` key, so the task follows the project again. The release notes tell teams to upgrade together. |

## Security & Policy Guardrails

- **Human approval before a build.** `requireApprovedGraph` is unchanged and still needs `APPROVED`. A workflow may set `allowAutoApproveForSplit`, but never a build without a human.
- **Isolation.** A workflow cannot contain `sandbox`, `setup` or `worktreeSetupCmd`. No label or manifest can therefore move a build to `local`, widen allowed hosts or change setup commands.
- **Local consent** lives outside the repository and is still checked per project and per GitHub task. `--yes` confirms run counts and workflow changes, never this consent.
- **GitHub.** An issue can only select a name that the owner mapped, through a label last applied by an allowed human. Issue text and slash command arguments are never read for a workflow. Allowlists, caps and claims stay, and intake never implements.
- **Manifests are untrusted.** A pull request could change `workflow` in a committed manifest. It can only name an existing entry, never carry settings. Definitions always come from the user's checkout through `configRoot`.
- **Subscriptions only.** Agents in a workflow use the existing `AgentConfigSchema`. No provider is added.
- **Browser boundary.** `workflowLayers.ts`, `githubSafety.ts` and `wireTypes.ts` import neither `node:*` nor Zod. A test checks the new file.
- **Locks.** A workflow change holds only `task.lock`, for synchronous work, and never the landing lock.

## Verification Strategy

All tests use the `fake` provider and a temporary `SMARTFLOWS_HOME`.

**Schemas and resolver**

- A table test for every row of the precedence rule, for tasks that follow the project and tasks that name a workflow, including `integration`, effort, and a named default with top-level overrides.
- Changing `defaultWorkflow` leaves the config of a task that names a workflow unchanged.
- For configs without new keys, all four presets resolve exactly as before.
- Browser and server results are equal for a set of configs with workflows.
- JSON schema parity with the new object count, refused project-only keys, and the names `constructor`, `prototype` and `plan-deep`.
- One broken workflow does not stop loading, but saving is refused.

**Engine**

- In a `plan-standard` project, a `plan-deep` task runs three planners with high effort, all peer reviews and both master passes.
- Two tasks with different workflows run at the same time and record different agents and passes.
- An old manifest with `preset: "plan-deep"` follows the project. One with `preset: "nonsense"` can be read.
- Missing workflow: during a live build, after completion, and recovery by restoring or changing it. Stop, details, diff and `openArtifactGates` work throughout.
- Missing workflow in a project with `masterReviewPasses: []`: the plan is not verified, and a finished build is not ready to merge.
- The `plan` lease has ended when `runPlanBatch` returns and when `task-updated` is sent, for a complete batch and for a pause at the Clarify Gate. The badge after the pause is `NEEDS_CLARIFICATION`.
- Races: a change between resolving and leasing, during context building, between the steps of a batch, and between approve and split.
- Workflow change: approval kept and withdrawn, human-edited plan, `APPROVED_AUTO`, same pass ID with another rubric, stale token, refusal after the first implementation record.
- A folder with only a brief can be planned directly.

**Run counts, CLI, server and GitHub**

- For each preset, the previewed count equals the number of fake agent starts when Clarify asks nothing. Missing reviewers produce a note.
- The `plan-deep` proof through the CLI, through `POST /api/tasks` plus `plan`, and for an issue task in its own worktree.
- The form's request sequence and the task page start the same runs, also after a Clarify pause.
- An unknown name leaves no folder in the CLI and API.
- Labels: allowed person, other person, bot, removed label, label applied again by someone else, several labels, events on a later page, failed page, a mapped label without a trigger, and a name in the issue text.
- Queue: the workflow of the first queued issue is unknown, unavailable, or deleted after the claim. Each case raises an alert and creates no worktree, and the second issue is still taken in. After the workflow is restored, the first issue is taken in too.

**Web model**

- `deriveNextAction` with a workflow issue: closed task, live run, conflict, and started implementation. The existing order tests in `taskPresentation.test.ts` pass unchanged.

**Browser, only in the final subtask**

- The form lists all entries, preselects the project's default and starts the same runs as the task page.
- Settings: add, edit, rename, set as default, blocked removal, and reload.
- The change sheet shows its effects before saving, and a task with a missing workflow can be recovered.
- `forms.e2e.ts` is adapted to the new label. Its `plan-deep` task now runs Clarify, because the test project's `clarify` override no longer applies to it.

**Commands:** `pnpm typecheck && pnpm test` must pass after every single subtask (with `--maxWorkers=4 --minWorkers=1` on a busy machine). `pnpm test:browser` runs only in subtask 10.

**Documentation:** README, `architecture.md`, `quickstart.md`, `github-automation.md`, `implementation-factory.md` and CLI help describe the precedence rule, the commands and the label order. The same goes into `SKILL.md`, by hand on the finished branch and before the merge.

## Explicit Non-Goals

- Workflows that extend other workflows, or that are shared between projects.
- Storing or versioning a copy of a workflow in the task.
- Changing the workflow after the implementation has started.
- Rewriting tasks automatically when a workflow is renamed.
- A shorter lifecycle without master plan, approval or split.
- Starting an intake with a workflow label, or choosing a workflow from issue text or a slash command.
- Per-workflow `sandbox`, `setup`, `safety`, `concurrency`, `git` or `server` settings.
- New rubrics, or Codex and Antigravity as reviewers in a sandbox.
- Changes to this repository's own `smartflows.json`, `AGENTS.md` or `CLAUDE.md`.
