# Master Plan Review `M-R02` — APPROVED

- **Pass ID:** `sufficiency` · **Rubric:** `builtin:plan-sufficiency`
- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`)
- **Target Master SHA-256:** `810a25275d20`

## Summary

Master Plan `02-master-plan.md` for `09-local-implementation` is concrete, internally consistent, and grounded in the actual SmartFlows codebase. Data contracts, file paths, consent gates across all entry points, process supervision and teardown, environment-class check/gate matching, legacy config normalization, `cli-agents` 0.4.0 coordination, and verification criteria are all specified with enough precision for deterministic subtask decomposition. All 12 spot-checked `adopted` entries in `data/02-findings-ledger.json` appear in substance under their cited headings, and the single rejected item (`P01-R01-A06`) has a sound rationale whose underlying goal is met via recorded `unsandboxed` matching. Zero BLOCKER or MAJOR issues remain; approved.

## Rubric Checks

| Criterion | Passed | Notes |
|---|---|---|
| Data contracts and file paths are concrete enough for deterministic subtask decomposition | PASS | All schemas, file paths, function names, CLI flags, HTTP endpoints, and record fields match the current codebase (verified against `src/sandbox/`, `src/engine/implementation/`, `src/schemas/`, `src/cli/implementCommands.ts`, `src/server/implementationRoutes.ts`, and `web/src/`). |
| Error handling, consent enforcement, and edge cases are specified without hand-waving | PASS | Every entry point (`implementTask`, `runUntilPause`, `prepareImplement`, `--detach`, `--yes`, `checkTask`, `smartflows check`, `openArtifactGates`, HTTP routes, batch preview) has an explicit no-consent contract, exit code, and error type (`LocalConsentRequiredError`, `SandboxUnavailableError`, `SandboxTeardownError`). Corrupt consent files, reused slugs, and legacy sandboxed GitHub tasks are handled explicitly. |
| Concurrency, process lifecycle, and environment isolation are concretely specified | PASS | Runner parent-PID polling (1 s), shutdown grace hierarchy (6 s children < 8 s runner < 10 s `engine.shutdown()`), `cli-agents` 0.4.0 process-group kill on normal exit with ~1 s pipe drain, git config isolation in throwaway repos, and `commandEnv` exceptions (`SSH_AUTH_SOCK`, proxy vars) are all concretely specified with known limits documented. |
| Verification strategy covers spike, unit, whole-flow, checkout immutability, browser, and real acceptance run | PASS | Covers the 4-CLI spike matrix, targeted unit tests for every new contract, whole-flow fake-CLI tests including `SIGKILL` orphan cleanup and primary-checkout immutability across success/failure/stop, browser E2E, and the real macOS acceptance run without Docker/Tart/`CLAUDE_CODE_OAUTH_TOKEN`. |
| Findings ledger adoption spot-check confirms adopted items appear in substance under their cited headings | PASS | Spot-checked 12 adopted entries across `data/02-findings-ledger.json` (and reviewed the single rejected entry `P01-R01-A06` with its rationale); every sampled adopted item is genuinely implemented in substance under its cited `targetHeading` in `02-master-plan.md`. |

## Adoption Spot-Checks

| Finding ID | Target Heading | Verified in Substance | Notes |
|---|---|---|---|
| `P02-R01-A01` | `### Agents, provider guard and Doctor limits` | YES | `SandboxedProvider` gets `login: 'staged' \| 'host'`, `createRegistries` selects it from the requested backend, and after opening a session the provider verifies `login: 'host'` matches `session.driverId === 'local'` (and `staged` matches any other driver), closing and throwing `SandboxUnavailableError` on mismatch. |
| `P02-R01-A02` | `### Whole flow with fake agents` | YES | Whole-flow tests explicitly verify `HEAD`, branch, index bytes, stash, status, and file hashes of the primary checkout are unchanged after a successful, a failed, and a stopped local build. |
| `P02-R01-A03` | `### Configuration and legacy names` | YES | Strict selection specifies `selectSandbox` returns `local` only when requested by name or by default; `auto`, `docker`, and `tart` never fall back to `local`, and the registry retains its selection-origin check. |
| `P02-R01-A06` | `### Local driver and runner supervisor` | YES | Local runner stays a child process, polls `process.ppid` against `SMARTFLOWS_HOST_PID` every second, aborts on mismatch to end shell and CLI process groups, and uses 6 s / 8 s / 10 s grace periods. |
| `P02-R01-F02` | `### Local driver and runner supervisor` | YES | Addresses background children after normal exit via `runProcess` for shell commands and the `cli-agents` 0.4.0 process-group `SIGKILL` + pipe drain before `run()` returns, preventing writes during `captureTree` or held ports during checks. |
| `P02-R01-F03` | `### Consent contract of each entry point` | YES | Contract table specifies `checkTask` returns `passed: false`, `recordPath: null`, `message`, and optional `pause` (`local-consent`) without running setup/checks; `smartflows check` exits 42 without prompting and gains `--sandbox`. |
| `P02-R01-F06` | `### Builder permissions and the `cli-agents` release` | YES | Details exact `@iserter/cli-agents` 0.4.0 changes (`ProcessManager`, `allowCommands`, `ignoreUserMcp`, Antigravity read-only check), local linked development steps, and the gate requiring the human to publish 0.4.0 before code using new fields lands on `main`. |
| `P01-R01-A01` | `### Consent store` | YES | Specifies `~/.smartflows/local-mode/<repoId>.json` (mode 0600, honours `SMARTFLOWS_HOME`), JSON schema with `notice` and `githubTasks` keyed by slug with `issueNumber`, unreadable file treated as no consent, and `--yes` never granting consent. |
| `P01-R01-A02` | `### Consent contract of each entry point` | YES | Specifies that when config says `local` but the last run was sandboxed, `openArtifactGates` passes that run's backend to `select()` as override and blocks sync naming it if unavailable, never falling back to `local`. |
| `P01-R01-A03` | `### Git settings and hook commits` | YES | Specifies `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` for `prepareGuestRepository`, writing identity/signing/gc/`core.hooksPath` into the throwaway `.git/config`, never writing `~/.gitconfig`, and always pinning `core.hooksPath` in local hook commits. |
| `P01-R01-A05` | `### Agent settings in repair rounds` | YES | Before every local follow-up build, compares `.claude/**`, `.codex/**`, `.mcp.json`, and `opencode.json` (plus spike-discovered files) between base and start trees, restores unacknowledged edits via `restorePaths`, reports them in feedback, and tests `.claude/settings.json` repair. |
| `P01-R01-F03` | `### Host network policy and `validateSpec`` | YES | Adds `{ kind: 'host' }` to `SandboxNetworkPolicy`, sets it in `createOpener` for all phases when `local` is selected, and threads `driverId` into `validateSpec(spec, driverId)` so `local` accepts only `host` (including checks) while all other drivers refuse `host` and require `none` for checks. |

## Blocking Issues

_None._

## Non-Blocking Notes

- In `prepareImplement` (`src/cli/implementCommands.ts`), state comes from `ImplementationStateWire` rather than raw `records.run`; during subtask decomposition, explicitly decide whether to derive the last run's class from `impl.backend` (`'local' | 'unsafe-local'`) or expose a boolean `unsandboxed` field on `ImplementationStateWire`.
- In `openArtifactGates` (`src/engine/implementation/service.ts`), ensure the override path checks `!lastRun.unsandboxed` and validates `lastRun.backend` against `SandboxBackendSchema` before passing it to `select()`, so any non-standard backend string fails with a clear error rather than a raw schema error.
- When decomposing `### Order of work` into subtasks, keep the dependency edge from Step 1 (CLI spike) to Step 4's conditional context-file copying and Step 5's `@iserter/cli-agents@^0.4.0` fields explicit.
