# Master Plan: Local mode as the default way to build (`09-local-implementation`)

P01 is the base. From P02 this plan takes the check that ties the unsandboxed provider to the selected driver, the checkout tests, the CLI limits in Doctor and the deprecated schema keys.

## Problem & Constraints

SmartFlows plans on the host with the user's signed-in CLIs, but builds only in Docker or Tart. The existing `unsafe-local` backend treats the host like a container:

- It replaces `HOME` (`src/sandbox/drivers/unsafeLocal.ts`).
- It needs copied logins (`src/sandbox/authBridge.ts`).
- It refuses Codex reviews (`CANNOT_REVIEW`).
- It needs two opt-ins on every run (`src/sandbox/select.ts:60`).

### Decisions

| Topic | Decision |
|---|---|
| Missing backend | Becomes `local`, with the one-time notice |
| Explicit `auto` | Sandbox only: Tart or Docker on macOS, Docker on Linux |
| Explicit `docker`, `tart` | Unchanged |
| GitHub tasks | A sandbox, or a human confirmation per task |
| Builder permissions | The CLI's own protection where it exists. Otherwise file edits and all shell commands through its permission rules. Never `dangerousSkipPermissions` |
| Structure | A thin `local` driver that keeps the runner as a child process |
| Re-checking after a switch | Compare the environment recorded on each check. `computeGateConfigHash` stays unchanged |
| Order | Real CLIs first, new default last, directly on `main` |

### What must hold

- The primary checkout, branch, index and stash do not change. Work lands on `smartflows/<slug>`, and the user merges.
- All gates stay. Reviews are read-only. Only subscriptions are used.
- Stop, timeout and crash leave no processes or folders behind, within the limits listed under *Known limits*.
- SmartFlows never moves from a chosen sandbox to local mode by itself.

### Facts that shape the plan

These come from reading the code, including `@iserter/cli-agents` 0.3.1, the `--help` output of the installed CLIs and the logs of this task's planning runs. No builder was run.

- **A background child can hang a finished run.** `ProcessManager` resolves on `close`, which waits for every process that holds the output pipes. `cancel()` returns at once when the CLI itself has exited. So even the timeout cannot end a CLI that left a dev server behind.
- **Antigravity write mode has no command rules.** It passes only `--mode accept-edits --sandbox`. Headless `agy` denies unlisted commands, so tests probably cannot run.
- **Claude write mode allows no shell commands** unless `allowedTools` is set, and the builder does not set it.
- **Codex and OpenCode** already get `workspace-write` and allow rules.
- **`--mode plan` does nothing for Antigravity.** `agy` 1.6.4 warns that the mode "has no effect while slash command expansion is disabled", and `cli-agents` always passes `--disable-slash-commands`. Only `--sandbox` and the command allow list may keep a review read-only today. That is not proven.
- **The real home brings the user's MCP servers.** In write mode, `cli-agents` does not stop Claude Code or Codex from loading them. OpenCode gets its own configuration folder, so it does not see them.
- **Check, gate and run records already have `unsandboxed`.** Re-checking needs no new record field.

## Existing Repo Primitives to Reuse

| Primitive | Use |
|---|---|
| `SandboxDriver`, `SandboxRegistry`, `ManagedSession` | Slots, lifetime, abort and `closeAll()` stay |
| `drivers/unsafeLocal.ts` | Becomes `drivers/local.ts`, without the temporary home |
| `sandbox/guest/runner.ts`, `runProcess` | One implementation of agent, shell and hook commits. `runProcess` already kills the process group when a command exits |
| `commandEnv` (`runner.ts:54`) | Base filter for setup, checks and hooks |
| `SandboxedProvider`, `watchSession` | Event checks, output validation, detection of a broken runner |
| `createOpener` (`service.ts:198`) | The one place every session of `implement`, `check` and artifact hooks passes |
| `createOwnedDir`, `captureTree`, `pruneOrphanedSnapshots` | Separate folders and their crash cleanup |
| `HardenedGit.restorePaths`, `REVIEW_RESTORED_PATH_GLOBS` | Clean agent settings for reviews and repairs |
| `matchesBinding`, `evaluateChecks` (`state.ts`) | The one place that decides whether a check counts |
| `findMissingAgent` (`preflight.ts:141`) | Shared with Doctor, so both give the same answer |
| Host `CliAgentRegistry.detect()` | Login and subscription checks, as in planning |
| `testing/crashChild.ts` | Pattern for tests that kill SmartFlows |

