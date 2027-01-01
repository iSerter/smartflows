# Plan Proposal P02: Named Workflows Open Review Follow-ups (`11-workflow-followups`)

## 1. Problem & Constraints

Task `08-named-workflows` merged with 19 open code/integration review findings across the engine, config loader, CLI, GitHub intake/manager, and React Settings/New Task UI, plus 1 additional finding discovered before merge (20 items total). Every finding was re-verified against the current codebase and **all 20 still apply**:

- **Moderate (4 items):**
  1. **Sandbox builder login alerts mix up agents** (`src/engine/alerts.ts`): `collectSandboxAlerts` looks up `sandbox.logins` and deduplicates builders solely by `agentId`, ignoring that different workflows can bind the same `agentId` to different providers or OpenCode models. Missing logins can be dropped, wrong providers blamed, or fallback logins mis-evaluated.
  2. **One workflow's missing local builder blames the whole machine and drops later workflows** (`src/engine/configLoader.ts`, `src/engine/alerts.ts`, `src/cli/implementCommands.ts`, `web/src/features/settings/DoctorTab.tsx`): `collectSandboxReadiness` iterates anonymous `EffectiveSmartFlowsConfig[]`, sets a single `sandbox.agentProblem`, and `break`s on the first failure. Alerts and Doctor then blame the entire machine for a single named workflow's problem and hide further workflow failures.
  3. **Agent removal check in Settings is inaccurate with a named default workflow** (`web/src/model/settingsModel.ts`): `SettingsView` passes `computeProjectPreviewEffective` (which strips `defaultWorkflow` overrides) into `findAgentReferences`. As a result, an unused agent can be blocked (e.g., when the default workflow overrides a preset slot or defines its own `agents`) and a still-used agent can be removed (e.g., when the default workflow enables implementation while top-level `raw.implementation` has `enabled: false` plus `codeReviewPasses` referencing the agent), causing `saveProjectConfig` to fail.
  4. **Undefined agents in broken workflows are invisible in Planning and Passes editors** (`web/src/features/settings/PlanningTab.tsx`, `web/src/features/settings/PassesTab.tsx`): Dropdowns (`clarify.agent`, `synthesis.agent`, `synthesis.decomposerAgent`) and toggle lists (`proposals.agents`, `masterReviewPasses[].reviewers`) only render `Object.keys(effective.agents)`, hiding undefined agents so users cannot see or remove them visually.
- **Minor — Settings & Forms (5 items):**
  5. **Save errors blame the default workflow for broken top-level settings** (`src/engine/configLoader.ts`): `saveProjectConfig` prefixes every `WorkflowUnavailableError.path` from `resolveEffectiveConfig` with `workflows.<defaultWorkflow>.` whenever `defaultWorkflow` is a custom workflow, even when the failing slot came from top-level `raw.planning` or `raw.implementation`.
  6. **Prototype-key preset lookup crashes preview** (`web/src/model/settingsModel.ts`): `computePreviewEffective` evaluates `presets[presetName]` without `Object.hasOwn`, so `"extends": "constructor"` passes `Object` into `structuredClone` and throws `DataCloneError`.
  7. **New Task form misses non-summary differences between naming the default and following the project** (`src/schemas/wireTypes.ts`, `src/schemas/workflowCatalog.ts`, `web/src/model/workflowModel.ts`): `namedDefaultDiffersFromProject` only compares the 7 fields in `WorkflowSummaryWire`, missing differences like `planning.synthesis.agent`, `decomposerAgent`, `clarify.agent`, `proposals.blind`, pass rubrics/reviewers, or `integration.reviewWaves`.
  8. **"Open the task" in New Task form refuses when workflow became unavailable after creation** (`web/src/features/home/NewTaskSheet.tsx`): The secondary button is enabled when `created !== null`, but `handleSubmit(false)` still blocks on `if (!selectedAvailable)`.
  9. **Unknown `defaultWorkflow` selected in Workflows tab** (`web/src/model/workflowSettings.ts`, `web/src/features/settings/WorkflowsTab.tsx`): Verified still present after T10: when `raw.workflows` is empty and `defaultWorkflow` names a non-existent workflow, `resolveSelectedWorkflow` returns `defaultWorkflowName(raw)` (the unknown name), rendering Duplicate/Rename/Remove buttons whose handlers silently no-op.
- **Minor — Engine, CLI & API (5 items):**
  10. **`getImplementation` reports `readyToMerge: true` when workflow is missing** (`src/engine/workflows.ts`): `getImplementation` calls `getImplementationOwner(slug, 'lenient')` but ignores `workflow.issue`, disagreeing with `evaluateTaskState`.
  11. **`resolveConflict('merge')` clears `manifest.conflict` before `runMaster` resolves the workflow** (`src/engine/workflows.ts`): Clearing `manifest.conflict` before `runMaster` runs wipes the conflict choices if the workflow was deleted or `runMaster` fails before committing.
  12. **Mid-flight disconnect during `set-workflow` delegation reports false failure** (`src/cli/serverClient.ts`): `delegateSetWorkflowToServer` treats any `postToServer` `'offline'` result (including post-send socket resets) as `{ delegated: false }`, falling back locally and hitting `WORKFLOW_CHANGE_STALE_TOKEN` even when the server already applied the change.
  13. **CLI workflow test gaps** (`src/cli/workflowCommands.test.ts`): `review` preview test uses the same default first agent as the project config (not proving task config usage); `implement` preview with task config is not tested; missing-workflow refusal is not tested for `split`, `approve`, `check`, `ack-protected-paths`, and `ack-baseline`.
  14. **Misplaced JSDoc comment** (`src/engine/pairing.ts`): `assignCrossReviewers`'s JSDoc is attached to `export type ProposalForCrossReview`.
