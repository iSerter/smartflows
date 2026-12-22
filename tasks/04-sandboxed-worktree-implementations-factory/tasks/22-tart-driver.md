# T22: Tart Linux guest driver and recipe

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T03`, `T09`, `T12`, `T13`, `T21`
- **Owned Paths:** `src/sandbox/drivers/tart.ts`, `src/sandbox/drivers/tart.test.ts`, `contrib/sandbox/tart/smartflows.pkr.hcl`, `contrib/sandbox/tart/provision.sh`, `contrib/sandbox/tart/session-start.sh`, `contrib/sandbox/tart-README.md`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/sandbox/drivers/tart.test.ts`
  - `sh -n contrib/sandbox/tart/provision.sh`
  - `sh -n contrib/sandbox/tart/session-start.sh`

---

## Goal
An ephemeral Tart **Linux** guest that shares Docker's toolchain recipe. Read `docs/dev-guide/sandbox-assumptions.json` first and use its recorded fallbacks.

## Driver
- Clone the base image to an `sf-` name after writing the owner record. Apply CPU and memory caps, start headless, wait for `tart-guest-agent`, then run commands with streamed `tart exec`.
- Mount only the phase tree, read-only context and the guest runner over VirtioFS. Review trees are read-only.
- Use host-only networking. Bind the egress proxy to the VM gateway address on a per-session port.
- `session-start.sh` runs as root once: remap `builder` to the host UID and GID, mount a memory-backed home, apply the firewall, then drop privileges. `builder` has no `sudo`.
- Firewall: networked phases allow only the proxy address and port. Networkless phases start no proxy and drop all non-loopback traffic. If the firewall cannot be confirmed, refuse to run the phase.
- If T03 or `probe()` shows ownership remapping is unreliable, copy the tree to the guest disk and stream results back as a validated archive. Reject absolute paths, `..`, devices and escaping links.
- Abort, timeout and `close()` stop and delete the clone, retrying once and reporting the name on failure. The base image is never modified.
- `probe()` checks platform, minimum version, image presence and guest agent readiness. `reapOrphans()` deletes only `sf-` clones with a dead owner record.

## Recipe
Packer template and provisioning script that reuse `contrib/sandbox/install-toolchain.sh`, install the guest agent, create `builder`, and leave no credentials. Document that custom macOS guest images are possible but untested.

## Tests
Exact arguments, startup ordering, firewall failure closing the session, read-only review mounts, malicious archives, cleanup on all exits, live clones left alone, and no secrets in arguments. Tests must not need Tart.
