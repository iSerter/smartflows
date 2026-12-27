# Plan Proposal P01: Local mode as the default way to build

## Problem & Constraints

SmartFlows plans on the host with the user's signed-in CLIs, but it can only build in Docker or Tart. The existing `unsafe-local` backend doesn't solve this, because it treats the host like a container:

- **It replaces `HOME`** (`src/sandbox/drivers/unsafeLocal.ts:63-87`).
- **It needs copied logins** (`src/sandbox/authBridge.ts`).
- **It blocks Codex reviews** (`CANNOT_REVIEW`, `src/sandbox/sandboxedProvider.ts:48`).
- **It needs two opt-ins** (`src/sandbox/select.ts:60`).

### Decisions already made

| Topic | Decision |
|---|---|
| Explicit `backend: "auto"` | Stays sandbox only (Tart or Docker) |
| Missing backend | Becomes `local`, with only the normal one-time notice |
| Explicit `docker` or `tart` | Unchanged |
| GitHub tasks | Need a sandbox, or a human confirmation per task before the first local build |
| Builder permissions | The CLI's own protection where it exists. Otherwise file edits and all shell commands through the CLI's permission rules |

### What must hold

- The primary checkout, branch, index and stash stay unchanged.
- All gates stay, and only subscriptions are used.
- Reviews are read-only.
- A chosen sandbox never becomes local mode silently.
- Stop, timeout and crash leave no processes or folders behind.

### Not verified while writing this plan

- `@iserter/cli-agents` (`^0.3.1`) is not installed in this workspace. I could not read what it passes to each CLI for `mode: 'write'` without `dangerousSkipPermissions`.
- `docs/dev-guide/sandbox-assumptions.md` marks structured output in write mode as **unverified** for all four CLIs.
- Step 1 therefore tests this first. It may require a `cli-agents` release.

## Existing Repo Primitives to Reuse

| Primitive | Use in local mode |
|---|---|
| `SandboxDriver`, `SandboxSession`, `SandboxRegistry` | Session lifetime, slots, abort and `closeAll()` stay the same |
| `drivers/unsafeLocal.ts` | Becomes `drivers/local.ts`, without the temporary home |
| `sandbox/guest/runner.ts` | Still a child process. Prepares the throwaway repository and runs agents, shell commands and hook commits |
| `SandboxedProvider` and `watchSession` | Event checks, output validation, timeouts and "broken runner" detection |
| `createOpener` in `service.ts:198` | The one place that knows both the selected backend and each phase request |
| `createOwnedDir`, `materializeTree`, `captureTree`, `pruneOrphanedSnapshots` | Separate folders and their crash cleanup |
| `REVIEW_RESTORED_PATH_GLOBS`, `restorePaths` | Reviewers see the agent settings from before the build |
| `unsandboxed` in records, `run.backend` | Records already say how the work was built. No record schema change is needed |
| `findMissingAgent` in `preflight.ts:141` | Shared with Doctor, so both give the same answer |
| `registry.detect()` of the host | Login and subscription checks, as in planning |

## Proposed Architecture & Data Flow

### Structure: a thin driver behind the existing interface

**Recommendation:** add a `local` driver and keep the pipeline. Using the host registry directly looks simpler, but `builder.ts`, `codeReview.ts`, `checks.ts`, `setup.ts` and `hooks.ts` all work through sessions. A second path would duplicate the prompt timing, repository preparation, hook commits and failure detection.

```text
implement / check / run / Web UI
  → select backend (local | auto | docker | tart)
  → local only: consent gate (project notice, GitHub task confirmation)
  → preflight: host detection (local) or staged logins (sandbox)
  → phases, unchanged: setup → build → audit → hooks → checks → review → land
       local driver → runner child process → vendor CLI or shell, real HOME
```

### 1. Configuration and names

- Add `local` to `SandboxBackendSchema` and make it the default. Change `schemas/smartflows.schema.json` and the defaults in `web/src/model/settingsModel.ts` with it.
- Remove `unsafe-local` and `allowUnsafeLocal` from the schema, but still accept old files. A small `normalizeLegacySandbox(raw)` runs before every `RawSmartFlowsConfigSchema.parse` (load, save and `resolveEffectiveConfig`):
  - `backend: "unsafe-local"` becomes `"local"`.
  - `allowUnsafeLocal` is dropped. With `auto`, `docker` or `tart` it changes nothing.
