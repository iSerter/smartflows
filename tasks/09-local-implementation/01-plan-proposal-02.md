# Plan Proposal P02: Local Implementation Mode (`09-local-implementation`)

## 1. Problem & Constraints

SmartFlows currently plans directly on the user's machine using installed, subscription-authenticated coding-agent CLIs (`claude`, `agy`, `codex`, `opencode`), but the implementation factory requires Docker or Tart plus a prebuilt image and staged credentials.

Specifically, in the current codebase:
- `ImplementationSandboxSchema` (`src/schemas/config.ts`) defaults `backend` to `'auto'`, and `autoCandidates()` (`src/sandbox/select.ts`) only tries `['tart', 'docker']` on macOS and `['docker']` on Linux, pausing with `sandbox-unavailable` when neither is installed.
- The only local escape hatch (`unsafe-local` in `src/sandbox/drivers/unsafeLocal.ts`) requires both `allowUnsafeLocal: true` and `--sandbox unsafe-local` on every run, is rejected by the Settings UI, and triggers danger alerts in `doctor` and `alerts.ts`.
- `unsafe-local` still behaves like a container: it creates a temporary `HOME`, stages copied logins through `src/sandbox/authBridge.ts` (blocking Antigravity and requiring `CLAUDE_CODE_OAUTH_TOKEN` on macOS), blocks Codex reviews via `CANNOT_REVIEW` in `src/sandbox/sandboxedProvider.ts`, and hides host tool caches/settings such as `~/.npmrc`.

### Hard Constraints & Resolved Decisions

1. **Local mode is the default (`backend: "local"`).** A fresh install with only the vendor CLIs signed in can build and review without Docker, Tart, images, or `CLAUDE_CODE_OAUTH_TOKEN`.
2. **No silent downgrade from sandboxes (Clarification `auto-backend-migration`).**
   - Projects with explicit `sandbox.backend: "auto"` keep sandbox-only behavior (Tart/Docker on macOS, Docker on Linux).
   - Projects with explicit `sandbox.backend: "docker"` or `"tart"` keep that behavior unchanged.
   - Projects that omit `sandbox.backend` (or omit the `sandbox` slot) resolve to `'local'` with only the normal one-time local mode notice.
   - A failed or unavailable sandbox backend (`auto`, `docker`, `tart`) must **never** silently fall back to `'local'`.
3. **GitHub issue tasks require a sandbox or per-task human opt-in (Clarification `github-task-local-opt-in`).** Because issue text may come from external actors, GitHub tasks (`origin.kind === 'github'` / `target.mode === 'github'`) cannot run locally by default; they require either a sandbox backend or an explicit human confirmation recorded for that specific task before its first local build.
4. **CLI permissions without `dangerousSkipPermissions` (Clarification `local-builder-permissions`).** Local builders never pass `dangerousSkipPermissions: true`. Use each CLI's own protection where it exists (e.g., Codex `--sandbox workspace-write`, Antigravity `--sandbox`); otherwise allow file edits and shell commands via the CLI's permission rules, covered by the one-time local mode notice. Real CLI behavior must be verified empirically.
5. **Preserved invariants:**
   - Primary checkout, current branch, index, and stash remain untouched; all work runs in isolated `~/.smartflows/work/<repoId>/...` directories and lands on `smartflows/<slug>` via `HardenedGit`. Human merges.
   - All gates remain active: diff/path audit, repository hooks, checks, cross-family code review, wave gates, and human plan approval.
   - Subscriptions only: `*_API_KEY` variables are stripped from CLI environments.
   - Code reviews are read-only and run on a tree with restored agent instruction files (`REVIEW_RESTORED_PATH_GLOBS`).
   - Stop, timeout, and crash recovery leave no stray processes or build folders behind.
   - State remains computed from write-once records and git, never stored in a mutable progress field.

---

## 2. Existing Repo Primitives to Reuse

