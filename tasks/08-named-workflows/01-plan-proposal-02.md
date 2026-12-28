# Plan Proposal P02: Named Workflows and Working Task Presets

## 1. Problem & Constraints

### Problem Statement

SmartFlows currently resolves configuration once at the project level via `SmartFlowsEngine.getConfig()` (`src/engine/workflows.ts`), which reads `smartflows.json` with no task parameter. Although `smartflows new --preset`, `NewTaskSheet.tsx`, and `github.preset` accept a preset name and persist it to `tasks/<slug>/data/manifest.json`, no engine step ever reads `manifest.preset`. This causes concrete defects across CLI, server, Web UI, and GitHub automation:

1. **Task preset has no effect:** In a repository without `smartflows.json` (or in a `plan-standard` project), tasks created with `plan-deep`, `full-factory`, or `quick-build` still run with `plan-standard` settings (2 planners, 1 review per proposal, `sufficiency` pass only, `implementation.enabled: false`).
2. **UI launch divergence:** `web/src/features/home/NewTaskSheet.tsx` hardcodes only `plan-standard` and `plan-deep`, preselects `plan-standard` even in `full-factory` projects, computes its own `reviewsPerPlan` (`1` or `'all-peers'`) that overrides `planning.crossReview`, and promises a `security` pass that never executes in a `plan-standard` project. Starting a task from `NewTaskSheet` therefore runs differently than clicking "Start planning" on `HomeView` / `TaskWorkspace`.
3. **Preview mismatch:** `POST /api/tasks/:slug/preview` (`src/server/app.ts`) overlays `body.preset` onto the full raw project config, so project process overrides still mask the selected preset; previews for existing tasks ignore the task's own workflow.
4. **Silent corruption on invalid names:** `smartflows new <slug> --preset nonsense` exits `0` and writes an invalid `manifest.json`, rendering the task `UNREADABLE`.
5. **Incomplete CLI help & rigid presets:** `--preset` help in `src/cli/bin.ts` lists only `plan-standard | plan-deep` despite 4 built-in presets, and projects cannot define custom named workflows (e.g. `feature`, `bugfix`, `refactor`).

### Answered Product Decisions (from `00-clarifications.md`)

1. **Override precedence (`override-precedence`):**
   - The chosen workflow or built-in preset wins for **process slots**: all `planning` slots (`clarify`, `proposals`, `crossReview`, `synthesis`, `masterReviewPasses`), `implementation.enabled`, `implementation.codeReviewPasses`, `implementation.integrationReviewPasses`, and `implementation.integration.reviewWaves`.
   - Project top-level overrides supply **repository facts** to every workflow: `agents` (each with both `model` and `effort`), `fallbacks`, `implementation.checks`, `implementation.worktreeSetupCmd`, `implementation.setup`, `implementation.builder`, `implementation.sandbox` (plus `implementation.integration.branchPrefix` and `hotFiles` when project top-level overrides `integration`).
   - If the project does not override top-level `agents`, the base preset's own `agents` (and `effort`) apply.
   - A named workflow may override any allowed slot itself, and that wins over everything.
   - Whole-slot replacement applies everywhere (never field-merging); `effort` is never split from an agent record.
   - Project top-level **process** overrides apply in full only when a task uses the project's top-level preset default. (Accepted consequence: in a project that enables builds at the top level, a task created with `plan-deep` does not build.)
2. **Live workflow resolution (`workflow-edit-lifetime`):** Tasks store only the workflow name and read it live on every step. Edits to a workflow apply to open tasks from their next step. A task whose workflow is missing stops with a clear message until the workflow is restored or another workflow is chosen.
3. **Legacy tasks (`existing-tasks-preset`):** Existing tasks created before this feature (which have `manifest.preset` but no `manifest.workflow`) ignore the old `manifest.preset` and continue using the project's default configuration, while allowing the user to explicitly assign a workflow later.
4. **Post-creation workflow switching (`change-workflow-after-creation`):** Users can change a task's workflow after creation **until implementation starts**. Before confirming, the user sees which master review passes or approvals become outdated; existing artifacts are kept intact.

### Hard Constraints & Invariants

- **Backward compatibility:** Existing `smartflows.json` (`version: 1` with `preset` and overrides) and existing `manifest.json` files must keep working without migration.
- **Schema parity:** Zod schemas (`src/schemas/config.ts`) and `schemas/smartflows.schema.json` must remain strictly synchronized with `additionalProperties: false` / `.strict()` (enforced by `src/schemas/implementationConfig.test.ts`).
- **Computed state only:** `evaluateTaskState` and `evaluateImplementationState` remain pure functions of disk artifacts, records, config, and git. No mutable "current step" cursor is stored.
- **Safety invariants preserved:** Human `APPROVED` (never `APPROVED_AUTO`) before implementation, human-recorded local build consent (`src/engine/implementation/localConsent.ts`), GitHub allowlist/safety checks (`src/schemas/githubSafety.ts`), and subscription-only CLIs (`claude`, `agy`, `codex`, `opencode`). Issue text must never choose arbitrary settings.
- **UI & wire boundaries:** `src/schemas/wireTypes.ts` stays free of `node:*`, Zod, and Node-coupled engine imports. `web/src/guards.test.ts` import/storage/DOM guards hold. SSE events carry no page state; all action starts go through `web/src/state/actions.ts`.
- **Protected repo files & browser test rule (`notes-for-run.md`):** Do not modify `smartflows.json`, `AGENTS.md`, or `CLAUDE.md`. Implementation must end with one final integration subtask (depending on all others) that adds/updates `web/e2e/` browser tests and runs `pnpm test:browser`; no other subtask runs `pnpm test:browser`.

---

## 2. Existing Repo Primitives to Reuse