- `--sandbox unsafe-local` stays as an alias for `--sandbox local`. `--sandbox` is only an override for one run.
- `OwnerRecordSchema` reads the old driver ID `unsafe-local` as `local`, so old temporary homes are still cleaned up.
- `selectSandbox` returns `local` only when it was requested by name or by default. `auto` never returns it. The `sandbox-unavailable` text for `auto` also explains how to choose `local`.
- `computeGateConfigHash` stays unchanged, so existing green checks stay valid.

The Settings page saves the whole `sandbox` slot. Some files therefore contain `auto` although nobody chose it. They stay sandbox only, and the improved error text shows the way out.

### 2. Local driver and runner

- **Runner process:** keep `[process.execPath, guest-runner.mjs]`. A separate process can clean up after SmartFlows was killed, which in-process code cannot.
- **Real home:** the driver sets `SMARTFLOWS_LOCAL=1` and `SMARTFLOWS_HOST_PID`, and leaves `HOME` alone. In this mode the runner refuses any request with credentials or a proxy URL, so it cannot write a login into the real home.
- **Git settings:** the runner must not write `~/.gitconfig`. `prepareGuestRepository` sets identity, `commit.gpgSign=false` and `gc.auto=0` in the throwaway repository instead. In local hook commits it also sets `core.hooksPath` explicitly, so a global setting cannot replace the discovered hooks.
- **Environment of setup, checks and hooks:**
  - Start from the user's environment, with the existing filter of `commandEnv`. It removes API keys, tokens, `GIT_*`, `CLAUDE*` and `CODEX*`.
  - In local mode, keep `SSH_AUTH_SOCK` and the user's proxy variables.
  - Set `GIT_TERMINAL_PROMPT=0`.
- **Network:** add `{ kind: 'host' }` to `SandboxNetworkPolicy`. `createOpener` sets it for `local`. `validateSpec` allows it only there and refuses every other policy for `local`, so no code can assume a limit that does not exist.
- **Context files:** plan, spec and diff are outside the working tree today. A CLI with its own protection may refuse to read them.
  - For the build and review phases, the driver copies the `context` mount to `<tree>/.smartflows-context-<sessionId>/`.
  - It removes the copy in `close()`, which runs before `captureTree`. If removal fails, the build is not captured.
- **Dependency cache:** the key already contains the driver ID. For `local`, also include the platform, architecture and Node ABI, because there is no image digest.

### 3. Agents

`SandboxedProvider` gets a `login: 'staged' | 'host'` option. With `host`:

- `detect()` returns the host detection.
- `run()` skips the credential bridge and the allowed hosts.
- `CANNOT_REVIEW` does not apply.
- An expired login goes to the normal fallback, without a second attempt.

`createRegistries` in `service.ts` picks the option from the requested backend. `sandboxDetections` in `configLoader.ts` returns no limits for local mode, and the preview accepts the `--sandbox` override.

**Permissions.** `dangerousSkipPermissions` is never set, because `guestIsBoundary` is already false for unsandboxed sessions. These are the targets to test in step 1:

| CLI | Builder | Reviewer |
|---|---|---|
| Codex | `workspace-write`, no approval prompts | Existing `read-only` sandbox |
| Antigravity | `--sandbox`, with an allow rule for commands, because headless `agy` denies unlisted ones | Existing `plan` mode and `--sandbox` |
| Claude Code | Its own command sandbox, if it works headless. Otherwise edits and `Bash` through permission rules | Existing `Read,Glob,Grep` |
| OpenCode | Permission rules: allow edits and shell, deny questions | Existing deny rules |

CLI flags belong in `@iserter/cli-agents`. If its write mode is not sufficient, release a new version there and raise the dependency. Do not build flags in this repository.

The builder prompt says "You work alone in a sandbox" (`prompts.ts:192`). In local mode it says: work only in this directory, a disposable copy, and do not start background services.

### 4. Consent

Store consent in `~/.smartflows/local-mode/<repoId>.json`, outside the repository. A pull request or a committed file can then not grant it.

