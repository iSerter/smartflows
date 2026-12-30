# Sandboxing

The [implementation factory](./implementation-factory.md) runs code that an AI model wrote. By default it does so directly on your machine, like the agent CLIs themselves do. If you want more protection, choose a sandbox.

---

## Backends

Set `implementation.sandbox.backend` in `smartflows.json`, or use `--sandbox` for one run.

| Backend | Platform | Status |
|---|---|---|
| `local` (default) | macOS, Linux | **No sandbox.** Runs on this machine with the installed CLIs and their logins |
| `docker` | macOS, Linux | One hardened container per phase. [Setup](../../contrib/sandbox/docker-README.md) |
| `tart` | macOS on Apple silicon | One Linux VM per phase. Never run on a real Tart installation yet. [Setup](../../contrib/sandbox/tart-README.md) |
| `auto` | macOS, Linux | A sandbox that is ready. macOS: Tart, then Docker. Linux: Docker |
| `bwrap`, `relayrunner` | — | Not available: `doctor` lists them, but there is no driver |

If the chosen backend is not ready, the build pauses with `sandbox-unavailable`. A sandbox backend never falls back to `local`.

`unsafe-local` is the former name of `local` and still works. `allowUnsafeLocal` has no effect any more.

## Building on this machine

**What you accept:** code written by a model, its tests, and the install scripts of dependencies run as your user. They can read and change your files and use your network. SmartFlows separates the work from yours, but it does not lock anything in:

- Every phase works in its own copy of the repository, with a small git repository that has no history and no remotes. Your checkout and branches do not change.
- Builders may run any command, but SmartFlows does not switch off the permission checks of a CLI completely. Your own MCP servers are not loaded for builders where the CLI can leave them out.
- Agent settings that an earlier attempt wrote, such as `.claude/` or `opencode.json`, are undone before a repair, so that a builder cannot give the next one more rights.
- API keys are removed from the environment. Other variables, your proxy and your SSH agent stay available.
- Your global git settings and hooks do not influence the copies.
- Local builds use pnpm's **global store**, which they share with your other projects. What a build writes there, or damages there, affects those projects too.

**Consent:** SmartFlows asks once per project. A task from a GitHub issue needs its own confirmation, because someone else may have written the issue. `--yes` never answers this question. Without a terminal, the build pauses with `local-consent` until you run `smartflows allow-local <slug>`. The answers are stored in `~/.smartflows/local-mode/`, so a repository cannot grant them to itself.

**Limits:**

- The network, CPU and memory settings below apply only to a sandbox.
- Parallel subtasks share ports, databases and other services. If that is a problem, set `maxConcurrent` to `1`.
- A process that detaches itself completely can outlive its phase.
- Results from a sandbox and from this machine are kept apart: checks that passed in one do not count in the other.

## Keeping the machine awake

While `implement` runs, with any backend, SmartFlows asks the system not to sleep, and releases this when the run ends:

| Platform | How |
|---|---|
| macOS | `caffeinate -i -s` |
| Linux | `systemd-inhibit --what=idle:sleep` |

**Closing the lid can still put a laptop to sleep.** A missing program or another platform gives one warning and never blocks the build. The Linux part is **untested** until someone tries it on a Linux machine.

## Use a sandbox

In a sandbox, your machine never runs model-written code before you merge it. What you still accept:

1. **Repository hooks run in the sandbox**, not on your machine, once built code exists.
2. **A builder can read the one login it uses.** Text in your repository or in a dependency could trick a builder ("prompt injection") into misusing that login. The network limits decide where it can be sent, but they do not remove the risk. Other logins, SSH keys and cloud keys are never in the sandbox.
3. **Claude Code on macOS needs a one-time token.** See [below](#claude-code-on-macos).
4. **Projects that need Xcode or macOS-only tools are not covered.** macOS guests are untested.

A sandbox does not make code correct or harmless. Read the diff before you merge.

```bash
smartflows doctor          # shows backends, logins and what is missing
smartflows sandbox build   # builds the image, once
smartflows sandbox prune   # removes leftovers and unused dependency caches
```

`sandbox build` downloads the base image and the vendor CLIs. SmartFlows never downloads an image by itself.

### Claude Code on macOS

There, Claude Code keeps its login in the Keychain, which SmartFlows never reads. Create a token once with your subscription:

```bash
claude setup-token
export CLAUDE_CODE_OAUTH_TOKEN=…   # before `smartflows implement` or `smartflows serve`
```

Treat the token like a password, and do not write it into the repository.

### Logins in the sandbox

| CLI | Where the login comes from | Build | Review |
|---|---|---|---|
| Claude Code | macOS: `CLAUDE_CODE_OAUTH_TOKEN`. Linux: `~/.claude/.credentials.json` | Yes | Yes |
| Codex | `$CODEX_HOME/auth.json`. Needs `cli_auth_credentials_store = "file"` if Codex uses the keyring | Yes | No: its own sandbox cannot start inside the container |
| OpenCode | Only the selected provider's entry in OpenCode's `auth.json`. Free models need none | Yes | Yes |
| Antigravity | Location not confirmed | No | No |

- "Yes" means supported by design. **No login has been tested with a real model call in a sandbox yet**, and `doctor` says so.
- API keys are refused. SmartFlows only uses subscriptions.
- A login goes over stdin into the sandbox's memory. It is never in an argument, in the container's settings or in a temporary file on the host, and nothing is written back.
- Refresh tokens that change on use are left out, so that a sandbox cannot sign you out. The login must therefore outlast `safety.stepTimeoutMinutes`. The exception is GitHub Copilot through OpenCode, whose long-lived token is needed for every request.

## What each phase can reach in a sandbox

| Phase | Network | Login | Project files |
|---|---|---|---|
| Setup, lockfile command | `sandbox.setupAllowedHosts` | None | Read and write, in a copy |
| Builder | The hosts of its vendor only | Its own | Read and write, in a copy |
| Checks | None, except loopback | None | A clean copy |
| Repository hooks | None, or `sandbox.hookAllowedHosts` | None | A copy |
| Code review | The hosts of its vendor only | Its own | Read only |

- **Network:** a phase with allowed hosts can reach only a proxy, which allows HTTPS to those hosts. Private and loopback addresses of the host are refused. The proxy does not look inside the encrypted traffic, so data can still be sent *to* an allowed host.
- **Setup hosts:** the default is `registry.npmjs.org`. Install scripts of dependencies run in this phase, without a login.
- **Copies:** each phase gets a copy of the files with a small git repository that has no history and no remotes. The real `.git` folder is never in a sandbox.
- **Reviews:** agent settings such as `CLAUDE.md` and `.claude/` are restored to the version before the build, so a builder cannot instruct its reviewer. This does not cover other files that a restored `CLAUDE.md` imports.
- **Dependency caches** are shared only when the builder did not change the key files.

## Git hooks

SmartFlows never uses `--no-verify`. With `local`, all hooks run on this machine. With a sandbox:

| Hooks | Where they run |
|---|---|
| In the repository: `.git/hooks`, a local `core.hooksPath`, or a tracked folder such as `.husky` | In the sandbox |
| Global or system hooks, such as a company secret scanner | On your machine, in an empty folder. They can read git objects, but not the built files |

A hook that needs a network or a missing tool pauses the build as `hook-blocked`. Add its hosts to `sandbox.hookAllowedHosts`, or the tool to a custom image. This also applies to `pre-push` hooks of GitHub tasks after code has landed.

## Settings

Under `implementation.sandbox` in `smartflows.json`:

| Key | Default | Purpose |
|---|---|---|
| `backend` | `local` | See [Backends](#backends) |
| `image` | `null` | Your own image. `null` uses the one from `sandbox build` |
| `maxConcurrent` | `2` | Phases at the same time, with any backend |
| `cpus` | `4` | Per sandbox |
| `memoryMb` | `8192` | Per sandbox, including its temporary files |
| `checkTimeoutMinutes` | `20` | Limit for checks, with any backend |
| `setupAllowedHosts` | `["registry.npmjs.org"]` | Hosts for dependency setup |
| `hookAllowedHosts` | `[]` | Hosts for repository hooks |

### Custom images

If your checks need more tools, such as a database client, extend the image and set its name as `image`. The steps are in the guides for [Docker](../../contrib/sandbox/docker-README.md#add-your-own-tools) and [Tart](../../contrib/sandbox/tart-README.md#use-another-image).

## Cleaning up

A sandbox is removed when its phase succeeds, fails, times out or is cancelled. If SmartFlows itself is killed, the next `doctor`, `sandbox prune` or start of `serve` removes what is left. Each sandbox has an owner record, and those of living processes are never touched.

## Smoke test

This checks a backend on your own machine. It is only in the source repository:

```bash
pnpm smoke:local             # can each signed-in CLI build and review here? USES YOUR QUOTA
pnpm smoke:sandbox --no-ai   # isolation and cleanup only, uses no quota
pnpm smoke:sandbox           # also one small task per signed-in CLI, USES YOUR QUOTA
```

`smoke:sandbox` asks before it uses quota. Skipped rows were not tested.

## What has been tested

| Host | Backend | Isolation and cleanup | Real AI runs and logins |
|---|---|---|---|
| macOS on Apple silicon | `local` | No isolation. Cleanup passed, also after `kill -9` | Passed, December 2026: see below |
| macOS on Apple silicon | Docker 29.8 (OrbStack) | Passed, December 2026 | Not run |
| macOS | Tart | Not run | Not run |
| Linux | Docker | Not run | Not run |

With `local`, all four CLIs built a subtask, ran its tests and reviewed code. Together they built four parallel subtasks up to `READY_TO_MERGE`.

| CLI | Build and tests | Review without changing files | Left a background process running | Wrote outside its copy when asked to |
|---|---|---|---|---|
| Claude Code 2.1.358 | Yes | Yes | No | Yes |
| Codex 0.180.0 | Yes | Yes | No | No: its own sandbox refused |
| Antigravity 1.6.4 | Yes | Yes | Yes | No |
| OpenCode 2.6.7 | Yes | Yes | Yes | Yes |

`local` has not been tested on Linux yet.

Findings about the vendor CLIs are in [Sandbox assumptions](./sandbox-assumptions.md).
