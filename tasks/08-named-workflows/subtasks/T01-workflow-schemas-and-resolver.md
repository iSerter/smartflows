# T01: Workflow schemas, shared layering module, resolver, catalog and config validation

- **Wave:** 0 _(Wave-0 Shared Contracts)_
- **Depends On:** _None_
- **Owned Paths:** `src/schemas/**`, `schemas/smartflows.schema.json`, `src/index.ts`, `src/engine/configLoader.ts`, `src/engine/configLoader.implementation.test.ts`, `src/engine/configLoader.workflows.test.ts`, `src/engine/alerts.ts`, `src/engine/alerts.test.ts`, `src/github/manager.ts`, `src/github/*.test.ts`, `src/server/*.test.ts`, `web/src/model/settingsModel.ts`, `web/src/model/settingsModel.test.ts`, `web/src/features/settings/GitHubTab.tsx`, `web/src/features/settings/SettingsView.tsx`, `web/src/features/settings/implementationSettings.test.ts`, `web/src/guards.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test --maxWorkers=4 --minWorkers=1`

---

# T01: Workflow schemas, layering module, resolver, catalog and validation

This is subtask 1 of the Master Plan. Every later subtask uses its contracts.

## Read in the Master Plan

- `### Configuration schema and workflow contents`
- `### The precedence rule`
- `### Shared layering module and resolver`
- `### Validation and the workflow catalog`
- `### GitHub workflow selection` (first three bullets only)
- `### Subtasks and order`, `## Edge Cases & Failure Modes`, `## Security & Policy Guardrails`

## Deliverables

### 1. Config schemas (`src/schemas/config.ts`, `schemas/smartflows.schema.json`)

- Add `defaultWorkflow`, `workflows`, `github.workflow` and `github.workflowLabels` to the raw schema. Add the two `github` fields to the effective GitHub schema as well (defaults `null` and `{}`).
- `WorkflowConfigSchema` is strict at every level. `extends` is required and names a built-in preset. Its `implementation.integration` contains only `reviewWaves`, which is required there, so no Zod default can slip in.
- Reuse the existing slot schemas for agents, fallbacks, planning, builder and review passes.
- Names match `^[a-z0-9][a-z0-9-]{0,39}$`. Refuse built-in preset names, `constructor` and `prototype`.
- Keep the JSON schema in sync by hand and update the object count in `implementationConfig.test.ts`.

### 2. `src/schemas/workflowLayers.ts` (new, no imports at all)

Export `WorkflowChoice`, `flattenWorkflow`, `defaultWorkflowName`, `workflowNames` and `choiceFromLegacyPreset` with the signatures in the plan.

- The output of `flattenWorkflow` has no `workflows` and no `defaultWorkflow`.
- Every lookup by name uses `Object.hasOwn`.
- Treat `implementation.integration` exactly as the two rules in the plan say. For a task that follows the project, the project's object passes through verbatim, and a default workflow's own `reviewWaves` is laid over it. For a task that names a workflow, the project's `reviewWaves` is never read.
- When a workflow is named, drop the project's process slots (`planning.*`, `enabled`, both review pass lists, `reviewWaves`) and keep the project's facts.

### 3. Resolver (`src/schemas/presets.ts`)

- `resolveWorkflow(raw, choice)` returns `{ choice, name, basePreset, config }`.
- `UnknownWorkflowError` carries `validNames`. `WorkflowUnavailableError` carries the name and a reason.
- `resolveEffectiveConfig(raw)` becomes `resolveWorkflow(raw, null).config`. Its result without new keys is identical to today's. `EffectiveSmartFlowsConfig` gets no workflow name.

### 4. Catalog (`src/schemas/workflowCatalog.ts`, new)

`describeWorkflows(raw)` returns one entry for "follow the project" (`choice: null`), then project workflows, then built-in presets. Each entry has name, description, base, default flag, `available` with a reason, and a summary computed from the *resolved* config: Clarify, planners, reviews, passes, and whether it builds. It never throws because of a broken named workflow.

### 5. Load and save (`src/engine/configLoader.ts`)

Implement the table in `### Validation and the workflow catalog`.

- `saveProjectConfig` resolves every named workflow and refuses with a `ConfigValidationError` whose path looks like `workflows.bugfix.planning.proposals.agents`. A built-in preset that needs a removed agent does not block saving.
- `loadProjectConfig` tolerates a broken named workflow, but refuses an unknown or unusable `defaultWorkflow`.
- Unknown targets in `github.workflow` or `github.workflowLabels` turn GitHub automation off through the existing `githubSafetyIssues` path.

### 6. GitHub safety (`src/schemas/githubSafety.ts`)

- `validateGithubSafety` and `effectiveGithubEnabled` get a **required** list of valid workflow names. The file stays import-free.
- Different values in `github.preset` and `github.workflow` are a safety issue.
- Adapt all callers: `configLoader.ts`, `alerts.ts`, `manager.ts` (three calls of `effectiveGithubEnabled`), `settingsModel.ts` (`validateGithubDraft`), and `GitHubTab.tsx`, which must pass the names. Adapt `SettingsView.tsx` only if `GitHubTab` needs another prop. No new UI belongs here.
- Extend `GithubConfigLike`, `RawGithubConfigObject`, `DEFAULT_GITHUB_CONFIG`, `BASE_SHARED.github` and every test fixture that builds a full `GithubConfig`.

### 7. Browser resolver (`web/src/model/settingsModel.ts`)

`computePreviewEffective` first calls `flattenWorkflow`, and accepts an optional choice. It also gets the missing `maxAutoRevisionsPerInvocation` fallback: `Math.max(1, sum of defaultReviseRounds)`.

### 8. Wire types (`src/schemas/wireTypes.ts`)

Define the shapes that server, CLI and web share, without imports from Zod, `node:*` or the engine:

- `WorkflowCatalogEntryWire`, including the summary
- `WorkflowIssueWire`: `{ name, reason, validNames, canChange }`
- `TaskWorkflowWire`: `{ choice, name, issue? }`
- `WorkflowChangePreviewWire`: the effects listed in `### Changing the workflow of a task`, plus `token`

## Boundaries

- Do not change the engine accessors, the manifest, `createTask`, the CLI or the server routes. T02 and later subtasks do that.
- Do not change `smartflows.json`, `AGENTS.md`, `CLAUDE.md` or anything under `.agents/`.

## Tests

Cover all items under **Schemas and resolver** in `## Verification Strategy`:

- a table test for every row of the precedence rule, for following and naming tasks, including `integration`, effort, and a named default with top-level overrides
- changing `defaultWorkflow` leaves a named workflow's config unchanged
- all four presets resolve as before when no new keys exist
- browser and server results are equal for a set of configs with workflows
- JSON schema parity, refused project-only keys, and the names `constructor`, `prototype` and `plan-deep`
- one broken workflow does not stop loading, but saving is refused
- `workflowLayers.ts` contains no import (next to the existing guards)
- `choiceFromLegacyPreset`: a value equal to the current default gives `null`, any other value gives the name

## Acceptance criteria

- Existing `version: 1` files load with the same effective config as before.
- All exports above are usable from Node, and `workflowLayers.ts`, `githubSafety.ts` and `wireTypes.ts` also from the browser.
- Typecheck and all unit tests pass, including the adapted tests in other folders.
