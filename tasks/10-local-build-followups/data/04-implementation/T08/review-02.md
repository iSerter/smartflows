# Code review `review-02` of `T08`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-02`
- **Tree:** `50c5a5210dd4972c24b245460b994f5fd13fd3aa`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved: no BLOCKER or MAJOR findings. I read the whole diff and the surrounding engine, landing, state, CLI and route code. I ran no tests and relied on the recorded check results. What I checked against the plan: - \*\*Listing:\*\* only answers from landed builds count, and \`maybeFixed\` is set. - \*\*Starting:\*\* the refusals exist in the engine, CLI and routes. The preview and preflight include the clean-up builder. - \*\*Running in W&lt;last&gt;:\*\* finding IDs survive repairs and \`adoptTree\`. The ledger is required and verified across scopes. A run resumes only builds of its own kind. - \*\*Cut-off:\*\* one helper is used for the gate, the passes, the wave gate and standing rejections. - \*\*Protected paths:\*\* old acceptances of a wave expire at its latest landing. - \*\*Stopping before landing:\*\* the outcome is \`paused\`, no milestone is sent, the exit code is 0 and no EscalationRecord is written. The earlier MAJOR finding about switching the environment is fixed. \`requireCleanupSandbox\` refuses before a run record is written, and an explicit switch to the other environment fails the readiness check. A test covers the refusal. Three non-blocking findings remain. A clean-up that conflicts with newer commits cannot be restarted. The answered-findings list in the review prompt can be cut. One printed command omits \`--sandbox\`.

## Findings

### `T08-build-02-code-review-review-02-F01` MODERATE: A waiting clean-up that conflicts with newer commits can never be restarted

- **Where:** `src/engine/implementation/subtaskRunner.ts:731-739`
- **Category:** correctness
- **Evidence:** \`start()\` always resumes the newest unlanded clean-up build whose base is an ancestor of the tip (subtaskRunner.ts:355-365). Suppose a clean-up stops before landing, for example on a protected path. A human then commits an overlapping change to the branch, and a plain \`implement\` passes the final gate again. The next \`--cleanup\` picks up the old build, passes its own gates and fails in \`rebaseOntoTip\` with \`rebase-conflict\`, which is not repairable. Every later \`--cleanup\` repeats this. \`--note\` does not help, because \`buildFrom\` keeps the old base. The hint in \`land()\` tells the user to run it with \`--fresh\`, but \`--fresh\` is refused together with \`--cleanup\` and otherwise needs \`--subtask\`. The same dead end applies when the combined tree fails its checks or audit. The branch stays mergeable, but the clean-up is unusable until some other W&lt;last&gt; fix lands.
- **Suggested fix:** For clean-ups, do not resume a build that no longer merges with the tip. For example, start a new clean-up from the current tip when the base is no longer the tip and the merge conflicts, or when the last clean-up run ended after a failed combination. Do not reuse the ledger of the dropped build. Also replace the \`--fresh\` hint for clean-ups, and add a test with a conflicting human commit.

### `T08-build-02-code-review-review-02-F02` MINOR: The integration prompt can silently drop answered findings when the list is long

- **Where:** `src/engine/implementation/prompts.ts:317-326`
- **Category:** contract
- **Evidence:** The plan says the integration prompt lists every answered finding. The prompt serialises all answers with their full evidence and cuts the JSON at \`PROMPT\_LIMITS.findings\` (30,000 characters). Evidence may be up to 8 KB per finding, so a large clean-up loses whole entries, including their IDs, and the JSON ends in the middle of an object. Unlike \`diffSection\`, nothing tells the reviewer to read the rest in \`findings-ledger.json\`. The builder prompt avoids this: \`findingsSection\` keeps every ID and title and shortens only the details.
- **Suggested fix:** Shorten the evidence per entry as \`findingsSection\` does, so that every ID, resolution and rationale stays in the prompt. When something was shortened, point to the findings ledger context file.

### `T08-build-02-code-review-review-02-F03` MINOR: \`ack-protected-paths\` prints a \`--cleanup\` command without the needed \`--sandbox\`

- **Where:** `src/cli/implementCommands.ts:1231-1232`
- **Category:** correctness
- **Evidence:** All other clean-up commands go through \`cleanupCommandFor\`, which adds \`--sandbox &lt;last backend&gt;\`. After an acceptance, the CLI builds the command by hand as \`implement &lt;slug&gt; --cleanup\`. If the task was built in the other environment than the configured one, \`requireCleanupSandbox\` refuses exactly this printed command. The ledger says that printed \`--cleanup\` commands include the last run's \`--sandbox\`, which is not true here. The refusal does name the missing flag, so the user can recover.
- **Suggested fix:** Use \`againCommand(ref, result, hasStoppedCleanup(result))\` here, and assert the \`--sandbox\` part in the CLI test.

## Notes

- A clean-up that fails in preflight, for example because the sandbox is unavailable or consent is missing, has no run record and exits with 42 although the task is still ready. The plan describes exit code 0 for recorded runs that stop before landing, so I did not count this as a defect.
- \`collectContext\` in builder.ts gives a normal wave fix the ledger entries of an abandoned clean-up as part of the current ledger. They do not count in any gate, but they could mislead the builder.
- After a wave's protected paths are accepted, \`status\` still shows the recorded \`protected-path\` stop with \`ack-protected-paths\` as the next command until the clean-up runs again. Subtask pauses are also derived from the recorded run end.