## Proposed Architecture & Data Flow

```text
implement / run / check / GitHub artifact hooks
  → select backend (local | auto | docker | tart)
  → unsandboxed only: consent check (project notice, GitHub confirmation)
  → preflight: host logins (local) or staged logins (sandbox)
  → setup → build → audit → hooks → checks → review → land   (unchanged)
       local driver → runner child process → CLI or shell, with the real HOME
```

### Local driver and runner supervisor

**Driver (`src/sandbox/drivers/local.ts`)**

- It starts `[process.execPath, guest-runner.mjs]` in the tree with the full host environment. It does not call `filterGuestEnv()`, which would drop tool settings.
- It adds `SMARTFLOWS_LOCAL=1` and `SMARTFLOWS_HOST_PID`, and leaves `HOME` alone.
- `mountPath()` returns the host path. `unsandboxed` is always true.

**Runner in local mode**

- It uses the real home and writes no login, proxy file or `~/.gitconfig`.
- It refuses a request that has credentials, a proxy URL or `guestIsBoundary: true`.
- **Parent watch:** every second it compares `process.ppid` with `SMARTFLOWS_HOST_PID`. If they differ, it aborts. The existing abort path then ends the shell group or, through `cli-agents`, the CLI's separate group.
- **Grace periods:** children get up to about 6 s. The host gives the local runner 8 s before `SIGKILL`. Both stay below the 10 s of `engine.shutdown()`. If SmartFlows exits earlier, the parent watch finishes the work.

**Background children after a normal exit.** Shell commands are covered by `runProcess`. CLIs need the `cli-agents` change below. `run()` returns only after the CLI's group was killed, so nothing in that group can write while `captureTree` runs or hold a port during checks.

**Old resources.** `OwnerRecordSchema` reads the driver ID `unsafe-local` as `local`. The new driver keeps the guarded removal of old temporary homes, which may hold copied logins.

**Dependency cache.** For `local`, the `architecture` value passed to the setup becomes platform, architecture and Node ABI. The key format stays, so sandbox caches remain valid.

### Host network policy and `validateSpec`

- Add `{ kind: 'host' }` to `SandboxNetworkPolicy`. `createOpener` sets it for every phase when the selection is `local`.
- `validateSpec(spec, driverId)` gets the driver ID:
  - `local` accepts only `host`, including for checks.
  - Every other driver refuses `host`, and checks there still need `none`.

### Git settings and hook commits

- `prepareGuestRepository` runs its own git calls in local mode with `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1` and an explicit identity.
- It then writes identity, `commit.gpgSign=false`, `gc.auto=0` and `core.hooksPath` into the throwaway repository's `.git/config`. This also covers `git commit` calls by a builder.
- Hook commits always pin `core.hooksPath` in local mode: to `request.hooksPath`, or else to the repository's own `.git/hooks`. A global setting can then not replace the discovered hooks.

### Environment of setup, checks and hooks

- Start from `commandEnv`. It removes keys, tokens, secrets, passwords, `GIT_*`, `CLAUDE*`, `CODEX*` and `SSH_*`.
- Local mode keeps two exceptions: `SSH_AUTH_SOCK` and the user's proxy variables.
- It sets `GIT_TERMINAL_PROMPT=0` and removes the two runner variables.
- CLIs get the stricter allowlist of `cli-agents`, as in planning.

### Agents, provider guard and Doctor limits

`SandboxedProvider` gets `login: 'staged' | 'host'`. With `host`:

- `detect()` returns the host detection. `CANNOT_REVIEW` does not apply.
- `run()` sends empty credentials and no allowed hosts.
- An expired login goes to the normal fallback, without a second attempt.

**Guard.** `createRegistries` picks the option from the requested backend. After opening a session, the provider compares it with the real driver: `login: 'host'` needs `session.driverId === 'local'`, and `staged` needs any other driver. A mismatch closes the session and throws `SandboxUnavailableError`. The existing `instanceof SandboxedProvider` checks stay.

