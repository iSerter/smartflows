# Decision Summary: `11-workflow-followups` (Revision v2)

- **Updated At:** 2026-12-31T08:19:10.788Z
- **Master Plan:** `02-master-plan.md` (`9512c3051d6f`)
- **Lineage:** 2 active proposal(s), 2 cross-review(s), 1 master review(s)
- **Findings Ledger Accounting:** 19 adopted · 0 rejected · 0 superseded by human note

## Executive Digest

All 20 open findings from task 08 still apply. 19 are fixed with tests; #14 is a comment move and is closed without one. The plan takes its level of detail and test scenarios from P02 and its safeguards from P01. All 19 required review items are adopted, including `M-R01-B01` from the master review.

This revision mainly changes the conflict handling (#11):
- `accept-candidate` compares the file with the human text recorded in the conflict, not with a fresh read. An edit saved after the conflict was detected is therefore kept.
- Its checks for a live `master` run and for the same conflict run inside the commit lock, so `keep-human` cannot slip in between.
- A merge whose conflict is gone or changed fails with `CommandConflictError` before its run is registered. The server can then answer 409.

The other main decisions are unchanged:
- GitHub intake uses one runner that keeps every kick and reports failed passes.
- After a lost connection, the CLI checks the task and never sends the change twice.
- Alerts and save errors name the workflow, agent or setting that is really at fault.

The four non-blocking notes of the master review are included too. The work is split into 8 subtasks in 3 waves. The plan is based on reading the source at `fd17fd6`; nothing was run or reproduced.

## Core Decisions

- **D01 — Conflict choices during a merge or acceptance (#11):** Keep `manifest.conflict` until the compare-and-swap commit succeeds, for both `merge` and `accept-candidate`. Tie each choice to the conflict the user saw, by `detectedAt` and `candidatePath`. Run the identity and live-`master` checks in the same lock section as the change they protect. `accept-candidate` expects `conflict.humanSha256`; `merge` expects the SHA of the human text it read, and its identity check runs when its run is registered. Refusals are `CommandConflictError`. — Every failure before the commit keeps the user's choices, and no human edit or decision is overwritten. Checking in the same lock section leaves no gap between check and change. A refused merge never starts, so the server can answer 409. _([P01, P02, P01-R01, P02-R01, M-R01])_
- **D02 — Unknown outcome after a lost connection (#12):** Fall back to the local path only if the request was never sent, for example on `ECONNREFUSED`. After any other lost connection or an unreadable 2xx body, read the task's current choice. Report success if it equals the target; otherwise stop and name the command to check it. — The user gets a definite answer in the common case, and the CLI never sends a second write while the first may still be running. _([P01, P02, P01-R01, P02-R01])_
- **D03 — Scope of the fallback for a broken config (#20):** A shared `statusAfterRun` helper for `runPlanBatch`, `runMaster`, `runApprove`, `runSplit`, `runImplement` and `runCheck`. It uses the run's own config only if the project config cannot be loaded, and rethrows every other error. — The fault is the same wherever the state is read after finished work. The narrow condition keeps other errors visible, and the fallback only describes results and never starts a run. _([P01, P02, P02-R01])_
- **D04 — Where a save error is reported (#5):** Report the workflow if it defines the slot, then the top level if the workflow inherits that slot, then the `agents` map that lacks the ID. If the workflow replaces `agents` and so breaks a valid top-level slot, report `workflows.<name>.agents`. To find the slot, cut pass-list paths at the first `[`. — The report points to the setting that has to be fixed, also for unknown reviewers in pass lists. _([P01, P02, P02-R01, M-R01])_
- **D05 — Detecting an existing task during intake (#15):** Look for the task's manifest right after the issue and author checks. If it exists, skip workflow selection and both workflow checks, and clear the alert. If the task already has proposals, start no second planning batch. — It repairs issues that the bug has already requeued and does not repeat paid runs. Allowlists, claims and caps still apply. _([P01, P02, P02-R01])_
- **D06 — Running intake passes (#18, #19):** `kick()` and `drain()` share one runner. It repeats while a kick is pending, checks again in `finally`, reports failures as an alert and never lets passes overlap. Every reconcile kicks the worker. — More frequent kicks would make an unhandled rejection more likely, and that can end the server process. One runner fixes the lost kick, the failure handling and the overlap together. _([P01, P02, P01-R01, P02-R01])_
- **D07 — Matching and naming sandbox login alerts (#1):** Match logins by agent ID, provider and OpenCode model, and skip agents that the config does not define. The worst severity wins. Keep the plain alert ID while an agent has one binding, and add the provider and model to every ID once there are several. Count bindings across all building configs, not only the failing ones. — The result depends neither on the order of workflows nor on which logins work at the moment, and existing alert IDs stay the same in the normal case. _([P01, P02, P02-R01, M-R01])_
- **D08 — Reporting build problems of workflows (#2):** Keep `agentProblem` and the critical alert for the project's own config, naming the default workflow if it is a project workflow. Both callers pass that name to `collectSandboxReadiness`. List all other problems in `workflowAgentProblems` and show each as a warning that names its workflow. — No problem is dropped, each one names its workflow, and existing readers of `agentProblem` keep working. _([P01, P02, P02-R01, M-R01])_
- **D09 — Difference between a named default and the project (#7):** The server compares the full configs in `workflowCatalog.ts` and sends the optional flag `differsFromProject`. The browser reads only this flag, and its own summary comparison is removed. — The server ships the UI, so a version mismatch is not expected. A fallback would only keep the incomplete comparison alive. _([P01, P02, P02-R01])_
- **D10 — Checking agent removal in Settings (#3):** Check the same configs the server validates: the project's effective config, unless the default workflow has its own `agents`, and each workflow that inherits the project's agents. Report each reference once, at the place where the slot is set. — The browser and the server then agree on what can be removed, and the user sees where to reassign the agent. _([P01, P02, P02-R01])_
- **D11 — Subtasks and parallel work:** One contract subtask in wave 0, six subtasks with separate files in wave 1, and browser tests with documentation in wave 2. S3 also owns `locks.ts`, which no other wave 1 subtask changes. — Separate files let wave 1 run in parallel without merge conflicts. The shared catalog contract lands first. _([P01, P02, P02-R01, M-R01])_
