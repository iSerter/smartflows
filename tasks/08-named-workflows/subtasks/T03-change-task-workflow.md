# T03: Engine: rubric-aware pass identity, and preview and change of a task's workflow

- **Wave:** 2
- **Depends On:** `T01`, `T02`
- **Owned Paths:** `src/engine/state.ts`, `src/engine/state.implementation.test.ts`, `src/engine/state.rubric.test.ts`, `src/engine/workflowChange.ts`, `src/engine/workflowChange.test.ts`, `src/engine/workflows.ts`, `src/engine/engine.test.ts`, `src/engine/taskWorkflow.test.ts`, `src/schemas/wireTypes.ts`, `src/schemas/wireTypes.test.ts`, `src/index.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test --maxWorkers=4 --minWorkers=1`

---

# T03: Rubric identity, and changing a task's workflow

This is subtask 3 of the Master Plan. It is separate because it can withdraw a human approval, so it needs its own careful review.

## Read in the Master Plan

- `### Rubric as part of pass identity`
- `### Changing the workflow of a task`
- `## Edge Cases & Failure Modes` (rows about workflow changes and withdrawn approvals)
- `## Security & Policy Guardrails`

## Deliverables

### 1. Rubric in `evaluatePassProvenance` (`src/engine/state.ts`)

- A review counts for a pass only if its `passId` **and** `rubric` match. This holds for the exact SHA, for provenance, and for the `latest` review that an unverified pass reports.
- A later pass that caused a revision must match by rubric too: compare the rubric of the cause review with that of the configured pass.
- `findLastFullyVerifiedSha` follows from the same function.

### 2. `src/engine/workflowChange.ts` (new)

Evaluate the task with the old and the new config and return the effects as `WorkflowChangePreviewWire`:

- passes that become open, stay verified or disappear, compared by `(id, rubric)`
- whether the approval is withdrawn
- badge, next step, `canSplit` and `canImplement` before and after, including an `APPROVED_AUTO` plan that may no longer be split
- notes, such as "builds are now off", or that the split did not know the hot files
- a token: a hash of both choices, both resolved configs, the plan, ledger and review hashes, the approval, and the effects

Use the synchronous `evaluateTaskState` and `evaluatePassProvenance`, so that the same function runs inside the lock.

### 3. Engine methods (`src/engine/workflows.ts`)

```ts
previewTaskWorkflow(slug: string, choice: WorkflowChoice): Promise<WorkflowChangePreviewWire>
setTaskWorkflow(params: { slug: string; workflow: WorkflowChoice; token: string }): Promise<EvaluatedTaskState>
```

- Both delegate to the worktree engine for GitHub tasks, and resolve definitions through `configRoot`.
- `setTaskWorkflow` does everything under one `task.lock`: check, recompute, compare the token, write. The locked part is synchronous. It never takes the landing lock.
- The write sets or removes `manifest.workflow`, updates `preset` to the base preset, and removes the approval record if the rule says so. All artifacts stay.
- After the write, emit `task-updated`.
- Export a typed error for a refused change (`WorkflowChangeRefusedError`), with a code that separates a stale token from a state that does not allow the change. T06 maps it to 409.

### 4. Approval rule

Withdraw the approval only if the new workflow has an unverified pass that was not already open under the old one. If the old workflow is missing, any unverified pass withdraws it.

### 5. Refusals

Refuse when a run is live, the task is closed, the new workflow is unknown or unavailable, or any implementation record exists or is corrupt (use the exported `hasRecords`). The server's accepted operations are checked in T06.

## Boundaries

T04 runs in the same wave and owns `configLoader.ts`, `alerts.ts` and `src/server/`. Do not edit those files. CLI and server routes follow in T05 and T06.

## Tests

- same pass ID with another rubric: not verified, for exact SHA, for provenance and for the causing pass
- approval kept: a human-edited plan that was approved with open passes, where the passes stay the same
- approval withdrawn: badge `MASTER_NEEDS_REVISION` for an agent-written plan, `HUMAN_EDITED_DIFF_READY` for a human-edited one
- `APPROVED_AUTO` under a workflow without `allowAutoApproveForSplit`
- a new workflow that drops a later pass opens an earlier one that relied on it
- stale token after a second change, after an edit of the config and after a new review
- the change races with a starting command: one of them is refused
- refusal after the first implementation record, and with a corrupt one
- recovery of a task with a missing workflow, by restoring the entry and by changing the workflow
- naming the workflow that is the current default differs from following the project when the project has process overrides

## Acceptance criteria

- Nothing is written when the token does not match.
- `requireApprovedGraph` sees a withdrawn approval without any change to it.
- Typecheck and all unit tests pass.