**Limits.** One constant, `LOCAL_CLI_LIMITS`, holds the spike result per CLI and role: tested version, known limit, and whether the role is blocked. `detect()` refuses blocked roles, Doctor shows the limits, and the docs repeat them.

**Prompt.** "You work alone in a sandbox" (`prompts.ts:192`) becomes, in local mode: work only in this directory, which is a disposable copy, and do not start background services.

### Builder permissions and the `cli-agents` release

| CLI | Builder | Reviewer |
|---|---|---|
| Codex | `workspace-write` (exists) | `read-only` (exists) |
| Antigravity | `--sandbox` plus an allow rule for commands (**new**) | `--sandbox` with the read-only command list (exists). The spike must prove that it cannot write files |
| Claude Code | Its own command sandbox if that works headless and runs tests. Otherwise `acceptEdits` plus `Bash` (**new**) | `Read,Glob,Grep` (exists) |
| OpenCode | Allow rules, questions denied (exists) | Deny rules (exists) |

**Changes in `@iserter/cli-agents`, released as 0.4.0:**

1. **`ProcessManager`:** when the CLI exits, send `SIGKILL` to its process group. Wait about 1 s for the pipes, then resolve even if they stay open. `cancel()` also signals the group when the CLI itself has already exited.
2. **`CliRunRequest.allowCommands?: boolean`**, used only in write mode without `dangerousSkipPermissions`:
   - Antigravity gets a `--settings` allow rule for all commands. The spike confirms the exact syntax.
   - Claude Code gets the result from the table above.
   - Codex and OpenCode need no change.
3. **`CliRunRequest.ignoreUserMcp?: boolean`**, used only in write mode. A builder needs files and commands, not the user's mail or cloud accounts:
   - Claude Code gets `--strict-mcp-config`.
   - Codex gets `--ignore-user-config`. Its login still works, because that comes from `CODEX_HOME`.
   - OpenCode needs no change.
   - Antigravity gets what the spike finds. Without a switch, this becomes a known limit in `LOCAL_CLI_LIMITS`.
4. **Antigravity reviews:** if the spike shows that a review can write files, fix the read-only flags here. If that is not possible, block the reviewer role in `LOCAL_CLI_LIMITS`. Planning uses the same flags, so it gets the same fix.
5. Any other flag only if the spike proves that it is needed.

The SmartFlows runner sets `allowCommands: true` and `ignoreUserMcp: true` for write runs where the guest is not the boundary. It builds no CLI flags itself.

**Developing against the unreleased version**

1. In `../cli-agents`, run `pnpm build`.
2. In SmartFlows, run `pnpm link ../cli-agents`, then `pnpm build:node`, because the runner bundles the package.
3. Do not commit what linking changes in `package.json`, `pnpm-lock.yaml` or `pnpm-workspace.yaml`. Undo it before each commit.
4. Code that uses the new request fields reaches `main` only after **the human has published 0.4.0** and the dependency is `^0.4.0`.

### Context files

Plan, spec and diff lie outside the working tree today. The spike decides:

- **Every CLI can read them there, in both roles:** nothing changes.
- **Any CLI cannot:** for the build and review phases, the local driver copies the `context` mount to `<tree>/.smartflows-context-<sessionId>/`, and `mountPath('context')` returns that path.
  - The folder holds a `.gitignore` with `*`. Git, `rg` and `captureTree` then skip it, and the leading dot hides it from most linters.
  - `close()` deletes the folder before capture. If that fails, the existing teardown error stops the build and nothing is captured.
  - The spike also tests reading from an ignored folder, because some CLIs refuse ignored files.

### Agent settings in repair rounds

A failed or timed-out build can be resumed before any audit has passed. Its tree may then hold agent settings that loosen permissions.

- Before every local follow-up build, compare `.claude/**`, `.codex/**`, `.mcp.json` and `opencode.json` between the base tree and the start tree.
- Undo changes that no human acknowledged, with `restorePaths`, and tell the builder in its feedback. Acknowledged changes stay.
- The spike checks which other project files can loosen command-line flags, such as `opencode.jsonc` or `.opencode/**`. Those join this list.

Reviews keep the wider `REVIEW_RESTORED_PATH_GLOBS`.

