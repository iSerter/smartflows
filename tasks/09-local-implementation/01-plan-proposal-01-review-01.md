# Cross-Review `P01-R01` of Plan Proposal `P01`

- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`, source: `configured`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `383526393b74`
- **Sibling Plans Compared:** `P02`

## Executive Summary

P01 is accurately grounded in the codebase (every cited path, symbol, line number, and timeout constant checks out) and introduces strong security ideas—especially storing consent outside the repo per-project in `~/.smartflows/local-mode/<repoId>.json`, preventing `--yes` from granting consent, pinning `core.hooksPath` in local hook commits, and preserving the last run's Docker/Tart backend in `openArtifactGates`. However, it has four MAJOR issues to resolve before implementation: (1) copying `context` into `<tree>/.smartflows-context-<sessionId>/` pollutes `git status`, search, and linters (since `prepareGuestRepository` recreates `.git` after `open()`); (2) leaving `computeGateConfigHash` unchanged silently reuses local macOS check passes under Docker/Tart when `sandbox.image` is `null`; (3) overriding `network` to `{ kind: 'host' }` breaks `validateSpec`'s unconditional `checks`=`none` check unless `driverId` is threaded into `validateSpec`; and (4) the `local-consent` pause contract does not match `checkTask`'s `CheckResult` return type, `openArtifactGates`'s lazy sandbox selection, or `prepareImplement`'s pre-confirmation flow. Compared with P02, the final Master Plan should combine P02's simpler direct `LocalDriver` + `LocalProvider`, `computeGateConfigHash` environment-class hashing, and deprecated-schema backward compatibility with P01's external per-project consent store, `openArtifactGates` backend preservation, and `core.hooksPath` pinning.

## Findings

### `P01-R01-F01` [MAJOR] Copying context into `<tree>/.smartflows-context-<sessionId>/` pollutes `git status`, search tools, and linters
- **Category:** `edge-case` · **Anchor:** `P01 → 2. Local driver and runner`
- **Evidence:** `prepareGuestRepository` (`src/sandbox/guest/repository.ts:71-76`) deletes and recreates `<tree>/.git` inside the runner after `driver.open()` returns. Copying `context` into `<tree>/.smartflows-context-<sessionId>/` inside `driver.open()` leaves those `.md`/`.json`/`.diff` files untracked in `git status` during builds and visible to `rg`/linters/tests during both builds and reviews. Additionally, `codeReview.ts`'s `watchSession` (`src/engine/implementation/codeReview.ts:478-503`) does not track `teardownError` on `close()`.
- **Suggested Fix:** Only copy context into `<tree>` if the Step 1 CLI spike proves a CLI blocks reading outside `cwd`. If an in-tree copy is needed, have `prepareGuestRepository` append `/.smartflows-context-<sessionId>/` to `.git/info/exclude`, document or isolate it from search/lint globs, and confirm `captureTree` never runs if cleanup fails.

### `P01-R01-F02` [MAJOR] Unchanged `computeGateConfigHash` silently reuses local check passes under Docker/Tart and vice versa
- **Category:** `correctness` · **Anchor:** `P01 → 1. Configuration and names`
- **Evidence:** `computeGateConfigHash` (`src/engine/implementation/hashing.ts:14-24`) hashes `config.sandbox.image`, which is `null` for both default Docker and `local`. Leaving `computeGateConfigHash` unchanged means a check that passed on macOS host (`local`) will be reused as green when switching to a Linux Docker container (and vice versa), silently skipping verification in the new OS/toolchain environment.
- **Suggested Fix:** Include the execution environment class (`local` vs. `sandbox`) in `computeGateConfigHash`, or key it on whether the selected backend is unsandboxed/local, so switching between host and container/VM re-runs deterministic checks.

### `P01-R01-F03` [MAJOR] `validateSpec` rejects `{ kind: 'host' }` during the `checks` phase unless `driverId` is threaded through
- **Category:** `contract-mismatch` · **Anchor:** `P01 → 2. Local driver and runner`
- **Evidence:** `validateSpec(spec)` in `src/sandbox/registry.ts:105-128` does not currently accept `driverId` and unconditionally rejects `spec.phase === 'checks' && spec.network.kind !== 'none'` (lines 124-126). Overriding `network` to `{ kind: 'host' }` in `createOpener` for `local` will throw `Invalid sandbox spec: the checks phase never gets a network` on every local check unless `validateSpec` is updated to take `driverId` and exempt `local` from the `checks`/`none` rule.
- **Suggested Fix:** Pass `driverId` into `validateSpec(spec, driverId)` in `src/sandbox/registry.ts`, allow `{ kind: 'host' }` exclusively when `driverId === 'local'` (including for `checks`), and keep `checks` strictly `{ kind: 'none' }` for all sandboxed drivers.

### `P01-R01-F04` [MAJOR] `local-consent` pause contract does not match `checkTask`, lazy `openArtifactGates`, or `prepareImplement`
- **Category:** `contract-mismatch` · **Anchor:** `P01 → 4. Consent`
- **Evidence:** 1) `checkTask` (`src/engine/implementation/service.ts:435-445`) returns `CheckResult` (not `GateOutcome`/`PauseReason`) and `checkAction` (`src/cli/implementCommands.ts:750`) exits with `1`, not `42`. 2) `openArtifactGates` (`service.ts:822-853`) selects the sandbox lazily inside `prepare()` via `requireSandbox()` (throwing on failure) only when a hook actually runs; an eager consent check would block GitHub artifact commits even when no hooks exist, while a lazy throw would bypass `PauseReason`. 3) `prepareImplement` (`implementCommands.ts:563-574`) prompts for batch confirmation and spawns `--detach` before calling `implementTask`, so consent must also be checked in `prepareImplement`/preview. 4) Adding `local-consent` to `PauseReasonSchema` requires updating `nextCommand()` (`implementCommands.ts:116`), `wireTypes.ts`, and Web UI pause-reason rendering.
- **Suggested Fix:** Specify the exact return/error contract for `checkTask` and `openArtifactGates` (e.g., check consent lazily in `openArtifactGates` only when a repository hook will run in local mode, and return a typed `LocalConsentRequiredError` or `PauseReason` handled uniformly by `implementAction`, `checkAction`, `prepareImplement`, `nextCommand()`, and `wireTypes.ts`).

### `P01-R01-F05` [MODERATE] Converting `unsafeLocal.ts` must drop `filterGuestEnv()` and isolate `prepareGuestRepository` from `~/.gitconfig`
- **Category:** `correctness` · **Anchor:** `P01 → 2. Local driver and runner`
- **Evidence:** `src/sandbox/drivers/unsafeLocal.ts:81` filters the runner's environment through `filterGuestEnv()` (`src/sandbox/authBridge.ts:31-58`), which only preserves 12 keys (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TERM`, `COLORTERM`, `TMPDIR`, `TZ`) and strips `XDG_*`, `CODEX_HOME`, `SSH_AUTH_SOCK`, proxy variables, and toolchain env vars (`PNPM_HOME`, `NVM_DIR`, `CARGO_HOME`, `NODE_EXTRA_CA_CERTS`). Also, in `src/sandbox/guest/repository.ts:62-95`, `git init` and `git commit-tree` run before local repo config can be set, so a user's real `~/.gitconfig` (e.g. `commit.gpgSign=true`, `init.defaultBranch`, `core.autocrlf`) will still affect `prepareGuestRepository` unless plumbing runs with `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1`.
- **Suggested Fix:** Explicitly stop calling `filterGuestEnv()` in `drivers/local.ts` (passing host env to the runner so `commandEnv` retains `SSH_AUTH_SOCK`/proxy/toolchain vars and `@iserter/cli-agents` applies its own CLI allowlist), and run `prepareGuestRepository`'s internal git plumbing with `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` while writing local repo settings (`user.*`, `commit.gpgSign=false`, `gc.auto=0`, `core.hooksPath`) into `<tree>/.git/config`.

