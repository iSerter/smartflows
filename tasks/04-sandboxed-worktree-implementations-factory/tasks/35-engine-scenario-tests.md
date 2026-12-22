# T34: End-to-end engine scenarios and host isolation tests

- **Wave:** 7
- **Depends On:** `T01`, `T02`, `T03`, `T30`
- **Owned Paths:** `src/engine/implementation/scenarios.e2e.test.ts`, `src/engine/implementation/isolation.e2e.test.ts`, `src/engine/implementation/recovery.e2e.test.ts`, `src/engine/implementation/testing/fixtures.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation`

---

## Goal
Prove the plan's *Verification Strategy* across real module boundaries. Use `FakeProvider`, the fake sandbox driver and real temporary git repositories, with no tokens and no network.

## Fixtures
A repository builder with an approved plan, a configurable graph, scripted builders and reviewers, deliberate uncommitted edits, and a helper that hashes the primary checkout: `HEAD`, index, stash list, status and dirty files outside `tasks/<slug>/`.

## Scenarios
1. **Acceptance:** three waves with one failing check that is repaired, one unowned `package.json` collision and one escalation. After plan revision, approval and resume, the task reaches `READY_TO_MERGE`. Landed waves are not rebuilt, and the printed merge flow works in a separate clone.
2. **Primary checkout:** identical hashes after success, crash and cancel, including with `git.autoCommit: true`. `taskDir` never changes, with and without a remote.
3. **Hot files:** two tasks land serially with re-checks; a real conflict pauses, and `--fresh` recovers.
4. **Amend:** a decomposer that rewords every task cannot change landed nodes, through both `split` and `approve --split`.

## Isolation
A malicious hook, poisoned agent settings and a hostile `.gitattributes` each try to write a host sentinel during build, review, landing and host-side replanning. None may succeed. Every review run is read-only and every builder run uses a sandbox session.

## Recovery
- Pause, end the process, run `doctor`, then resume without losing work.
- Kill at each boundary, especially between branch update and landing record. No duplicate commit results.
- Corrupt or delete `index.json` and rebuild it.
- A human commit on the integration branch forces the final gates to run again.

Use child processes for true crash cases. Avoid timing-based sleeps; use scripted barriers.

## If a test exposes a defect
Do not weaken the assertion. The fix belongs in the owning module, so report it with evidence instead of editing outside this task's paths.
