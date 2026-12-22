# Sandboxing

The [implementation factory](./implementation-factory.md) runs code that an AI model wrote. The main rule is: **your machine never runs that code before you merge it.** Builders, dependency setup, checks, repository hooks and code reviews all run in throwaway sandboxes.

---

## What you accept

1. **Repository hooks run in the sandbox**, not on your machine, once built code exists.
2. **A builder can read the one login it uses.** Text in your repository or in a dependency could trick a builder ("prompt injection") into misusing that login. The network limits decide where it can be sent, but they do not remove the risk. Other logins, SSH keys and cloud keys are never in the sandbox.
3. **Claude Code on macOS may need a one-time token.** See [below](#claude-code-on-macos).
4. **Projects that need Xcode or macOS-only tools are not covered.** macOS guests are untested.
5. **`smartflows run` can continue into builds** with the `full-factory` and `quick-build` presets, after a human approved the plan and confirmed the batch.

A sandbox does not make code correct or harmless. Read the diff before you merge.

## Backends

| `sandbox.backend` | Platform | Status |
|---|---|---|
| `auto` (default) | macOS, Linux | macOS: Tart, then Docker. Linux: Docker |
| `docker` | macOS, Linux | One hardened container per phase. [Setup](../../contrib/sandbox/docker-README.md) |
| `tart` | macOS on Apple silicon | One Linux VM per phase. Never run on a real Tart installation yet. [Setup](../../contrib/sandbox/tart-README.md) |
| `bwrap` | — | Bubblewrap. Not available: `doctor` detects it, but there is no driver |
| `relayrunner` | — | Not available, for the same reason |
| `unsafe-local` | macOS, Linux | **No sandbox.** See below |

If the chosen backend is not ready, the build pauses with `sandbox-unavailable`. It never falls back to running without a sandbox.

**`unsafe-local`** runs model-written code directly on your machine, as your user, with all your files and a full network. It needs both `sandbox.allowUnsafeLocal: true` and `--sandbox unsafe-local` on every run. All results are marked as unsandboxed. Use it only on a machine you can throw away.

## Setup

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

## What each phase can reach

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

SmartFlows never uses `--no-verify`.

| Hooks | Where they run |
|---|---|
| In the repository: `.git/hooks`, a local `core.hooksPath`, or a tracked folder such as `.husky` | In the sandbox |
| Global or system hooks, such as a company secret scanner | On your machine, in an empty folder. They can read git objects, but not the built files |

A hook that needs a network or a missing tool pauses the build as `hook-blocked`. Add its hosts to `sandbox.hookAllowedHosts`, or the tool to a custom image. This also applies to `pre-push` hooks of GitHub tasks after code has landed.

## Settings

Under `implementation.sandbox` in `smartflows.json`:

| Key | Default | Purpose |
|---|---|---|
| `backend` | `auto` | See [Backends](#backends) |
| `image` | `null` | Your own image. `null` uses the one from `sandbox build` |
| `maxConcurrent` | `2` | Sandboxes at the same time |
| `cpus` | `4` | Per sandbox |
| `memoryMb` | `8192` | Per sandbox, including its temporary files |
| `checkTimeoutMinutes` | `20` | Limit for checks |
| `setupAllowedHosts` | `["registry.npmjs.org"]` | Hosts for dependency setup |
| `hookAllowedHosts` | `[]` | Hosts for repository hooks |
| `allowUnsafeLocal` | `false` | First of the two opt-ins for `unsafe-local` |

### Custom images

If your checks need more tools, such as a database client, extend the image and set its name as `image`. The steps are in the guides for [Docker](../../contrib/sandbox/docker-README.md#add-your-own-tools) and [Tart](../../contrib/sandbox/tart-README.md#use-another-image).

## Cleaning up

A sandbox is removed when its phase succeeds, fails, times out or is cancelled. If SmartFlows itself is killed, the next `doctor`, `sandbox prune` or start of `serve` removes what is left. Each sandbox has an owner record, and those of living processes are never touched.

## Smoke test

This checks a backend on your own machine. It is only in the source repository:

```bash
pnpm smoke:sandbox --no-ai   # isolation and cleanup only, uses no quota
pnpm smoke:sandbox           # also one small task per signed-in CLI, USES YOUR QUOTA
```

It asks before it uses quota. Skipped rows were not tested.

## What has been tested

| Host | Backend | Isolation and cleanup | Real AI runs and logins |
|---|---|---|---|
| macOS on Apple silicon | Docker 29.8 (OrbStack) | Passed, December 2026 | Not run |
| macOS | Tart | Not run | Not run |
| Linux | Docker | Not run | Not run |

Findings about the vendor CLIs are in [Sandbox assumptions](./sandbox-assumptions.md).
