# T37: Opt-in live sandbox smoke test and documentation

- **Wave:** 8
- **Depends On:** `T01`, `T02`, `T03`, `T16`, `T21`, `T22`, `T26`, `T31`, `T32`, `T33`
- **Owned Paths:** `scripts/sandbox-smoke.ts`, `docs/dev-guide/implementation-factory.md`, `docs/dev-guide/sandboxing.md`, `docs/dev-guide/architecture.md`, `docs/dev-guide/github-automation.md`, `docs/dev-guide/quickstart.md`, `README.md`, `contrib/sandbox/README.md`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec tsx scripts/sandbox-smoke.ts --help`
  - `pnpm test`
  - `pnpm build`

---

## Goal
Provide proof on real hosts and explain the trust model honestly.

## `scripts/sandbox-smoke.ts`
Model it on `scripts/m0-smoke.ts`. The package script `smoke:sandbox` already exists from T16. The script is opt-in, says that it uses subscription quota, and asks for confirmation unless `--yes` is passed. `--help` must have no side effects.

For the chosen backend, confirm that:
1. Each available CLI completes a small write task from bridged credentials.
2. Host files, other build trees and disallowed domains are unreachable, and checks have no network while loopback works.
3. No VM, container, network or proxy remains after success, cancel, timeout or killing the parent process.
4. The host login still works afterwards.
5. Files written by a Tart guest are readable and correctly owned on the host.

Print a pass, fail or skipped table and exit non-zero on failure. Skipped items must never appear as passes. Always clean up.

## Documentation
- `implementation-factory.md`: workflow, records, gates, pause reasons with what to do next, escalation, amend mode, `--resume` versus `--fresh`, and merging by hand.
- `sandboxing.md`: backends, setup, per-phase network and credential table, hook routing, custom images, and unavailable Bubblewrap and RelayRunner options.
- State the five decisions the human accepted, especially that a prompt-injected builder can read the one vendor credential it uses.
- Document the macOS Claude Code token setup, the untested macOS guest and Xcode cases, and submodule and LFS limits.
- Update architecture, quickstart, GitHub automation and README. Note that `run` can continue into builds for `full-factory` and `quick-build` users after human approval and confirmation.
- Keep `implement` marked experimental until the smoke test has passed on a Mac with Tart and a Linux host with Docker. Record results only for hosts where it was actually run.

## Final check
Ensure documented flags, config keys and exit codes match the code.
