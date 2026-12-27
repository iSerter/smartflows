# Cross-Review `P02-R01` of Plan Proposal `P02`

- **Reviewer:** `claude-opus` (`claude-opus-5-6`, family: `anthropic`, source: `reported`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `4bc19895a30a`
- **Sibling Plans Compared:** `P01`

## Executive Summary

P02 follows the resolved clarifications: explicit `auto` stays sandbox-only, a missing backend becomes `local`, and GitHub tasks need consent per task. It reuses most of the pipeline. Its claims about the current repository are largely accurate, and calling the host CLIs directly from a `LocalProvider` is a defensible simplification.

It is not ready to adopt as written. No finding is a BLOCKER, but seven are MAJOR:
- **Leftover processes:** nothing ends local child processes after SmartFlows is killed with SIGKILL. `@iserter/cli-agents` also doesn't kill a CLI's background children after a normal exit.
- **Consent gaps:** the GitHub opt-in doesn't cover `checkTask`. The one-time notice is enforced only in the CLI and the web sheet, and `--yes` accepts it.
- **Gate hash:** it reads the configured backend, so `--sandbox` overrides are misclassified. Changing its input also makes existing Docker and Tart checks stale.
- **CLI permissions:** cli-agents 0.3.1 gives headless `agy` no command allow rules in write mode and has no request field for them. A cli-agents release is therefore probably needed, but the plan leaves this to a late verification step.
- **Context files:** plan, spec and diff lie outside the CLI's working directory, and the plan doesn't address whether each CLI can read them.
- **Environment filter:** the described filter is weaker than today's `commandEnv`.

I recommend P01's consent store, engine-level gate, orphan watchdog and spike-first order, combined with P02's explicit provider guard, checkout invariance tests and UI detail. This was a static review: I ran no CLI, test or build.

## Findings

### `P02-R01-F01` [MAJOR] Local processes survive a SIGKILL of SmartFlows, and only folders are reaped
- **Category:** `crash-recovery` · **Anchor:** `P02 → 4. Edge Cases & Failure Modes`
- **Evidence:** P02 lists 'Stop, timeout, and crash recovery leave no stray processes or build folders behind' as an invariant. Section 4 only says that leftover directories are removed later, and `reapOrphans()` only 'cleans up any abandoned local owner records'. P02 removes the runner process and spawns shells through `runProcess` and CLIs through the host registry. Both use `detached: true` (src/sandbox/process.ts:131, cli-agents dist/index.js:1144), so they lead their own process groups and outlive a killed parent. `OwnerRecordSchema` (src/sandbox/ownership.ts:59) has no field for a child PID, so a later `doctor` cannot find them. An orphaned builder could keep using quota and running commands while its tree is deleted. Docker and Tart don't have this gap, because their guests are recorded as owned resources.
- **Suggested Fix:** Choose one mechanism and specify it. Either keep a small supervisor process per session that polls its parent PID and kills its child groups (P01's design), or record each child's PGID and start time as an owned resource before use and have `reapOrphans()` verify and kill the group. Add a test that SIGKILLs the host while a grandchild sleeps, then asserts that no process and no folder remain.

### `P02-R01-F02` [MAJOR] Background children of a CLI are not killed when the CLI exits normally
- **Category:** `process-lifecycle` · **Anchor:** `P02 → 4. Edge Cases & Failure Modes`
- **Evidence:** P02 says that forwarding the `AbortSignal` means 'CLI subprocess trees terminate cleanly'. In cli-agents 0.3.1, `ProcessManager.cancel()` returns at once when the leader has already exited (dist/index.js:1179), and nothing signals the group after a normal exit. A dev server or test watcher started by a builder therefore survives a successful build. It can still write to the tree while `captureTree` runs (src/engine/implementation/builder.ts:395) and can hold ports for later checks. `runProcess` does kill the group on exit (src/sandbox/process.ts:205), but `LocalProvider` bypasses it. In a container, closing the session ends such children.
- **Suggested Fix:** Make 'the CLI process group is gone' a condition for `LocalProvider.run()` to return, before the tree is captured. This needs either a cli-agents change that kills the group on leader exit, or a wrapper that owns the group. Test it with a fake CLI that leaves a background child behind and exits 0. P01's runner also calls cli-agents, so the merged plan needs this in either design.

### `P02-R01-F03` [MAJOR] `check` can run a GitHub task's code on the host without the per-task opt-in
- **Category:** `security` · **Anchor:** `P02 → 3.4 One-Time Local Mode Notice & Per-Task GitHub Opt-In`
- **Evidence:** P02 enforces `allow-local-github-task` in exactly two places, `runPreflight()` and `openArtifactGates()`. `checkTask()` (src/engine/implementation/service.ts:519) uses neither. It calls `env.sandbox.select()` itself at line 576, then runs dependency setup and the check commands on built code. A GitHub task built with `--sandbox docker` in a project whose default is now `local` would run its code on the host with `smartflows check <slug>`. The check route also accepts a `sandbox` override (src/server/implementationRoutes.ts:66). The one-time notice is skipped on this path too.
- **Suggested Fix:** Put one consent function in the engine and call it after backend selection in `implementTask`, `checkTask` and `openArtifactGates`. Test all three with a GitHub task, both without consent and after an earlier Docker build.

### `P02-R01-F04` [MAJOR] The one-time notice is not enforced by the engine, and `--yes` accepts it
- **Category:** `consent` · **Anchor:** `P02 → 3.4 One-Time Local Mode Notice & Per-Task GitHub Opt-In`
- **Evidence:** P02 checks the notice in `implementCommands.ts`/`runAction` and in `ImplementSheet`. It names no check in `runImplement`, `runUntilPause` or the route when `ackLocalMode` is missing, so other callers can build without it. It also lets `--yes` acknowledge the notice. Today `--yes` means 'Confirm large batches automatically' (src/cli/implementCommands.ts:821), `spawnDetached` adds it automatically (src/cli/bin.ts:125), and SKILL.md tells agents to pass it once the human has agreed to the run counts. An agent or old script could therefore accept host execution that no human saw. The acknowledgement is also machine-wide. After one project accepts it, another project that used Docker through the old implicit `auto` moves to local with no notice at all.
- **Suggested Fix:** Enforce the notice in the engine and pause with a dedicated reason when it is missing. Keep `--yes` for batch size only, and record consent through a separate explicit command. Store the notice per project, so each project that moves from implicit `auto` shows it once.

### `P02-R01-F05` [MAJOR] The gate hash uses the configured backend, not the one that ran, and makes existing checks stale
- **Category:** `correctness` · **Anchor:** `P02 → 3.2 Configuration, Migration, and Deprecation`
- **Evidence:** P02 adds `config.sandbox.backend === 'local' ? 'local' : 'sandbox'` to `computeGateConfigHash()`. That function only receives configuration (src/engine/implementation/hashing.ts:14), while `--sandbox` is a separate override applied during selection. With `backend: local` and `--sandbox docker`, Docker checks are hashed as local, and the reverse case is wrong too. This breaks the plan's claim that switching backends re-runs checks. Adding an element also changes the hash for every project. `matchesBinding` (src/engine/implementation/state.ts:71) compares it for checks and for the final gate, so existing Docker and Tart tasks, including ones that are ready to merge, become stale on upgrade. The brief requires those runs to behave as before.
- **Suggested Fix:** Leave the hash unchanged, as P01 does, and rely on the backend recorded for each run. If checks must be tied to the environment, record the selected driver class on the check record and compare it separately, treating a missing value as valid for old records.

### `P02-R01-F06` [MAJOR] Builder permissions depend on cli-agents behaviour that does not exist yet
- **Category:** `feasibility` · **Anchor:** `P02 → 3.3 Local CLI Permissions & Real-CLI Capability Matrix`
- **Evidence:** I read cli-agents 0.3.1 in the main checkout's node_modules. Without `dangerousSkipPermissions`, Antigravity write mode passes only `--mode accept-edits --sandbox` and no command allow rules (dist/index.js:1500). docs/dev-guide/architecture.md:134 says headless `agy` denies every command that is not listed and ends the turn with an empty response, so tests probably cannot run. The adapter offers no field for such rules, because `allowedTools` is only used for Claude. Claude write mode passes `acceptEdits` and adds tools only if `allowedTools` is set (dist/index.js:2080), and the builder request does not set it (src/engine/implementation/builder.ts:297). Structured output in write mode is 'unverified' for all four CLIs in sandbox-assumptions.md. P02 mentions possible cli-agents changes but gives no order of work, so the architecture could be built before its main assumption is tested.
- **Suggested Fix:** Make the real-CLI spike the first step and a gate for the rest. State that Antigravity needs a cli-agents change for write-mode command rules, plan that release and dependency bump, and set `allowedTools` explicitly for Claude. Record the result for each CLI and role before the default changes.

### `P02-R01-F07` [MAJOR] Context files lie outside the CLI's working directory
- **Category:** `feasibility` · **Anchor:** `P02 → 3.1 Hybrid Structure: Local `SandboxDriver` + Host `LocalProvider` Registry`
- **Evidence:** P02 resolves `mountPath(name)` directly to `mount.hostPath`. Builder context is written to `<owned>/context`, while the CLI runs in `<owned>/tree` (src/engine/implementation/builder.ts:462-482). Review context, including the diff, is in a separate owned directory (src/engine/implementation/codeReview.ts:855-868). The prompts point to these paths. CLIs that rely on their own workspace protection, which P02 depends on, may refuse to read outside their working directory without a terminal. P02 does not mention this or test it, and the cli-agents argument builders I read pass no extra directory.
- **Suggested Fix:** Add 'read the context folder' to the spike for each CLI and role. If any CLI refuses, copy the context into an engine-owned, session-specific folder inside the tree, remove it before `captureTree`, and fail the build if removal fails.

### `P02-R01-F08` [MODERATE] Setup, checks and hooks would receive more secrets than today
- **Category:** `security` · **Anchor:** `P02 → 3.1 Hybrid Structure: Local `SandboxDriver` + Host `LocalProvider` Registry`
- **Evidence:** P02 says `LocalDriver` strips `*_API_KEY` and inherited `GIT_*`. The existing `commandEnv` (src/sandbox/guest/runner.ts:54-65) removes every variable ending in `_KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `CREDENTIALS`, plus `CLAUDE*`, `CODEX*`, `SSH_*` and proxy variables. With P02's rule, model-written tests and install scripts would inherit values such as `GITHUB_TOKEN`, `AWS_SECRET_ACCESS_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`. Local mode cannot protect files in the home folder, but it does not need to hand over these variables.
- **Suggested Fix:** Reuse `commandEnv` as the base filter. Allow only named exceptions that local tools need, such as `SSH_AUTH_SOCK` and the user's proxy variables. Document that token variables referenced from `~/.npmrc` are removed.

### `P02-R01-F09` [MODERATE] Consent for a GitHub task is stored in files that are committed with the task
- **Category:** `security` · **Anchor:** `P02 → 3.4 One-Time Local Mode Notice & Per-Task GitHub Opt-In`
- **Evidence:** P02 stores the opt-in as a `DecisionRecord` in `tasks/<slug>/data/04-implementation/decisions/`. The task-level ignore rules in src/engine/gitPolicy.ts do not exclude `decisions/`, even in lean mode, so the record can be committed and shared with the branch. A checkout on another machine would then already hold consent to run that task locally. The record has no issue number or machine identity, so it cannot be tied to the person and computer that accepted the risk. For a task whose text comes from outsiders, repository content should not be able to grant this.
- **Suggested Fix:** Store consent outside the repository under the SmartFlows home, keyed by repository ID, slug and issue number. Treat an unreadable file as no consent. A decision record may still be written for the audit trail, but must not grant permission.

### `P02-R01-F10` [MODERATE] The in-process `exec` does not explain how it meets the existing session protocol
- **Category:** `interface` · **Anchor:** `P02 → 3.1 Hybrid Structure: Local `SandboxDriver` + Host `LocalProvider` Registry`
- **Evidence:** P02 says `exec(cmd, opts)` runs `shell` and `commit` requests directly, without a runner. Callers do not pass a shell command, though. `runGuestCommand` calls `session.exec([...session.runnerCommand], { stdin: <JSON request> })` and requires protocol frames with a final result on stdout (src/sandbox/guestExec.ts:32-58). The driver would have to read the `SecretPayload`, parse the request, repeat the runner's shell and commit logic and emit frames through `onStdout`. P02 does not mention this, or say what `runnerCommand` contains. A second implementation of commit handling could drift from the sandboxed one.
- **Suggested Fix:** Either keep the runner as a child process, or state that the driver calls the exported `handleGuestRequest` in process with a local home policy, and define `runnerCommand`, frame output, timeouts and errors. Do not reimplement `runCommit`.

### `P02-R01-F11` [MODERATE] Inline `git -c` flags do not cover hook commits or the builder's own git commands
- **Category:** `correctness` · **Anchor:** `P02 → 4. Edge Cases & Failure Modes`
- **Evidence:** P02 replaces the synthetic `~/.gitconfig` with `-c` flags on SmartFlows' own git calls. The user's real global configuration then applies to everything else in the throwaway repository. A builder that runs `git commit` gets the user's identity and possibly GPG signing, which can block without a terminal. For hook commits, `runCommit` sets `core.hooksPath` only when `request.hooksPath` is set (src/sandbox/guest/runner.ts:280). Otherwise hooks are copied to `.git/hooks`, where a global `core.hooksPath` would override them. P02's list of flags does not include `core.hooksPath`.
- **Suggested Fix:** Write identity, `commit.gpgSign=false` and `gc.auto=0` into the throwaway repository's own `.git/config` after `git init`. In local hook commits, always set `core.hooksPath` to the discovered hooks. Test with a global configuration that enables signing and a different hooks path.

### `P02-R01-F12` [MODERATE] Removing the `unsafe-local` driver strands its old temporary homes
- **Category:** `migration` · **Anchor:** `P02 → 3.2 Configuration, Migration, and Deprecation`
- **Evidence:** P02 deletes `src/sandbox/drivers/unsafeLocal.ts` and has the new driver reap `local` records. `SandboxRegistry.reapOrphans()` only visits registered drivers and filters records by driver ID (src/sandbox/registry.ts:336-338). Records with `driverId: 'unsafe-local'` would never be reaped, and their temporary homes can hold staged logins after a crash. `OwnerRecordSchema` and the `unsafe-local` checks in registry.ts (lines 163, 303 and 359) also need changes that P02 does not list. In particular, line 163 forces `unsandboxed` only for the old ID.
- **Suggested Fix:** Read the old driver ID as `local` when loading owner records and keep the old home cleanup in the new driver. List the registry and ownership changes explicitly, and add a test that reaps a legacy record.

### `P02-R01-F13` [MODERATE] Hooks of a Docker-built GitHub task have no route back to Docker
- **Category:** `security` · **Anchor:** `P02 → 3.4 One-Time Local Mode Notice & Per-Task GitHub Opt-In`
- **Evidence:** `openArtifactGates()` selects the backend from configuration only (src/engine/implementation/service.ts:836) and ignores the backend of the last run. If a GitHub task was built with `--sandbox docker` in a project that defaults to `local`, P02 refuses its hooks until someone allows local execution. GitHub sync would then stop at the push step, and the only way forward P02 offers for that task is weaker isolation or a change to the project's configuration.
- **Suggested Fix:** When the last run used Docker or Tart, use that recorded backend for artifact and push hooks. If it is unavailable, pause and name it. Never fall back to local.

### `P02-R01-F14` [MINOR] Network policies would claim limits that local mode does not enforce
- **Category:** `honesty` · **Anchor:** `P02 → 3.1 Hybrid Structure: Local `SandboxDriver` + Host `LocalProvider` Registry`
- **Evidence:** The phases request `{ kind: 'none' }` or an allowlist, and `validateSpec` insists that checks never get a network (src/sandbox/registry.ts:125). P02 passes these specs to the local driver unchanged, although it enforces neither. The code would then describe a restriction that does not exist, which conflicts with the goal of honest wording.
- **Suggested Fix:** Add an explicit `{ kind: 'host' }` policy that only the local driver accepts, set it in `createOpener`, and reject every other policy for `local`.

## Must-Adopt Ideas

- **`P02-R01-A01` (P02) — Tie the unsandboxed provider to the selected driver:** `builder.ts` and `codeReview.ts` accept `LocalProvider` only when the run's selected driver is `local`. This keeps the current guard's guarantee that a sandboxed run cannot call a host CLI. If the merged plan keeps one provider class with a login option, the same check must cover that option.
- **`P02-R01-A02` (P02) — Prove that the primary checkout is unchanged in all three outcomes:** P02 compares `HEAD`, branch, working tree, index and stash before and after a successful, a failed and a stopped local build. This maps directly to an acceptance criterion and guards the most important promise to the user.
- **`P02-R01-A03` (P02) — Keep backend selection strict, with no fallback to local:** `local` is selected only by name or by default, while `auto`, `docker` and `tart` never fall back to it. This implements the resolved migration decision, and P02 adds selection tests for it. P01 agrees.
- **`P02-R01-A04` (P02) — Report known limits of each CLI in Doctor:** The brief requires `doctor` to show known limits. P02's `LOCAL_CLI_LIMITS` metadata gives the spike results one home that Doctor and the docs can share.
- **`P02-R01-A05` (P01) — One engine-level consent gate, stored outside the repository:** P01 guards `implementTask`, `checkTask` and `openArtifactGates` with one check, keeps consent under the SmartFlows home tied to the issue number, and does not let `--yes` grant it. This closes P02's gaps in F03, F04 and F09.
- **`P02-R01-A06` (P01) — A supervisor process that cleans up when SmartFlows is killed:** P01's runner polls its parent PID, ends its child process groups when the parent disappears, and gets a longer grace period than its children. P02 has no equivalent for F01. The merged plan must also cover the separate process group that cli-agents creates for each CLI.
- **`P02-R01-A07` (P01) — Test the real CLIs first and switch the default last:** P01 makes the CLI spike step 1 and changes the default to `local` only after consent exists. This tests the riskiest assumption early and prevents an intermediate commit from building locally without a notice.
- **`P02-R01-A08` (P01) — Make context files readable inside the working tree:** P01 copies the context into a session-specific folder in the tree and removes it before capture. It is the only proposal that handles CLIs whose own protection blocks reads outside the working directory (F07). Use it if the spike shows that any CLI needs it.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| `ImplementationSandboxSchema` defaults `backend` to `auto`, and `autoCandidates()` tries Tart then Docker on macOS and only Docker on Linux. | **verified** | src/schemas/config.ts:85 and src/sandbox/select.ts:42-46. |
| `unsafe-local` requires both `allowUnsafeLocal: true` and `--sandbox unsafe-local`. | **verified** | src/sandbox/select.ts:60 refuses it unless the override is `unsafe-local` and `allowUnsafeLocal` is true. |
| `CANNOT_REVIEW` blocks Codex reviews because of a container limit. | **verified** | src/sandbox/sandboxedProvider.ts:43-48. docs/dev-guide/sandbox-assumptions.md:18 records the failed bubblewrap probe inside the container. |
| `runProcess` starts each command in its own process group and tears the group down on abort, timeout or exit. | **verified** | src/sandbox/process.ts:131 sets `detached` on POSIX, lines 165-172 send SIGTERM then SIGKILL, and line 205 kills the group after the leader exits. This does not apply if the SmartFlows process itself is SIGKILLed. |
| Cancelling through the host registry means CLI subprocess trees terminate cleanly. | **incorrect** | True only while the CLI leader is running. In cli-agents 0.3.1, `cancel()` returns once the leader has exited (dist/index.js:1179), and no group kill follows a normal exit, so background children can survive. |
| `DecisionRecord` already models `ack-protected-paths`, `ack-baseline` and `dismiss-escalation`. | **verified** | src/schemas/implementation.ts:342-361 defines exactly these three variants. |
| Dependency caches are already keyed by driver ID, image digest and architecture. | **verified** | src/engine/implementation/setup.ts:725-737. For a local driver the digest is null, so a Node version change is not covered. |
| Including the configured backend in `computeGateConfigHash()` makes checks re-run whenever execution switches between local and sandbox. | **incorrect** | The function only receives `ImplementationConfig` (src/engine/implementation/hashing.ts:14). `--sandbox` overrides are passed separately to `select()` in preflight.ts:122 and service.ts:576, so the hash can disagree with the backend that ran. |
| All phase runners already consume `PhaseSessionOpener` and `CliAgentRegistry`, so local mode can plug in at the driver and registry boundary. | **verified** | service.ts:425-474 wires `openSession` into setup, checks, hooks, builder and reviewer. Only the builder and reviewer also take a `CliAgentRegistry`, and their `instanceof SandboxedProvider` guards (builder.ts:549, codeReview.ts:748) must change, as P02 notes. |
| Codex builders without `dangerousSkipPermissions` run with `--sandbox workspace-write`. | **verified** | cli-agents 0.3.1 dist/index.js:2518, read from the main checkout's node_modules. I did not run the CLI. |
| Antigravity's built-in `--sandbox` mode supports headless edits and tests. | **unverified** | cli-agents passes `--mode accept-edits --sandbox` in write mode without allow rules (dist/index.js:1500). docs/dev-guide/architecture.md:134 says headless `agy` denies unlisted commands, which suggests tests would fail. No real run was made. |
| `*_API_KEY` variables are stripped from CLI environments by `@iserter/cli-agents`. | **verified** | dist/index.js:157-174 uses an exact allowlist plus forbidden patterns that include `/_API_KEY$/i`. |
| `previewBatchCost()` applies sandbox-only provider limits through `sandboxDetections()`. | **verified** | src/engine/configLoader.ts:778-787, used for builders at line 845 and reviewers at line 863. |

## Incompatible Design Forks

### How local agents and commands are executed
- **`P01`:** Keep the guest runner as a child process behind a thin `local` driver. Agents, shell commands and hook commits all use the existing protocol, with the real home.
- **`P02`:** Run shell and commit requests in process through the driver, and call the host registry directly from a new `LocalProvider`. No runner process or bundle is needed.
- **Recommendation:** Prefer P01. The runner keeps one implementation of the protocol, commit handling and failure detection, and gives cleanup a place to live after SmartFlows is killed. P02 has fewer moving parts at run time, but it must rebuild the protocol inside `exec` and has no answer for orphaned processes. Add the explicit check for the selected driver from P02.

### Where consent is stored and enforced
- **`P01`:** One file per project under the SmartFlows home, holding the notice and GitHub confirmations tied to issue numbers. One engine check covers implement, check and artifact hooks. `--yes` does not grant consent.
- **`P02`:** A machine-wide notice file, confirmed in the CLI and web sheet or by `--yes`, plus a `DecisionRecord` in the task folder for GitHub tasks. Preflight and artifact hooks enforce the GitHub part.
- **Recommendation:** Adopt P01. Repository content cannot grant consent, every path that runs built code is covered, and each project that moves away from implicit `auto` shows the notice once. An audit record in the task folder is a reasonable addition if it grants nothing.

### Whether the backend is part of the gate hash
- **`P01`:** Leave `computeGateConfigHash` unchanged, so earlier green checks stay valid. Run records show the backend.
- **`P02`:** Add a `local` or `sandbox` class, taken from configuration, so that checks run again after a switch.
- **Recommendation:** Adopt P01 for this task. P02's concern is valid, because a check can pass on macOS and fail in a Linux container, but its hash ignores `--sandbox` and makes existing sandbox results stale. If re-checking is wanted, compare the backend recorded on each check instead.

### What happens to `unsafe-local` and `allowUnsafeLocal`
- **`P01`:** Remove both from the schema, normalize old files before parsing, keep the CLI flag as an alias, and read old owner records as `local`.
- **`P02`:** Keep both in the schema as deprecated values, treat `unsafe-local` as an alias for `local`, and show an informational alert.
- **Recommendation:** Use P01's normalization and its handling of old owner records, so only one name reaches the engine and UI. Keep P02's informational notice, so users know to update the file. Apply the normalization at every load and save path, because the schema is strict.

### Environment for setup, checks and hooks
- **`P01`:** Start from the existing `commandEnv` filter, which removes keys, tokens, secrets and agent variables, and keep `SSH_AUTH_SOCK` and proxy settings as named exceptions.
- **`P02`:** Pass the user's environment and remove `*_API_KEY` and `GIT_*`.
- **Recommendation:** Adopt P01. Real home and tool settings still work, while model-written tests do not inherit unrelated tokens. Document that token variables used in `~/.npmrc` are removed.
