# Integration review `review-01` of `W3`: changes requested

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `claude-sonnet`
- **Tree:** `50c5a5210dd4972c24b245460b994f5fd13fd3aa`
- This review ran on the machine itself, without a sandbox.

## Summary

Reviewed the integrated Wave 3 changes (T08: open findings list and optional, reviewed clean-up) across the engine, findings ledger verifier, config preview, HTTP routes, CLI, and test suites. Core clean-up mechanics—\`listMinorFindings\`, cross-scope \`verifyCodeFindingsLedger\` and \`computeActiveCodeFindings\`, \`countsSinceCleanup\` cut-off across \`state.ts\`, \`waveGate.ts\`, and \`codeReview.ts\`, no-op clean-up review without re-running valid checks, wave-scoped protected-path acknowledgement expiry in \`candidates.ts\` and \`state.ts\`, escalation suppression on clean-ups, crash recovery, and deterministic \`04-implementation.md\` rendering—are well aligned and covered by passing tests. However, one MAJOR shared-contract defect blocks approval: \`requireCleanupSandbox\` skips environment validation whenever an explicit \`sandbox\` override is provided, causing \`prepareImplement\`, \`loadImplementationPreview\`, and \`refuseEarly\` to accept opposite-environment clean-up requests that \`implementTask\` immediately refuses (persisting local consent in CLI and failing asynchronously as \`ERROR\` on non-\`wait\` HTTP calls needed by Wave 4). Three additional findings (two MODERATE, one MINOR) were identified in \`stoppedCleanup\`, \`ack-protected-paths\` next-command formatting, and \`activeBuilder\` wave-scope lookup.

## Findings

### `W3-integration-review-review-01-F01` MAJOR: \`requireCleanupSandbox\` bypasses environment check when an explicit \`sandbox\` override is passed

- **Where:** `src/engine/implementation/service.ts:310-320`
- **Category:** shared-contract
- **Evidence:** \`requireCleanupSandbox\` returns immediately whenever \`choice.sandbox !== undefined\` (\`if (choice.sandbox !== undefined \|\| lastBackend === undefined) return\`). As a result, when a caller explicitly passes \`--sandbox\` / \`body.sandbox\` selecting the opposite environment from \`lastBackend\` (for example, \`--cleanup --sandbox local\` on a task whose last build ran in \`docker\`, or \`--cleanup --sandbox docker\` on a task built with \`local\`), \`requireCleanupPossible\` and \`requireCleanupSandbox\` succeed in all three pre-run callers (\`prepareImplement\` at \`src/cli/implementCommands.ts:862\`, \`refuseEarly\` at \`src/server/implementationRoutes.ts:161\`, and \`loadImplementationPreview\` at \`src/server/implementationRoutes.ts:189\`), because those callers inspect \`getTaskStatus\` without overriding \`unsandboxed\` so \`readyToMerge\` stays \`true\`. In the CLI, \`prepareImplement\` then shows the preview, prompts for and persists \`allowLocalBuild\`, and confirms the batch before \`implementTask\` (\`src/engine/implementation/service.ts:418\`) re-evaluates with \`unsandboxed: sandboxOverride === 'local'\`, gets \`readyToMerge: false\`, and throws \`A clean-up needs '&lt;slug&gt;' to be ready to merge.\`. On HTTP, \`refuseEarly\` fails to refuse the request synchronously with HTTP 400, so a non-\`wait\` client (the upcoming Wave 4 Web UI) receives \`{ queued: true }\` and an asynchronous \`ERROR\` task state instead of a 400 refusal.
- **Suggested fix:** Check the effective backend (\`const selected = choice.sandbox ?? choice.configured\`) in \`requireCleanupSandbox\` instead of returning early when \`choice.sandbox !== undefined\`: if \`lastBackend !== undefined\` and \`(lastBackend === 'local') !== (selected === 'local')\`, throw \`ImplementRefusedError\` naming \`lastBackend\` and \`selected\` (telling the caller to use \`--sandbox ${lastBackend}\`). Add tests covering explicit mismatched \`--sandbox\` / \`body.sandbox\` on preview, HTTP \`implement\`, and CLI \`implement --cleanup\`.

### `W3-integration-review-review-01-F02` MODERATE: \`stoppedCleanup\` stays stale after a later normal run verifies a new branch commit without a landing

- **Where:** `src/engine/implementation/state.ts:343-368`
- **Category:** state-evaluation
- **Evidence:** \`stoppedCleanup\` picks \`records.run.findLast((r) =&gt; r.selection.cleanup)\` and only clears it when \`records.landing.some((l) =&gt; Date.parse(l.createdAt) &gt;= started)\` is true (\`src/engine/implementation/state.ts:344-348\`). If a clean-up stops before landing (no landing record) and the user abandons it, commits a manual fix on the integration branch, and runs a normal \`implement\` that passes the final wave gate without needing a wave fix, no new \`landing\` record is created—only a newer non-cleanup \`run\` and a newer passed final \`gate\`. \`stoppedCleanup\` then keeps reporting the obsolete clean-up failure next to the newly verified ready state in API responses, \`smartflows status\`, and \`04-implementation.md\`.
- **Suggested fix:** Only treat a clean-up run as the active stopped clean-up if it is still the latest run (\`const run = records.run.at(-1); if (!run?.selection.cleanup) return undefined\`) or if no later passed final gate exists after \`started\` (\`records.gate.some((g) =&gt; g.final &amp;&amp; g.passed &amp;&amp; Date.parse(g.createdAt) &gt;= started)\`), in addition to the existing landing check.

### `W3-integration-review-review-01-F03` MODERATE: \`ack-protected-paths\` omits \`--sandbox &lt;backend&gt;\` in its \`Next:\` clean-up command

- **Where:** `src/cli/implementCommands.ts:1230-1233`
- **Category:** cli-contract
- **Evidence:** In \`ack-protected-paths\`, lines 1231–1232 compute \`const again = hasStoppedCleanup(result) ? '--cleanup' : '--resume'\` and print \`command(ref, 'implement', slug, again)\`, bypassing \`againCommand\` / \`cleanupCommandFor\` (\`src/cli/implementCommands.ts:136-147\`). When the task was built with a non-default backend (e.g., \`--sandbox local\` while the config selects \`docker\` or \`auto\`), \`pauseLines\` prints \`Then: smartflows implement &lt;slug&gt; --cleanup --sandbox local\`, but \`ack-protected-paths\` prints \`Next: smartflows implement &lt;slug&gt; --cleanup\` without \`--sandbox local\`, which \`requireCleanupSandbox\` immediately refuses.
- **Suggested fix:** Replace lines 1231–1232 with \`ctx.out(\\\`Next: ${againCommand(ref, result, hasStoppedCleanup(result))}\\\`)\` so \`ack-protected-paths\` uses the same backend-aware clean-up command helper as \`pauseLines\` and \`readyLines\`.

### `W3-integration-review-review-01-F04` MINOR: \`activeBuilder\` in \`state.ts\` ignores \`builder.perSubtask\['W&lt;wave&gt;'\]\` during clean-ups and wave fixes

- **Where:** `src/engine/implementation/state.ts:597-609`
- **Category:** shared-contract
- **Evidence:** When computing \`activeBuilder\` while a run is active, \`evaluateImplementationState\` only checks \`config.builder.perSubtask\[next.id\]\` when a subtask \`next\` is found (\`src/engine/implementation/state.ts:601-609\`), falling straight through to \`perWave\` and \`agent\` when \`next\` is undefined (during a clean-up or wave fix). In contrast, \`builder.ts:565\`, \`preflight.ts:161\`, and \`configLoader.ts:1210\` all check \`config.builder.perSubtask\[\\\`W${wave}\\\`\]\` before \`perWave\`, causing \`activeBuilder\` to disagree with the actual builder when a wave scope is configured in \`perSubtask\`.
- **Suggested fix:** Resolve the wave scope ID (\`const wave = next?.wave ?? openWave?.wave ?? finalWave; const scope = next?.id ?? (wave !== undefined ? \\\`W${wave}\\\` : undefined)\`) and look up \`scope ? config.builder.perSubtask\[scope\] : undefined\` before \`perWave\` and \`agent\`.

## Notes

- In \`src/engine/configLoader.ts:1165-1174\`, \`previewImplement\` appends \`fixer\` to \`authors\` after landed subtask authors rather than prepending it as \`preflight.ts:263\` (\`planned.unshift(...)\`) and \`collectLandedAuthors\` (most recent first) do; because \`authorRules\` puts all authors' families in \`relatives\` and all authors in \`forbidden\`, this only affects \`primaryFamily\` tie-breaking in degenerate all-family-exhausted cases.
- In \`src/engine/implementation/render.ts:54\`, \`pauseLine(state.cleanup)\` omits the wave scope because \`CleanupStateWire\` has \`wave: number\` rather than \`scopeId\`; passing \`{ ...state.cleanup, scopeId: \\\`W${state.cleanup.wave}\\\` }\` would make the markdown line match the CLI heading \`⚠ The clean-up stopped (&lt;reason&gt;, W&lt;N&gt;)\`.
