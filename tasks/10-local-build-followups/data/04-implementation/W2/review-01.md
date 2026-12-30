# Integration review `review-01` of `W2`: changes requested

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `claude-sonnet`
- **Tree:** `6837dcd55c6dec151b4295f29f47fd9922287048`
- This review ran on the machine itself, without a sandbox.

## Summary

Reviewed the integrated Wave 2 changes (T06 and T07) across engine gate/runner/landing/activity/keepAwake, preview/configLoader, server routes/liveRuns/watcher, and CLI start/status/split/open/detach/doctor commands. Covered-wave routing, final checks and baseline acceptance, check reuse, per-command failure fingerprinting and early stop, no-op integration-fix landings, live activity overlay isolation from \`04-implementation.md\`, server buildId probing, detach/wait integration, \`open\` worktree/standalone handling, and Wave 3 readiness all integrate cleanly, except for one MAJOR cross-subtask mismatch (\`W2-integration-review-F01\`): \`SmartFlowsEngine.withActivity\` computes \`workDir\` from \`this.repoRoot\` instead of \`this.configRoot\`, causing \`getTaskStatus\` (and \`smartflows status\`) to report a wrong \`workDir\` for GitHub worktree tasks that contradicts \`loadImplementationPreview\` and where builds actually run. Two MODERATE integration gaps were also found (\`keepAwake\` injection missing from \`createSmartFlowsApp\`, and \`previewImplement\` unconditionally adding \`fixer\` to integration \`authors\`). Not approved until the MAJOR finding is fixed.

## Findings

### `W2-integration-review-review-01-F01` MAJOR: \`withActivity\` computes \`workDir\` from \`this.repoRoot\` instead of \`this.configRoot\`, contradicting preview and actual builds for GitHub worktree tasks

- **Where:** `src/engine/workflows.ts:3891-3898`
- **Category:** contract-mismatch
- **Evidence:** For a GitHub worktree task, \`getOrCreateDelegate\` (\`src/engine/workflows.ts:654-669\`) creates a delegate engine with \`repoRoot: entry.worktreeDir\` and \`configRoot: this.configRoot\`, and \`implementationEnv\` (\`src/engine/workflows.ts:3632\`) uses \`this.configRoot\` as \`env.repoRoot\`, so \`createOwnedDir\` (\`src/engine/implementation/buildTrees.ts:34\`) creates all build copies under \`path.join(workRootDir, computeRepoId(configRoot))\`. T07's \`loadImplementationPreview\` (\`src/server/implementationRoutes.ts:183\`) matches this by using \`computeRepoId(engine.configRoot)\` (verified in \`src/server/implementationRoutes.test.ts:246-256\`). However, T06's \`withActivity\` (\`src/engine/workflows.ts:3891-3898\`) computes \`workDir: path.join(this.workRootDir, computeRepoId(this.repoRoot))\`. Because \`getTaskStatus\` delegates to \`loc.engine.getTaskStatus(cleanSlug)\` (\`src/engine/workflows.ts:859\`), \`this.repoRoot\` inside \`withActivity\` is \`entry.worktreeDir\` instead of \`this.configRoot\`. As a result, for every GitHub worktree task, \`getTaskStatus\` (used by \`smartflows status\` via T07's \`describeImplementation\` and by \`/api/tasks/:slug\`) reports a wrong, nonexistent \`workDir\` that contradicts \`preview.place.workDir\`, \`getImplementation\` on the parent engine, and the actual directory where builders place copies.
- **Suggested fix:** Use \`computeRepoId(this.configRoot)\` instead of \`computeRepoId(this.repoRoot)\` in \`SmartFlowsEngine.withActivity\` (\`src/engine/workflows.ts:3896\`), matching \`implementationEnv\` and \`loadImplementationPreview\`, and add a test verifying \`getTaskStatus\` returns the same \`workDir\` as \`preview.place.workDir\` for a worktree task.

### `W2-integration-review-review-01-F02` MODERATE: Server tests running \`implement\` through \`createSmartFlowsApp\` cannot inject \`keepAwake\` and spawn real OS sleep inhibitors

- **Where:** `src/server/app.ts:105-106`
- **Category:** test-isolation
- **Evidence:** T06 added \`keepAwake\` to \`SmartFlowsEngineOptions\` (\`src/engine/workflows.ts:321\`) and injected a no-op launcher in \`src/engine/implementation/testing/engineKit.ts:190-194\` so tests never spawn a real OS sleep inhibitor (\`caffeinate\` / \`systemd-inhibit\`). However, \`CreateSmartFlowsAppOptions\['sandbox'\]\` (\`src/server/app.ts:105\`) only picks \`'sandboxRegistry' \| 'credentialBridge'\` and omits \`'keepAwake'\`. Consequently, \`src/server/implementationRoutes.test.ts\` and \`src/server/githubAutomation.e2e.test.ts\` run \`implement\` through \`createSmartFlowsApp\` without injecting \`keepAwake\`, spawning real OS sleep-inhibitor processes during \`pnpm test\`. In \`src/server/githubAutomation.e2e.test.ts:868\`, the test also asserts \`warnings: \[\]\`, which only passes on hosts where \`caffeinate\`/\`systemd-inhibit\` succeeds and will fail in environments without it.
- **Suggested fix:** Include \`'keepAwake'\` in \`CreateSmartFlowsAppOptions\['sandbox'\]\` in \`src/server/app.ts:105\` and pass a no-op \`keepAwake\` launcher in \`src/server/implementationRoutes.test.ts\` and \`src/server/githubAutomation.e2e.test.ts\`.

### `W2-integration-review-review-01-F03` MODERATE: \`previewImplement\` unconditionally adds the wave \`fixer\` to integration \`authors\`, disagreeing with preflight and \`waveGate\`

- **Where:** `src/engine/configLoader.ts:1151-1168`
- **Category:** contract-mismatch
- **Evidence:** In \`previewImplement\` (\`src/engine/configLoader.ts:1160-1168\`), \`fixer\` (\`builderFor('W' + w, w)\`) is unconditionally prepended to \`authors\` for integration review passes. Neither \`findMissingIntegrationReviewer\` (\`src/engine/implementation/preflight.ts:210-228\`) nor \`collectAuthors\` (\`src/engine/implementation/waveGate.ts:426-443\`) treats an unrun wave fixer as an author of the wave's code. When subtasks are built by a different agent via \`builder.perSubtask\` or landed via \`--builder\` (e.g. \`builder.agent: 'a'\`, \`perSubtask: { T01: 'b' }\`, \`integrationReviewPasses: \[{ reviewers: \['a'\] }\]\`), preflight and \`waveGate\` both allow \`'a'\` to review the wave, whereas \`previewImplement\` puts \`'a'\` in \`authors\`, falsely warns that no agent can review the pass (or picks a different fallback reviewer), and undercounts \`minRuns\`/\`maxRuns\`/\`byAgent\`.
- **Suggested fix:** Remove \`fixer\` from the \`authors\` array in \`previewImplement\` (\`src/engine/configLoader.ts:1162\`), using only planned subtask builders and \`collectLandedAuthors\` for covered subtasks and \`W&lt;n&gt;\` scopes so preview agrees with preflight and \`waveGate\`, while keeping \`fixer\` for the repair-round count at line 1176.

## Notes

- \`src/engine/implementation/builder.ts:289\` interpolates \`agentId\` directly into \`agentRunId\` without sanitizing non-\`\[\\\\w.-\]\` characters (unlike \`src/engine/implementation/codeReview.ts:612\`), whereas \`ActivityFileSchema\` (\`src/engine/implementation/activity.ts:23\`) validates \`agentRunId\` against \`/^\[\\\\w.-\]+$/\`. If a configured agent ID ever contains another character (such as \`:\` or \`@\`), \`readActivity\` will reject the entire activity snapshot.
