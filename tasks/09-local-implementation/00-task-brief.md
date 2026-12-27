# Task Brief: Run implementation directly on the user's machine

## Problem

SmartFlows plans with the coding-agent CLIs that are installed and signed in on the user's machine. The implementation stages do not work that way. Building, checks, hooks and code reviews need Docker or Tart, a prepared image, and logins that are copied into it.

This was never meant to be a requirement. **Implementation must run anywhere the coding-agent CLIs are installed and signed in**, such as a MacBook. Docker, Tart, and later GitHub Actions or RelayRunner, are options for people who want them.

### What happens today (checked in v0.2.0)

- `sandbox.backend: "auto"` only tries Tart and Docker on macOS, and Docker on Linux (`src/sandbox/select.ts`). Without them, a build pauses with `sandbox-unavailable`.
- A backend `unsafe-local` exists, but it is built as an emergency exit:
  - It needs `allowUnsafeLocal: true` and `--sandbox unsafe-local` on every run. The Settings page refuses it as the backend, and Doctor and the alerts ask the user to turn it off.
  - It still treats the machine like a container. The driver sets a temporary `HOME`, and `src/sandbox/authBridge.ts` stages copied logins. So Claude Code on macOS needs `CLAUDE_CODE_OAUTH_TOKEN`, and Antigravity is refused, although both are signed in on the machine.
  - `CANNOT_REVIEW` in `src/sandbox/sandboxedProvider.ts` refuses Codex as a reviewer. The reason is a limit of the container and does not apply on the host.
  - With the temporary `HOME`, checks and setup do not see the user's tool settings and caches, such as `~/.npmrc`.

## Goals

1. **A normal local mode.** Setup, builders, checks, hooks and code reviews run on the user's machine with the installed CLIs and their existing logins, as planning does. No image, no copied login and no extra token.
2. **All four CLIs can build and review** in local mode, as far as the CLI itself allows it. Known limits are shown by `doctor`.
3. **Easy to choose.** It can be set once per project, in `smartflows.json` and in the Settings page. No flag on every run. It works the same from the CLI, the Web UI and `smartflows run`.
4. **Sandboxes stay available** as an explicit choice, with the behaviour they have today.
5. **Honest wording.** The user learns once, before the first local build, what local mode means. After that it is not shown as an error or a danger on every screen. Records still say how the work was built.

## What must stay true

- The user's checkout, branch, index and stash do not change. Work happens in separate folders, and lands on `smartflows/<slug>`. The user merges.
- All gates stay: path audit, hooks, checks, code review by another family, wave gate, and human approval before a build.
- Subscriptions only. `*_API_KEY` variables are still removed from the environment of the CLIs.
- Code reviews do not change files.
- Stopping, timeouts and crash recovery work, and leave no processes or folders behind.
- SmartFlows never moves from a chosen sandbox to local mode silently.

## Decisions

- **Local mode is the default.** A fresh install with only the CLIs can build. The user is told once, before the first local build.
- **Projects that chose `backend: "docker"` or `"tart"` keep it.**
- **Tasks from GitHub issues do not get local mode by default,** because other people can write their text. They need a sandbox or an extra opt-in.

## Questions the plan must answer

- **Existing projects:** how does the new default reach projects that use `auto` and rely on Docker today, without moving them out of a sandbox silently?
- **Name:** a new value such as `local`, and what happens to `unsafe-local` and `allowUnsafeLocal` in existing files?
- **Permissions of the CLIs:** without a container, builders do not get `dangerousSkipPermissions`. Can each CLI then do its work without a terminal, including running tests? Use the CLIs' own protection where it exists, such as Codex `workspace-write` and Antigravity `--sandbox`. Test the real behaviour of each CLI.
- **Reviews of built code:** a reviewer must not take instructions from agent settings that the builder changed. Keep the restored settings files in local mode.
- **GitHub tasks:** what exactly is the extra step for them (see Decisions): a sandbox, an opt-in, or either one?
- **Structure:** should local mode be a driver behind the existing sandbox interface, or should it use the host CLI registry directly, as planning does? Prefer the smaller and simpler solution.

## Risk to state openly

In local mode, code written by a model, and its tests and install scripts, run as the user, with access to the user's files and network. That is the same trust as running a coding agent directly. Commands that are not run by a CLI, such as checks and setup, have no protection of their own.

## Out of scope

- Running on GitHub Actions or RelayRunner. The design must not block it.
- New sandbox backends, and Antigravity logins inside containers.
- Named workflows (task `08-named-workflows`). A workflow should later be able to use this setting.

## Acceptance criteria

- On a Mac without Docker, Tart and `CLAUDE_CODE_OAUTH_TOKEN`, a small approved task builds to `READY_TO_MERGE` from the CLI and from the Web UI, with one CLI building and another family reviewing.
- This was done for real at least once, and the docs say which CLIs were tested as builder and as reviewer.
- Tests with fake agents cover local mode for the whole flow, including stop, timeout, resume and cleanup.
- Tests prove that the primary checkout is unchanged after a local build, a failed build and a stopped build.
- Docker and Tart runs behave as before.
- `doctor` reports a machine with two signed-in CLI families as ready to build.
- README, `docs/dev-guide/`, `AGENTS.md`, `SKILL.md` and the Settings page describe local mode and sandboxes as a choice. The rule "the host never runs builder code" is replaced.
- `pnpm typecheck`, `pnpm test` and `pnpm test:browser` pass.