### `P01-R01-F06` [MODERATE] Removing legacy keys from the JSON schema breaks IDE validation and risks missed normalizer call sites
- **Category:** `compatibility` · **Anchor:** `P01 → 1. Configuration and names`
- **Evidence:** Removing `unsafe-local` and `allowUnsafeLocal` from `src/schemas/config.ts` and `schemas/smartflows.schema.json` causes IDE JSON-schema validation errors on existing `smartflows.json` files and risks `.strict()` parse failures anywhere `RawSmartFlowsConfigSchema.parse` is called without `normalizeLegacySandbox(raw)`.
- **Suggested Fix:** Either keep `unsafe-local` and `allowUnsafeLocal` as deprecated schema keys (preferred, matching P02) or embed the normalization inside a `z.preprocess` wrapper on `RawSmartFlowsConfigSchema` rather than relying on every caller to invoke `normalizeLegacySandbox`.

### `P01-R01-F07` [MINOR] 15 s local runner kill grace exceeds `engine.shutdown()`'s 10 s timeout
- **Category:** `concurrency-and-timeouts` · **Anchor:** `P01 → Edge Cases & Failure Modes`
- **Evidence:** `engine.shutdown()` (`src/engine/workflows.ts:361`) times out after 10 s and prints a leaked-sandbox warning when it returns `false`. Giving the local runner a 15 s `killGraceMs` on the host means a stubborn child taking >10 s causes `engine.shutdown()` to report teardown failure prematurely while the runner is still waiting to `SIGKILL` its child.
- **Suggested Fix:** Set the host's local-runner `killGraceMs` to ~8 s (still safely above the runner's 5 s `DEFAULT_KILL_GRACE_MS` + 1 s `DEFAULT_DRAIN_MS` = 6 s, while staying strictly below `engine.shutdown()`'s 10 s timeout).

