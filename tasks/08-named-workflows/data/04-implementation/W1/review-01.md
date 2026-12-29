# Integration review `review-01` of `W1`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `agy-gemini-medium`
- **Tree:** `073c970b030800700d8be3abf211e6d2fec0d3ce`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved wave 1 (T02) integration review. Verified that SmartFlowsEngine.getConfig() has been replaced everywhere with getProjectConfig(), getTaskConfig(slug), and requireTaskConfig(slug) according to the Master Plan caller table, leaving only the unrelated GitHub options getConfig() callbacks. Verified task config resolution order (project config -&gt; worktree delegation -&gt; requireTask adoption -&gt; manifest read -&gt; resolveWorkflow) and schema/error contracts with Wave 0 (workflowLayers.ts, presets.ts, wireTypes.ts). Confirmed single-config propagation through nested planning/review/split/snapshot steps, manifest workflow race detection under task.lock via expectedWorkflow in registerInFlightCommand, full-batch plan lease lifecycle (including release before getTaskStatus and task-updated on both Clarify pause and completion), missing-workflow gating of allPassesVerified and readyToMerge in evaluateTaskState (including with empty masterReviewPasses), and the shared exports (isClarifyAnsweredForCurrentBrief, hasRecords) required by upcoming waves T03-T08. Deterministic checks passed (pnpm typecheck and 121 test files / 1570 tests).

## Findings

None.

## Notes

- In src/engine/workflows.ts (runCrossReviewsForProposals, line 1762), preResolved reconstructs workflow.name as workflowChoice ?? config.preset rather than forwarding the resolved TaskWorkflowWire. runReview currently only reads workflow.choice, so behavior is unaffected, but passing the resolved TaskWorkflowWire would keep workflow.name accurate for custom default workflows if later code reads it.
- In src/engine/state.ts (lines 106 and 402), evaluateTaskState gates behavior with activeWorkflowIssue = !manifest.resolution ? workflowIssue : undefined while still exposing state.workflowIssue on COMPLETED/CANCELLED tasks (matching how manifest.conflict is exposed). Downstream waves (T05 status output and T08 needsAttention/deriveNextAction) should ensure closed tasks are checked before surfacing state.workflowIssue as an active attention item.