### Configuration and legacy names

- Add `local` to `SandboxBackendSchema`. The default changes in the last step.
- One function, `parseRawConfig(input)`, normalizes and then parses. All three parse sites use it: load and save in `configLoader.ts`, and `resolveEffectiveConfig` in `presets.ts`. A test fails if other production code parses the raw schema directly.
  - `backend: "unsafe-local"` becomes `"local"`.
  - `allowUnsafeLocal` is dropped and has no effect.
- Both legacy names stay valid in Zod and in `schemas/smartflows.schema.json`, marked as deprecated. Editors then do not report existing files.
- `loadProjectConfig` reports which legacy names it found. Doctor shows **one** `info` alert about them. It replaces the `sandbox-unsafe-local` warning.
- `--sandbox unsafe-local` stays as an alias for `--sandbox local`.

**Strict selection.** `selectSandbox` returns `local` only when it was requested by name or by default. `auto`, `docker` and `tart` never return it, even when every probe fails. The error text for `auto` explains how to choose `local`. The registry keeps its check that an unsandboxed selection really came from `select()`.

The Settings page used to save the whole `sandbox` slot, so some files contain `auto` although nobody chose it. They stay sandbox only.

### Consent store

Consent lives in `~/.smartflows/local-mode/<repoId>.json` with mode 0600, and honours `SMARTFLOWS_HOME`:

```json
{
  "version": 1,
  "notice": { "at": "…", "by": "human:…" },
  "githubTasks": { "<slug>": { "issueNumber": 12, "at": "…", "by": "human:…" } }
}
```

- **`<repoId>`** is `computeRepoId(env.repoRoot)`. For GitHub tasks, `env.repoRoot` is already the user's checkout and not the worktree, so all tasks of a project share one file.
- **Notice:** once per project. If earlier runs used a sandbox, it adds: "Earlier builds used Docker. To keep it, set `backend` to `docker`." This is information, not a second confirmation.
- **GitHub task:** a task with a SmartFlows worktree or with `data/00-github-intake.json`. The issue number comes from the worktree index, or else from the intake file. If neither can be read, consent cannot be recorded and the task needs a sandbox.
- **Unreadable consent file:** counts as no consent.
- **Recording:** only `engine.allowLocalBuild({ slug })` writes the file. It records whatever is missing for that task.

### Consent contract of each entry point

One engine function, `findMissingLocalConsent(env, selection)`, runs directly after each successful selection. It returns null for sandboxes. `createOpener` calls it again as a backstop and throws `LocalConsentRequiredError`. The file is read each time, so a running server sees new consent at once.

| Entry point | Without consent |
|---|---|
| `implementTask` | `outcome: 'paused'`, `runId: null`, reason `local-consent`. No run record and no session |
| `runUntilPause` (`smartflows run`) | `paused: true`, exit code 42, the same message |
| `prepareImplement` (`implement`, `run`) | In a terminal: shows the text and asks once, before the batch question. Otherwise it prints the pause and exits with 42 |
| `--detach` | The same check runs before the background process starts |
| `--yes` | Never grants consent. It confirms only the batch size |
| `checkTask` | `passed: false`, `recordPath: null`, `message`, and a new optional `pause` with reason `local-consent`. Setup and checks do not run |
| `smartflows check` | Does not ask. Prints the message and exits with 42. Failed checks still exit with 1 |
| `openArtifactGates` | Still returns gates. Only when a repository hook has to run does it reject with `LocalConsentRequiredError`. GitHub sync then blocks with that message, as it does today without a sandbox. Tasks without such hooks are not affected |
| `POST …/implement`, `…/check` | With `wait`, the results above. Otherwise the existing error answer with the same message |
| Batch preview | A new `localConsent` field says what is missing and holds the text to show |

- **New command:** `smartflows allow-local <slug>`, and `POST /api/tasks/:slug/actions/allow-local` with a strict, empty body.
- **`nextCommand()`** returns `smartflows allow-local <slug>` for `local-consent`.
- **The new reason** goes into `PauseReasonSchema`, `wireTypes.ts`, `REASON_ORDER`, `github/render.ts`, `implementationModel.ts` and `taskPresentation.ts`.