## Must-Adopt Ideas

- **`P01-R01-A01` (P01) — Store local-mode and GitHub-task consent outside the repo (`~/.smartflows/local-mode/<repoId>.json`), per-project, and never grant it via `--yes`:** Keeping consent outside the repository prevents an external PR or committed file from forging GitHub local-build consent; scoping the notice per-project (and warning if earlier run records used Docker/Tart) prevents silent migration of a second repo; keeping `--yes` scoped only to batch-size confirmation prevents accidental consent in scripts.
- **`P01-R01-A02` (P01) — Preserve the last run's Docker/Tart backend in `openArtifactGates` for GitHub tasks:** Today `openArtifactGates` (`src/engine/implementation/service.ts:832`) always selects from `config.implementation.sandbox`; if a GitHub task was built with `--sandbox docker` while the project default is `local`, preserving the last run's sandbox backend prevents push/commit hooks from silently running on the host.
- **`P01-R01-A03` (P01) — Pin `core.hooksPath` explicitly in local hook commits and never write `~/.gitconfig`:** With real `HOME`, a user's global `~/.gitconfig` `core.hooksPath` would silently override `.git/hooks` in local hook commits unless `core.hooksPath` is explicitly pinned per throwaway repository and `~/.gitconfig` is never written.
- **`P01-R01-A04` (P01) — Run the real-CLI spike first and defer flipping the default backend to `local` until consent gating is in place:** `docs/dev-guide/sandbox-assumptions.md` marks write-mode structured output unverified for all four CLIs, so testing real CLIs first de-risks `@iserter/cli-agents` changes; keeping `backend` at `auto` until consent gating lands ensures no intermediate commit runs local builds without consent.
- **`P01-R01-A05` (P01) — Test and guard repair rounds against builder-modified project agent settings:** Before a local repair round starts, a builder may have edited `.claude/` or `.codex/`; verifying in the spike whether project settings can loosen CLI flags (and restoring them before repair if so) closes a subtle local-mode escalation vector.
- **`P01-R01-A06` (P02) — Include execution environment class (`local` vs. `sandbox`) in `computeGateConfigHash`:** Because `sandbox.image` is `null` for both default Docker and `local`, hashing the execution environment class ensures deterministic checks re-run whenever a project switches between host and sandbox execution.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| `src/sandbox/drivers/unsafeLocal.ts:63-87` replaces `HOME` with a temporary directory, `src/sandbox/sandboxedProvider.ts:48` defines `CANNOT_REVIEW` blocking Codex, and `src/sandbox/select.ts:60` requires both `allowUnsafeLocal` and `--sandbox unsafe-local`. | **verified** | Verified in `src/sandbox/drivers/unsafeLocal.ts:63-87` (`path.join(tmpRoot, sandboxResourceName(spec.sessionId, 'home'))` and `HOME: home`), `src/sandbox/sandboxedProvider.ts:48` (`const CANNOT_REVIEW: ReadonlySet<SandboxedProviderId> = new Set(['codex'])`), and `src/sandbox/select.ts:60` (`requested === 'unsafe-local' && (override !== 'unsafe-local' \|\| config.allowUnsafeLocal !== true)`). |
| `createOpener` is at `src/engine/implementation/service.ts:198`, `findMissingAgent` is at `src/engine/implementation/preflight.ts:141`, builder sandbox wording is at `src/engine/implementation/prompts.ts:192`, `window.confirm` is at `web/src/features/workbench/TaskWorkspace.tsx:466`, and `UnsafeLocalControl` exists in Settings. | **verified** | Verified exact line numbers: `service.ts:198` (`function createOpener`), `preflight.ts:141` (`function findMissingAgent`), `prompts.ts:192` (`You work alone in a sandbox`), `TaskWorkspace.tsx:466` (`!window.confirm(...)`), and `web/src/features/settings/ImplementationTab.tsx:732` (`function UnsafeLocalControl`). |
| `package.json` pins `@iserter/cli-agents` to `^0.3.1` and `docs/dev-guide/sandbox-assumptions.md` marks `mode: 'write'` structured output as unverified for all four CLIs. | **verified** | Verified in `package.json:72` (`"@iserter/cli-agents": "^0.3.1"`) and `docs/dev-guide/sandbox-assumptions.md:10-13` (all four rows marked `unverified`). |
| Host and runner both wait 5 s before `SIGKILL` today, and `engine.shutdown()` ends after 10 s. | **verified** | Verified in `src/sandbox/process.ts:5` (`DEFAULT_KILL_GRACE_MS = 5_000`) and `src/engine/workflows.ts:361` (`async shutdown(timeoutMs = 10_000): Promise<boolean>`). |
| GitHub tasks can be identified by having a worktree or `data/00-github-intake.json`. | **verified** | Verified in `src/github/intake.ts:584` and `src/engine/workflows.ts:627` (`path.join(..., 'data', '00-github-intake.json')`). |
| `computeGateConfigHash` does not currently include the backend, so leaving it unchanged keeps green checks valid across backend switches. | **verified** | Verified in `src/engine/implementation/hashing.ts:14-24`: it hashes `checks`, `worktreeSetupCmd`, `cacheKeyFiles`, `cachePaths`, `lockfileCmd`, and `sandbox.image`, not `sandbox.backend` (though this is a functional defect when switching between `local` and `docker`/`tart` with `image: null`; see `P01-R01-F02`). |

