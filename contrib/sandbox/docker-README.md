# Docker sandbox image

Everything SmartFlows needs to run builders, checks, hooks and reviewers in Docker.

| File | Purpose |
|---|---|
| `Dockerfile` | The image. Its build context is this directory. |
| `install-toolchain.sh` | Installs the toolchain on Debian or Ubuntu. Shared with the Tart guest. |
| `bin/vendor-cli.sh` | Template for the `claude`, `codex`, `opencode` and `agy` wrappers. |
| `bin/pnpm.sh` | Template for the `pnpm` wrapper. |

## Requirements

- Docker Engine 28 or later, Docker Desktop or OrbStack, running Linux containers. Older engines cannot hide host services from a sandbox network.
- No rootless mode and no `userns-remap`. Both change user IDs, so a non-root guest could not write to the build tree.
- SmartFlows must run as a normal user, not as root.
- On Docker Desktop, the folder with the build trees must be in the list of shared folders.
- On hosts that enforce SELinux, bind mounts may need a policy or label. This is not tested.

## Build

```bash
smartflows sandbox build
```

By hand, from the root of the package:

```bash
docker build --load -t smartflows-sandbox:1 \
  --build-arg BUILDER_UID="$(id -u)" --build-arg BUILDER_GID="$(id -g)" \
  contrib/sandbox
```

The number in the tag is the guest protocol version. When it changes, build the image again.

## Contents

The base is the official `node:22.24.0-trixie-slim` image. It adds git, ripgrep, Python 3, make, g++, procps, curl and pnpm, plus the vendor CLIs:

| CLI | Source | Build argument |
|---|---|---|
| Claude Code | npm `@anthropic-ai/claude-code` | `CLAUDE_CODE_VERSION` |
| Codex | npm `@openai/codex` | `CODEX_VERSION` |
| OpenCode | npm `@opencode/cli` (2 or later) | `OPENCODE_VERSION` |
| Antigravity | Google's release archive, checked against a pinned SHA-512 | `AGY_VERSION`, `AGY_BUILD`, `AGY_SHA512_ARM64`, `AGY_SHA512_X64` |

- The defaults are pinned in `install-toolchain.sh`. `PNPM_VERSION` (11 or later) and `BASE_IMAGE` can be changed the same way.
- An empty value leaves a CLI out, for example `--build-arg AGY_VERSION=`, which saves about 340 MB.
- **Antigravity cannot run in a sandbox yet.** The CLI is installed, but the location of its login is not confirmed, so SmartFlows does not pass that login on.
- **Codex can build, but not review.** In reviews it starts its own nested sandbox, which needs user namespaces that this container forbids. SmartFlows picks another reviewer.
- The image holds no login. Logins arrive over stdin for one run and are written to memory only.

### Wrappers

`/opt/smartflows/bin` is first on `PATH`. The real CLIs are in `/opt/smartflows/vendor/bin`, which is not on `PATH`.

- The vendor wrappers read the proxy URL from `$HOME/.smartflows/proxy-url`, if that file exists, export the proxy variables and start the unmodified CLI.
- The pnpm wrapper sets `pmOnFail` to `ignore`. Without it, pnpm tries to download the version named in `packageManager` and hangs in phases without a network.

## Add your own tools

Checks have no network, so everything they need must be in the image or the project tree.

```dockerfile
FROM smartflows-sandbox:1
USER root
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client
USER builder
```

Build it, then set its name as `implementation.sandbox.image`. SmartFlows never pulls images by itself. The image must have `node`, `git`, `sh`, `sleep` and `cat`. Its entry point is not used.

## How a session runs

- One container per phase, with your user and group ID, no capabilities, `no-new-privileges`, a read-only root filesystem, and limits on CPU, memory and processes. There is no swap.
- Writable places are the build tree at `/workspace` (read-only in reviews) and memory-backed `/home/builder`, `/tmp` and `/var/tmp`. Those three count towards the memory limit.
- Phases without allowed hosts have no network except loopback.
- Phases with allowed hosts join an internal network whose only other member is a proxy container. The proxy allows HTTPS to the listed hosts and nothing else. Clients must use the proxy variables, because there is no direct route and no external DNS.
- Everything created carries the label `smartflows.managed=true`:

```bash
docker ps -a --filter label=smartflows.managed=true
docker network ls --filter label=smartflows.managed=true
```
