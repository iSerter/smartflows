# Integration review `review-01` of `W2`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `agy-gemini-medium`
- **Tree:** `bb20a12ab337097663ac92ccae362c58202adea4`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved wave 2 integration (T03, T04, T07) with zero BLOCKER or MAJOR findings and three MINOR non-blocking findings. The three subtasks integrate cleanly with each other, with Wave 1's workflow layering/resolver and lease checks, and expose all contracts expected by T05 (CLI) and T06 (Server).

## Findings

### `W2-integration-review-review-01-F01` MINOR: collectSandboxAlerts masks missing builder logins when two building workflows map the same agent ID to different providers/models

- **Where:** `src/engine/alerts.ts:161-181`
- **Category:** correctness
- **Evidence:** \`probeBuilderLogins\` (\`src/engine/configLoader.ts:539-574\`) groups logins across all building configs by provider (or \`opencode &lt;model&gt;\`) and appends each \`agentId\` to the matching group, so one \`agentId\` can appear in multiple \`sandbox.logins\` entries if a named workflow overrides \`agents\`. In \`collectSandboxAlerts\` (\`src/engine/alerts.ts:161-181\`), \`loginOf\` returns only the first entry whose \`agentIds\` includes \`agentId\` and \`seenBuilderIds\` skips subsequent configs for the same \`agentId\`. If the default (or an earlier workflow) maps a builder \`agentId\` to an available provider and another building workflow overrides that \`agentId\` to an unavailable provider/model, the missing login alert is silently skipped.
- **Suggested fix:** Match each builder's login entry using \`(agentCfg.provider, agentCfg.provider === 'opencode' ? agentCfg.model : undefined)\` from the current \`config.agents\[agentId\]\` instead of only \`l.agentIds.includes(agentId)\`, and deduplicate by \`(agentId, login.provider, login.model ?? '')\` so overridden builder definitions across workflows are checked independently.

### `W2-integration-review-review-01-F02` MINOR: IntakeWorker.drain() drops kick() requests that arrive while drainOnce() is running

- **Where:** `src/github/intake.ts:239-253`
- **Category:** concurrency
- **Evidence:** \`IntakeWorker.kick()\` (\`src/github/intake.ts:112-122\`) sets \`this.rerunRequested = true\` and returns whenever \`this.drainPromise\` is non-null, relying on \`drainLoop()\` to consume \`rerunRequested\`. However, \`drain()\` (\`src/github/intake.ts:239-253\`) assigns \`this.drainPromise = tracked\` around a single \`drainOnce(signal)\` and clears \`this.drainPromise\` in \`.finally()\` without checking \`this.rerunRequested\`. If \`kick()\` fires during \`drain()\` (for example from a Stage 7 planning run finishing while \`drain()\` is still running \`processOne\` for a later issue), that rerun request is dropped.
- **Suggested fix:** In \`drain()\`, either loop while \`this.rerunRequested &amp;&amp; !this.stopped &amp;&amp; !signal?.aborted\`, or after resetting \`this.drainPromise\` in \`.finally()\` call \`if (this.rerunRequested &amp;&amp; !this.stopped) this.kick()\`.

### `W2-integration-review-review-01-F03` MINOR: reconcileProject does not kick IntakeWorker for queued issues after a config fix on an already-active runtime

- **Where:** `src/github/manager.ts:365-368`
- **Category:** integration
- **Evidence:** When a named workflow is unavailable (for example, references a missing agent), \`effectiveGithubEnabled\` stays true so the project's \`ManagedProjectRuntime\` remains active while \`IntakeWorker\` requeues affected issues with a workflow alert. When the user later fixes the workflow via \`PUT /api/config\`, \`src/server/app.ts\` broadcasts \`project-updated\` and calls \`reconcileProject(projectId)\`. Because \`rt\` already exists, \`newlyCreated\` is \`false\` at \`src/github/manager.ts:366\` and \`onBroadcast\` (\`src/github/manager.ts:432-446\`) ignores \`project-updated\`. On a polling host the poller eventually retries on its next tick, but on a standby/trigger-only host (no active poller) the queued issue is not retried until an unrelated \`task-updated\` or \`agent-run-finished\` event occurs.
- **Suggested fix:** In \`reconcileProject\` (or in \`onBroadcast\` for \`project-updated\`), call \`rt.worker.kick()\` whenever \`rt.store.read().issues\` contains any issue in an active intake stage (such as \`queued\`), not only when \`newlyCreated\` is true.

## Notes

- Verified T03, T04, and T07 together across their shared interfaces and against Wave 1 and planned Wave 3+ (T05 CLI, T06 Server, T08/T09 Web) contracts: rubric-aware pass provenance, synchronous locked workflow change preview/apply and token checks, pairing-based previewBatchCost with detections and skipClarify, named-workflow Doctor warnings and sandbox checks, startup sandbox cleanup (covering both local and GitHub worktree tasks), and GitHub trusted-label workflow selection with non-blocking queue resilience and alert clearing.
- All subtask file boundaries and protected paths were respected, and deterministic checks passed (\`pnpm typecheck\` and \`pnpm test --maxWorkers=4 --minWorkers=1\`: 125 test files, 1615 tests).
