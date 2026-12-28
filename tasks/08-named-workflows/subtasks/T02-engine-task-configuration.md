# T02: Engine: task config accessors, manifest workflow, missing-workflow state and leases

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/engine/**`, `src/cli/**`, `src/server/**`, `src/github/**`, `src/schemas/artifacts.ts`, `src/schemas/wireTypes.ts`, `src/schemas/*.test.ts`, `src/index.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test --maxWorkers=4 --minWorkers=1`

---

# T02: Engine accessors, manifest, missing-workflow state and leases

This is subtask 2 of the Master Plan. After it, a task's stored workflow really decides how the engine runs it. The rename touches many folders on purpose, because typecheck must pass at the end.

## Read in the Master Plan

- `### Engine accessors and one configuration per command`
- `### Manifest and task creation`
- `### Missing workflow state and recovery` (the engine parts)
- `### The precedence rule` (old `preset` inputs)
- `### Subtasks and order`, `## Edge Cases & Failure Modes`, `## Security & Policy Guardrails`

## Deliverables

### 1. Accessors in `SmartFlowsEngine`

Replace `getConfig()` with `getProjectConfig()`, `getTaskConfig(slug)` and `requireTaskConfig(slug)`, and assign every engine method according to the caller table.

Keep this order: load the project config, find the task (GitHub worktree delegates included), call `requireTask`, then read the manifest and resolve. A folder with only a brief must still be adopted first.

### 2. Rename at every call site

Own all callers and their tests:

- `src/engine/workflows.ts`
- `src/cli/implementCommands.ts`, `src/cli/sandboxCommands.ts`
- `src/server/app.ts`, `src/server/implementationRoutes.ts`
- `src/github/intake.ts`, `manager.ts` and `sync.ts`
- `implementCommands.test.ts` and `worktreeFacade.test.ts`

The `getConfig` option of the intake worker, poller and syncer returns only the `github` section. It keeps its name.

Outside the engine, only keep today's inputs working. T05, T06 and T07 add the new behavior there.

### 3. Manifest and creation

- `TaskManifestSchema` gets `workflow`, and `preset` becomes an optional string on read. Creating and adopting still write `preset: basePreset`.
- `createTask({ slug, workflow? })` resolves the workflow and reads the brief file before the first `mkdir`. It refuses unknown and unavailable workflows. Adopted folders store no workflow.
- The callers in `bin.ts`, `app.ts` and `intake.ts` convert their `preset` input with `choiceFromLegacyPreset`.

### 4. One configuration per command

Public methods resolve once and pass the result to `executeClarifyCheck`, `runPropose`, `runCrossReviewsForProposals`, `runReview`, `runSplit` and `createPlanningSnapshot`. Nested steps must not read `smartflows.json` again. `runApprove` with `split` passes its resolved workflow to `runSplit`.

### 5. Leases (`src/engine/locks.ts`)

- `registerInFlightCommand` accepts the resolved workflow choice, compares it with `manifest.workflow` under `task.lock`, and refuses on a difference before any agent starts. Absent in the manifest equals `null`.
- `runPlanBatch` registers `plan` before `buildDeterministicContext` and holds it across Clarify, proposals and cross-reviews.
- The lease ends before `getTaskStatus` and `task-updated` on both ways out: a complete batch, and a pause at the Clarify Gate. It also ends when a step fails.
- `onStarted` stays with the first nested step, so an unavailable agent is still the direct answer.
- The conflict matrix already has the `plan` rules. Do not change its verdicts.

### 6. Missing workflow in `src/engine/state.ts`

- `evaluateTaskState` takes the issue as input and returns `workflowIssue`.
- For tasks that are not closed: gate `allPassesVerified` and `readyToMerge` explicitly with `!workflowIssue`, make every pass unverified, and set `canApproveDirectly`, `canSplit` and `canImplement` to false. The gated `readyToMerge` is also the one in the returned implementation state.
- `nextRunStep` is `pause` with the message. Closed tasks keep `done`.
- `canChange` is false once any implementation record exists or is corrupt.
- Add no badge and no "current step" field.
- `getTaskStatus` returns the workflow (`TaskWorkflowWire`) next to the config.

### 7. Two small shared helpers

- Extract the check "Clarify was already answered for the current brief" from `runPlanBatch` into `src/engine/clarifyGate.ts`. T04 needs it for run counts.
- Export `hasRecords` from `src/engine/implementation/service.ts`. T03 and T04 need it.

## Boundaries

- The rubric check and changing a workflow belong to T03. Run counts, Doctor and startup cleanup belong to T04.
- Hold `task.lock` only for synchronous work, and never take the landing lock for a workflow check.
- `requireApprovedGraph` and the local consent stay as they are.
- Do not change anything under `web/`, except if typecheck requires it because of a changed wire type. In that case, escalate instead of widening the scope.

## Tests

Use the `fake` provider and a temporary `SMARTFLOWS_HOME`. Put new tests into `src/engine/taskWorkflow.test.ts`. Cover the **Engine** list in `## Verification Strategy`, except the items about changing a workflow and about rubrics:

- in a `plan-standard` project, a `plan-deep` task runs three planners with high effort, all peer reviews and both master passes
- two tasks with different workflows run at the same time and record different agents and passes
- old manifests with `preset: "plan-deep"` and `preset: "nonsense"`
- a missing workflow during a live build and after completion; stop, details, diff and `openArtifactGates` keep working
- a missing workflow with `masterReviewPasses: []`: not verified, and a finished build is not ready to merge
- the `plan` lease has ended when `runPlanBatch` returns and when `task-updated` is sent, for both ways out; the badge after the pause is `NEEDS_CLARIFICATION`
- races, by editing the manifest directly: between resolving and leasing, during context building, between the steps of a batch, and between approve and split
- an unknown workflow name creates no folder, and a folder with only a brief can be planned directly

## Acceptance criteria

- No caller of `SmartFlowsEngine.getConfig()` is left.
- Tasks without `workflow` behave as before.
- Typecheck and all unit tests pass.