## Incompatible Design Forks

### Local execution architecture (guest-runner subprocess vs. direct LocalDriver + LocalProvider)
- **`P01`:** Keep `guest-runner.mjs` as a child process via a `local` `SandboxDriver` and extend `SandboxedProvider` with `login: 'host'`, adding a `process.ppid !== SMARTFLOWS_HOST_PID` watchdog for `SIGKILL` cleanup.
- **`P02`:** Drop `guest-runner.mjs` for local mode: use a `LocalDriver` calling `runProcess` directly for `shell`/`commit`, plus a `LocalProvider` wrapping `env.hostRegistry` directly for `build`/`review` (updating `instanceof SandboxedProvider` guards in `builder.ts`/`codeReview.ts`).
- **Recommendation:** Adopt P02's hybrid `LocalDriver` + `LocalProvider` for local mode. The task brief explicitly prefers the smaller, simpler solution; invoking `env.hostRegistry` directly avoids requiring `pnpm build:node` (`guest-runner.mjs`) in source checkouts, avoids double-framing host CLI events, and matches how planning already runs CLIs. Keep `SandboxRegistry` session/concurrency/ownership management so lifecycle invariants stay uniform.

### Consent storage, scoping, and `--yes` semantics
- **`P01`:** Store both per-project notice and per-task GitHub consent outside the repository in `~/.smartflows/local-mode/<repoId>.json` (tied to `issueNumber`), with earlier Docker/Tart run detection in the notice and `--yes` never granting consent.
- **`P02`:** Store a per-machine notice in `<smartflowsHome>/local-mode-ack.json` (auto-acknowledged by `--yes`) and store GitHub task opt-in as a write-once `DecisionRecord` (`kind: 'allow-local-github-task'`) inside `tasks/<slug>/data/04-implementation/decisions/`.
- **Recommendation:** Adopt P01's external consent store (`~/.smartflows/local-mode/<repoId>.json`), per-project notice scoping, and `--yes` separation. Storing GitHub local-build consent inside `tasks/<slug>/` places a security gate inside repository files that an external PR or committed file could forge; keeping consent outside the repo and per-project (with earlier-sandbox detection) is strictly safer.

