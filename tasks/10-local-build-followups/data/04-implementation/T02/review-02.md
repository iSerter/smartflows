# Code review `review-02` of `T02`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-02`
- **Tree:** `3f54f19e6522a1a11063100438228fb095f33ea4`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: I found no blocking or major defects, and one minor one. This was a read-only review; I ran no tests. I read the diff and compared it with the T02 spec, the plan sections on final checks, baselines, reuse, flaky repeat, early stop and covered waves, and the surrounding callers (waveGate.ts, scheduler.ts, service.ts, state.ts). What I checked: - \*\*Check runner:\*\* The hash and \`final\` inputs are honored. Reused results are copied in the required order, and no session opens when nothing is missing. The flaky repeat is limited to subtask and wave checks after ordinary failures, and respects touched files and the time left. - \*\*\`findReusableCheck\`:\*\* It applies every listed condition per command group. \`finalChecks\` come only from final records of the last wave. - \*\*Baselines:\*\* Normal and final baselines are evaluated and accepted separately. The final one runs only when the last wave is reachable, and uses the base commit's tree once work has landed. - \*\*State:\*\* The last wave uses the final hash and requires every command to be covered. Old gates stay green while \`finalChecks\` is empty. - \*\*Preflight:\*\* It uses the shared reviewer selection over the covered waves, with the real authors of landed work. - \*\*Ledger:\*\* The earlier finding on test totals in fingerprints is fixed in setup.ts, with tests for vitest file headers, pytest, cargo, mocha, unittest and TAP. - \*\*Brief item 9:\*\* scheduler.test.ts:33 and service.test.ts:42 accept both orders of the parallel builds.

## Findings

### `T02-build-02-code-review-review-02-F01` MINOR: \`activeBuilder\` is missing while a wave fix is being built

- **Where:** `src/engine/implementation/state.ts:561-569`
- **Category:** correctness
- **Evidence:** The wire type describes \`activeBuilder\` as the 'Agent ID of the builder at work'. Without a \`--builder\` override, state.ts derives it only from \`next\`, the first unlanded subtask of the open wave. Once all subtasks of the wave have landed and the gate starts a repair build, \`next\` is undefined and the field disappears, although a builder is working. The value is also always the configured agent, so after a fallback it names an agent that is not running. The test covers only a run with an unlanded subtask.
- **Suggested fix:** When the open wave is \`gate-pending\`, fall back to the builder a wave fix would use (\`perWave\[wave\] ?? builder.agent\`). Add a test for a running gate whose subtasks have all landed.

## Notes

- Until T06 changes waveGate.ts, a run with non-empty \`finalChecks\` cannot finish: the gate still writes the normal hash and runs only \`checks\`, while state.ts requires the final hash and all commands. The gate returns \`passed\`, the wave stays open, and \`runWaves\` repeats it until the batch time limit. \`multi-and-final\` has the same mismatch for an earlier wave with several subtasks. The spec forbids editing waveGate.ts here, so this is expected, but T02 should not be released without T06.
- If several commands fail and only one names a known test file, all of them are repeated, and \`flaky.files\` can be empty for the others. This matches the plan's wording ('at least one was found'). T07 and the UI should handle an empty file list.
- When a wave reuses a subtask check that passed only on repeat, the wave's own record has no \`flaky\` entry. The warning still appears on the subtask.
