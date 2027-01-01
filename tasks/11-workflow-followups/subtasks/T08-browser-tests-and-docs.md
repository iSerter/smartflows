# T08: Browser tests, documentation and final gate

- **Wave:** 2
- **Depends On:** `T02`, `T03`, `T04`, `T05`, `T06`, `T07`, `T01`
- **Owned Paths:** `web/e2e/workflows.e2e.ts`, `docs/dev-guide/architecture.md`, `docs/dev-guide/github-automation.md`, `docs/dev-guide/quickstart.md`, `docs/dev-guide/sandboxing.md`, `README.md`, `CHANGELOG.md`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm build:web`
  - `pnpm exec vitest run --config vitest.browser.config.ts web/e2e/workflows.e2e.ts`

---

# T08: Browser tests, documentation and final gate

Master Plan sections: "Documentation", "Final gate", rows 4 and 8 of "Test matrix", and "Outcome per finding".

## Browser tests (`web/e2e/workflows.e2e.ts`)

Use the existing `Harness`, `ui`, `expectVisible`, `expectGone` and `focusWindow`. See `web/e2e/failures.e2e.ts` and `web/e2e/start-and-duplicates.e2e.ts` for ways to make a start fail.

1. **#8, unavailable workflow:** create a task with a named workflow in the New Task form and let the plan start fail. Make the workflow unavailable in `smartflows.json` and let the page load it again. "Start planning" is disabled, and "Open the task" opens the task.
2. **#8, deleted workflow:** the same with the workflow removed from the file. The form also says that it is no longer defined in `smartflows.json`.
3. **#4, unknown agent:** a workflow or project slot uses an agent that is not defined. Settings shows `<id> (not defined)`. Add a known agent, remove the unknown one and save. The file no longer contains it.

## Documentation

Describe the behavior as built. Read the merged code first, and keep to the terms and style of each guide.

| File | Change |
|---|---|
| `docs/dev-guide/architecture.md` | The conflict stays until the commit. Each choice applies only to the conflict it was made for. Which choices are refused while a `master` run is live (409). The state after a run with a broken config. The current text is near line 237 |
| `docs/dev-guide/github-automation.md` | A workflow removed during worktree creation, existing tasks that skip the workflow checks, the warning `github-intake-error-<projectId>`, and that saving in Settings starts queued issues also on a standby host, while editing the file by hand does not |
| `docs/dev-guide/quickstart.md` | Where save errors point. `resolve-conflict` during a merge or after another edit, and its exit code 42 if a conflict remains (command table near line 364) |
| `docs/dev-guide/sandboxing.md` | Alerts per workflow, only if the guide describes the Doctor output |
| `README.md` | Only where it describes changed behavior |
| `CHANGELOG.md` | An "Unreleased" section with the fixes |

Do not edit `.agents/skills/smartflows/SKILL.md`. That change is listed as manual work. Do not add files under `tasks/`.

## Final gate

Run once, after everything else is done:

1. `pnpm typecheck && pnpm test --maxWorkers=4 --minWorkers=1`
2. `pnpm test:browser`
3. Search `src/` and `web/` for leftovers: `workflowSummariesEqual`, callers with the old `buildingConfigs` shape, and any `diskSha` passed as `expectedTargetSha256` in `resolveConflict`.

Do not run the smoke scripts. If the gate finds a defect in the work of an earlier subtask, make the smallest fix with a test and report it as a deviation. Never weaken a test to make it pass.

## Closing record

Repeat the table "Outcome per finding" in the commit body or, if you do not commit yourself, in your final report. Add any deviation found during the build, and that #14 is closed without a test because it only moves a comment. Record the follow-up from "Explicit Non-Goals": `delegateActionToServer` treats a lost connection as "offline" and might start a planning run twice.