- **Config schemas & resolution:**
  - `src/schemas/config.ts`: `PresetNameSchema`, `AgentConfigSchema`, `PlanningConfigPartialSchema`, `RawImplementationConfigSchema`, `ImplementationIntegrationSchema`, `RawSmartFlowsConfigSchema`, `EffectiveSmartFlowsConfigSchema`, `GithubConfigBaseSchema`.
  - `src/schemas/presets.ts`: `BUILTIN_PRESETS`, `getPresetTemplate`, `resolveEffectiveConfig`, `definedSlots`, `validateAgentReferences`.
  - `schemas/smartflows.schema.json` and recursive parity test in `src/schemas/implementationConfig.test.ts`.
  - `src/schemas/zodIssues.ts`: `toIssues` for human-readable validation errors.
  - `src/schemas/githubSafety.ts`: zero-import `validateGithubSafety` / `GithubConfigLike` shared between Node and browser.
- **Config loading, previews & alerts:**
  - `src/engine/configLoader.ts`: `loadProjectConfig`, `saveProjectConfig`, `ConfigValidationError`, `previewBatchCost`, `runDoctor`, `collectAlertsForProject`.
  - `src/engine/alerts.ts`: `collectAuthAlerts`, `requiredAgentIds`.
- **Engine, locks & state evaluation:**
  - `src/engine/workflows.ts`: `SmartFlowsEngine` (`configRoot` already points to primary repo even in GitHub worktree delegates), `getSandboxRegistry(config)`, `withTaskLock`, `loadManifest`, `saveManifestUnsafe`, `reapStaleInFlightRuns`, `implementationOwner`.
  - `src/engine/state.ts`: `evaluateTaskState`, `evaluatePassProvenance`.
  - `src/engine/implementation/records.ts`: `loadImplementationRecords` (determines whether implementation has started without storing a cursor).
  - `src/engine/implementation/preflight.ts`: `requireApprovedGraph`, `ImplementRefusedError`.
  - `src/engine/implementation/localConsent.ts`: `findMissingLocalConsent`, `recordLocalConsent`.
- **Server, operations & error mapping:**
  - `src/server/errors.ts`: `errorResponse`, `describeError`, `parseRequest`, `RequestError`.
  - `src/server/operations.ts`: `TaskOperations` (`expectedActivity` concurrency guard).
  - `src/server/app.ts` & `src/server/implementationRoutes.ts`: `PreviewRequestSchema`, `loadImplementationPreview`, `/api/tasks`, `/api/tasks/:slug`, `/api/tasks/:slug/actions/:action`, `/api/config`, `/api/presets`.
- **GitHub automation:**
  - `src/github/triggers.ts`: `candidatesFromIssueEvents`, `candidatesFromComments`, `classifyCandidates`.
  - `src/github/intake.ts`: `IntakeWorker` (stages 0–7, `00-github-intake.json` provenance).
  - `src/github/poller.ts` & `src/github/manager.ts`: `ProjectPoller`, `GithubPollerManager.submitTrigger`.
  - `src/github/types.ts`: `TriggerCandidate`, `IssueRecordSchema`, `GithubIntakeProvenanceSchema`.
- **Web UI primitives & models:**
  - `web/src/model/settingsModel.ts`: `ConfigDraft`, `computePreviewEffective`, `resetRawSlot`, `setImplementationSlot`, `setImplementationField`, `findAgentReferences`, `reorderArray`.
  - `web/src/model/formDefaults.ts`: `useForm` (preserves user edits during background SSE refetches).
  - `web/src/model/taskPresentation.ts`: `deriveNextAction`, `TASK_BADGE_PRESENTATION`.
  - `web/src/state/actions.ts` (`useTaskAction`) & `web/src/state/queries.ts` (`configQuery`, `presetsQuery`, `taskQuery`, `previewQuery`).
  - `web/src/ui/`: `Sheet`, `ModalDialog`, `Button`, `StatusPill`, `Switch`, `CollapsibleSection`, `pushToast`.
  - `web/src/features/settings/`: `SettingsView.tsx`, `PlanningTab.tsx`, `PassesTab.tsx`, `ImplementationTab.tsx`, `GitHubTab.tsx`.
  - `web/src/features/workbench/sheets/`: `AgentPicker.tsx`, `BatchPreviewBox.tsx`.

---

## 3. Proposed Architecture & Data Flow

### 3.1 Configuration Schema & `preset` vs `workflow` Design

**Decision on `preset` vs `workflow`:** `preset` stays as the project's built-in base preset (and legacy manifest field) for 100% backward compatibility with `version: 1` configs and manifests. `workflow` / `defaultWorkflow` / `workflows` are introduced alongside it as the unified task-facing concept whose valid namespace is `BUILTIN_PRESETS ∪ keys(workflows)`.

#### `smartflows.json` (`src/schemas/config.ts` & `schemas/smartflows.schema.json`)

1. **Workflow name validation (`WorkflowNameSchema`):**
   - Regex `/^[a-z0-9][a-z0-9._-]{0,63}$/` (prevents whitespace, path/shell metacharacters, and prototype keys like `__proto__`, `constructor`, `prototype`).
   - Built-in preset names (`plan-standard`, `plan-deep`, `full-factory`, `quick-build`) are **forbidden** as keys in `workflows` (disallowing shadowing keeps `extends` and UI/CLI selection unambiguous).
2. **`WorkflowConfigSchema` (`.strict()`):**
   ```ts
   export const WorkflowConfigSchema = z.object({
     description: z.string().min(1).max(200).optional(),
     extends: z.string().min(1).default('plan-standard'),
     agents: z.record(z.string(), AgentConfigSchema).optional(),
     fallbacks: z.record(z.string(), z.array(z.string())).optional(),
     planning: PlanningConfigPartialSchema.optional(),
     implementation: RawImplementationConfigSchema.optional()
   }).strict()
   ```
   - **Project-only keys explicitly excluded** (rejected by `.strict()` and `additionalProperties: false`): `$schema`, `version`, `tasksDir`, `preset`, `defaultWorkflow`, `workflows`, `concurrency`, `git`, `safety`, `server`, `github`.
3. **Top-level additions to `RawSmartFlowsConfigSchema`:**
   - `defaultWorkflow: z.string().min(1).optional()` — names either a built-in preset or a key in `workflows`.
   - `workflows: z.record(WorkflowNameSchema, WorkflowConfigSchema).optional()`
