# T30: SmartFlowsEngine implementation facade and amend-mode split

- **Wave:** 6
- **Depends On:** `T01`, `T02`, `T03`, `T05`, `T10`, `T11`, `T15`, `T19`, `T20`, `T26`, `T28`, `T29`
- **Owned Paths:** `src/engine/workflows.ts`, `src/engine/implementation/service.ts`, `src/engine/implementation/service.test.ts`, `src/index.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test`

---

## Goal
Expose the factory through thin engine methods. Put logic in `service.ts`; `workflows.ts` is already over 3,100 lines.

## Engine methods
- `runImplement(options)`, `runCheck(options)`, `stopImplementation(slug)`, `dismissEscalation`, `acknowledgeProtectedPaths`, `acknowledgeBaseline`, `getImplementation(slug)`, `getImplementationDiff(slug, taskId)` with a size cap, and awaited `setMilestoneHandler`.
- Each resolves worktree delegates like existing methods. Milestones must reach the parent handler. Local tasks never enter the worktree index, so `taskDir` never moves.
- Hold one `implement` or `check` lease per task and complete it on every path.
- `getTaskStatus` gathers git facts and passes the evaluated implementation state to `evaluateTaskState`. Skip git work when no records exist, so planning-only status stays cheap.
- `runImplement` and `runCheck` never call `maybeAutoCommitTask`, even with `autoCommit: true`.
- `runCheck` writes check records, uses zero tokens, and never lands or repairs.
- `--note` is saved with `addHumanNote` and supplied to the selected task.
- Accept an injected sandbox registry in engine options. Emit `implementation-updated` and task updates.

## Existing methods
- `setTaskResolution`, `cancelTaskRuns` and `cancelAllRuns` also abort the scheduler and its sessions. Cancelling keeps branches and refs and writes no landing.
- `runMaster` includes open escalation notes when asked to revise from an escalation, and uses the integration tip snapshot from T15 once work has landed.
- `runSplit` uses amend mode whenever any task has landed, including through `runApprove({ split: true })`. Use the amend prompt, splice with T11, allow one retry with the exact error, and refuse unsafe output. Without landings, behaviour is unchanged. Pass configured hot files to the split prompt only when implementation is enabled.
- `runUntilPause` continues into `runImplement` only if enabled, human-approved, and the caller sets an explicit `allowImplement` option. GitHub intake must never set it.

## Exports
Export the new public modules from `src/index.ts`, resolving any name collisions explicitly.

## Tests
Delegate routing, refusal of `APPROVED_AUTO`, disabled message, no auto-commit, cancel versus stop, amend through both routes, cheap planning status, zero-token check, and milestone forwarding. The full existing suite must pass.
