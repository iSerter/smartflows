# Integration review `review-01` of `W4`: changes requested

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `claude-sonnet`
- **Tree:** `a749fbef5eb455fe45b6caa9afeb047bc9d55a92`
- This review ran on the machine itself, without a sandbox.

## Summary

Rejected wave 4 integration due to one MAJOR Web UI integration gap and one MODERATE doc/code mismatch. Verified across Wave 4 (T09 Web UI, T10 Docs) and the full integrated branch against the approved Master Plan: schema/config/preview parity (\`finalChecks\`, \`multi-and-final\`, \`BatchCostPreviewDto\`, \`PreviewRequestSchema\`), covered-wave preflight/review/fix logic, separate final baseline and check reuse, flaky check retry, per-command failure fingerprinting, no-op landing, clean-up cut-off and ledger verification, activity overlay and single-reload silence warning (\`sync.ts\` + \`BuildStatus.tsx\`), detach/wait/\`buildId\` server probing, hardened \`smartflows open\`, keep-awake wrapper, and all CLI/doc option parity. One MAJOR finding remains: clicking "Review protected files" in \`TaskWorkspace.tsx\` when a wave fix (\`W&lt;N&gt;\`) pauses on protected paths ignores \`implementation.waves\` and fails to open \`AcknowledgeSheet\`. One MODERATE finding: \`docs/dev-guide/implementation-factory.md:123\` claims \`04-implementation.md\` shows flaky check warnings, whereas \`src/engine/implementation/render.ts\` does not render \`flakyChecks\`.

## Findings

### `W4-integration-review-review-01-F01` MAJOR: Primary "Review protected files" action ignores wave scopes (\`W&lt;N&gt;\`) and cannot open the acknowledge sheet for a paused wave fix

- **Where:** `web/src/features/workbench/TaskWorkspace.tsx:528-535`
- **Category:** integration-wiring
- **Evidence:** T09 wired \`W&lt;N&gt;\` protected-path acknowledgement into \`TaskWorkspace.tsx:641-656\` (\`waitingWave\` + \`wavePaths\`), \`AcknowledgeSheet.tsx:68-72\`, and \`BuildStatus.tsx\`'s \`CleanupWarning\` button. However, \`handleNextAction('ack-protected-paths')\` at \`web/src/features/workbench/TaskWorkspace.tsx:528-535\` searches only \`implementation.subtasks\` and never checks \`implementation.waves\`. When a wave fix (either a normal wave gate repair or a wave fix after a clean-up lands) pauses with \`reason: 'protected-path'\` and \`scopeId: 'W&lt;N&gt;'\`, \`state.cleanup\` is undefined and all subtasks are already landed, so clicking the primary "Review protected files" CTA in \`NextActionCard\` finds no subtask and falls through to \`openBoard()\`, which has no wave-level acknowledge button either. The user is left with no way in the Web UI to open \`AcknowledgeSheet\` for \`W&lt;N&gt;\`, even though the backend (\`src/engine/implementation/service.ts:696-701\`), CLI (\`src/cli/implementCommands.ts:159-160\`), and \`AcknowledgeSheet\` all support it.
- **Suggested fix:** In \`TaskWorkspace.tsx\` inside \`case 'ack-protected-paths':\` (lines 528-535), also check wave scopes before falling back to \`openBoard()\`: if \`implementation?.pause?.scopeId\` matches \`/^W(\\d+)$/\` and \`wavePaths(implementation, Number(match\[1\])).length &gt; 0\`, call \`setAcknowledging({ kind: 'protected-paths', subtaskId: implementation.pause.scopeId })\`; otherwise check \`implementation?.waves.find((w) =&gt; (w.unacknowledgedProtectedPaths?.length ?? 0) &gt; 0)\` and pass \`\` \`W${wave.wave}\` \`\`. Add a test covering a paused wave fix with \`unacknowledgedProtectedPaths\`.

### `W4-integration-review-review-01-F02` MODERATE: \`implementation-factory.md\` claims \`04-implementation.md\` shows flaky check warnings, but \`renderImplementationMarkdown\` omits \`flakyChecks\`

- **Where:** `docs/dev-guide/implementation-factory.md:123`
- **Category:** docs-code-mismatch
- **Evidence:** \`docs/dev-guide/implementation-factory.md:123\` states that when a flaky test repeat passes, "\`status\` and \`04-implementation.md\` show a \*\*flaky check\*\* warning" (mirroring the Master Plan's "CLI, UI and summary show a warning"). However, \`renderImplementationMarkdown\` in \`src/engine/implementation/render.ts:78-151\` never reads \`wave.flakyChecks\` or \`subtask.flakyChecks\`, and \`src/engine/implementation/state.ts\` does not copy flaky checks into \`state.warnings\`. Only the CLI (\`src/cli/implementCommands.ts:447\`) and Web UI (\`BuildStatus.tsx\`, \`SubtaskDagView.tsx\`, \`WaveSubtaskCard.tsx\`) currently display flaky check warnings.
- **Suggested fix:** Update \`docs/dev-guide/implementation-factory.md:123\` to accurately describe the landed behavior (\`status\` and the Web UI show a flaky check warning, per T10's rule to describe the landed code), or render \`subtask.flakyChecks\` and \`wave.flakyChecks\` in \`src/engine/implementation/render.ts\` in a follow-up so \`04-implementation.md\` matches the Master Plan.

## Notes

- In \`src/engine/implementation/render.ts:136-140\`, \`renderImplementationMarkdown\` renders \`subtask.unacknowledgedProtectedPaths\` per wave but does not list \`wave.unacknowledgedProtectedPaths\`; in \`readySections\` (\`render.ts:53\`), \`state.cleanup\` is passed to \`pauseLine\` without a \`scopeId\`, so the \`W&lt;N&gt;\` scope tag is omitted in \`04-implementation.md\`.
- \`LiveRunSummaryWire.lastActivityAt\` is populated by \`src/server/liveRuns.ts\`, but \`web/src/state/liveEvents.ts\` and \`web/src/features/runs/RunCard.tsx\` do not update or display it (Workbench silence detection works via \`ImplementationActivityWire.lastActivityAt\` from \`overlayActivity\` and \`liveSync.checkSilence\`).
- \`check-results.json\` verified \`pnpm typecheck\` and \`pnpm test\` (142 files, 1935 tests passed), while \`pnpm test:browser\` (\`web/e2e/build-ui.e2e.ts\`) was not part of the automated check list; run \`pnpm test:browser\` and update \`.agents/skills/smartflows/SKILL.md\` manually before merging, as noted in the Master Plan.
