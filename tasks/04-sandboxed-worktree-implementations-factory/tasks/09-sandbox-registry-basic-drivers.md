# T09: Sandbox registry, selection, ownership and fake/unsafe/unavailable drivers

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `src/sandbox/select.ts`, `src/sandbox/select.test.ts`, `src/sandbox/registry.ts`, `src/sandbox/registry.test.ts`, `src/sandbox/ownership.ts`, `src/sandbox/ownership.test.ts`, `src/sandbox/process.ts`, `src/sandbox/drivers/fake.ts`, `src/sandbox/drivers/unsafeLocal.ts`, `src/sandbox/drivers/unavailable.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/sandbox/select.test.ts src/sandbox/registry.test.ts src/sandbox/ownership.test.ts`

---

## Goal
Provide everything drivers share, plus the zero-token fake driver used by all engine tests.

## Implementation
- `registry.ts`: `SandboxRegistry` built from injected driver factories, with probing, `open()`, `reapOrphans()` and a limiter for `sandbox.maxConcurrent`. T26 later registers Docker and Tart.
- `select.ts`: `auto` tries Tart then Docker on macOS, and Docker on Linux. It never selects `fake` or `unsafe-local`. An unavailable backend yields `sandbox-unavailable` with a remediation hint.
- `unsafe-local` needs both `allowUnsafeLocal: true` and the explicit `--sandbox unsafe-local` override. It emits a persistent warning and marks results unsandboxed.
- `unavailable.ts`: Bubblewrap and RelayRunner are detected where possible, but `open()` fails with a pointer to the docs.
- `ownership.ts`: write an owner record with PID and process start time **before** a resource is created, remove it after teardown, and list orphans with `isProcessOwnerAlive`. Records live under the SmartFlows home directory with private permissions. Provide the `smartflows.managed` label set and `sf-` name builder.
- `process.ts`: a small argument-array process runner with stdin, streaming output, size caps, timeout, abort and process-group kill. Drivers use it, and tests can inject a replacement.
- `fake.ts`: scriptable sessions that can edit the tree, return check or hook results, block until released, simulate timeout, out-of-memory and teardown failure, and record every spec. It never runs commands from a tree.
- `close()` is idempotent in every driver. The registry closes sessions after failure, abort and timeout, and reports the resource name if teardown fails.

## Tests
Selection table by platform and readiness, both unsafe opt-ins, concurrency cap, owner-record ordering, live owners left alone, dead owners reaped, and abort cleanup.