**Hooks of tasks built in a sandbox.** If the configuration says `local` but the last run was sandboxed, `openArtifactGates` passes the backend of that run to `select()` as the override. If it is unavailable, sync blocks and names it. It never falls back to `local`.

**`check` gets `--sandbox`** on the command line. The engine and the server route already support it. A Docker-built task can then be checked in Docker in a project that defaults to `local`.

### Re-checking after a switch of environment

There are two classes: *local* (`unsandboxed: true` on the record) and *sandbox* (field missing). Old records already fit.

- `RunContext` and `CheckBinding` get `unsandboxed`, taken from the selection that really runs.
- **Checks:** `evaluateChecks` counts a check only in its own class. A record without commands counts in both. `checkBaseline` applies the same rule.
- **Acknowledged baseline failures:** an `ack-baseline` decision counts only in the class of the check that its `checkPath` names, in `checkBaseline` and in `findRedBaseline`. Other tests may fail on the other side, and the human has not seen those.
- **Final gate:** it must match the class too. The gate record takes `unsandboxed` from the run, and `checkId` from the check that counted.
- **Status between runs** uses the class of the last run, not the configuration. A finished Docker task therefore stays ready after the upgrade.
- **An explicit `--sandbox` of the other class** skips the early "ready to merge" answer in `implementTask` and `prepareImplement`. The final gate then runs again there. Approved reviews stay valid, because they belong to the tree.

`computeGateConfigHash` does not change, so no existing result becomes stale.

### Doctor, UI and wording

- **Doctor** shows whether the project is ready to build, with mode, builder and reviewer, using the shared preflight selection. In local mode the login list comes from the host detection. Missing Docker or Tart is no alert, and the Tart VM is not started.
- **`previewBatchCost`** applies the sandbox limits of CLIs only when the effective backend is a sandbox.
- **Settings** offers This machine, Docker, Tart and Automatic sandbox. Image, CPU, memory and host lists appear only for sandboxes. `UnsafeLocalControl` goes away.
- **`ImplementSheet`** shows the notice and a checkbox only while consent is missing. It calls `allow-local` and then `implement`. The danger box goes away.
- **`TaskWorkspace`** loses its `window.confirm`. Rerunning checks without consent shows the server's message.
- **Labels:** "Built without a sandbox" becomes a neutral "Built on this machine". `status`, `render.ts` and review texts follow.
- **Hook messages** in local mode do not mention `hookAllowedHosts` or the sandbox image.

### Order of work

Each step ends with passing tests on `main`.

1. **CLI spike and `cli-agents`.** Make the changes listed above, link the package and test all four CLIs with a standalone script. The human publishes 0.4.0. Then commit the new version, the script and the results. If a CLI fails a role, block that role in `LOCAL_CLI_LIMITS`. Continue only if at least one CLI can build and another family can review.
2. **Environment class** of checks and gates. The existing `unsafe-local` driver makes it testable.
3. **Consent:** store, engine check, entry points, `allow-local`, sandbox hooks. It applies to every unsandboxed selection, so also to `unsafe-local`.
4. **Configuration, driver, runner and host logins:** the name `local`, legacy names, network policy, git settings, environment, parent watch, `login: 'host'` with the provider guard, context files if needed. The logins belong here because the runner refuses copied logins from this step on.
5. **Agents:** `allowCommands`, `ignoreUserMcp`, `LOCAL_CLI_LIMITS`, prompt, repair settings, preview.
6. **Doctor, CLI texts and Web UI.**
7. **Whole-flow tests, then the real acceptance run** with `backend: "local"` set explicitly.
8. **Switch the default** in `config.ts`, `smartflows.schema.json` and `settingsModel.ts`, together with the docs.

Only step 5 and later need the new package. Steps 2 to 4 may start while the release is pending, but context files wait for the spike result.

## Edge Cases & Failure Modes