- **Minor — GitHub Intake (5 items):**
  15. **Crash between `createTask` and persisting `'task-created'` can requeue an existing task** (`src/github/intake.ts`): On resume at stage `'worktree-ready'`, `checkWorkflowChoice` runs even if `data/manifest.json` already exists in the worktree, resetting `stage` to `'queued'` and deleting `rec.workflow`.
  16. **Workflow removed during worktree creation aborts the drain pass** (`src/github/intake.ts`): `createTask` throws `UnknownWorkflowError`/`WorkflowUnavailableError` uncaught out of `processOne`, stopping `drainOnce` so later queued issues wait.
  17. **Workflow alert remains after issue closes for another reason** (`src/github/intake.ts`, `src/github/manager.ts`): Transitions to `'closed'` (404/410, PR, rejected author, claim 404/410, lost claim, `removeTask`) do not clear `github-workflow-<projectId>-<issueNumber>`.
  18. **`kick()` lost while `drain()` is running** (`src/github/intake.ts`): `drain(signal)` calls `drainOnce(signal)` once without checking `rerunRequested`, and `drainLoop()` clears `drainPromise` in a `.finally()` microtask rather than synchronously before re-checking `rerunRequested`.
  19. **Fixing config does not immediately start queued issues on non-polling hosts** (`src/github/manager.ts`): `reconcileProject` only calls `rt.worker.kick()` when `newlyCreated` is true, leaving queued issues stuck on standby hosts (`pollerHosts` excludes host) after config edits.
- **Post-review finding (1 item):**
  20. **Broken `smartflows.json` at end of `runPlanBatch` fails the command after saving all results** (`src/engine/workflows.ts`): Both return paths in `runPlanBatch` (Clarify pause and batch completion) call `this.getTaskStatus(slug)`, which calls `loadProjectConfig` and throws if `smartflows.json` is currently unparseable/invalid on disk.

### Constraints

- Maintain all repository invariants in `AGENTS.md`:
  - `src/schemas/wireTypes.ts` must remain zero-import (no `node:*`, no Zod, no engine imports).
  - `web/src/guards.test.ts` boundaries must hold (no disallowed engine imports, no dangerous HTML sinks).
  - `SandboxDoctorSection` (`src/engine/configLoader.ts`) must stay type-compatible with `SandboxReport` (`web/src/features/settings/DoctorTab.tsx`), verified by `expectTypeOf` in `web/src/features/settings/implementationSettings.test.ts`.
  - State remains computed, never stored; no new mutable stage cursors.
  - Preserve existing alert IDs and API shapes where backward compatibility is expected (`sandbox-builder-login-<agentId>`, `local-build-agents`, optional new wire fields).
  - All tests use `fake` providers and temporary `SMARTFLOWS_HOME` directories.
  - `pnpm typecheck`, `pnpm test`, and `pnpm test:browser` must all pass.

---

## 2. Existing Repo Primitives to Reuse

- **`src/schemas/workflowLayers.ts`**: `flattenWorkflow`, `defaultWorkflowName`, `workflowNames`, `ownGet` (`Object.hasOwn` pattern).
- **`src/schemas/presets.ts`**: `BUILTIN_PRESETS`, `resolveWorkflow`, `UnknownWorkflowError`, `WorkflowUnavailableError`.
- **`src/schemas/workflowCatalog.ts`**: `describeWorkflows` and `summarizeEffectiveConfig` (single authoritative source of catalog entries for server & CLI).
- **`src/engine/locks.ts`**: `commitMasterPlanWithCas` (already atomically clears `manifest.conflict = undefined` on successful commit at line 602), `loadManifest`, `loadLiveRuns`, `reapStaleInFlightRuns`.
- **`src/engine/state.ts`**: `evaluateTaskState` (canonical gating pattern `!manifest.resolution && workflowIssue` -> `readyToMerge: false`).
- **`src/engine/implementation/preflight.ts`**: `findMissingAgent` (already takes one `EffectiveSmartFlowsConfig` and its builder IDs).
- **`src/engine/taskWorktrees.ts`**: `readIndex` (already imported in `src/github/intake.ts`) for checking whether an indexed task worktree already holds `data/manifest.json`.
- **`src/cli/implementCommands.ts`**: `delegateLongAction`'s `ECONNREFUSED`-only fallback semantics for post-send disconnect safety.
- **`web/src/features/settings/ImplementationTab.tsx`**: `BuilderSelect`'s `${value} (not defined)` pattern and `PassListEditor`'s explicit-reviewer merging pattern.
- **`web/src/model/settingsModel.ts`**: `computePreviewEffective` (mirrors server `resolveWorkflow`), `collectAgentReferences`.
- **Existing test suites & fixtures**: `src/engine/alerts.test.ts`, `src/engine/configLoader.workflows.test.ts`, `src/engine/configLoader.implementation.test.ts`, `src/engine/taskWorkflow.test.ts`, `src/cli/workflowCommands.test.ts`, `src/cli/serverClient.test.ts`, `src/github/intake.test.ts`, `src/github/manager.test.ts`, `web/src/model/settingsModel.test.ts`, `web/src/model/workflowModel.test.ts`, `web/src/model/workflowSettings.test.ts`, `web/src/features/settings/implementationSettings.test.ts`, `web/e2e/workflows.e2e.ts`.

---

## 3. Proposed Architecture & Data Flow

Fixes are organized cleanly into 5 cohesive work areas with zero cross-layer boundary violations.

