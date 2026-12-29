# Code review `review-01` of `T04`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `agy-gemini-medium`
- **Build:** `build-01`
- **Tree:** `69bbfd742a8582f664bfc759b2a8cc0dcf006836`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no BLOCKER or MAJOR findings. This was a read-only review and I ran no tests. I compared previewBatchCost with runPlanBatch, runPropose, runCrossReviewsForProposals and runMaster. It uses the same resolvers and arguments, so fallbacks count for the agent that really runs. No separate reviewer arithmetic is left for plan, propose and master, and skipInitialSynthesis still removes exactly two turns. AgentUnavailableError and NoReviewerAvailableError become notes. Startup cleanup covers all four reasons, resolves worktree tasks through getTaskDir, and tolerates unreadable tasks. Overall health still depends only on the project's default, and the GitHub alert names the setting and the valid names. The new tests compare previews with real fake-agent starts per agent for all four presets. The remaining findings concern the accuracy of sandbox alerts when several building configs are combined, plus one misplaced doc comment.

## Findings

### `T04-build-01-code-review-review-01-F01` MODERATE: Sandbox login alerts mix up agents when a workflow redefines an agent ID

- **Where:** `src/engine/alerts.ts:161-181`
- **Category:** correctness
- **Evidence:** A named workflow may replace \`agents\` as a whole (\`flattenWorkflow\` uses \`wf.agents\`), so one agent ID can mean different providers in two building configs. \`probeBuilderLogins\` merges all configs into groups that keep only agent IDs, so the same ID can end up in two groups. In \`collectSandboxAlerts\`, \`loginOf(agentId)\` returns the first group containing the ID, and \`seenBuilderIds\` skips the ID for every later config. Example: the default builds with \`builder\` on claude-code (login ready) and workflow \`ship\` defines \`builder\` on codex (no login). The codex login is probed, but no alert is raised for \`ship\`. In the opposite case the wrong provider is blamed.
- **Suggested fix:** Look up the login by the agent's provider (and model for opencode) from the config being checked, not by ID alone. Deduplicate on agent ID plus provider/model, and keep alert IDs unique when an ID maps to two providers. Add a test with a workflow that overrides \`agents\`.

### `T04-build-01-code-review-review-01-F02` MODERATE: One workflow's missing local builder is reported as a machine-wide critical problem

- **Where:** `src/engine/configLoader.ts:629-644`
- **Category:** correctness
- **Evidence:** With backend \`local\`, the loop runs \`findMissingAgent\` for each building config and keeps the first problem as \`agentProblem\`, without recording which config it came from. \`collectSandboxAlerts\` then raises the critical alert 'No agent can build or review on this machine'. If the default builds fine and only one named workflow has no callable builder or reviewer, that title is false and the user cannot see which workflow is affected. Problems in later workflows are dropped because of the \`break\`. The plan asks for a warning per named workflow.
- **Suggested fix:** Keep \`agentProblem\` for the project's default. Report problems of named workflows as warnings that name the workflow, for example through \`workflowWarnings\`, and collect all of them instead of stopping at the first.

### `T04-build-01-code-review-review-01-F03` MINOR: The doc comment of assignCrossReviewers is now attached to the new type

- **Where:** `src/engine/pairing.ts:130-146`
- **Category:** documentation
- **Evidence:** \`ProposalForCrossReview\` was inserted between the JSDoc block with the cross-review pairing rules and \`assignCrossReviewers\`. Editors now show those rules for the type, and the function has no documentation.
- **Suggested fix:** Move the \`ProposalForCrossReview\` type above the JSDoc block, so that the comment directly precedes \`assignCrossReviewers\` again.

## Notes

- For plan, propose, review and master, an agent ID that does not exist in the config now makes previewBatchCost throw 'Unknown agent ...' instead of counting it. This matches what the engine does and is outside the two error types that must become notes. T05 and T06 should make sure that the CLI and POST /preview show it as a user error.
- The startup test in implementationRoutes.test.ts still covers only the project-default reason through the server. The other three reasons are covered by unit tests of needsSandboxCleanup.
- The preview cannot know \`reportedModel\`, which assignCrossReviewers also uses to exclude reviewers. The count can therefore differ in the rare case where a provider reports another model than the configured one.