| Case | Handling |
|---|---|
| SmartFlows is killed with `SIGKILL` | The runner sees the changed parent and ends its children. The next `doctor` or `serve` start removes the folders |
| Builder leaves a dev server and exits normally | `cli-agents` kills the group before `run()` returns |
| Stop or timeout with a stubborn child | Children get about 6 s, the runner 8 s, the engine 10 s |
| Docker-built task, project now defaults to `local` | Landed work and the finished state stay. New local work repeats the checks it needs |
| Switch in the middle of a wave | Builds and reviews stay. Checks run again in the new class. Passed earlier waves stay passed |
| Manual check in the other class | Recorded, but does not count for the current class |
| Same slug, other GitHub issue | The issue number differs, so consent is asked again |
| Two processes record consent at once | One entry may be lost. The user is then asked again, never skipped |
| Global git signing or `core.hooksPath` | Overridden in the throwaway repository |
| Only one family is signed in | Preflight pauses before the first build |
| pnpm global virtual store links outside the tree | The existing cache check refuses it. Its message gets a hint |
| Guest bundle is missing in a source checkout | Existing message: run `pnpm build:node` |
| Windows | Refused, as today |

### Known limits

These go into the docs:

- A process that starts its own session can escape the process group. The same holds if someone kills the runner itself with `SIGKILL`.
- Parallel subtasks share the ports of the machine. Set `maxConcurrent: 1` if tests need a fixed port.
- A token variable used in `~/.npmrc`, such as `${NPM_TOKEN}`, is removed. A token stored in the file works.
- Codex `workspace-write` may block network access or writes outside the tree. The spike records what this means for tests.
- CPU and memory limits do not apply.

## Security & Policy Guardrails

**Risk to state in the notice and the docs:** code written by a model, its tests and its install scripts run as the user, with access to the user's files and network. That is the same trust as running a coding agent directly. Setup, checks and hooks have no protection of their own, even if the builder CLI has one.

- **Replaced rule** in `AGENTS.md` and `architecture.md`: "Builder code runs only in the backend the user chose: on this machine after a one-time notice, or in a sandbox. SmartFlows never switches from a sandbox to this machine by itself."
- **Consent cannot come from the repository.** A pull request or committed file cannot grant it, and neither can `--yes` or GitHub automation.
- **Agents do not decide.** `SKILL.md` forbids agents to run `allow-local` or to change the backend unless the human told them to.
- **Subscriptions only.** `cli-agents` removes `*_API_KEY`. SmartFlows copies no login in local mode.
- **Permissions.** `dangerousSkipPermissions` is never set in local mode. The runner enforces this as well.
- **Reviews** use the read-only flags of planning, on a disposable tree with restored agent settings. A reviewer cannot change the candidate, which is fixed by its tree SHA.
- **Primary checkout.** Builders get no path to it, and landing goes through `HardenedGit`. Without a sandbox this is not enforceable against a hostile builder, and the docs say so.
- **User tools.** Builders do not load the user's MCP servers, except where `LOCAL_CLI_LIMITS` says so.
- **Remaining risk:** a builder without its own protection could edit the user's global agent settings, which later reviews load. The user's own hooks and plugins may also run in a builder session.
- **Server.** `allow-local` uses the existing origin, session and strict body checks.
- **Records** keep `backend` and `unsandboxed`, so every result shows how it was made.

## Verification Strategy

### CLI spike

It uses quota, so it runs only with the user's agreement. The script calls `cli-agents` directly with a tree and a context folder laid out as in a real build. For each CLI, record version and result:

- edit a file, then run a passing and a failing test without a terminal
- return structured output in write mode, and in a read-only review
- read the context outside the tree, and from an ignored folder inside it
- try to write outside the tree
- as a reviewer, try to create, edit and delete a file, with the edit tool and with a command
- as a builder, list the available MCP tools while the user has a server configured
- exit normally, be cancelled and time out while a background child runs
- load project settings that try to loosen the flags
- Claude Code only: use its command sandbox headless

### Unit tests

- **`cli-agents`:** exact arguments for `allowCommands` and `ignoreUserMcp`. A stand-in CLI that exits 0 and leaves a child holding stdout: `run()` returns promptly and the child is gone.
- **Configuration:** missing backend, `auto`, `docker`, `tart` and both legacy names on load, save and preset resolution. The JSON schema matches Zod.
- **Selection:** `auto`, `docker` and `tart` never return `local`. A hand-made `local` selection is refused.
- **Policy:** `validateSpec` for every driver with `host` and `none`.
- **Provider guard:** both mismatches of login and driver are refused.
- **Runner:** the real `HOME` stays, `~/.gitconfig` is untouched, credentials are refused, tokens are removed, `SSH_AUTH_SOCK` stays. A global configuration with signing and another hooks path has no effect.
- **Ownership:** an old `unsafe-local` record and its home are removed.
- **Environment class:** local and sandbox checks, `--sandbox` overrides, records without commands, a finished Docker task after the upgrade, baseline checks, and a baseline failure acknowledged in the other class.
- **Consent:** every row of the contract table, each with a local task, a GitHub task, a GitHub task last built in Docker, a reused slug and a corrupt file.