### Invalidating deterministic checks when switching between `local` and sandbox backends
- **`P01`:** Keep `computeGateConfigHash` unchanged so existing green checks stay valid when switching between Docker/Tart and `local`.
- **`P02`:** Include the execution environment class (`local` vs. `sandbox`) in `computeGateConfigHash` so checks re-run when switching between `local` and Docker/Tart.
- **Recommendation:** Adopt P02. `config.sandbox.image` is `null` for both default Docker and `local`, yet host macOS and Linux container environments differ in OS, native binaries, and toolchains; leaving `computeGateConfigHash` unchanged would silently skip verification after a user switches to Docker to validate before merging.

### Backward compatibility for `unsafe-local` and `allowUnsafeLocal` in config schemas
- **`P01`:** Remove `unsafe-local` and `allowUnsafeLocal` from `src/schemas/config.ts` and `schemas/smartflows.schema.json`, running a `normalizeLegacySandbox(raw)` helper before every `RawSmartFlowsConfigSchema.parse`.
- **`P02`:** Keep `unsafe-local` and `allowUnsafeLocal` in the Zod and JSON schemas as deprecated values (mapping `unsafe-local` to `local` in `selectSandbox` with a non-blocking info alert).
- **Recommendation:** Adopt P02. Keeping the legacy values in the schema as deprecated avoids breaking IDE JSON-schema validation for existing `smartflows.json` files and eliminates the risk of any missed `normalizeLegacySandbox` call site failing `.strict()` parsing.

### Placement of read-only context files in local mode
- **`P01`:** Copy the `context` mount into `<tree>/.smartflows-context-<sessionId>/` inside the workspace tree for `build` and `review` phases, and delete it in `close()`.
- **`P02`:** Keep the `context` mount at its external `mount.hostPath` under the owned phase directory without copying it into `<tree>`.
- **Recommendation:** Default to P02 (external `mount.hostPath`) and only adopt P01's in-tree copy if the Step 1 real-CLI spike proves a CLI's sandbox blocks *reading* outside `cwd`. Copying context files into `<tree>` pollutes `git status`, search tools (`rg`), and linters unless explicitly excluded and verified.
