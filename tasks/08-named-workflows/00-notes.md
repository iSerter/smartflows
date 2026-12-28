# Human Notes & Revision Directives

## NOTE-01 — 2026-12-28T07:27:29.524Z (human)

The master plan must end with one final integration subtask that depends on all others. It adds or updates the browser tests in web/e2e and has 'pnpm test:browser' among its verify commands, because implementation.checks cannot run a command only on the integrated result. No other subtask should run test:browser. smartflows.json, AGENTS.md and CLAUDE.md are protected paths: plan no change to them unless it is really needed.

## NOTE-02 — 2026-12-28T07:53:07.621Z (human)

Small, targeted revision. Keep all decisions, sections and wording that are not mentioned here.
1. No subtask may change .agents/skills/smartflows/SKILL.md. Local builds undo changes under .agents/ before every repair (restoreAgentSettings in src/engine/implementation/builder.ts), and code reviewers see the base version, so a builder's edit would be lost or reported as missing. SKILL.md is updated by hand on the finished branch, after subtask 10 and before the merge. Remove it from subtask 10 and say so in the plan.
2. Subtask 2 renames getConfig() everywhere, so it must own every caller, including those in src/cli, src/server, src/github and the affected tests. Typecheck and all unit tests must pass after every single subtask, including 1 and 2, so each subtask also updates the existing tests that its change breaks.
3. Subtasks 8 and 9 both need web/src/lib/router.ts and web/src/api.ts. Give these shared client additions, including the 'workflows' settings tab id, to subtask 8 and let subtask 9 depend on 8.
4. The plan lease must also end before getTaskStatus and the task-updated event when runPlanBatch pauses early at the Clarify Gate.
5. In evaluateTaskState, gate allPassesVerified and readyToMerge explicitly with !workflowIssue, because an empty pass list would otherwise count as verified.
6. In deriveNextAction, check the workflow issue after closed tasks and only when no run is live, before CONFLICT. Do not reorder the existing priorities, which tests in taskPresentation.test.ts assert.
7. If the workflow of a queued GitHub issue is unknown or unavailable, raise an alert and stop before the worktree is created, and never block the queue for later issues.