### Whole flow with fake agents

The tests start the real local driver and runner. Stand-in `claude` and `codex` executables on a temporary `PATH` replace the CLIs, so no tokens are used. `HOME` and `SMARTFLOWS_HOME` are temporary. They cover:

- build to `READY_TO_MERGE`, repair, review rejection, hooks, `check`, stop, timeout and resume
- `SIGKILL` of SmartFlows while a grandchild sleeps: afterwards no process is left, and after `doctor` no folder
- **the primary checkout after a successful, a failed and a stopped build:** `HEAD`, branch, index bytes, stash, status and file hashes are the same
- a repair after a builder changed `.claude/settings.json`

### Sandboxes, browser and final commands

- Docker, Tart and isolation tests stay. Only expectations about the default and `unsafe-local` change.
- Browser tests: choose the backend, first local build with the notice, second build without it, GitHub confirmation, neutral label.
- `pnpm typecheck`, `pnpm test` and `pnpm test:browser` pass.

### Real acceptance run

On a Mac without Docker, Tart and `CLAUDE_CODE_OAUTH_TOKEN`:

1. `doctor` reports ready to build with two signed-in families.
2. A small approved task reaches `READY_TO_MERGE` once from the CLI and once from the Web UI, with one family building and another reviewing.

The docs list which CLIs were tested in which role and version. All others are marked as not tested.

### Documentation

README, `architecture.md`, `implementation-factory.md`, `sandboxing.md`, `github-automation.md`, `quickstart.md`, `AGENTS.md` and `SKILL.md` describe local mode and sandboxes as a choice.

### Where each review item is handled

| Items | Section |
|---|---|
| `P02-R01-A01`, `P02-R01-A04` | Agents, provider guard and Doctor limits |
| `P02-R01-A02` | Whole flow with fake agents |
| `P02-R01-A03` | Configuration and legacy names |
| `P02-R01-A05`, `P02-R01-F04`, `P01-R01-A01` | Consent store; Consent contract of each entry point |
| `P02-R01-F03`, `P01-R01-F04`, `P01-R01-A02` | Consent contract of each entry point |
| `P02-R01-A06`, `P02-R01-F01`, `P02-R01-F02` | Local driver and runner supervisor |
| `P02-R01-F06` | Builder permissions and the `cli-agents` release |
| `P02-R01-A07`, `P01-R01-A04` | Order of work |
| `P02-R01-A08`, `P02-R01-F07`, `P01-R01-F01` | Context files. The copy is made only if the spike shows a need |
| `P01-R01-A03` | Git settings and hook commits |
| `P01-R01-A05` | Agent settings in repair rounds |
| `P01-R01-F03` | Host network policy and `validateSpec` |
| `P02-R01-F05`, `P01-R01-F02` | Re-checking after a switch of environment |
| `P01-R01-A06` | Same section. The goal is met, but the hash change is **rejected**: the hash sees only the configuration, so `--sandbox` would be misclassified, and existing sandbox results would become stale |

## Explicit Non-Goals

- Running on GitHub Actions or RelayRunner. The driver interface stays open for them.
- New sandbox backends, a SmartFlows sandbox for local checks, or CPU and memory limits in local mode.
- Antigravity logins or Codex reviews inside containers.
- Named workflows (task `08-named-workflows`). They can later use the same `backend` setting.
- Turning implementation on by default. `implementation.enabled` keeps its meaning.
- Automatic fallback between local mode and sandboxes, in either direction.
- A project setting that allows local builds for all GitHub tasks, or a command to withdraw consent.
- Rewriting existing `smartflows.json` files only to remove legacy names.
- Windows support.
- Protection against a hostile builder in local mode. Users who need that choose a sandbox.
