# Named workflows: open review findings

Named workflows (task 08) were ready to merge with these findings still open. None of them blocked the merge. Each one was found by a code or integration review of the build. The full evidence and a suggested fix are in `tasks/08-named-workflows/data/04-implementation/<scope>/review-NN.json`. The scope is given in brackets.

Line numbers in those records refer to the code at the time of the review. Check that a finding still applies before you fix it.

## Moderate

1. **Sandbox login alerts mix up agents** when a workflow gives an agent ID another provider or model. A missing login is then not reported, or the wrong provider is blamed. Match by agent ID, provider and model. `src/engine/alerts.ts` [T04, W2]
2. **One workflow's missing builder is reported as a problem of the whole machine.** The alert should name the workflow, and problems of further workflows must not be dropped. `src/engine/configLoader.ts` [T04]
3. **Removing an agent in Settings is not always checked correctly.** With a named default workflow, an agent that is still used can be removed, and saving then fails. An unused agent can also be blocked. `findAgentReferences` in `web/src/model/settingsModel.ts` [T09]
4. **An unknown agent of a broken workflow is not shown** in the Planning and Passes editors, so it can only be removed by resetting the slot or in the JSON tab. Show it as `(not defined)`, as `BuilderSelect` does. `PlanningTab.tsx`, `PassesTab.tsx` [T09]

## Minor

### Settings and forms

5. A save error can blame the default workflow for a broken top-level setting. `src/engine/configLoader.ts` [T01, W0]
6. The browser looks up the base preset without `Object.hasOwn`, so `"extends": "constructor"` in the JSON tab breaks the preview. `computePreviewEffective` in `settingsModel.ts` [T01]
7. The New Task form misses some differences between a named default and following the project, such as another synthesis agent. The server should send this as a flag. `web/src/model/workflowModel.ts` [T08]
8. "Open the task" in the New Task form refuses if the workflow became unavailable after the task was created. `NewTaskSheet.tsx` [T08]
9. If `defaultWorkflow` names an unknown workflow, the Workflows tab may select it and show buttons that do nothing. T10 changed this code (`resolveSelectedWorkflow`), so check it first. [W5]

### Engine, CLI and API

10. `getImplementation` can report `readyToMerge: true` while the task's workflow is missing. `src/engine/workflows.ts` [T02]
11. Resolving a conflict with `merge` removes the conflict before it resolves the workflow again. If the workflow was just deleted, the conflict choices are gone. `resolveConflict` in `src/engine/workflows.ts` [T02]
12. If the connection breaks after a workflow change was sent, the CLI can say that it was not applied although it was. `src/cli/serverClient.ts` [T05]
13. The CLI tests do not prove that the previews of `review` and `implement` use the task's configuration, or that `split`, `approve`, `check` and the `ack` commands refuse a missing workflow. `src/cli/workflowCommands.test.ts` [T05]
14. The doc comment of `assignCrossReviewers` is attached to another type. `src/engine/pairing.ts` [T04]

### GitHub intake

15. An issue can be queued again although its task exists, if the process stopped at the wrong moment. `src/github/intake.ts` [T07]
16. A workflow that is removed while the worktree is being created ends the pass, so later issues wait. `src/github/intake.ts` [T07]
17. A workflow alert stays after its issue was closed for another reason. `src/github/intake.ts` [T07]
18. `kick()` is lost while `drain()` is running. `src/github/intake.ts` [W2]
19. Fixing the config does not start queued issues at once on a host that does not poll. `reconcileProject` in `src/github/manager.ts` [W2]

### Found while fixing the findings before the merge

20. If `smartflows.json` is still broken when a planning batch ends, all its results are saved, but the command reports an error, because it reads the state with the current configuration. `runPlanBatch` in `src/engine/workflows.ts`

## Acceptance criteria

- Every finding is fixed with a test, or closed with a reason.
- `pnpm typecheck`, `pnpm test` and `pnpm test:browser` pass.
