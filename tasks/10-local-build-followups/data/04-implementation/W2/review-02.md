# Integration review `review-02` of `W2`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `4f47b0031d10e054598ec28e76c4a39a6a61a3c0`
- This review ran on the machine itself, without a sandbox.

## Summary

Wave 2 integration review (T06 + T07) approved with zero remaining findings. Verified across both subtasks: - \*\*Re-verification of \`W2-integration-review-review-01-F01\`:\*\* Confirmed fixed. \`SmartFlowsEngine.withActivity\` (\`src/engine/workflows.ts:3892-3898\`) now computes \`workDir\` with \`computeRepoId(this.configRoot)\`, matching \`loadImplementationPreview\` (\`src/server/implementationRoutes.ts:183\`), \`implementationEnv\` (\`src/engine/workflows.ts:3633\`), and actual build copy directories for both local and GitHub worktree tasks, covered by \`src/server/implementationRoutes.test.ts:248-259\`. - \*\*Shared contracts &amp; parity:\*\* \`coveredWaves\`, \`shouldReviewWave\`, \`assignReviewers\`, \`authorRules\`, \`collectLandedAuthors\`, \`requiredCheckCommands\`, and \`computeFinalGateConfigHash\` are used consistently across \`waveGate.ts\`, \`codeReview.ts\`, \`preflight.ts\`, \`state.ts\`, and \`configLoader.ts\`. CLI (\`prepareImplement\`) and HTTP API (\`app.ts\`) both build previews through \`loadImplementationPreview\` + \`previewBatchCost\`, returning identical \`BatchCostPreview\` payloads. - \*\*Activity, silence &amp; summary purity:\*\* \`ActivityReporter\` writes atomic snapshots of \`.smartflows/implement-activity.json\` on phase transitions only and removes it on close; \`projectWatcher.ts\` allowlists \`ACTIVITY\_FILE\` and ignores \`.smartflows/logs/\*.jsonl\`; \`overlayActivity\` is applied only in \`getTaskStatus\` and \`getImplementation\` (never in \`writeSummary\`/\`renderImplementationMarkdown\`), and \`describeImplementation\` renders activity, 5-minute silence warnings, \`activeBuilder\`, \`workDir\`, \`flakyChecks\`, and \`lastVerifiedCommitSha\`. \`LiveRuns\` updates \`lastActivityAt\` on CLI events. - \*\*Early stop, no-op landing, keep-awake, CLI commands &amp; server probe:\*\* Per-command \`fingerprints\` and \`repeatsFailure\` are wired end-to-end across \`checks.ts\`, \`waveGate.ts\`, and \`subtaskRunner.ts\`; integration-fix no-op landings and recovery match \`(commitSha, scopeId, buildId)\`; \`withKeepAwake\` wraps \`runSchedule\` with \`keepAwake\` propagated through worktree delegates and \`app.ts\` and mocked in tests; \`open\` integrates \`openResult.ts\` with pause and merge output; \`startDetached\` uses \`detachAndWait\`; \`delegateLongAction\` uses \`probeLocalServer\` with \`isLocalServerOnline\` removed, \`runDelegated\` falls back to direct stop on mid-run server rebuild, and \`doctor\` adds an outdated-server warning without affecting \`overallHealthy\`. - \*\*Readiness for later waves:\*\* Optional contract fields (\`cleanupFindingCount\`, \`cleanupFindingIds\`, \`minorFindings\`, \`manualWork\`, \`cleanup\`) are aligned for T08 and T09.

## Findings

None.

## Notes

- In \`src/engine/implementation/codeReview.ts\`, when a review pass runs multiple reviewers concurrently, each calls \`opts.activity?.set(req.item.scopeId, 'reviewing', { agentId, agentRunId })\`, so the single per-scope entry in \`ActivityReporter\` tracks whichever reviewer started last (inherent to the single-entry-per-scope activity schema).