- **`SandboxRegistry` & `SandboxDriver` (`src/sandbox/registry.ts`, `src/sandbox/types.ts`, `src/sandbox/createRegistry.ts`)**: Already enforces `maxConcurrent` via `Limiter`, session lifetime timers, `AbortSignal` propagation, `closeAll()`, and orphan reaping via `SandboxOwnership`.
- **`runProcess` (`src/sandbox/process.ts`)**: Spawns commands in their own process group (`detached: true` on POSIX) and tears down the entire group (`SIGTERM` → grace → `SIGKILL`) on abort, timeout, or exit.
- **Isolated build trees & git plumbing (`src/engine/implementation/buildTrees.ts`, `src/engine/implementation/gitPlumbing.ts`, `src/sandbox/guest/repository.ts`)**: `createOwnedDir`, `checkoutTreeInto`, `materializeTree`, `captureTree`, `exportGuestBase`, `HardenedGit`, and `prepareGuestRepository` already isolate every phase from the user's primary checkout and track directory ownership via `.owner-<id>.json`.
- **Host `CliAgentRegistry` & `RunQueue` (`@iserter/cli-agents`, `SmartFlowsEngine.registry`)**: Already handles host CLI detection, subscription verification, `*_API_KEY` stripping, per-provider concurrency locks, and streaming events for planning.
- **Review tree restoration (`src/engine/implementation/codeReview.ts`)**: `git.restorePaths(treeSha, baseTree, (p) => isRestoredPath(p, opts.trackedHooksDir))` already restores `REVIEW_RESTORED_PATH_GLOBS` (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.claude/**`, `.codex/**`, `.agents/**`, `.opencode/**`, `.gemini/**`, `opencode.json`, etc.) from `baseSha` before materializing the review tree.
- **Write-once `DecisionRecord` (`src/schemas/implementation.ts`, `src/engine/implementation/records.ts`)**: Already models per-task human acknowledgements (`ack-protected-paths`, `ack-baseline`, `dismiss-escalation`) in `tasks/<slug>/data/04-implementation/decisions/D<NN>.json`, evaluated purely by `evaluateImplementationState`.
- **Phase runners (`setup.ts`, `checks.ts`, `hooks.ts`, `builder.ts`, `codeReview.ts`, `service.ts`)**: All already consume `PhaseSessionOpener` and `CliAgentRegistry`, so local mode can plug in at the driver + provider-registry boundary without duplicating orchestration.

---

## 3. Proposed Architecture & Data Flow

### 3.1 Hybrid Structure: Local `SandboxDriver` + Host `LocalProvider` Registry

Keep the existing orchestration intact by introducing two small, focused components rather than branching the implementation pipeline:

1. **Local Execution Driver (`src/sandbox/drivers/local.ts`, driver ID `'local'`)** registered in `createDefaultSandboxRegistry()`:
   - `probe()`: Returns `{ available: true }` immediately (no container daemon, VM, or image required; does not require `dist/sandbox/guest-runner.mjs`).
   - `open(spec)`: Claims ownership via `SandboxOwnership`, returns a `SandboxSession` with `driverId: 'local'`, `imageDigest: null`, `unsandboxed: true`, `workspacePath: spec.treePath`, `proxyUrl: null`, and `mountPath(name)` resolving directly to `mount.hostPath`.
   - `exec(cmd, opts)`: Executes local `shell` and `commit` guest requests (used by `setup.ts`, `checks.ts`, and `hooks.ts`) directly via `runProcess()` in `spec.treePath`—no temporary `HOME` and no extra `guest-runner.mjs` subprocess:
     - Preserves the user's real `HOME`, `PATH`, and host tool settings/caches (e.g. `~/.npmrc`, `~/.pnpm-store`, `XDG_*`, tool managers) so setup, checks, and hooks work like normal local commands.
     - Strips `*_API_KEY` and inherited `GIT_*` variables so git operations inside the isolated tree never touch the primary checkout.
     - For `repository` setup and `commit` hooks, runs `prepareGuestRepository` in `spec.treePath` using inline `git -c user.name=SmartFlows -c user.email=smartflows@localhost -c safe.directory=* -c commit.gpgSign=false -c gc.auto=0` flags instead of writing `~/.gitconfig` into the user's real `HOME`.
     - Tracks active child processes and aborts their process groups in `close()`, waiting for settlement before releasing the session.
   - `reapOrphans()`: Cleans up any abandoned `local` owner records.

2. **Host-Backed Local Agent Registry (`src/sandbox/localProvider.ts`, `createLocalRegistry()`)**:
   - Used by `src/engine/implementation/service.ts` when `selection.driverId === 'local'`; sandboxed backends (`docker`, `tart`, `fake`) continue using `createSandboxedRegistry()`.
   - Wraps each provider in `env.hostRegistry` (`claude-code`, `antigravity`, `codex`, `opencode`) as a `LocalProvider implements CliAgentProvider`:
     - **`detect()`**: Delegates directly to `hostRegistry.detect(id)`—no `CredentialBridge.stage()`, no `CANNOT_REVIEW` block for Codex, no Antigravity block, and no `CLAUDE_CODE_OAUTH_TOKEN` requirement on macOS.
     - **`run(req)`**:
       1. Opens a `local` session via `openSession` (preserving `SandboxRegistry`'s `maxConcurrent` limiter, `timeoutMs`, `AbortSignal`, `onOpen(session)` context-mount wiring, and `close()` lifecycle).
       2. If `opened.repository` is non-null (build phase), runs `prepareGuestRepository()` in `req.cwd` using inline `-c` git config flags so the builder can run `git status`/`git diff` safely against `baseTreeSha`. For reviews (`opened.repository === null`), leaves `req.cwd` without `.git`.
       3. Builds the local `CliRunRequest` **without** `dangerousSkipPermissions: true`, applying per-provider local permission settings (Section 3.3), and invokes `hostRegistry.get(id).run(localReq)` directly (using the user's real `HOME` and host logins, with `@iserter/cli-agents` stripping `*_API_KEY`).
       4. Closes the `local` session in `finally` (releasing concurrency slot and owner record).
   - **Strict boundary guard in `builder.ts` and `codeReview.ts`**: Accept `SandboxedProvider` for sandboxed runs and `LocalProvider` **only** when the run's selected driver is `'local'`. A sandboxed run can never invoke `LocalProvider` or a raw host provider.

### 3.2 Configuration, Migration, and Deprecation

- **`src/schemas/config.ts` & `schemas/smartflows.schema.json` & `web/src/model/settingsModel.ts`**:
  - Add `'local'` to `SandboxBackendSchema` (`['local', 'auto', 'tart', 'docker', 'bwrap', 'relayrunner', 'fake', 'unsafe-local']`).
  - Change `ImplementationSandboxSchema.backend` default from `'auto'` to `'local'`.
  - Keep `'unsafe-local'` and `allowUnsafeLocal` in the schema for backward compatibility with existing `.strict()` `smartflows.json` files.
- **`src/sandbox/select.ts`**:
  - `requested === 'local'`: selects `'local'` directly (no `--sandbox` override or `allowUnsafeLocal` needed; `warnings` is empty after the one-time notice).
  - `requested === 'auto'`: unchanged—only tries `autoCandidates(platform)` (`['tart', 'docker']` on macOS, `['docker']` on Linux). Never falls back to `'local'`.
  - `requested === 'unsafe-local'`: treated as a deprecated alias for `'local'` (works without the old double opt-in, emitting a deprecation warning suggesting `implementation.sandbox.backend: "local"`).
  - Remove `UNSAFE_LOCAL_WARNING` from normal local runs; remove `src/sandbox/drivers/unsafeLocal.ts`.
- **Gate Config Hash (`src/engine/implementation/hashing.ts`)**:
  - Include execution environment class (`config.sandbox.backend === 'local' || config.sandbox.backend === 'unsafe-local' ? 'local' : 'sandbox'`) in `computeGateConfigHash()` so checks passed locally are re-run if the project switches to Docker/Tart (and vice versa).
- **Dependency Cache Isolation (`src/engine/implementation/setup.ts`)**:
  - Already keys caches by `[..., driverId, imageDigest, architecture]`. With `driverId: 'local'`, local caches are automatically separated from Linux container/VM caches.

### 3.3 Local CLI Permissions & Real-CLI Capability Matrix

Because `dangerousSkipPermissions: true` is forbidden in local mode, `LocalProvider` configures each CLI for headless `mode: 'write'` as follows (to be validated in a dedicated real-CLI verification step during implementation, with any needed flag additions made in `@iserter/cli-agents` if not already exposed):

| Provider | Local `mode: 'write'` (Builder) | Local `mode: 'read-only'` (Reviewer) |
|---|---|---|
| **Codex** (`codex`) | Uses Codex's own workspace sandbox (`--sandbox workspace-write`, non-interactive approval). | Host `mode: 'read-only'` (`--sandbox read-only`), which works natively on macOS/Linux hosts without container userns limits. |
| **Antigravity** (`agy`) | Uses Antigravity's built-in `--sandbox` / workspace-scoped mode for headless edits and tests. | Host `mode: 'read-only'` (same path as planning). |
| **Claude Code** (`claude`) | Uses permission rules (`--permission-mode acceptEdits` + `allowedTools` covering file edits and shell commands, never `--dangerously-skip-permissions`), covered by the one-time local notice. | Host `mode: 'read-only'` (same path as planning). |
| **OpenCode** (`opencode`) | Uses OpenCode's non-interactive permission config for file edits and shell commands (never bypassing policy). | Host `mode: 'read-only'` (same path as planning). |

Any CLI that cannot run headlessly as a builder or reviewer after real testing is recorded in a small `LOCAL_CLI_LIMITS` metadata map surfaced by `doctor` and documented in `docs/dev-guide/`.

### 3.4 One-Time Local Mode Notice & Per-Task GitHub Opt-In

1. **One-time local mode notice (`src/engine/localModeAck.ts`)**:
   - Stored in `<smartflowsHome>/local-mode-ack.json` (`{ version: 1, acknowledgedAt, by }`), honoring `SMARTFLOWS_HOME` / `env.homeDir`.
   - Before the first local build on a machine (when `local-mode-ack.json` is absent):
     - **CLI (`implementCommands.ts`, `runAction`)**: Displays a concise, honest notice explaining that local mode runs model-written code, tests, setup, and hooks as the current user with file and network access (while keeping the checkout untouched and landing on `smartflows/<slug>`), and prompts to acknowledge once (or accepts `--yes` in non-interactive scripts), then writes `local-mode-ack.json`.
     - **Web UI (`ImplementSheet.tsx`)**: Reads `localModeAcknowledged` from server config/preview; when `false`, shows a calm informational notice with a one-time confirmation checkbox. Submitting passes `ackLocalMode: true` to `POST /api/tasks/:slug/actions/implement`, which writes `local-mode-ack.json` before starting.
   - Once acknowledged, subsequent local builds show no repeated warning banner or extra checkbox.

2. **Per-task GitHub opt-in (`allow-local-github-task`)**:
   - Add a `DecisionRecordSchema` variant in `src/schemas/implementation.ts`:
     ```ts
     DecisionBaseSchema.extend({
       kind: z.literal('allow-local-github-task')
     })
     ```
   - Exposed via `engine.allowLocalForTask({ slug })`, CLI `smartflows allow-local <slug>` (and interactive confirmation in `smartflows implement <slug>`), and `POST /api/tasks/:slug/actions/allow-local` (or `allowLocalGithubTask: true` in `POST /api/tasks/:slug/actions/implement` when explicitly confirmed by a human in `ImplementSheet`).
   - Enforced in **two** places:
     - `runPreflight()` (`src/engine/implementation/preflight.ts`): When `target.mode === 'github'` and `selection.driverId === 'local'`, requires a recorded `allow-local-github-task` decision in `records.decision`. If absent, returns a `sandbox-unavailable` (or refusal) failure explaining that GitHub tasks need a sandbox (`docker`/`tart`) or a one-time per-task human confirmation (`smartflows allow-local <slug>`).
     - `openArtifactGates()` (`src/engine/implementation/service.ts`): Refuses to run local repository commit/pre-push hooks for a GitHub task unless `allow-local-github-task` is recorded.
   - Unattended `smartflows run` and GitHub automation never auto-record `allow-local-github-task`.

### 3.5 Doctor, Alerts, Preview, and UI Updates

- **`src/engine/configLoader.ts`**:
  - `collectSandboxReadiness()`: When `selected === 'local'`, populates `logins` from host `providers` (`DetectionResult`) instead of `CredentialBridge.stage()`, so a machine with two signed-in CLI families reports ready to build. Still probes Docker/Tart as optional sandboxes.
  - `previewBatchCost()`: Skips `sandboxDetections()` restrictions when the effective backend is `'local'`, so all 4 CLIs are counted normally.
- **`src/engine/alerts.ts`**:
  - Suppresses `sandbox-no-backend`, `sandbox-image-missing`, and `sandbox-builder-login-*` when `sandbox.selected === 'local'`.
  - Removes the `sandbox-unsafe-local` warning; emits a non-blocking `info` deprecation alert only if legacy `allowUnsafeLocal: true` or `backend: "unsafe-local"` is still present in `smartflows.json`.
  - Retains `sandbox-git-version` (git >= 2.41) and `agent-auth-*` alerts for required builders.
- **Web UI (`ImplementationTab.tsx`, `DoctorTab.tsx`, `ImplementSheet.tsx`, `WaveSubtaskCard.tsx`, `TaskWorkspace.tsx`)**:
  - `ImplementationTab.tsx`: Adds `'local'` as the first backend option (`Local (this machine — default)`), relabels `'auto'` as `Automatic sandbox (Tart, then Docker on macOS; Docker on Linux)`, lifts `sandboxLimit()` on Antigravity/Codex when `'local'` is selected, hides/collapses container-only settings (`image`, `cpus`, `memoryMb`, `setupAllowedHosts`, `hookAllowedHosts`) in local mode while keeping `maxConcurrent` and `checkTimeoutMinutes`, and removes `UnsafeLocalControl`.
  - `DoctorTab.tsx`: Displays `Local (this machine)` with `success` tone when selected, without sandbox-only Codex/unverified-login caveats.
  - `ImplementSheet.tsx` & `TaskWorkspace.tsx`: Replaces the red `unsafe-local` danger UX and `window.confirm` hack with the one-time local notice (until acknowledged) and per-task GitHub confirmation (when applicable).
  - `WaveSubtaskCard.tsx` & `src/engine/implementation/render.ts`: Shows a calm neutral `"Built locally"` pill/note for `backend: "local"` runs instead of a red danger pill, while keeping `unsandboxed: true` and `backend: "local"` in the underlying records.

### 3.6 End-to-End Local Data Flow

```mermaid
flowchart TD
  A["CLI / Web UI: implement &lt;slug&gt;"] --> B{"One-time local notice<br/>(local-mode-ack.json)?"}
  B -->|No| B1["Show notice &amp; confirm once"] --> B2["Write local-mode-ack.json"] --> C
  B -->|Yes| C["Preflight: git &gt;= 2.41, selectSandbox()"]
  C --> D{"GitHub task &amp;&amp; local?"}
  D -->|No decision| D1["Pause/Refuse: use sandbox or allow-local"]
  D -->|Confirmed / Local task| E["Host detectAll() for builders &amp; reviewers"]
  E --> F["Materialize isolated tree in ~/.smartflows/work/..."]
  F --> G["LocalDriver session: setup (real HOME, no GIT_*)"]
  G --> H["LocalProvider: builder CLI in isolated tree<br/>(no dangerousSkipPermissions, no *_API_KEY)"]
  H --> I["Audit -&gt; LocalDriver hooks -&gt; LocalDriver checks"]
  I --> J["Restore REVIEW_RESTORED_PATH_GLOBS from baseSha"]
  J --> K["LocalProvider: cross-family reviewer (read-only)"]
  K --> L["Land on smartflows/&lt;slug&gt; via HardenedGit"]
  L --> M["Cleanup owned dirs &amp; process groups"]
```

---

## 4. Edge Cases & Failure Modes

- **Existing projects with `backend: "auto"` vs. omitted `backend`**:
  - `smartflows.json` with `{ "implementation": { "sandbox": { "backend": "auto" } } }` keeps trying Tart/Docker only and pauses with `sandbox-unavailable` if absent.
  - `smartflows.json` with `{ "implementation": { "enabled": true } }` (omitting `sandbox` or `sandbox.backend`) resolves to `backend: "local"` via schema defaults.
  - Legacy `backend: "unsafe-local"` and `allowUnsafeLocal: true` still parse without Zod `.strict()` errors and resolve cleanly with a deprecation notice.
- **Orphaned background processes from tests or builders on stop/timeout/crash**:
  - `runProcess` runs every local shell/hook/check command in its own process group (`detached: true`) and kills `-pid` with `SIGTERM` → `SIGKILL` on abort, timeout, or command exit.
  - `LocalProvider` forwards `AbortSignal` to `hostRegistry.get(id).run()` and cancels active `AbortController`s on `cancel()`/`close()`, so CLI subprocess trees terminate cleanly.
  - Build/check/review directories are always created via `createOwnedDir()` with `.owner-<id>.json` written first; if the SmartFlows process is `SIGKILL`ed, the next `doctor`, `sandbox prune`, or `serve` startup removes leftover directories whose owner PID is dead.
- **Hook error messages in local mode**:
  - `hooks.ts` `blocked()` currently advises extending the sandbox image or `hookAllowedHosts` on missing tools/network errors. In local mode (`session.driverId === 'local'`), emit local-appropriate guidance (missing tool on host `PATH` or hook failure) instead of container-only instructions.
- **Git config / `HOME` side effects**:
  - `LocalDriver` must **never** write `~/.gitconfig` or login files into the user's real `HOME`. All synthetic git repo setup in `prepareGuestRepository` uses `-c` CLI flags and `GIT_CONFIG_NOSYSTEM=1` + `GIT_CONFIG_GLOBAL=/dev/null` only for internal git plumbing commands, while user shell/hook/check commands inherit normal host `HOME` without `GIT_*` overrides pointing at the primary repo.
- **Switching between `local` and `docker`/`tart` mid-task**:
  - Because `computeGateConfigHash` distinguishes local vs. sandboxed execution and dependency caches include `driverId`, switching backends re-runs checks and uses a clean dependency cache without cross-contaminating native binaries (`darwin/arm64` vs. `linux/arm64`).
- **Concurrent runs & server delegation**:
  - `SandboxRegistry`'s `Limiter` (`maxConcurrent`) and `RunQueue`'s per-provider concurrency limits both remain active in local mode, preventing runaway parallel builds.
  - `smartflows implement` delegated to `smartflows serve` passes `ackLocalMode` / `allowLocalGithubTask` cleanly over HTTP JSON so CLI and Web UI behave identically.
- **Headless CLI permission failures**:
  - If a user's installed version of a CLI refuses a tool call without a TTY in local mode, `LocalProvider` surfaces the error cleanly as a builder failure (not a hung process) thanks to `timeoutMs` and closed stdin (`stdio: 'ignore'` / EOF).

---

## 5. Security & Policy Guardrails

- **Honest trust boundary**: Document openly in README, `docs/dev-guide/`, `AGENTS.md`, `SKILL.md`, Settings, and the one-time notice that in local mode, model-written code, tests, setup scripts, and repository hooks run as the user with access to the user's files and network—matching the trust model of running a coding-agent CLI directly.
- **No `dangerousSkipPermissions` in local mode**: `LocalProvider` never sets `dangerousSkipPermissions: true`. Sandboxed runs (`docker`/`tart`) keep `guestIsBoundary: true` because the container/VM is the boundary.
- **No silent downgrade**: `selectSandbox()` never falls back from `auto`, `docker`, or `tart` to `local`. `builder.ts` and `codeReview.ts` enforce that `LocalProvider` is only permitted when `selection.driverId === 'local'`.
- **Untrusted GitHub issue protection**: GitHub tasks (`target.mode === 'github'`) are blocked from local execution (both `implement` and `openArtifactGates` hooks) unless a human explicitly records `allow-local-github-task` for that task. Unattended automation can never bypass this check.
- **Review prompt-injection defense**: `codeReview.ts` continues to restore all `REVIEW_RESTORED_PATH_GLOBS` from `baseSha` before materializing the throwaway review directory, and invokes reviewers in `mode: 'read-only'` without ever capturing or landing the review directory.
- **Subscriptions only**: `*_API_KEY` environment variables remain stripped in both `LocalProvider` (via `@iserter/cli-agents`) and `LocalDriver` (`shell`/`commit` env filtering).
- **Primary checkout integrity**: `HardenedGit` and `buildTrees.ts` ensure the user's checkout, current branch, index, and stash are never modified in local mode; `smartflows/<slug>` is updated atomically via `update-ref` under the landing lock.
- **Provenance in records**: Every local `run`, `build`, `check`, `review`, `landing`, and `gate` record records `backend: "local"` (on runs) and `unsandboxed: true`, preserving an auditable history of how code was produced.

---

## 6. Verification Strategy

1. **Real-CLI capability spike (macOS, no Docker, no Tart, no `CLAUDE_CODE_OAUTH_TOKEN`)**:
   - Empirically test each installed CLI (`claude`, `agy`, `codex`, `opencode`) headlessly in `mode: 'write'` (without `dangerousSkipPermissions`) and `mode: 'read-only'` on a scratch task that edits files and runs tests.
   - Verify whether any provider needs flag adjustments in `@iserter/cli-agents`, and record the tested builder/reviewer matrix in `docs/dev-guide/implementation-factory.md` and `docs/dev-guide/sandboxing.md`.
2. **Real end-to-end acceptance run**:
   - On a Mac without Docker, Tart, or `CLAUDE_CODE_OAUTH_TOKEN`, run a small approved task to `READY_TO_MERGE` via both the CLI (`smartflows implement`) and the Web UI (`ImplementSheet`), with one CLI family building and another family reviewing.
3. **Automated unit & integration tests (`pnpm test`, fake provider, temp `SMARTFLOWS_HOME`)**:
   - `src/sandbox/select.test.ts`: Default `'local'`, explicit `'auto'` stays sandbox-only (no fallback to `'local'`), explicit `'docker'`/`'tart'` unchanged, `'unsafe-local'` deprecated alias behavior.
   - `src/sandbox/drivers/local.test.ts` & `src/sandbox/localProvider.test.ts`: Real `HOME` preservation, `*_API_KEY` and `GIT_*` stripping, no writes to `~/.gitconfig`, process-group kill on abort/timeout, orphan reaping, `dangerousSkipPermissions` never passed, `prepareGuestRepository` for builds and no `.git` for reviews.
   - `src/engine/implementation/local.e2e.test.ts` (and existing `scenarios.e2e.test.ts` / `isolation.e2e.test.ts` / `recovery.e2e.test.ts`): Full local-mode lifecycle with fake agents—build, audit, hooks, checks, cross-family review with restored instruction files, wave gate, landing to `READY_TO_MERGE`, plus stop, timeout, resume, and cleanup.
   - **Primary checkout invariance tests**: Assert git `HEAD`, branch, status/working tree, index, and stash are byte-for-byte identical before and after a successful local build, a failed local build, and a stopped local build.
   - **GitHub task opt-in & one-time notice tests**: Verify GitHub tasks pause/refuse in local mode without `allow-local-github-task`, succeed after recording it, and never auto-confirm; verify `local-mode-ack.json` is written once and gates only the first local build.
   - `src/engine/configLoader.implementation.test.ts` & `src/engine/alerts.test.ts`: `doctor` reports a machine with two signed-in CLI families as ready to build in local mode without Docker/Tart/`CLAUDE_CODE_OAUTH_TOKEN`; no false `sandbox-no-backend` or `unsafe-local` alerts; `previewBatchCost` includes all 4 CLIs in local mode.
   - `src/schemas/implementationConfig.test.ts` & `web/src/features/settings/implementationSettings.test.ts`: Schema/JSON-schema/UI defaults parity (`backend: 'local'`), backward compatibility for `unsafe-local`/`allowUnsafeLocal`.
   - Regression check: Existing Docker and Tart unit tests (`docker.test.ts`, `tart.test.ts`, `sandboxedProvider.test.ts`, `authBridge.test.ts`) pass unchanged.
4. **Typecheck & browser E2E**:
   - Run `pnpm typecheck`, `pnpm test`, and `pnpm test:browser` (covering updated Settings, Doctor, ImplementSheet, and WaveSubtaskCard flows).

---

## 7. Explicit Non-Goals

- **GitHub Actions or RelayRunner execution backends**: Not implemented here (though keeping `SandboxDriver` + `SandboxBackendSchema` extensible ensures nothing blocks them later).
- **New sandbox backends** (e.g., Bubblewrap `bwrap` driver) or **Antigravity logins inside Docker/Tart containers**.
- **Named workflows (`08-named-workflows`)**: Out of scope, though `implementation.sandbox.backend: "local"` remains a clean config slot that future workflows can reference.
- **OS-level sandboxing of host `checks`, `worktreeSetupCmd`, or `hooks` in local mode**: Commands run directly as the user in local mode; users who want isolation for untrusted code/scripts should select `docker` or `tart`.
- **Automatic merging of `smartflows/<slug>`**: SmartFlows still never merges into the user's branch.