### 3.1 Engine Alerts, Config Loader & Pairing (Findings #1, #2, #5, #14)

1. **Per-(agentId, provider, model) sandbox login matching (`src/engine/alerts.ts`, Finding #1):**
   - Introduce a helper `loginForAgent(agentId: string, config: EffectiveSmartFlowsConfig, logins: BuilderLoginDoctorEntry[])` that reads `const agent = config.agents[agentId]` and matches `l.agentIds.includes(agentId) && l.provider === agent.provider && (agent.provider !== 'opencode' || l.model === agent.model)`.
   - Precompute a `Map<string, Set<string>>` mapping each builder `agentId` across `configs` to the distinct provider keys (`agent.provider === 'opencode' ? `${agent.provider}:${agent.model}` : agent.provider`).
   - Evaluate every `(config, agentId)` pair using `dedupeKey = `${agentId}\0${providerKey}``:
     - Look up `login = loginForAgent(agentId, config, sandbox.logins)`.
     - Evaluate fallback using `(config.fallbacks[agentId] ?? Object.keys(config.agents)).find((id) => id !== agentId && loginForAgent(id, config, sandbox.logins)?.available)`.
     - Aggregate by `dedupeKey` so that if one workflow has a fallback (`warning`) and another workflow using the same `(agentId, provider, model)` has no fallback (`critical`), the emitted alert upgrades to `critical` (no fallback message) rather than masking the critical failure.
   - Alert ID: use `sandbox-builder-login-${agentId}` when `providerKeys.get(agentId)!.size === 1` (preserving backward compatibility), and `sandbox-builder-login-${agentId}-${providerKey}` when multiple provider/model bindings exist for the same `agentId`.

2. **Workflow-scoped local build agent problems (`src/engine/configLoader.ts`, `src/engine/alerts.ts`, `src/cli/implementCommands.ts`, `web/src/features/settings/DoctorTab.tsx`, Finding #2):**
   - Introduce an internal/exported tagged entry `{ workflowName: string | null; config: EffectiveSmartFlowsConfig }` in `configLoader.ts`:
     - Project default (if `config.implementation.enabled`): `{ workflowName: null, config }`.
     - Named workflows from `evaluateNamedWorkflows` (if `wfConfig.implementation.enabled`): `{ workflowName: wfName, config: wfConfig }`.
   - Extend `SandboxReadinessSection` (and matching `SandboxReport` in `web/src/features/settings/DoctorTab.tsx`) with:
     ```ts
     workflowAgentProblems?: Array<{ workflow: string; detail: string }>
     ```
     keeping `agentProblem?: string` strictly for the project default (`workflowName === null`).
   - In `collectSandboxReadiness`, iterate **all** `buildingConfigs` **without `break`**:
     - When `entry.workflowName === null`, set `agentProblem = problem`.
     - When `entry.workflowName !== null`, append `{ workflow: entry.workflowName, detail: problem }` to `workflowAgentProblems` (skipping exact duplication if `entry.workflowName === defaultWorkflow` and `agentProblem === problem`).
   - In `collectSandboxAlerts` (`src/engine/alerts.ts`):
     - Keep `local-build-agents` (`severity: 'critical'`) strictly for `sandbox.agentProblem`.
     - For each `{ workflow, detail }` in `sandbox.workflowAgentProblems ?? []`, emit:
       - `id: 'local-build-agents-' + workflow`
       - `severity: 'warning'` (consistent with `workflow-broken-*` and `workflow-agents-*`)
       - `source: 'agent'`
       - `title: "Workflow '<workflow>' has no agent that can build or review on this machine"`
       - `detail` and remediation (`'Sign in to CLIs of two different families, such as Claude Code and Codex.'`).
   - In `describeSandbox` (`src/cli/implementCommands.ts`) and `SandboxSection` (`web/src/features/settings/DoctorTab.tsx`):
     - Keep the whole-machine summary (`sandboxSummary`) driven by `sandbox.agentProblem`, and render any `sandbox.workflowAgentProblems` as workflow-attributed lines/notices naming each workflow without claiming the whole machine cannot build.

3. **Accurate error-path attribution in `saveProjectConfig` (`src/engine/configLoader.ts`, Finding #5):**
   - Add a small pure helper `slotDefinedIn(container: { planning?: Record<string, unknown>; implementation?: Record<string, unknown> } | undefined, errPath: string): boolean` mapping `validateAgentReferences` paths (`planning.<slot>...` and `implementation.<slot>...`, stripping `[...]` indices) to their owning slot (`planning.clarify`, `planning.proposals`, `planning.synthesis`, `planning.masterReviewPasses`, `implementation.builder`, `implementation.codeReviewPasses`, `implementation.integrationReviewPasses`).
   - In `saveProjectConfig`:
     - On `resolveEffectiveConfig(raw)` throwing `WorkflowUnavailableError`: if `isCustomDefault` and `err.path` is set, inspect `wf = raw.workflows[raw.defaultWorkflow]`:
       - If `!slotDefinedIn(wf, err.path) && slotDefinedIn(raw, err.path) && wf.agents === undefined`, report the bare top-level path `err.path` (the broken setting is top-level, not in the workflow).
       - Otherwise report `workflows.${raw.defaultWorkflow}.${err.path}`.
     - In the custom-workflow validation loop (`for (const wfName of Object.keys(raw.workflows))`), apply the same check for inherited top-level project facts (`implementation.builder`): if `!slotDefinedIn(wf, err.path) && slotDefinedIn(raw, err.path) && wf.agents === undefined`, attribute to `err.path` (deduplicating identical `{ path, message }` issues across multiple workflows).

4. **Fix JSDoc placement (`src/engine/pairing.ts`, Finding #14):**
   - Move `export type ProposalForCrossReview = ...` above the JSDoc block so the doc comment attaches directly to `export function assignCrossReviewers`.

---

### 3.2 Engine Task Runtime & Workflow Recovery (Findings #10, #11, #20)

1. **Gate `readyToMerge` in `getImplementation` (`src/engine/workflows.ts`, Finding #10):**
   - Destructure `{ env, workflow }` from `await this.getImplementationOwner(slug, 'lenient')`.
   - Load `manifest = loadManifest(env.taskDir)` once and pass it to `readImplementationState`.
   - If `detail.state` exists and `!manifest.resolution && workflow.issue`, set `readyToMerge: false` on a shallow copy before calling `this.withActivity(...)`, matching `evaluateTaskState` verbatim.

2. **Preserve `manifest.conflict` until commit in `resolveConflict` (`src/engine/workflows.ts`, Finding #11):**
   - In `resolveConflict`:
     - Capture `const resolved = params.strategy === 'keep-human' ? null : await this.requireTaskConfig(slug)` and `const config = resolved ? resolved.config : this.getProjectConfig()`.
     - In `'merge'`: **remove** the premature `manifest.conflict = undefined` write before `runMaster`. Pass `config` to `this.addHumanNote({ ... }, config)`, then call `this.runMaster({ slug, noteIds: [mergeNote.id], onStarted: params.onStarted })`.
     - Because `commitMasterPlanWithCas` (`src/engine/locks.ts:602`) already clears `manifest.conflict = undefined` atomically inside `withTaskLock` when the merged master plan commits (and overwrites `manifest.conflict` if a new CAS conflict occurs), `manifest.conflict` and all three conflict choices stay completely intact if the workflow was deleted right before `runMaster` re-resolves it, or if `runMaster` fails before committing.
     - Similarly, in `'accept-candidate'`, rely on `commitMasterPlanWithCas` to clear `manifest.conflict` atomically upon commit instead of clearing it in a separate lock prior to commit.

3. **Tolerate broken `smartflows.json` at the end of `runPlanBatch` (`src/engine/workflows.ts`, Finding #20):**
   - Add a private helper `readFinalTaskState(slug: string, taskDir: string, fallbackConfig: EffectiveSmartFlowsConfig): Promise<EvaluatedTaskState>`:
     - Try `return (await this.getTaskStatus(slug)).state` first so that if `smartflows.json` is valid (even with a deleted custom workflow), `workflowIssue` and fresh config are reflected (preserving existing `taskWorkflow.test.ts` expectations).
     - In `catch`, fall back to computing state directly from disk artifacts with `fallbackConfig` (the config snapshot the command started with): `reapStaleInFlightRuns(taskDir)`, `loadManifest(taskDir)`, `readImplementationState(this.implementationEnv(slug, fallbackConfig), manifest, loadLiveRuns(taskDir))`, `evaluateTaskState({ taskDir, manifest, config: fallbackConfig, implementation: implementation?.state })`, plus `withActivity` if `state.implementation` is present.
   - Use `this.readFinalTaskState(slug, taskDir, config)` at both completion points in `runPlanBatch` (Clarify Gate pause and final batch completion) so saved proposals, reviews, and clarifications return cleanly without throwing when `smartflows.json` is broken on disk.

---

### 3.3 CLI Delegation & Test Coverage (Findings #12, #13)

1. **Preserve connection error code & forbid post-send fallback on `set-workflow` (`src/cli/serverClient.ts`, Finding #12):**
   - Extend `PostToServerResult` `'offline'` variant with `code?: string` (`err?.cause?.code ?? err?.code`).
   - In `delegateSetWorkflowToServer`:
     - Return `{ delegated: false }` only when `res.kind === 'no-token'` or (`res.kind === 'offline' && res.code === 'ECONNREFUSED'`).
     - On any other `res.kind === 'offline'` (such as `ECONNRESET`, `UND_ERR_SOCKET`, premature close, or timeout after the POST was sent), throw:
       `Lost the connection to smartflows serve (${res.error}) while updating the workflow of '${params.slug}'. The change may have been applied. Check it with: smartflows workflow ${params.slug}`
     - This prevents `workflowCommands.ts` from retrying locally with the now-stale CAS token and falsely telling the user the change was not applied.

2. **Expand CLI workflow tests (`src/cli/workflowCommands.test.ts`, Finding #13):**
   - **`review` preview proves task config usage**: Configure a custom workflow whose `planning.proposals.agents[0]` is `codex` (while project default has `claude-opus`), run `review --target P01 --yes` on a task using that workflow, and assert `stderr` shows `[codex×1]` (and recorded CLI calls use `codex`).
   - **`implement` preview proves task config usage**: Configure a `plan-standard` project (`implementation.enabled: false`, builder `claude-opus`) with a custom workflow that enables implementation and sets `builder: { agent: 'codex' }`, prepare an approved & split task on that workflow, and assert `implement` preview prints the task workflow's builder (`codex`) and run bounds rather than project config's disabled/claude-opus settings.
   - **Missing-workflow refusal across commands**: Create a task pointing to a custom workflow, remove that workflow from `smartflows.json`, and assert that `split`, `approve`, `check`, `ack-protected-paths`, and `ack-baseline` all reject with `UnknownWorkflowError` (before mutating task state or delegating to a running server).

---

### 3.4 GitHub Intake & Manager (Findings #15, #16, #17, #18, #19)

1. **Do not requeue an issue whose task already exists on disk (`src/github/intake.ts`, Finding #15):**
   - Add a helper `taskManifestExists(slug: string, tasksDir: string): boolean` that checks `readIndex({ homeDir, parentRepoId }).entries.find((e) => e.slug === slug)` and returns `true` iff `fs.existsSync(path.join(entry.worktreeDir, tasksDir, slug, 'data', 'manifest.json'))`.
   - Before Stage 4/5's `checkWorkflowChoice` check (currently `if (rec.stage !== 'task-created')`), also require `!taskManifestExists(slug, parentConfig.tasksDir)`. If the task already exists on disk (crash occurred between `createTask` and persisting `'task-created'`), skip requeuing and proceed through Stages 5–7 (which skip `createTask`, ensure provenance, advance stage to `'task-created'`/`'running'`, and let `runPlanBatch` surface any workflow issue on the existing task).

2. **Handle workflow removal during worktree creation without aborting the pass (`src/github/intake.ts`, Finding #16):**
   - Wrap `await this.opts.parentEngine.createTask(...)` in Stage 6 with `try / catch`:
     - If `err instanceof UnknownWorkflowError || err instanceof WorkflowUnavailableError`, call `return this.requeueWithWorkflowAlert(issueNumber, { title: ..., detail: ... })` (passing `validNames` from `err` or `workflowNames(loadProjectConfig(...).raw, BUILTIN_PRESETS)`).
     - Returning `false` lets `drainOnce` continue immediately to subsequent queued issues instead of aborting the loop.

3. **Clear workflow alerts when an issue closes (`src/github/intake.ts`, `src/github/manager.ts`, Finding #17):**
   - Call `this.opts.onClearAlert?.(this.workflowAlertId(issueNumber))` on all 5 `'closed'` transitions in `IntakeWorker.processOne`:
     1. Issue GET returns 404/410
     2. `issue.pull_request` is truthy
     3. Author not in `allowedActors`
     4. Claim comment POST returns 404/410
     5. Lost multi-host claim
   - Also clear `github-workflow-${projectId}-${issueKey}` in `GithubPollerManager.removeTask` when closing the matching issue record.

4. **Never drop `kick()` during `drain()` or at `drainLoop()` completion (`src/github/intake.ts`, Finding #18):**
   - Update `drain(signal)` to run a `do { this.rerunRequested = false; await this.drainOnce(signal) } while (this.rerunRequested && !this.stopped && !signal?.aborted)` loop.
   - In `drain`'s completion `finally` (when `this.drainPromise === tracked`), clear `this.drainPromise = null` synchronously and, if `this.rerunRequested && !this.stopped`, call `this.kick()` (covering the case where a caller-supplied `signal` aborted or `drainOnce` rejected after a concurrent `kick()`).
   - In `drainLoop()`, wrap the `do ... while` in `try { ... } finally { this.drainPromise = null }` (instead of clearing `drainPromise` in a `.finally()` microtask), then if `this.rerunRequested && !this.stopped`, call `this.kick()`.

5. **Always kick worker on `reconcileProject` (`src/github/manager.ts`, Finding #19):**
   - At the end of `GithubPollerManager.reconcileProject`, replace `if (newlyCreated) { rt.worker.kick() }` with unconditional `rt.worker.kick()`.
   - When no issues are in `ACTIVE_INTAKE_STAGES`, `drainOnce` performs zero network I/O and returns immediately. When queued issues exist on a non-polling standby host (or polling host) after a config fix, they begin draining at once.

---

### 3.5 Wire Types, Catalog & Web Settings / New Task UI (Findings #3, #4, #6, #7, #8, #9)

1. **Server-computed `differsFromProjectDefault` flag (`src/schemas/wireTypes.ts`, `src/schemas/workflowCatalog.ts`, `src/cli/workflowCommands.ts`, `web/src/model/workflowModel.ts`, Finding #7):**
   - Add optional `differsFromProjectDefault?: boolean` to `WorkflowCatalogEntryWire` in `src/schemas/wireTypes.ts`.
   - Export a pure `configsEqual` / `namedDefaultDiffersFromProjectConfig(raw, workflowName)` helper from `src/schemas/workflowCatalog.ts` using deterministic `stableStringify` (reused by `src/cli/workflowCommands.ts`, removing duplicate `stableStringify`).
   - In `describeWorkflows(rawInput)`: resolve the project default config once (tolerating unavailability), and for any entry with `choice !== null && isDefault && available`, set `differsFromProjectDefault: stableStringify(resolved.config) !== stableStringify(projectDefaultConfig)` (when the project default is also available).
   - In `web/src/model/workflowModel.ts`: in `namedDefaultDiffersFromProject(catalog, entry)`, return `entry.differsFromProjectDefault` directly whenever `typeof entry.differsFromProjectDefault === 'boolean'`, falling back to `!workflowSummariesEqual(entry.summary, projectDefault.summary)` only when the field is absent.

2. **Safe `Object.hasOwn` preset lookup (`web/src/model/settingsModel.ts`, Finding #6):**
   - In `computePreviewEffective`:
     ```ts
     const presetName =
       typeof flat.preset === 'string' && Object.hasOwn(presets, flat.preset)
         ? flat.preset
         : 'plan-standard'
     const preset = structuredClone(
       Object.hasOwn(presets, presetName) ? presets[presetName] : {}
     )
     ```
     eliminating `DataCloneError` for `"extends": "constructor"`, `"toString"`, `"__proto__"`, etc.

3. **Exact `findAgentReferences` with named default workflows (`web/src/model/settingsModel.ts`, Finding #3):**
   - When `raw` and `presets` are passed (project scope in `AgentsTab`):
     - Determine whether the active `defaultWorkflow` defines its own `agents`:
       ```ts
       const defWf =
         raw.defaultWorkflow && raw.workflows && Object.hasOwn(raw.workflows, raw.defaultWorkflow)
           ? raw.workflows[raw.defaultWorkflow]
           : undefined
       const defaultDefinesOwnAgents = Boolean(
         defWf && typeof defWf === 'object' && !Array.isArray(defWf) && defWf.agents !== undefined
       )
       ```
     - If `!defaultDefinesOwnAgents`: compute the true default effective config `computePreviewEffective(raw, presets, null)` and collect references with prefix `''` (matching `resolveEffectiveConfig(raw)` exactly!).
     - If `defaultDefinesOwnAgents`: do NOT collect planning/implementation references from `computeProjectPreviewEffective` (the project default does not use `raw.agents`); only check `raw.fallbacks` if defined so removing a project agent does not leave dangling project fallback entries.
     - Then, as today, check every custom workflow `wfName` in `raw.workflows` where `wf.agents === undefined` via `computePreviewEffective(raw, presets, wfName)` with prefix `workflows.${wfName}.`.
   - When `raw` or `presets` is omitted (workflow scope in `AgentsTab` and existing 2-arg callers), keep `collectAgentReferences(agentId, effectiveConfig, '')`.

4. **Show undefined agents as `(not defined)` in Planning & Passes editors (`web/src/features/settings/PlanningTab.tsx`, `web/src/features/settings/PassesTab.tsx`, `web/src/features/settings/ImplementationTab.tsx`, Finding #4):**
   - In `PlanningTab.tsx`:
     - Add a small `AgentSelect` helper for `clarify.agent`, `synthesis.agent`, and `synthesis.decomposerAgent`: if `value && !agentIds.includes(value)`, render `<option value={value}>{`${value} (not defined)`}</option>` before the defined `agentIds`.
     - For `proposals.agents`: render `[...new Set([...agentIds, ...(effPlan.proposals?.agents ?? [])])]`; style undefined entries with danger tone and label `${id} (not defined)` so users can add a valid agent and toggle off the undefined one.
   - In `PassesTab.tsx`:
     - For explicit reviewers: render `[...new Set([...agentIds, ...(p.reviewers as string[])])]`; label undefined entries `${id} (not defined)` with danger tone so users can toggle them off cleanly.
   - In `ImplementationTab.tsx` (`PassListEditor`):
     - Label undefined explicit reviewer IDs (`!agentIds.includes(id)`) as `${id} (not defined)` for full visual consistency across all three editors.

5. **Allow "Open the task" in `NewTaskSheet` regardless of workflow availability (`web/src/features/home/NewTaskSheet.tsx`, Finding #8):**
   - In `handleSubmit(sendToPlanning)`:
     - Guard availability with `if ((!created || sendToPlanning) && !selectedAvailable)` (instead of `if (!selectedAvailable)`).
     - When `created && !sendToPlanning`, open the task via `finish(created.slug, false)` without re-checking workflow availability.
     - Update the primary button's disabled condition to `disabled={busy || !selectedAvailable || preview.needsConfirmation}` so "Start planning" reflects unavailability while "Open the task" remains enabled and functional.

6. **Never select an unknown `defaultWorkflow` in Workflows tab (`web/src/model/workflowSettings.ts`, `web/src/features/settings/WorkflowsTab.tsx`, Finding #9):**
   - In `resolveSelectedWorkflow(selected, raw, presets)`:
     - Check `exists(name) = projectNames.includes(name) || presetNames.includes(name)`.
     - Precedence: `selected` (if `exists`) -> `projectNames[0]` -> `defaultWorkflowName(raw)` (if `exists`) -> `raw.preset` (if in `presetNames`) -> `presetNames[0] ?? 'plan-standard'`.
   - In `WorkflowsTab.tsx` `handleConfirmRemove`: use `setSelectedName(resolveSelectedWorkflow(null, res.raw, presets))`.

---

## 4. Edge Cases & Failure Modes

- **Same `agentId` across 2+ workflows with same `(provider, model)` but different fallback availability (Finding #1):** Aggregating by `dedupeKey` ensures a workflow without a fallback (`critical`) is never downgraded to `warning` just because an earlier workflow had a fallback.
- **OpenCode models vs non-OpenCode providers (Finding #1):** OpenCode logins are keyed by `(provider, model)` in `probeBuilderLogins`, while other providers omit `model` on `BuilderLoginDoctorEntry`. `loginForAgent` checks `l.model === agent.model` only when `agent.provider === 'opencode'`.
- **Default workflow is a custom workflow with identical local-build agent problem (Finding #2):** When `raw.defaultWorkflow` points to `workflows.custom` with no overriding project process slots, both `workflowName: null` and `workflowName: 'custom'` would produce the exact same `findMissingAgent` message. Skipping the duplicate in `workflowAgentProblems` when `entry.workflowName === defaultWorkflow && agentProblem === problem` prevents emitting both `local-build-agents` and `local-build-agents-custom` for the same root cause, while preserving distinct workflow alerts whenever they differ.
- **`saveProjectConfig` with custom workflow overriding `agents` (Finding #5):** If `workflows.custom` replaces `agents` (removing `'claude-opus'`) while top-level `raw.implementation.builder.agent` is `'claude-opus'`, the top-level setting is valid for the project and only broken for `workflows.custom`. Checking `wf.agents === undefined` ensures we only attribute the error to top-level when the workflow inherited `raw.agents`.
- **JSON tab intermediate malformed states (Findings #4, #6, #9):** `computePreviewEffective` must tolerate non-string `preset`/`extends` (e.g., `null`, numbers, objects, `"constructor"`, `"__proto__"`), and `PlanningTab`/`PassesTab` must tolerate non-array/empty `agents` without crashing.
- **Simultaneous `NewTaskSheet` creation + config deletion (Finding #8):** If the workflow is deleted outright from `smartflows.json` (not just marked unavailable) after task creation, `selectedEntry` becomes `null` (`selectedAvailable` is `true`); if it becomes unavailable (`available: false`), `selectedAvailable` is `false`. In both cases, clicking "Open the task" opens the created task directly.
- **`resolveConflict('merge')` followed by another concurrent human edit (Finding #11):** Because `commitMasterPlanWithCas` overwrites `manifest.conflict` on CAS mismatch and clears `manifest.conflict = undefined` on commit, both failure recovery and nested conflicts behave deterministically without corrupting `manifest.json`.
- **Workflow deleted vs `smartflows.json` syntactically broken during `runPlanBatch` (Finding #20):**
  - If `smartflows.json` is valid JSON with a valid default workflow and only the task's named workflow was deleted, `getTaskStatus(slug)` succeeds and returns `workflowIssue` (unchanged behavior).
  - If `smartflows.json` is unparseable JSON, fails schema validation, or has a broken `defaultWorkflow`, `getTaskStatus(slug)` throws; `readFinalTaskState` catches and evaluates state using the batch's resolved `fallbackConfig` so all saved proposals/reviews succeed cleanly.
- **`IntakeWorker.drain(callerSignal)` aborted by caller while `kick()` arrived (Finding #18):** Clearing `this.drainPromise` before calling `this.kick()` in `finally` schedules the follow-up drain on `this.abortController.signal` without re-using the aborted caller signal or deadlocking `waitForIdle()`.
- **`IntakeWorker` crash right after `createTask` (Finding #15):** Even if `rec.stage` is still `'worktree-ready'`, detecting `manifest.json` in the indexed worktree prevents Stage 4/5 from resetting `stage` to `'queued'` and deleting `rec.workflow`. Stage 6 skips `createTask`, writes missing `00-github-intake.json` if needed, advances to `'task-created'` -> `'running'`, and launches `runPlanBatch`.

---

## 5. Security & Policy Guardrails

- **No prototype pollution or prototype-chain lookups:** Every dynamic key lookup on `presets`, `raw.workflows`, and `github.workflowLabels` uses `Object.hasOwn` (Finding #6, #9).
- **No sensitive payload leakage in Doctor/alerts:** `BuilderLoginDoctorEntry` and `SandboxReadinessSection` continue to expose only availability/provider/model/agentIds/detail/remediation — never tokens or staged credential paths (Findings #1, #2).
- **Strict fail-closed workflow gating:** `getImplementation` now enforces the same missing-workflow gate (`readyToMerge: false`) as `evaluateTaskState` so neither `/api/tasks/:slug` nor `/api/tasks/:slug/implementation` can advertise a mergeable state when a task's workflow is missing (Finding #10).
- **Human-edit & CAS safety preserved:** `resolveConflict('merge')` never discards `manifest.conflict` before an atomic CAS commit succeeds (Finding #11), and `delegateSetWorkflowToServer` never retries a mutating CAS-token request locally after an ambiguous post-send disconnect (Finding #12).
- **GitHub automation safety preserved:** `reconcileProject` still runs `effectiveGithubEnabled` and allowlist/coord/duplicate-repo checks before calling `rt.worker.kick()` (Finding #19); closing an issue clears stale workflow alerts without disabling safety checks (Finding #17).
- **Web bundle boundary preserved:** `src/schemas/wireTypes.ts` stays zero-import; `web/src/guards.test.ts` remains green; no `dangerouslySetInnerHTML` or Node imports introduced.

---

## 6. Verification Strategy

Every finding receives targeted automated tests (except #14, which is a pure JSDoc placement fix verified by typecheck/tests), followed by the full repository test gates:

| Finding | Test File(s) | What the Test Proves |
|---|---|---|
| **#1** | `src/engine/alerts.test.ts`, `src/engine/configLoader.implementation.test.ts` | Two workflows rebinding the same `agentId` to different providers (and OpenCode models): missing login is reported for the right provider/model, available login on another provider does not hide it, fallback uses matching `(provider, model)`, and `critical` wins over `warning`. |
| **#2** | `src/engine/configLoader.implementation.test.ts`, `src/engine/alerts.test.ts`, `web/src/features/settings/implementationSettings.test.ts` | Default local build healthy + two broken named workflows: `sandbox.agentProblem` is undefined, `sandbox.workflowAgentProblems` contains BOTH workflows, alerts emit `local-build-agents-<wf>` for each without `local-build-agents`, and `SandboxDoctorSection` matches `SandboxReport` type & rendering. |
| **#3** | `web/src/model/settingsModel.test.ts` | Named default workflow overriding `proposals.agents` / `agents` does NOT block removing an unused project agent; named default workflow enabling implementation while top-level has `enabled: false` + `codeReviewPasses` DOES block removing the referenced agent. |
| **#4** | `web/src/features/settings/implementationSettings.test.ts` (SSR render tests for `PlanningTab`, `PassesTab`, `ImplementationTab`) | Broken workflow referencing undefined agent `'ghost'` renders `ghost (not defined)` in Clarify/Synthesis/Decomposer selects, Proposals toggle list, and Passes explicit reviewers list. |
| **#5** | `src/engine/configLoader.workflows.test.ts` | Saving with custom `defaultWorkflow` + broken top-level `planning.clarify.agent` (and top-level `implementation.builder.agent`) reports bare `planning.clarify.agent` (not `workflows.<default>.planning.clarify.agent`), while broken slot inside the default workflow still reports `workflows.<default>.*`. |
| **#6** | `web/src/model/settingsModel.test.ts` | `computePreviewEffective` with `"extends": "constructor"` and `"preset": "toString"` does not throw and falls back cleanly to `plan-standard`. |
| **#7** | `src/schemas/workflowLayers.test.ts`, `web/src/model/workflowModel.test.ts` | `describeWorkflows` sets `differsFromProjectDefault: true` when only `planning.synthesis.agent` (not in `WorkflowSummaryWire`) differs from following the project, and `false` when configs match; `namedDefaultDiffersFromProject` honors the server flag. |
| **#8** | `web/e2e/workflows.e2e.ts` (or unit/model helper + browser e2e test) | In `NewTaskSheet`, create a task whose planning start fails, make its workflow unavailable on disk (`project-updated` refreshes catalog), click "Open the task", and assert the sheet closes and navigates to the created task without error. |
| **#9** | `web/src/model/workflowSettings.test.ts`, `web/src/features/settings/implementationSettings.test.ts` | `resolveSelectedWorkflow(null, { version: 1, preset: 'plan-standard', defaultWorkflow: 'missing' }, BUILTIN_PRESETS)` returns `'plan-standard'` (never `'missing'`), and `WorkflowsTab` renders a valid selectable preset rather than broken action buttons. |
| **#10** | `src/engine/taskWorkflow.test.ts` | After build reaches `readyToMerge: true`, delete the task's workflow and assert `engine.getImplementation(slug)` returns `state.readyToMerge === false` (matching `getTaskStatus`). |
| **#11** | `src/engine/taskWorkflow.test.ts` | Trigger CAS conflict on a task with a custom workflow, delete the workflow right before `runMaster` resolves it (or cause `runMaster` failure before commit), call `resolveConflict({ strategy: 'merge' })`, assert it throws AND `manifest.conflict` is still preserved on disk. |
| **#12** | `src/cli/serverClient.test.ts`, `src/cli/workflowCommands.test.ts` | Server applies `set-workflow` (or receives POST) and destroys the socket before replying: `delegateSetWorkflowToServer` throws a connection-lost error (does NOT return `{ delegated: false }`), and `workflow` CLI does NOT print "Workflow change was not applied"; `ECONNREFUSED` still falls back to local execution. |
| **#13** | `src/cli/workflowCommands.test.ts` | Tests proving `review` preview uses task workflow's first agent (`codex` vs project `claude-opus`), `implement` preview uses task workflow's enabled build & builder, and `split`, `approve`, `check`, `ack-protected-paths`, and `ack-baseline` refuse a missing workflow with `UnknownWorkflowError`. |
| **#14** | `pnpm typecheck && pnpm test` | Pure JSDoc comment relocation in `src/engine/pairing.ts`; no runtime behavior change. |
| **#15** | `src/github/intake.test.ts` | Simulate crash right after `createTask` (task `manifest.json` exists in worktree, issue record still at `'worktree-ready'`), remove the workflow from `smartflows.json`, resume `drain()`, and assert the issue is NOT reset to `'queued'` and `rec.workflow` is not wiped. |
| **#16** | `src/github/intake.test.ts` | Queue two issues (#1 on a custom workflow, #2 on `plan-standard`); remove #1's workflow during `ensureTaskWorktree` (via `gitExec` hook); assert #1 is requeued with a workflow alert AND #2 is processed in the same `drain()` pass. |
| **#17** | `src/github/intake.test.ts`, `src/github/manager.test.ts` | Raise a workflow alert for an issue, then close it via 404/410, rejected author, PR, lost claim, and `removeTask`; assert `onClearAlert` is called with `github-workflow-<projectId>-<issueNumber>` in each case. |
| **#18** | `src/github/intake.test.ts` | Call `kick()` while `drain()` is awaiting an in-flight API call (and when another issue is enqueued mid-drain); assert the second pass executes automatically without requiring another `kick()`. |
| **#19** | `src/github/manager.test.ts` | Configure a standby host (`pollerHosts: ['other-host']`), queue an issue with a missing workflow via `submitTrigger`, fix `smartflows.json`, call `reconcileProject(projectId)`, and assert the queued issue starts immediately without any polling. |
| **#20** | `src/engine/taskWorkflow.test.ts` | Corrupt `smartflows.json` (invalid JSON) while `runPlanBatch` is running (during proposal execution, and during Clarify Gate execution); assert `runPlanBatch` resolves cleanly with saved proposals/reviews (or clarifications) and valid `EvaluatedTaskState` instead of throwing. |

**Final validation commands (per `AGENTS.md`):**
1. `pnpm typecheck`
2. `pnpm test`
3. `pnpm test:browser` (required because `web/` and `src/server/`-adjacent wire/catalog code are modified)

---

## 7. Explicit Non-Goals

- No new workflow config schema keys in `smartflows.json` or `schemas/smartflows.schema.json`.
- No changes to the workflow layering semantics in `src/schemas/workflowLayers.ts` (which already uses `Object.hasOwn` and matches server resolution).
- No automatic invocation of `reconcileProject` from `ProjectWatcher` on raw IDE file edits (out of scope for Finding #19 and avoids transient parse errors during manual file editing).
- No redesign of `DoctorTab`, `WorkflowsTab`, or `NewTaskSheet` beyond the targeted fixes described in Findings #2, #4, #7, #8, and #9.
- No changes to `@iserter/cli-agents` or sandbox driver internals.