4. **GitHub additions to `GithubConfigBaseSchema` & `RawGithubConfigSchema`:**
   - `workflow: z.string().min(1).nullable().default(null)` — optional default workflow for GitHub issues (replaces `preset` in new configs; `preset` stays accepted and acts as fallback when `workflow` is `null`).
   - `labelWorkflows: z.record(z.string().min(1), z.string().min(1)).default({})` — maps exact GitHub label names to workflow/preset names.
5. **Addition to `EffectiveSmartFlowsConfigSchema`:**
   - `workflow: z.string().min(1)` (always populated with the resolved workflow name, e.g. `'plan-standard'`, `'plan-deep'`, `'feature'`, `'bugfix'`; `preset` continues to hold the resolved root built-in `PresetName`).
6. **`TaskManifestSchema` (`src/schemas/artifacts.ts`):**
   - Add `workflow: z.string().min(1).optional()`.
   - Keep `preset: PresetNameSchema` (populated with the resolved root built-in `PresetName` at creation/switch time so older readers stay valid).
   - **Legacy discriminator:** `manifest.workflow === undefined` identifies a pre-feature task -> `manifest.preset` is ignored and the project default configuration is used. All newly created tasks write `manifest.workflow`.

### 3.2 Deterministic Layered Config Resolution (`src/schemas/presets.ts`)

Introduce `UnknownWorkflowError` (carrying `workflowName: string` and `validNames: string[]`) and extend `resolveEffectiveConfig(rawInput?: unknown, opts?: { workflow?: string }): EffectiveSmartFlowsConfig`, plus helper exports:
- `getDefaultWorkflowName(raw: RawSmartFlowsConfig): string` -> `raw.defaultWorkflow ?? raw.preset ?? 'plan-standard'`
- `listValidWorkflowNames(raw: RawSmartFlowsConfig): string[]` -> `[...Object.keys(raw.workflows ?? {}), ...BUILTIN_PRESET_NAMES]`
- `validateWorkflowDefinitions(raw: RawSmartFlowsConfig): void` — runs on every `loadProjectConfig` and `saveProjectConfig`:
  1. Rejects any key in `raw.workflows` colliding with `BUILTIN_PRESETS`.
  2. Validates every `workflows[k].extends` target exists in `BUILTIN_PRESETS ∪ keys(raw.workflows)`.
  3. Detects `extends` cycles via DFS/visited set and throws `ConfigValidationError` naming the exact cycle path (e.g. `workflows.a.extends: Circular workflow inheritance: a -> b -> a`).
  4. Validates `raw.defaultWorkflow` (if set), `raw.github?.workflow` (if non-null), and every value in `raw.github?.labelWorkflows` exist in `BUILTIN_PRESETS ∪ keys(raw.workflows)` with a message listing all valid names.
  5. Resolves and runs `validateAgentReferences` on the project default AND on every custom workflow in `raw.workflows` (so broken custom workflows fail fast at save/load time, while unused built-in presets do not break projects that removed `opencode` from `raw.agents`).

#### Exact Precedence Rules in `resolveEffectiveConfig(raw, { workflow })`

Let `projectDefaultName = getDefaultWorkflowName(raw)` and `targetName = opts?.workflow ?? projectDefaultName`.

