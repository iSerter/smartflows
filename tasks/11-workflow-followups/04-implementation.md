# Implementation

- **Status:** Ready to merge
- **Landed:** 8 of 8 subtasks
- **Branch:** `smartflows/11-workflow-followups`
- **Base:** `fd17fd60ddb0aa2d978a8e2ff4b998ba91921e5c`
- **Sandbox:** `local`
- **Latest run:** `run-02`
- Some work ran on this machine, without a sandbox.

## Wave 0: passed

Wave checks: passed. Integration reviews: integration-review: approved.

| Subtask | Title | Status | Builder | Audit | Checks | Reviews | Commit |
|---|---|---|---|---|---|---|---|
| `T01` | Catalog contract: the server and CLI share \`differsFromProject\` | landed (built on this machine) | `claude-sonnet` | passed | passed | code-review: approved, same family | `63ff79ffed74` |

## Wave 1: passed

Wave checks: passed. Integration reviews: integration-review: approved.

| Subtask | Title | Status | Builder | Audit | Checks | Reviews | Commit |
|---|---|---|---|---|---|---|---|
| `T02` | Sandbox login alerts, build problems per workflow and save error paths | landed (built on this machine) | `claude-sonnet` | passed | passed | code-review: approved, same family | `eac7de7cdf46` |
| `T03` | Conflict choices tied to the seen conflict, ready-to-merge gate and status after a run | landed (built on this machine) | `claude-sonnet` | passed | passed | code-review: approved, same family | `0487b0ab636f` |
| `T04` | CLI: unknown outcome after a lost connection, and missing workflow tests | landed (built on this machine) | `claude-sonnet` | passed | passed | code-review: approved, same family | `d7aea8baf8d4` |
| `T05` | GitHub intake: existing tasks, workflow errors, alerts and one runner | landed (built on this machine) | `claude-sonnet` | passed | passed | code-review: approved, same family | `1893a38897b4` |
| `T06` | Settings: agent references, unknown agents, preset lookup and selection | landed (built on this machine) | `claude-sonnet` | passed | passed | code-review: approved, same family | `288a546d57f4` |
| `T07` | New Task form: server flag, open a created task and vanished workflows | landed (built on this machine) | `claude-sonnet` | passed | passed | code-review: approved, same family | `7e266985a738` |

## Wave 2: passed

Wave checks: passed. Integration reviews: integration-review: approved.

| Subtask | Title | Status | Builder | Audit | Checks | Reviews | Commit |
|---|---|---|---|---|---|---|---|
| `T08` | Browser tests, documentation and final gate | landed (built on this machine) | `claude-sonnet` | passed | passed | code-review: approved, same family | `6136b46debc9` |

## Open findings

- `T01-build-01-code-review-review-01-F01` MINOR in `src/cli/workflowCommands.ts:4`: Unused \`RawSmartFlowsConfig\` import left behind after the move
- `T03-build-01-code-review-review-01-F01` MINOR in `src/cli/bin.ts:800`: The new exit code 42 path of \`resolve-conflict\` has no test in this diff (may already be fixed)
- `T03-build-01-code-review-review-01-F02` MINOR in `src/engine/engine.test.ts:1302`: Dead conditional in the conflict test fixture (may already be fixed)
- `T06-build-01-code-review-review-01-F01` MINOR in `web/src/features/settings/PlanningTab.tsx:86`: Planning tab now throws when \`proposals.agents\` is a string in the JSON draft (may already be fixed)
- `T08-build-01-code-review-review-01-F01` MINOR in `docs/dev-guide/quickstart.md:268`: Save-error text omits the case where a workflow's own \`agents\` map breaks an inherited slot
- `T08-build-01-code-review-review-01-F02` MINOR in `docs/dev-guide/github-automation.md:98`: List of events that start an intake pass is incomplete
- `W0-integration-review-review-01-F01` MINOR in `src/cli/workflowCommands.ts:4`: Unused \`RawSmartFlowsConfig\` type import left in \`src/cli/workflowCommands.ts\`

## To be done by hand

- `.agents/skills/smartflows/SKILL.md`: After T03 has landed, update guardrail 3 ("Exit Code \`42\` Means Human Gate Reached"). Add \`smartflows resolve-conflict\` to the list of commands that exit with \`42\`, and add this sentence: "\`smartflows resolve-conflict\` exits with \`42\` when the task still has a conflict afterwards, for example because the plan was edited again during a merge. Show it to the human and let them choose again." The rest of the file does not describe behavior that this plan changes.
