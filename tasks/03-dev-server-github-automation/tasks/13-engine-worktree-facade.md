# T12: Engine parent-project facade: configRoot, resolveTaskLocation, union listTaskSlugs, origin

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T07`
- **Owned Paths:** `src/engine/workflows.ts`, `src/engine/worktreeFacade.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/worktreeFacade.test.ts src/engine/engine.test.ts`

---

## Goal
Implement D01 and §3.2: worktree tasks appear under the parent project, through delegate engines.

## `src/engine/workflows.ts`
- **`SmartFlowsEngineOptions`:** add `configRoot?: string` and `homeDir?: string`, if not already injectable. `getConfig()` loads from `configRoot ?? repoRoot`, so a delegate reads the parent's live `smartflows.json`.
- **`resolveTaskLocation(slug)`** returns `{ kind:'primary', engine:this, taskDir } | { kind:'worktree', engine: SmartFlowsEngine, taskDir, entry: TaskWorktreeEntry }`.
  - It reads the index through `readIndex` from `src/engine/taskWorktrees.ts`. Cache by index mtime, so there is one `existsSync` when absent.
  - Index entries are authoritative for their slugs.
  - Delegates are lazily created and cached per slug: `new SmartFlowsEngine({ repoRoot: entry.worktreeDir, configRoot: this.repoRoot, registry, lockDir, workRootDir, homeDir, onEvent: this.onEvent, parentProjectId })`.
  - Delegate events are emitted with the **parent** `projectId`. Whichever mechanism the engine uses to stamp `projectId` on events must be overridden for delegates.
  - A delegate never resolves further delegates: it must not read the index.
- **Public per-slug dispatch.** Each public per-slug method begins with `const loc = this.resolveTaskLocation(slug); if (loc.kind==='worktree') return loc.engine.<same>(...args)`. This covers: `getTaskStatus`, `getTaskDir`, `runPlanBatch`, suggest, review, master generation, approve, brief/master edits, clarifications read/answer, conflict resolve, cancel/complete/reopen, split/task-graph, artifact reads, and anything the server calls per slug. Audit `src/server/app.ts` call sites to make the list complete. Internal pipeline code is unchanged.
- **`runPlanBatch` (and other context/snapshot entry points) for worktree tasks** force `includeWorkingTree: false`.
- **`listTaskSlugs()`** returns the sorted, deduped union of the primary `tasksDir/*` and `validateIndex().valid` slugs.
  - Missing entries are removed from the index (`removeEntry`).
  - They are reported through a new `getWorktreeIndexWarnings()` / event, so the alerts layer can show them.
- **`createTask({ slug, ... })`** on the primary engine rejects a slug already present in the index with a typed error. Add an internal option so that intake (T14) can create into a delegate after `ensureTaskWorktree`: the parent `createTask` dispatches to the delegate when the slug is indexed.
- **Task summary/detail `origin`:** for worktree tasks, read `data/00-github-intake.json` from the delegate task dir. Expose an optional hook `setOriginEnricher(fn(slug, entry) => Partial<TaskOriginWire>)`, so the GitHub manager can add `prUrl` and `syncState` from host-local state without the engine depending on `src/github`. Return `origin: { kind:'github', issueNumber, issueUrl, branch, ...enriched }`.
- **Stale-run reaping and `emitTaskUpdated`** work via dispatch. Verify that `reapStaleInFlightRuns` uses `getTaskDir`, so worktree tasks are covered.
- **No behaviour change when no index exists.** Existing tests must pass unchanged.

## Tests (`src/engine/worktreeFacade.test.ts`)
Use a temp primary repo, `ensureTaskWorktree`, and `FakeProvider`.
- `listTaskSlugs` includes the worktree slug, and `getTaskStatus` and `getTaskDir` route to the worktree path.
- `createTask` on an indexed slug in the primary is rejected.
- A delegate's `getConfig()` reflects a parent `smartflows.json` edit made after the worktree was created.
- Events from delegate actions carry the parent `projectId`.
- `runPlanBatch` via the parent on a worktree slug produces artifacts under `<worktree>/tasks/<slug>/`, with snapshots under `work/<worktreeRepoId>`. The primary checkout's state snapshot is unchanged.
- A manually deleted worktree dir drops the slug from the list and from the index.
- `origin` is populated from the provenance file.
