# Master Plan Review `M-R01` — APPROVED

- **Pass ID:** `sufficiency` · **Rubric:** `builtin:plan-sufficiency`
- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`)
- **Target Master SHA-256:** `6e8982d9d7ae`

## Summary

Master Plan Review M-R01 (Pass sufficiency) approved. 02-master-plan.md is concrete, internally consistent, aligned with the codebase and NOTE-01 directives, and ready for deterministic subtask decomposition. All 13 spot-checked adopted findings from data/02-findings-ledger.json appear in full substance under their cited headings, and the single rejected item (P01-R01-A06) has a sound rationale whose goal is met without invalidating existing sandbox records. Zero BLOCKER or MAJOR issues remain.

## Rubric Checks

| Criterion | Passed | Notes |
|---|---|---|
| Concrete data contracts, file paths, error handling, concurrency, and verification for deterministic subtask decomposition | PASS | 02-master-plan.md defines concrete schemas, function signatures, file paths, entry-point contracts, error/teardown handling, process-group lifecycle and grace periods, linked cli-agents 0.4.0 workflow, 8-step ordering on main, and unit/e2e/browser/spike/acceptance verification. Zero BLOCKER or MAJOR gaps remain. |
| Adoption Spot-Check of data/02-findings-ledger.json against 02-master-plan.md | PASS | All 13 sampled adopted entries across P01-R01 and P02-R01 appear in full substance under their cited targetHeading in 02-master-plan.md. The sole rejected entry (P01-R01-A06) has a valid rationale matching NOTE-01 item 3, and its underlying goal (re-checking across environment switches without invalidating existing sandbox records) is fully met via CheckBinding.unsandboxed. |
| Compliance with human directives in notes-for-run.md (NOTE-01) | PASS | All 10 items of NOTE-01 are honored: thin local driver with child runner and cli-agents process-group kill, provider/driver guard, per-project external consent store with entry-point contract and no --yes bypass, recorded-class re-checking without changing computeGateConfigHash, commandEnv-based filtering, deprecated legacy config names with normalization, spike-gated context placement, cli-agents 0.4.0 changes and linked dev steps, CLI spike first and default switch last on main, and minimal scope. |

## Adoption Spot-Checks

| Finding ID | Target Heading | Verified in Substance | Notes |
|---|---|---|---|
| `P02-R01-A01` | `### Agents, provider guard and Doctor limits` | YES | SandboxedProvider gets login: 'staged' \| 'host', verifies session.driverId === 'local' for host and !== 'local' for staged after opening, and closes the session and throws SandboxUnavailableError on mismatch. |
| `P02-R01-A02` | `### Whole flow with fake agents` | YES | Whole-flow tests explicitly verify HEAD, branch, index bytes, stash, status, and file hashes of the primary checkout are unchanged after a successful, a failed, and a stopped build. |
| `P02-R01-A05` | `### Consent contract of each entry point` | YES | findMissingLocalConsent runs after each successful selection in implement, check, and openArtifactGates, with createOpener as a backstop throwing LocalConsentRequiredError; consent is read from ~/.smartflows/local-mode/<repoId>.json. |
| `P02-R01-F01` | `### Local driver and runner supervisor` | YES | Runner polls process.ppid against SMARTFLOWS_HOST_PID every second and aborts on mismatch, terminating shell and CLI process groups within 6s/8s/10s grace periods; covered by a SIGKILL whole-flow test. |
| `P02-R01-F02` | `### Local driver and runner supervisor` | YES | Shell commands are covered by runProcess and CLIs by cli-agents 0.4.0 killing the process group on exit and resolving after a ~1s pipe wait before run() returns and captureTree runs. |
| `P02-R01-F03` | `### Consent contract of each entry point` | YES | checkTask returns passed: false, recordPath: null, message, and optional pause with reason local-consent without running setup or checks; smartflows check exits 42 without prompting and gains --sandbox. |
| `P02-R01-F06` | `### Builder permissions and the `cli-agents` release` | YES | Specifies exact cli-agents 0.4.0 changes (ProcessManager group kill/pipe timeout and CliRunRequest.allowCommands for Antigravity and Claude Code), linked-development steps, and human npm publish gate before merging allowCommands usage to main. |
| `P01-R01-A01` | `### Consent store` | YES | Defines ~/.smartflows/local-mode/<repoId>.json (mode 0600, honours SMARTFLOWS_HOME) with per-project notice and issueNumber-keyed githubTasks; unreadable file counts as no consent; --yes never grants consent. |
| `P01-R01-A02` | `### Consent contract of each entry point` | YES | Specifies that when config says local but the last run was sandboxed, openArtifactGates selects that run's backend and blocks naming it if unavailable, never falling back to local. |
| `P01-R01-A03` | `### Git settings and hook commits` | YES | prepareGuestRepository runs with GIT_CONFIG_GLOBAL=/dev/null and GIT_CONFIG_NOSYSTEM=1, writes identity/signing/gc/hooksPath into throwaway .git/config without touching ~/.gitconfig, and local hook commits always pin core.hooksPath. |
| `P01-R01-A05` | `### Agent settings in repair rounds` | YES | Before every local follow-up build, unacknowledged changes to .claude/**, .codex/**, .mcp.json, opencode.json (plus spike additions) are restored from base tree via restorePaths and reported to the builder, with test coverage. |
| `P01-R01-F03` | `### Host network policy and `validateSpec`` | YES | Adds { kind: 'host' } to SandboxNetworkPolicy and threads driverId into validateSpec(spec, driverId), accepting only host for local (including checks) and refusing host for all other drivers. |
| `P01-R01-F04` | `### Consent contract of each entry point` | YES | Full contract table specifies exact behavior without consent for implementTask, runUntilPause, prepareImplement, --detach, --yes, checkTask, smartflows check, lazy openArtifactGates, HTTP routes, and batch preview, plus all files needing local-consent. |

## Blocking Issues

_None._

## Non-Blocking Notes

- In src/sandbox/registry.ts, update both the unsafeSelections check in SandboxRegistry.openSession and the ManagedSession unsandboxed fallback from 'unsafe-local' to 'local' when renaming the driver.
- In src/engine/implementation/service.ts (openArtifactGates), pass the last sandboxed run's backend as the override to env.sandbox.select() when config specifies local, so strict selection enforces that backend without falling back to local.
- In src/engine/implementation/checks.ts, note that when commands.length === 0 the runner does not open a session and defaults done.unsandboxed to false; ensure evaluateChecks explicitly treats records with results.length === 0 as valid in both environment classes as specified in the plan.