1. **Validate `targetName`:** If `targetName` is neither a built-in preset nor a key in `raw.workflows`, throw `UnknownWorkflowError(targetName, listValidWorkflowNames(raw))`.
2. **Determine resolution branch:**
   - **Branch A — Built-in preset acting as the project's top-level default** (`targetName` is in `BUILTIN_PRESETS`, AND `raw.defaultWorkflow === undefined ? targetName === (raw.preset ?? 'plan-standard') : targetName === raw.defaultWorkflow`):
     - Base: `getPresetTemplate(targetName)`.
     - Apply **all** top-level `raw` overrides (exact existing behavior: project-only + repo-fact + process overrides).
   - **Branch B — Non-default built-in preset** (`targetName` is in `BUILTIN_PRESETS` and not Branch A):
     - Base: `getPresetTemplate(targetName)`.
     - Apply **project-only** top-level fields (`tasksDir`, `concurrency`, `git`, `safety`, `server`, `github`).
     - Apply **repository-fact** top-level overrides only:
       - `agents` (if `raw.agents` defined; otherwise keep base preset's `agents` including its `effort`)
       - `fallbacks` (if `raw.fallbacks` defined)
       - `implementation.checks`, `worktreeSetupCmd`, `setup`, `builder`, `sandbox` (each if defined in `raw.implementation`)
       - `implementation.integration`: preserve base preset's `reviewWaves`, taking `branchPrefix` and `hotFiles` from `raw.implementation.integration` if defined.
     - Keep base preset's **process** slots untouched (`planning.*`, `implementation.enabled`, `implementation.codeReviewPasses`, `implementation.integrationReviewPasses`, `implementation.integration.reviewWaves`).
   - **Branch C — Named workflow `W` in `raw.workflows`** (whether chosen explicitly or via `defaultWorkflow`):
     - Walk `extends` from `W` to its root built-in preset `P`, producing ordered chain `[W_1, ..., W]` (ancestor to child).
     - Start from `getPresetTemplate(P)`.
     - Apply **project-only** top-level fields and **repository-fact** top-level overrides exactly as in Branch B.
     - For each layer `L` in `[W_1, ..., W]`, apply every explicitly defined slot in `L` as a **whole-slot replacement**:
       - `agents`, `fallbacks`
       - `planning.{clarify, proposals, crossReview, synthesis, masterReviewPasses}`
       - `implementation.{enabled, builder, checks, worktreeSetupCmd, setup, codeReviewPasses, integrationReviewPasses, sandbox, integration}`
     - Recompute `planning.synthesis.maxAutoRevisionsPerInvocation ?? Math.max(1, sumReviseRounds)` if `synthesis` was overridden without an explicit value.
3. Set `effective.preset = rootPresetName` and `effective.workflow = targetName`.
4. Parse with `EffectiveSmartFlowsConfigSchema.parse(effective)` and run `validateAgentReferences(parsed)`.

Note: A named workflow `W` resolves to the exact same `EffectiveSmartFlowsConfig` whether it is selected as `defaultWorkflow` or explicitly picked on a task.

#### Workflow Catalog Helper (`describeWorkflowCatalog(raw)`)

Returns `WorkflowCatalogEntryWire[]` (defined in `src/schemas/wireTypes.ts`) for every custom workflow + every built-in preset:
- `{ name, kind: 'custom' | 'builtin', extends?: string, description?: string, isDefault: boolean, available: boolean, unavailableReason?: string, summary?: { clarifyEnabled, planners, reviewsPerProposal, masterReviewPasses, implementationEnabled, codeReviewPasses, integrationReviewPasses, reviewWaves, sandboxBackend } }`
- Built-in presets whose agents were removed from `raw.agents` return `available: false` with `unavailableReason` rather than crashing `GET /api/config`.

### 3.3 Engine Per-Task Config & Missing Workflow Handling (`src/engine/workflows.ts`, `src/engine/state.ts`)

1. **Per-task resolution on `SmartFlowsEngine`:**
   - `getTaskConfig(slug: string, manifest?: TaskManifest): EffectiveSmartFlowsConfig`
     - Always loads `raw` from `this.configRoot` (primary repository root — automatically works for GitHub worktree delegates without reading untrusted worktree `smartflows.json`).
     - If `manifest.workflow === undefined`, returns `resolveEffectiveConfig(raw)` (legacy task uses project default).
     - Otherwise returns `resolveEffectiveConfig(raw, { workflow: manifest.workflow })`, throwing `UnknownWorkflowError` / `ConfigValidationError` if missing or invalid.
   - **Switch all task-scoped engine methods** from `this.getConfig()` to `this.getTaskConfig(slug)`:
     - `runPlanBatch`, `executeClarifyCheck`, `answerClarifications`, `runPropose`, `runCrossReviewsForProposals`, `runReview`, `runMaster`, `runApprove`, `runSplit`, `resolveConflict`, `implementationOwner` (covering `runImplement`, `runCheck`, `getImplementation`, `getImplementationDiff`, `getMissingLocalConsent`, `allowLocalBuild`, `acknowledgeProtectedPaths`, `acknowledgeBaseline`, `openArtifactGates`), `createPlanningSnapshot`.
   - Keep `this.getConfig()` only for project-level lookups (`tasksDir`, `listTaskSlugs`, `resolveTaskLocation`, `getTaskDir`, `doctor`, `server`).
   - Update `src/server/app.ts` startup sandbox reaping to reap whenever the default config OR any defined workflow has `implementation.enabled: true`.
   - Update `src/github/sync.ts` timeout lookup to use `parentEngine.getTaskConfig(slug)` (with safe fallback to `parentEngine.getConfig()` if workflow is missing).

2. **Task creation (`createTask`):**
   - Accept `workflow?: string` and `preset?: string` (alias). If both are provided and differ, throw before touching disk.
   - Resolve `targetWorkflow = params.workflow ?? params.preset ?? getDefaultWorkflowName(raw)`.
   - Validate via `resolveEffectiveConfig(raw, { workflow: targetWorkflow })` **before** creating any directory or file (`fs.mkdirSync` only runs after validation passes!).
   - Persist `manifest.workflow = targetWorkflow` and `manifest.preset = resolved.preset`.

3. **Missing workflow recovery in `getTaskStatus` & `evaluateTaskState`:**
   - Add `missingWorkflow?: { name: string; reason: string; availableWorkflows: string[] }` to `EvaluatedTaskState` (`src/engine/state.ts`) and `MissingWorkflowWire` (`src/schemas/wireTypes.ts`).
   - In `getTaskStatus(slug)`: attempt `resolveEffectiveConfig(raw, { workflow: manifest.workflow })`. If it throws `UnknownWorkflowError` or agent-reference error (while `manifest.json` itself parsed cleanly), do **not** throw or mark the task `UNREADABLE`. Instead, evaluate read-only state using the project default config for reading existing artifacts and pass `missingWorkflow` into `evaluateTaskState`:
     - When `missingWorkflow` is set and `!manifest.resolution`:
       - `canApproveDirectly = false`, `canSplit = false`, `canImplement = false`.
       - `nextRunStep = { action: 'pause', reason: "Workflow '<name>' is missing or invalid in smartflows.json. Restore it or choose another workflow." }`.
   - Every executing engine method calls strict `this.getTaskConfig(slug)` and refuses immediately with `UnknownWorkflowError` until the workflow is restored or switched.
   - `getTaskStatus(slug)` returns `config: taskConfig`, so `GET /api/tasks/:slug` automatically delivers each task's own effective config to all Workbench sheets (`ProposeSheet`, `MasterSheet`, `ReviewSheet`, `ImplementSheet`, `ApproveSheet`).

4. **Changing a task's workflow (`previewWorkflowChange` & `setTaskWorkflow`):**
   - `previewWorkflowChange(slug, targetWorkflow)` computes a `WorkflowChangeImpactWire` (purely derived from disk state + `evaluateTaskState`):
     - Checks eligibility: allowed iff `!manifest.resolution`, no live in-flight runs, and implementation has **not** started (`!hasImplementationRecords(taskDir)` and `!manifest.implementation`).
     - Resolves `nextConfig = resolveEffectiveConfig(raw, { workflow: targetWorkflow })` and runs `evaluateTaskState` on `(taskDir, { ...manifest, workflow: targetWorkflow }, nextConfig)`.
     - Computes:
       - `outdatedMasterPasses`: passes in `nextConfig.planning.masterReviewPasses` that are not verified on the current master plan SHA.
       - `droppedMasterPasses`: passes previously required that are no longer in `nextConfig`.
       - `approvalOutdated: boolean`: `true` iff the current master plan has a valid `manifest.approval` AND `outdatedMasterPasses.length > 0`.
       - `implementationChanged: { from: boolean; to: boolean }`.
       - `processChanges`: concise diff summary (clarify, planners, reviewsPerProposal, masterReviewPasses, implementation).
   - `setTaskWorkflow({ slug, workflow })`:
     - Validates `workflow` resolves cleanly.
     - Acquires `withTaskLock(taskDir, ...)`, re-checks no in-flight runs, not closed, and no implementation records on disk (preventing race conditions).
     - Recomputes `approvalOutdated`; updates `manifest.workflow = workflow`, `manifest.preset = nextConfig.preset`, clears `manifest.approval = undefined` iff `approvalOutdated` (never deletes proposals, reviews, master plan, history, or task graph files).
     - Emits `task-updated` and returns `{ manifest, state, impact }`.

### 3.4 Server API Routes (`src/server/app.ts`, `src/server/implementationRoutes.ts`, `src/server/errors.ts`)

- **Error mapping (`src/server/errors.ts`):** Map `UnknownWorkflowError` to HTTP `400` with `{ ok: false, error, validWorkflows }` (and HTTP `409` when `setTaskWorkflow` is blocked by started implementation or in-flight runs via `WorkflowChangeRefusedError`).
- **`GET /api/config` & `PUT /api/config`:** Include `defaultWorkflow: string` and `workflows: WorkflowCatalogEntryWire[]` in the JSON response (alongside `raw`, `effective`, `configPath`, `existsOnDisk`).
- **`POST /api/tasks`:** Validate body via strict Zod schema accepting `workflow?: string` and `preset?: string`; reject unknown names with HTTP `400` before creating any folder.
- **`POST /api/tasks/:slug/preview` (`PreviewRequestSchema`):**
  - Accept `workflow?: string` (and legacy `preset?: string` as `z.string().min(1).optional()`, validated against `raw` via `resolveEffectiveConfig`).
  - If `body.workflow` or `body.preset` is supplied (e.g. `NewTaskSheet` with `slug: '_new'`), resolve via `resolveEffectiveConfig(raw, { workflow: body.workflow ?? body.preset })`.
  - Otherwise, if `slug !== '_new'`, resolve via `engine.getTaskConfig(slug)`.
  - Otherwise fall back to `engine.getConfig()`.
- **`src/server/implementationRoutes.ts`:** Update `refuseEarly` and `loadImplementationPreview` to use `engine.getTaskConfig(slug)` instead of `engine.getConfig()`.
- **`POST /api/tasks/:slug/workflow/preview`:** Accepts `{ projectId?, workflow }`, returns `{ ok: true, impact: WorkflowChangeImpactWire }`.
- **`POST /api/tasks/:slug/actions/set-workflow`:** Routed through `operations` (`expectedActivity` guard) in `/api/tasks/:slug/actions/:action`, calls `engine.setTaskWorkflow({ slug, workflow: body.workflow })`, returns `{ ok: true, result }`.

### 3.5 CLI Interface (`src/cli/bin.ts`, `src/cli/implementCommands.ts`, `src/cli/installer.ts`)

- **`smartflows new <slug>`:** Add `--workflow <name>` and keep `--preset <name>` as an alias; update help text to list all 4 built-in presets (`plan-standard | plan-deep | full-factory | quick-build`) plus project workflows. Invalid names fail with exit code `1` and leave no folder behind.
- **`smartflows init` & `smartflows install`:** Update `--preset <name>` help text to list all 4 presets and validate against `PresetNameSchema` before writing.
- **`smartflows workflows [--json]`:** Lists all custom workflows and built-in presets, marking the default and showing base, planners, review passes, and build status.
- **`smartflows workflow <slug> [name] [--yes]`:**
  - Without `[name]`: prints the task's current workflow (or legacy project default / missing workflow status).
  - With `[name]`: calls `previewWorkflowChange`, displays any outdated passes or approval invalidation, prompts for confirmation in TTY if passes/approval become outdated (unless `--yes`), and applies via server delegation (or `--direct`).
- **`smartflows plan / propose / review / master / split / implement / check / run`:**
  - Load `engine.getTaskConfig(slug)` (not `loadProjectConfig().effective`) for `previewBatchCost`, confirmation checks, and `prepareImplement`.
  - `smartflows status [slug]` prints the task's `workflow` (and warns clearly if `state.missingWorkflow` is set).
  - `smartflows doctor` prints `Default workflow: <name>` and lists custom workflow count.

### 3.6 GitHub Automation (`src/github/`)

- **`src/schemas/githubSafety.ts`:** Update `GithubConfigLike` with `workflow: string | null` and `labelWorkflows: Record<string, string>`. Allow `enabled: true` when at least one of `triggers.label`, `triggers.slashCommand`, or non-empty `labelWorkflows` is configured.
- **`src/github/triggers.ts`:**
  - `candidatesFromIssueEvents` matches `ev.label?.name === cfg.triggers.label` **or** `Object.hasOwn(cfg.labelWorkflows, ev.label?.name ?? '')`. When matched via `labelWorkflows`, attaches `workflow: cfg.labelWorkflows[labelName]` to `TriggerCandidate`.
  - `classifyCandidates` keeps exact allowlist/actor/PR/dedupe checks unchanged.
- **`src/github/poller.ts` & `src/github/manager.ts`:**
  - Poll `issueEvents` whenever `cfg.triggers.label !== null || Object.keys(cfg.labelWorkflows).length > 0`.
  - `submitTrigger` (`eventId` and fallback event pagination) recognizes both `cfg.triggers.label` and keys of `cfg.labelWorkflows`, attributing workflow strictly from the GitHub API event payload (never trusting caller-supplied fields).
- **`src/github/intake.ts` & `src/github/types.ts`:**
  - Persist optional `workflow?: string` on `IssueRecordSchema` and `GithubIntakeProvenanceSchema`.
  - In Stage 1 (after author allowlist check), resolve workflow deterministically:
    1. `rec.workflow` (from the triggering mapped label)
    2. First key in `Object.keys(cfg.labelWorkflows)` present in `issue.labels`
    3. `cfg.workflow`
    4. `cfg.preset` (legacy fallback)
    5. Project default (`undefined`)
  - In Stage 6, pass `workflow` into `parentEngine.createTask({ slug, workflow, briefContent, allowIndexedWorktree: true })`. If the resolved workflow is no longer valid in `smartflows.json`, emit a warning alert and close/pause cleanly without creating a corrupt task.

### 3.7 Web UI (`web/src/`)

1. **`NewTaskSheet.tsx`:**
   - Reads `defaultWorkflow` and `workflows` catalog from `configQuery(projectId)`.
   - Replaces hardcoded 2-option select with grouped dropdown (**Project workflows** + **Built-in presets**), preselecting `defaultWorkflow`, disabling any built-in preset whose agents are missing with tooltip/reason.
   - Displays concise workflow summary chips (clarify, cross-reviews, master review passes, implementation on/off) directly from the resolved workflow entry — never promising passes that will not run.
   - Changing workflow resets `agents` to that workflow's `planning.proposals.agents` (unless user edits them afterward).
   - **Launch & preview parity:** Removes hardcoded `reviewsPerPlan` completely. Passes `{ action: 'plan', workflow }` (and `agents` only when changed from the workflow's default) to `useActionPreview`, and passes `{ agents }` to `startPlanning` only when customized — otherwise sends `{}` so launching from `NewTaskSheet` and clicking "Start planning" on `HomeView` / `TaskWorkspace` execute the exact same config and preview matches reality.
2. **Settings UI (`SettingsView.tsx`, `WorkflowsTab.tsx`, `GitHubTab.tsx`, `web/src/model/settingsModel.ts`):**
   - Add `'workflows'` to `SettingsTabId` in `web/src/lib/router.ts` and tab bar in `SettingsView.tsx`.
   - Header selector becomes **"Default workflow"** (lists custom workflows + built-in presets; picking a built-in sets `preset` and clears `defaultWorkflow`, picking a custom sets `defaultWorkflow`).
   - New `WorkflowsTab.tsx`:
     - Lists custom workflows (default badge, base, summary, Set default / Edit / Duplicate / Remove) and built-in presets (read-only overview + Set default / Duplicate as custom workflow).
     - Add workflow modal/panel (validates name pattern, uniqueness, no built-in shadowing, base selection).
     - Full visual editor for a custom workflow: description, rename (cascading `extends`, `defaultWorkflow`, `github.workflow`, `github.labelWorkflows`), `extends` selector (filtering out cycle-creating targets), whole-slot editors with `Inherited` / `Override` pills and `Reset` buttons for all planning slots, `masterReviewPasses`, `implementation.enabled`, `codeReviewPasses`, `integrationReviewPasses`, `implementation.integration.reviewWaves`, and collapsible advanced repo-fact slot overrides (`agents`, `fallbacks`, `builder`, `checks`, `worktreeSetupCmd`, `setup`, `sandbox`).
     - Update `findAgentReferences` in `settingsModel.ts` to also scan `raw.workflows` so `AgentsTab` warns before removing an agent referenced by a workflow.
   - Update `GitHubTab.tsx`: replace "Preset override" with "Default workflow" (all workflows + built-ins) and add a `Label → Workflow` mapping editor for `github.labelWorkflows`.
3. **Task Lists & Workbench (`HomeView.tsx`, `TaskWorkspace.tsx`, `InfoTab.tsx`, `ProvenancePopover.tsx`, `ChangeWorkflowSheet.tsx`, `taskPresentation.ts`):**
   - Show `manifest.workflow` (or `Project default (legacy)` when absent) in `HomeView` task rows and `InfoTab`.
   - When `state.missingWorkflow` is set: `HomeView` surfaces the task in "Needs your attention" with a `"Missing workflow"` danger pill; `deriveNextAction` returns `action: 'change-workflow'` with CTA `"Change workflow"` and clear explanation.
   - Add `ChangeWorkflowSheet.tsx` accessible from `InfoTab` and the missing-workflow `NextActionCard`: fetches `POST /api/tasks/:slug/workflow/preview`, clearly lists outdated master passes / approval invalidation / implementation toggle changes, notes that existing artifacts are kept, disables confirmation if implementation has started, and submits `set-workflow` via `useTaskAction`.

---

## 4. Edge Cases & Failure Modes

| Scenario | Expected Behavior |
|---|---|
| Invalid workflow name in CLI (`--workflow` / `--preset`), API (`POST /api/tasks`, `/preview`), or `smartflows.json` | Refused before any file or directory is created; error lists all valid built-in and custom workflow names; non-zero exit / HTTP 400. |
| Workflow shadows built-in preset name (`workflows: { "plan-deep": ... }`) | Rejected at schema/config load & save with `ConfigValidationError`. |
| Circular or dangling `extends` (`a -> b -> a`, `a -> missing`) | Detected deterministically during `validateWorkflowDefinitions`; rejected with cycle trace or valid-name list. |
| Disallowed project-only key inside a workflow (`server`, `github`, `concurrency`, `tasksDir`, `safety`, `git`) | Rejected by Zod `.strict()` and JSON Schema `additionalProperties: false`. |
| Project overrides `agents` without `opencode` | `loadProjectConfig` succeeds if project default and custom workflows don't reference `opencode`. Selecting `plan-deep` fails cleanly at task creation/switch/preview with missing-agent message; `NewTaskSheet` marks `plan-deep` unavailable. |
| Project overrides `agents` (with custom effort) vs omits `agents` | If omitted, `plan-deep` / `full-factory` use `buildDefaultAgents('high')` and `plan-standard` / `quick-build` use `'medium'`. If overridden at project top-level, all workflows inherit project `agents` (with their model and effort) unless a named workflow overrides `agents` as a whole. |
| Two tasks run concurrently with different workflows | `getTaskConfig(slug)` resolves per-task with no shared mutable config; `RunQueue` enforces project concurrency; `getSandboxRegistry(taskConfig)` isolates differing sandbox images/limits. |
| Workflow edited while a task is between steps | Live read applies edits from the next step; `evaluateTaskState` immediately reflects added/removed `masterReviewPasses` or `implementation.enabled`. |
| Workflow deleted or renamed while an open task uses it | Task stays readable (never `UNREADABLE`); `state.missingWorkflow` pauses `runUntilPause`, disables approve/split/implement, blocks execution steps with `UnknownWorkflowError`, and directs user to restore the workflow or switch via `ChangeWorkflowSheet` / `smartflows workflow`. |
| Workflow deleted after implementation already started | Switching is locked once implementation records exist; task pauses with explicit guidance to restore `<name>` in `smartflows.json`. |
| Workflow deleted for a `COMPLETED` or `CANCELLED` task | Task remains viewable in terminal state without error; if reopened later, missing-workflow guard activates cleanly. |
| Switching workflow when `APPROVED` master plan now needs a new pass (e.g. `plan-standard` -> `plan-deep`) | Impact preview warns that `security` pass is unverified and current approval will be cleared; on confirm, `manifest.approval` is cleared while all artifacts remain on disk; badge recomputes to `MASTER_NEEDS_REVISION`. |
| Switching workflow when all required passes are already verified (e.g. `plan-deep` -> `full-factory`) | Impact preview shows no outdated passes; existing `APPROVED` / `SPLIT_COMPLETE` stays valid and build becomes available immediately. |
| Switching workflow while a run is active or after implementation starts | Refused atomically under `withTaskLock` (and `expectedActivity` on server) with clear 409 error. |
| Legacy task (`manifest.preset` set, `manifest.workflow` absent) | Ignores old `manifest.preset`, resolves via project default config; user can explicitly assign a workflow until implementation starts. |
| GitHub issue carries multiple labels mapped in `labelWorkflows` | Triggering label wins first; otherwise deterministic first matching key in `Object.keys(cfg.labelWorkflows)` order. |
| GitHub worktree contains modified `smartflows.json` | Ignored — worktree delegate's `this.configRoot` always reads the primary repository's `smartflows.json`. |

---

## 5. Security & Policy Guardrails

1. **No untrusted workflow or setting injection from GitHub:**
   - GitHub issues and comments can **never** supply raw config overrides, agent definitions, checks, commands, or arbitrary workflow parameters.
   - Workflow selection on GitHub issues is restricted strictly to **pre-configured workflows** in the primary repository's `smartflows.json`, selected only by configured `github.labelWorkflows`, `github.workflow`, or `github.preset` — and gated by `github.allowedActors` and `github.requireAllowlistedAuthor`.
   - `GithubPollerManager.submitTrigger` continues to re-derive actor, label, and event strictly from the GitHub API rather than trusting request payloads.
   - Worktree delegates always resolve configuration from `this.configRoot` (primary repo), never from untrusted branch files inside the worktree.
2. **Safety invariants cannot be weakened by any workflow:**
   - **Human approval before build:** `canImplement` (`src/engine/state.ts`) and `requireApprovedGraph` (`src/engine/implementation/preflight.ts`) continue to require `approval.status === 'APPROVED'` (never `APPROVED_AUTO`), regardless of workflow settings.
   - **Local unsandboxed consent:** Even if a workflow sets `implementation.enabled: true` and `implementation.sandbox.backend: 'local'`, `findMissingLocalConsent` (`src/engine/implementation/localConsent.ts`) still enforces host-local recorded human consent (project notice + per-issue consent bound to `issueNumber` for GitHub tasks). Neither `--yes` nor an agent nor a workflow can grant consent.
   - **Project-only security/operational controls:** `safety`, `server`, `github`, `concurrency`, `git`, and `tasksDir` are forbidden inside workflow definitions (rejected by strict Zod and JSON schemas).
   - **Subscription-only CLIs:** `CliProviderIdSchema` remains strictly limited to `claude-code`, `antigravity`, `codex`, `opencode`, and test-only `fake`.
3. **Input & prototype hardening:**
   - `WorkflowNameSchema` (`/^[a-z0-9][a-z0-9._-]{0,63}$/`) prevents prototype pollution (`__proto__`, `constructor`, `prototype`), path traversal, and shell/HTML injection; all lookups use `Object.hasOwn`.
   - UI continues to satisfy `web/src/guards.test.ts` (zero `dangerouslySetInnerHTML`, zero `node:*` imports, `localStorage` restricted to `sf.theme`).
4. **Lock ordering & CAS:**
   - `setTaskWorkflow` holds only `task.lock` for milliseconds (never acquires landing lock) and uses `expectedActivity` via `TaskOperations` on HTTP routes so stale browser tabs cannot race with active runs.

---

## 6. Verification Strategy

### Subtask Structure & Integration Gate

Implementation will be decomposed into clean non-overlapping waves (Wave 0 shared schemas & wire types -> Wave 1 config resolution & engine per-task resolution -> Wave 2 server routes, CLI commands, GitHub label workflows & Web UI -> **final integration subtask** depending on all prior subtasks).
- Per `notes-for-run.md` (`NOTE-01`), **only the final integration subtask** adds/updates browser tests in `web/e2e/` and runs `pnpm test:browser` as part of its verification; all earlier subtasks verify with `pnpm typecheck` and targeted/full `pnpm test` (`--maxWorkers=4 --minWorkers=1` if needed).
- `smartflows.json`, `AGENTS.md`, and `CLAUDE.md` remain untouched.

### Automated Test Matrix (all using `fake` provider + temp `SMARTFLOWS_HOME`)

1. **Schema & Resolution Unit Tests (`src/schemas/workflowsConfig.test.ts`, updating `src/schemas/implementationConfig.test.ts`):**
   - Recursive key parity between `RawSmartFlowsConfigSchema` and `schemas/smartflows.schema.json` (strict `additionalProperties: false` everywhere).
   - Precedence matrix verifying Clarification #1:
     - Project without `smartflows.json` vs `plan-standard` project with `plan-deep` / `full-factory` / `quick-build` tasks.
     - Top-level repo facts (`agents` with effort, `fallbacks`, `checks`, `worktreeSetupCmd`, `setup`, `builder`, `sandbox`, `integration.branchPrefix`/`hotFiles`) inherited by non-default presets and named workflows.
     - Top-level `agents` omitted -> `plan-deep` gets `high` effort agents, `plan-standard` gets `medium`.
     - Top-level process overrides (`planning.*`, `implementation.enabled`, `codeReviewPasses`, `integrationReviewPasses`, `reviewWaves`) apply only to project default, NOT to `plan-deep` or custom workflows.
     - Multi-level `extends` chain (`quick-build <- team-base <- bugfix`) with whole-slot replacement.
   - Validation rejections: unknown `defaultWorkflow`, unknown `extends`, circular `extends`, built-in name shadowing, forbidden project-only keys inside workflow, invalid workflow name characters, unknown agent references inside custom workflows, unknown `github.workflow` / `github.labelWorkflows` targets.
2. **Engine & Concurrency Tests (`src/engine/workflows.named.test.ts`):**
   - In a `plan-standard` project, a `plan-deep` task runs with `plan-deep`'s 3 planners, `high` effort, `all-peers` cross-reviews, `sufficiency` + `security` master passes, and `implementation.enabled: false`.
   - Two tasks in one project (`plan-standard` and `plan-deep`, or `feature` and `bugfix`) run concurrently side by side, each invoking its own agents, review counts, and passes.
   - Legacy task (`manifest.preset: 'plan-deep'`, no `manifest.workflow`) ignores old `preset` and runs with project default config.
   - Live edit & deletion: editing a workflow affects the next step; deleting a workflow puts the task into recoverable `state.missingWorkflow` (not `UNREADABLE`), blocks execution steps with `UnknownWorkflowError`, and recovers cleanly after restore or `setTaskWorkflow`.
   - `previewWorkflowChange` & `setTaskWorkflow`: verifies outdated pass detection, approval clearing when new passes are unverified, approval preservation when passes are already verified, retention of all artifacts, and refusal once implementation has started or while a run is in flight.
   - `createTask` with unknown workflow throws `UnknownWorkflowError` listing valid names and leaves no directory on disk.
3. **CLI & Server API Tests (`src/server/server.test.ts`, `src/cli/workflowsCli.test.ts`):**
   - `smartflows new <slug> --workflow <name>` and `--preset <name>` (valid + invalid leaving no folder).
   - `smartflows workflows`, `smartflows workflow <slug> [name]`, `smartflows status` workflow display, and `smartflows plan` / `implement` batch preview using per-task workflow config.
   - `POST /api/tasks`, `POST /api/tasks/:slug/preview` (for `_new` with `workflow` and for existing tasks without `workflow`), `POST /api/tasks/:slug/workflow/preview`, `POST /api/tasks/:slug/actions/set-workflow`, `GET/PUT /api/config` catalog response.
   - Parity proof: starting a `plan-deep` task from `NewTaskSheet`'s API sequence vs `TaskWorkspace`'s "Start planning" runs identical agents, reviews, and passes matching the preview count.
4. **GitHub Worktree Tests (`src/github/triggers.test.ts`, `src/github/intake.test.ts`, `src/server/githubAutomation.e2e.test.ts`):**
   - Label-to-workflow selection via `github.labelWorkflows`, fallback to `github.workflow` / `github.preset` / project default.
   - GitHub worktree task runs its assigned workflow (`plan-deep` / custom workflow) while reading config strictly from primary repo `configRoot` (ignoring any modified `smartflows.json` in the worktree).
   - Untrusted issue body / outsider actor cannot select a workflow or bypass allowlist/local-consent gates.
5. **Web Model & Guard Tests (`web/src/model/settingsModel.test.ts`, `web/src/guards.test.ts`):**
   - Pure tests for `resolveWorkflowPreview`, cycle detection, rename cascading, whole-slot workflow editing/resetting, and `findAgentReferences` across `raw.workflows`.
6. **Final Integration Subtask — Browser E2E (`web/e2e/forms.e2e.ts`, `web/e2e/workflows.e2e.ts`):**
   - Update `web/e2e/forms.e2e.ts` for the unified workflow picker and verify form resilience during background SSE updates.
   - End-to-end Playwright flows in real Chromium (`pnpm test:browser`):
     - Settings → Workflows: add a custom workflow, edit slots, set as default, save `smartflows.json`, reload and verify persistence, duplicate and remove a workflow.
     - New Task form: preselects project default, lists custom workflows + all 4 built-in presets, preview updates accurately for each workflow, and starting from New Task form vs task page uses the same workflow config.
     - Task page: inspect workflow in `InfoTab`, switch workflow via `ChangeWorkflowSheet` with outdated-pass preview, and recover a task whose workflow was deleted from Settings.
7. **Documentation Verification:**
   - Update `README.md`, `docs/dev-guide/architecture.md`, `docs/dev-guide/github-automation.md`, `docs/dev-guide/quickstart.md`, `.agents/skills/smartflows/SKILL.md`, and CLI `--help` output.
   - Final checks: `pnpm typecheck`, `pnpm test`, and `pnpm test:browser` all pass cleanly.

---

## 7. Explicit Non-Goals

- **Shorter lifecycles that bypass core stages:** Workflows cannot skip the master plan, human approval gate, or subtask split. Lighter workflows only use what existing slots already permit (e.g., `clarify.enabled: false`, fewer planners, `reviewsPerProposal: 0`, empty `masterReviewPasses: []`, or `implementation.enabled: false`).
- **Sandbox reviewer support for Codex or Antigravity:** Making Codex or Antigravity work as sandboxed code reviewers is out of scope.
- **Rewriting built-in review rubrics:** Existing `builtin:*` rubrics remain unchanged.
- **Cross-project shared/global workflows:** Workflows are defined per repository in `smartflows.json`; global workflow libraries in `~/.smartflows/` are out of scope.
- **Snapshotting/freezing workflow copies into tasks:** Per Clarification #2, workflows are read live by name; freezing config snapshots inside task folders or building version-migration UIs is explicitly excluded.
- **Switching workflows mid-implementation:** Per Clarification #4, changing a task's workflow is disabled once implementation starts.
- **Inline workflow overrides from GitHub issue/comment text:** GitHub issues may select pre-configured workflows via configured labels/defaults only; free-form parameter parsing from issue text is excluded for security.
- **Modifying protected repository files:** This repo's own `smartflows.json`, `AGENTS.md`, and `CLAUDE.md` will not be modified.
