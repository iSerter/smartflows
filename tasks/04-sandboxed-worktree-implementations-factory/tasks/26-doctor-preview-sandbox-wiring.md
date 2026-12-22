# T26: Doctor readiness, implementation preview and production driver wiring

- **Wave:** 4
- **Depends On:** `T01`, `T02`, `T03`, `T09`, `T12`, `T21`, `T22`
- **Owned Paths:** `src/engine/configLoader.ts`, `src/engine/configLoader.implementation.test.ts`, `src/engine/alerts.ts`, `src/engine/alerts.test.ts`, `src/sandbox/createRegistry.ts`, `src/sandbox/createRegistry.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/configLoader.implementation.test.ts src/engine/alerts.test.ts src/sandbox/createRegistry.test.ts src/engine/engine.test.ts`

---

## Goal
Expose readiness and cost before a run starts, and assemble the production driver set.

## `createRegistry.ts`
`createDefaultSandboxRegistry()` registers Docker, Tart, unavailable Bubblewrap and RelayRunner, and the guarded `unsafe-local` driver. Tests inject the fake explicitly.

## Doctor
- Add an optional `sandbox` section to `DoctorReport`: selected backend, readiness of each backend, image digest and architecture, git version against the minimum, per-provider login availability for building, disk usage of caches and build trees, reaped resources and teardown failures.
- `runDoctor` reaps resources with dead owners. `collectAlertsForProject` must stay read-only and do no reaping.
- Probes have short timeouts, run in parallel and never spend tokens. Accept an injected registry.
- Add alerts only when implementation is enabled: no usable backend, missing image, old git, unavailable builder login (including the macOS Claude Code token setup), and an `unsafe-local` warning.
- Planning health must not become unhealthy because no sandbox is installed. Include builders in required roles only when implementation is enabled.

## Preview
Extend `previewBatchCost` with `implement` and `check`:
- Accept graph, landed IDs, wave, task and builder.
- `check` plans zero AI runs.
- `implement` reports minimum and worst-case counts. Per task, worst-case builder runs are `1 + autoRepairRounds + sum(defaultReviseRounds)`. Include review re-runs, wave integration passes and `reviewWaves`.
- Add optional `minRuns` and `maxRuns` fields. Base confirmation on the worst case against `confirmBatchAboveRuns`.
- Existing actions return the same results.

## Tests
Preview arithmetic for both presets and partial progress, disabled configuration, backend tables, alert gating, live resources left alone, probe timeout, and unchanged planning previews.
