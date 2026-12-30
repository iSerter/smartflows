# Integration review `review-02` of `W1`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `fa3cf1bccf4209a59c52e6ebfbace4d636dd6055`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved Wave 1 integration (T02, T03, T04, T05) with zero BLOCKER or MAJOR findings and one MODERATE finding. Verified cross-subtask integration across checks/baselines/preflight/state (T02), prompts/split/manualWork (T03), buildId/server probe/detach/wait (T04), and openResult/keepAwake/pairing (T05), confirmed W1-integration-review-review-01-F01 is fixed and tested, and verified that all exported contracts align with Wave 2+ (Packages E, F, G) and the Master Plan.

## Findings

### `W1-build-01-integration-review-review-02-F01` MODERATE: unacknowledgedWavePaths falls back to an already-landed build when a later wave build fails without an audit

- **Where:** `src/engine/implementation/state.ts:288-304`
- **Category:** state-derivation
- **Evidence:** In \`unacknowledgedWavePaths\` (\`src/engine/implementation/state.ts:288-304\`), when a wave's latest build failed or timed out before auditing (\`latest.audit === null\`), line 293 falls back to \`currentBuild(builds)?.audit\` over all builds in the wave scope rather than only builds after the latest landing. If an earlier wave fix (\`build-01\`) had \`audit.unacknowledgedProtected\` populated, was accepted, and landed (\`landing-01\`), and a later wave fix or clean-up build (\`build-02\`) fails with \`audit: null\`, \`currentBuild(builds)\` returns the already-landed \`build-01\`, while \`since\` filters out acceptances older than \`landing-01.createdAt\`. The state then falsely reports \`build-01\`'s already-accepted protected paths in \`wave.unacknowledgedProtectedPaths\`, which Package G (T08) will use for \`ack-protected-paths --subtask W&lt;N&gt;\` and \`nextCommand\`.
- **Suggested fix:** Filter \`builds\` to builds strictly after the latest landed build in \`scopeId\` (e.g. \`const lastLanded = landings.length &gt; 0 ? Math.max(...landings.map((l) =&gt; recordNumber(l.buildId))) : 0; const unlanded = builds.filter((b) =&gt; recordNumber(b.id) &gt; lastLanded)\`) and compute \`const audit = unlanded.at(-1)?.audit ?? currentBuild(unlanded)?.audit\` so an already-landed build's audit cannot leak into a later failed attempt.

## Notes

- Verified finding W1-integration-review-review-01-F01 is fixed: assignReviewers in src/engine/implementation/reviewerAssignment.ts:111-120 now passes authorAgentIds: authors and avoidAgentIds: avoid to selectPassReviewers, with a regression test in src/engine/implementation/reviewerAssignment.test.ts:59-71.
- Outside Wave 1 scope, src/engine/workflows.ts:1963-1970 (ad-hoc proposal review with explicit --agents) still passes avoidAgentIds: new Set(\[targetRec.agentId\]) instead of authorAgentIds: \[targetRec.agentId\]; aligning it later would make the author exclusion message uniform there too.