```json
{
  "version": 1,
  "notice": { "at": "…", "by": "human:…" },
  "githubTasks": { "<slug>": { "issueNumber": 12, "at": "…", "by": "human:…" } }
}
```

- **Notice:** once per project, not per machine. Otherwise a second project that used Docker through the old default could move without a word.
- **Earlier sandbox builds:** if the project's run records name another backend, the notice adds: "Earlier builds used Docker. To keep it, set `backend` to `docker`." This is information, not a second confirmation.
- **GitHub task:** a task with a worktree or with `data/00-github-intake.json`. An unreadable intake file counts as GitHub. The entry is tied to the issue number.
- **One check** in the engine guards `implementTask`, `checkTask` and `openArtifactGates`. Without consent, nothing runs and the result is a pause with the new reason `local-consent`.
- **One action** records what is missing: `engine.allowLocalBuild({ slug })`.

| Entry point | Behaviour |
|---|---|
| `implement`, `run` in a terminal | Shows the text and asks once |
| Without a terminal, or with `--detach` | Exits with `42` and prints `smartflows allow-local <slug>` |
| `--yes` | Does **not** give consent. It only confirms the batch size |
| Web UI | The preview reports the missing consent. `ImplementSheet` shows the text and a checkbox, then calls `allow-local` before `implement` |

**Hooks of GitHub tasks:** if the last run used Docker or Tart, `openArtifactGates` uses that backend, even if the project default is `local`. A task built with `--sandbox docker` then does not run its push hooks on the host.

### 5. Doctor, UI and wording

- Doctor shows `Ready to build: yes`, with the mode, builder and reviewer. It uses the preflight selection plus a check for two callable families.
- In local mode, missing Docker or Tart is not an alert, and the Tart VM probe is skipped.
- Settings lists **This machine (default)**, Docker, Tart, and Automatic sandbox. Image, CPU, memory and host lists appear only for sandboxes. `UnsafeLocalControl` is removed.
- The red "Built without a sandbox" becomes a neutral "Built on this machine". The danger box in `ImplementSheet`, the `window.confirm` in `TaskWorkspace.tsx:466` and the repeated CLI warnings go away.
- Hook and pause messages stop naming a sandbox or `hookAllowedHosts` in local mode.

### 6. Order of work

1. **CLI spike:** test the four CLIs, decide on permissions, and release `cli-agents` if needed.
2. **Contracts:** config, legacy values, selection, network policy, JSON schema.
3. **Driver and runner:** real home, git settings, context copy, process cleanup.
4. **Agents and service:** host logins, preview, prompts, cache key.
5. **Consent:** store, engine check, CLI command, server route, GitHub hooks.
6. **Doctor and Web UI.**
7. **Whole-flow tests, docs and the real run.**

Keep the default at `auto` until step 5 is done. The switch to `local` is the last code change, so no intermediate commit builds locally without consent.

## Edge Cases & Failure Modes

| Case | Handling |
|---|---|
| SmartFlows is killed with `SIGKILL` | The runner compares `process.ppid` with `SMARTFLOWS_HOST_PID` every second. On a change it aborts and ends its child process groups. Folders are removed by the next `doctor` or `serve` start |
| Stop or timeout with a stubborn child | Host and runner both wait 5 s before `SIGKILL` today, so the host could kill the runner first and orphan the child. Give the local runner 15 s |
| `engine.shutdown()` ends after 10 s | The runner notices that its parent is gone and finishes the cleanup |
| A process starts its own session | It can escape the process group. This is a documented limit |
| Parallel subtasks use the same port | Documented. Set `maxConcurrent: 1` |
| Setup needs a token variable, such as `${NPM_TOKEN}` in `~/.npmrc` | The variable is removed on purpose. A token stored in the file works. Documented |
| A pnpm global virtual store links outside the tree | The existing cache check refuses it. Add a hint to the message |
| pnpm hard links into the user's store | Builders get copies through `copyFile`, so edits do not reach the store |
| The guest bundle is missing in a source checkout | Existing message: run `pnpm build:node` |
| Switch from Docker to local during a task | Landed work and valid checks stay. The notice appears if it was never confirmed. Records show the backend of each run |
| Only one family is signed in | Preflight pauses before the first paid build |
| Consent file is unreadable | Treated as no consent |
| Windows | Refused, as today |

