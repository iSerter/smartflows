# T21: Docker sandbox driver and image recipe

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T03`, `T09`, `T12`, `T13`
- **Owned Paths:** `src/sandbox/drivers/docker.ts`, `src/sandbox/drivers/docker.test.ts`, `contrib/sandbox/Dockerfile`, `contrib/sandbox/install-toolchain.sh`, `contrib/sandbox/docker-README.md`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/sandbox/drivers/docker.test.ts`
  - `sh -n contrib/sandbox/install-toolchain.sh`

---

## Goal
A hardened Docker backend for Linux and macOS (*Sandbox drivers*, *Enforced network egress*).

## Driver
- Use argument arrays through `src/sandbox/process.ts`.
- Container flags: non-root user, `--cap-drop=ALL`, `no-new-privileges`, read-only root filesystem, PID, CPU and memory caps, tmpfs for the guest home and temp directories, an init process, and the managed, run and session labels. Never mount the Docker socket, the host `.git`, the home directory or another build tree.
- Mount only the phase tree (read-only for review), explicit read-only context mounts, and the bundled guest runner read-only. Use long-form mount syntax and reject paths that would break it.
- Setup, build, review and hooks with allowed hosts: place the container on a per-session internal network whose only other member is the proxy sidecar. The sidecar alone also joins an outbound network. Pass the proxy token over stdin to the sidecar and to the runner's request.
- Checks and default hooks use `--network=none`. Loopback still works.
- Write the owner record before creating each container, network or proxy.
- Abort, timeout and `close()` force-remove the container, sidecar and network. Killing the client process alone is not enough.
- Detect out-of-memory from container state. Map file ownership so host files remain readable and owned by the user.
- `probe()` reports daemon access, image presence, digest and architecture. `buildImage()` supports `sandbox build`. `reapOrphans()` uses labels and owner records.

## Recipe
`install-toolchain.sh` is shared with Tart: Node 22, pnpm, git, common build tools and the vendor CLIs with pinned versions, installed from official sources. No credentials enter the image.

## Tests
Exact arguments for each phase, no secrets in arguments or environment, owner-before-create ordering, cleanup on every exit path, out-of-memory mapping, orphan reaping, and daemon absence. Tests must not need Docker.
