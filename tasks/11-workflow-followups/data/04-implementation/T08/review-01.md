# Code review `review-01` of `T08`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `1239033d9ab93d471b260e3a72d5f0761758a881`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved, with two MINOR documentation inaccuracies. I compared the three new browser scenarios (test matrix rows 4 and 8) with NewTaskSheet.tsx and the e2e harness. They exercise the new behaviour: 'Open the task' would stay disabled under the old gate, and the config file is read back after the save. No existing test was weakened. I checked the conflict, CAS, broken-config, CLI exit code, lost-connection, intake and save-error texts against workflows.ts, locks.ts, bin.ts, serverClient.ts, workflowCommands.ts, intake.ts, manager.ts, poller.ts, sync.ts and configLoader.ts. Apart from the two findings, they match the code. The leftover search is clean: no \`workflowSummariesEqual\`, no old \`buildingConfigs\` shape, and \`resolveConflict\` passes \`conflict.humanSha256\` instead of a fresh disk SHA. I ran no tests myself. The recorded checks passed.

## Findings

### `T08-build-01-code-review-review-01-F01` MINOR: Save-error text omits the case where a workflow's own \`agents\` map breaks an inherited slot

- **Where:** `docs/dev-guide/quickstart.md:268`
- **Category:** documentation
- **Evidence:** The guide says a refused save points at 'the top-level slot if the workflow inherits it', and at the \`agents\` map only 'otherwise'. \`savedIssuePath\` in src/engine/configLoader.ts:186-196 behaves differently if the workflow replaces \`agents\` and the top-level slot is valid with the project's agents. It then returns \`workflows.&lt;name&gt;.agents\`, although the slot is inherited and set at the top level. The Master Plan (#5, step 2) names this case explicitly. A reader would look for the error at the top-level slot.
- **Suggested fix:** Add the exception, for example: 'the top-level slot if the workflow inherits it (or \`workflows.&lt;name&gt;.agents\` if the workflow's own \`agents\` map lacks an agent that the slot needs)'.

### `T08-build-01-code-review-review-01-F02` MINOR: List of events that start an intake pass is incomplete

- **Where:** `docs/dev-guide/github-automation.md:98`
- **Category:** documentation
- **Evidence:** The section says that the poller, \`smartflows trigger\`, the end of an agent run and saving in Settings start a pass. The code has more triggers. \`onBroadcast\` in src/github/manager.ts:420-427 also kicks the worker on every \`task-updated\` event, such as an approval or a resolved conflict. \`reconcileAll\` at server start (src/server/app.ts:383-386) and registering a project (src/server/app.ts:454-457) end in \`rt.worker.kick()\` too. So on a standby host, restarting \`serve\` or updating any task in the Workbench also starts queued issues, which the text does not say.
- **Suggested fix:** Extend the sentence, for example: 'The start of \`smartflows serve\`, the poller, \`smartflows trigger\`, a task update and the end of an agent run start an intake pass.'

## Notes

- check-results.json records the browser run only for web/e2e/workflows.e2e.ts (8 tests), not the full \`pnpm test:browser\` that the final gate asks for. Confirm the full run before merging.
- The closing record (the 'Outcome per finding' table, deviations, the #14 note and the \`delegateActionToServer\` follow-up) belongs in the commit body or the builder's final report. Neither was among the review inputs, so I could not check it.
- sandboxing.md and README.md are unchanged. That fits the spec: sandboxing.md mentions \`doctor\` only in passing and does not describe per-workflow output, and I found no README text that describes the changed behaviour.