## Security & Policy Guardrails

**Risk to state in the notice and docs:** code written by a model, its tests and its install scripts run as the user, with access to the user's files and network. This is the same trust as running a coding agent directly. Checks, setup and hooks have no protection of their own, even if the builder CLI has one.

- **Replaced rule** in `AGENTS.md` and `architecture.md`: "Builder code runs only in the backend the user chose: on this machine after a one-time notice, or in a sandbox. SmartFlows never switches from a sandbox to this machine by itself."
- **Subscriptions only:** the CLI environment filter stays, and no login is copied or read.
- **Reviews:** they use the read-only flags of planning, on a disposable tree with restored agent settings. A reviewer that wrote a file could not change the candidate, which is fixed by its tree SHA.
- **Primary checkout:** builders get no path to it, and landing still goes through `HardenedGit`. Without a sandbox this cannot be enforced against a hostile builder, and the docs must say so.
- **Remaining risk for reviews:** a builder without its own protection could edit the user's global agent settings, which later reviews load. Restored project files do not cover that.
- **Repair rounds:** a builder may have changed `.claude/` or `.codex/` before a repair starts. The spike checks that project settings cannot loosen the flags on the command line. If they can, restore those files before a local repair and report the attempted change.
- **Human decisions:** `SKILL.md` forbids agents to run `allow-local` or switch the backend without being told.
- **Server:** `allow-local` uses the existing origin, session and strict body checks.

## Verification Strategy

**CLI spike, with the user's agreement because it uses quota.** Extend `scripts/sandbox-smoke.ts` with `--backend local`. For each CLI, record version and result for these cases:

- edit a file and run a passing and a failing test without a terminal
- read the context folder and return structured output
- try to write outside the tree
- review without changing files
- cancel and time out without leftover processes
- project settings that try to loosen permissions

**Unit tests**

- **Config:** missing, `auto`, `docker`, `tart` and both legacy keys, on load and save. The JSON schema matches.
- **Selection:** `auto`, `docker` and `tart` never return `local`, also when every probe fails.
- **Runner:** real `HOME` stays, `~/.gitconfig` is not touched, credentials are refused, API keys are removed.
- **Consent:** project, GitHub task, reused slug, corrupt file, and `--yes` without consent.

**Whole flow with fake agents.** Tests start the real local driver with a test entry point of the runner that uses fake providers. No CLI and no tokens are needed. They run with a temporary `HOME` and `SMARTFLOWS_HOME` and cover:

- build to `READY_TO_MERGE`, repair, review rejection, hooks, resume and `check`
- stop, timeout, and `SIGKILL` of the host with a sleeping grandchild, then no process and no folder is left
- the primary checkout after success, failure and stop: `HEAD`, branch, index bytes, stash, status and file hashes are the same
- a GitHub task without consent, with consent, and with Docker

**Sandboxes:** existing Docker, Tart and isolation tests stay. Only expectations about the default and `unsafe-local` change. `isolation.e2e.test.ts` keeps proving that sandbox builds never run on the host.

**Browser tests:** choose the backend in Settings, first local build with notice, second build without it, GitHub confirmation, neutral label.

**Real acceptance run:** on a Mac without Docker, Tart and `CLAUDE_CODE_OAUTH_TOKEN`, build a small approved task to `READY_TO_MERGE` once from the CLI and once from the Web UI, with two families. The docs list exactly which CLIs were tested in which role. Others are marked as not tested.

**Final commands:** `pnpm typecheck`, `pnpm test`, `pnpm test:browser`.

**Docs:** README, `architecture.md`, `implementation-factory.md`, `sandboxing.md`, `github-automation.md`, `quickstart.md`, `AGENTS.md` and `SKILL.md`.

## Explicit Non-Goals

- Running on GitHub Actions or RelayRunner. The driver interface stays open for them.
- New sandbox backends, a SmartFlows sandbox for local checks, or CPU and memory limits in local mode.
- Antigravity logins or Codex reviews inside containers.
- Named workflows (task `08-named-workflows`).
- Turning implementation on by default. `implementation.enabled` keeps its meaning.
- Automatic fallback between local mode and sandboxes, in either direction.
- Windows support.
- Protection against a hostile builder in local mode. Users who need that choose a sandbox.
