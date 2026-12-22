# T03: Slice 0 assumption spike and sandbox driver contract

- **Wave:** 0 _(Wave-0 Shared Contracts)_
- **Depends On:** _None_
- **Owned Paths:** `scripts/sandbox-spike.ts`, `docs/dev-guide/sandbox-assumptions.json`, `docs/dev-guide/sandbox-assumptions.md`, `src/sandbox/types.ts`, `src/sandbox/protocol.ts`, `src/sandbox/protocol.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/sandbox/protocol.test.ts`
  - `pnpm exec tsx scripts/sandbox-spike.ts --check-report`

---

## Goal
Test the external assumptions first, choose a fallback where one fails, then lock the sandbox interfaces (*Delivery slices*, *Sandbox drivers and per-phase sessions*).

## Spike
`scripts/sandbox-spike.ts` probes each row of the *Slice 0 assumptions* table:
1. `CliAgentRegistry` constructor overrides work for real provider IDs through `RunQueue`.
2. `mode: 'write'` works with structured output on all four CLIs.
3. Each CLI honours `HTTPS_PROXY`.
4. Each CLI logs in from staged credentials. Record the exact Antigravity files if known.
5. Tart supports streamed exec, read-only mounts and host-only networking.
6. Git supports `merge-tree --write-tree` and `--attr-source`.

Probes that spend subscription quota run only behind an explicit `--live` flag. Never print tokens. Use disposable directories and always clean up.

Write `sandbox-assumptions.json` with, per row (and per provider where relevant): status `confirmed | failed | unverified`, evidence, tool versions, chosen fallback. An `unverified` or `failed` row must name its fallback from the plan. `--check-report` validates completeness without running probes. Do not report a probe as confirmed unless it actually ran; the Markdown file summarizes the results for humans.

## Contract: `src/sandbox/types.ts`
- `SandboxDriver` and `SandboxSession` as in the plan, with `SandboxReadiness`, `SandboxSpec`, `ExecOptions`, `ExecResult`, `OwnerCheck`.
- `SandboxSpec` includes phase (`setup | build | checks | hooks | review`), tree path, tree access mode, read-only extra mounts, network policy (`none` or an allowlist), resource caps, timeout, and run/session IDs.
- `ExecOptions` carries stdin, abort signal, timeout and output callbacks. `ExecResult` distinguishes exit, timeout, cancellation and out-of-memory kill.
- Credentials are passed only as an opaque stdin payload type, never as env or arguments in the spec.
- `CredentialBridge` and `EgressProxyHandle` interfaces.

## Contract: `src/sandbox/protocol.ts`
Versioned Zod schemas for the guest runner: one request on stdin, then JSON lines of `CliEvent` frames and one final result on stdout. Include frame size caps and a line parser that rejects malformed or oversized frames.

## Tests
Protocol round trips, split chunks, oversized frames, version mismatch, and missing final result.
