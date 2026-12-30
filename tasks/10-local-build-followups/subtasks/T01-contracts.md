# T01: Shared contracts: config, records, wire types, hashes, waves helper and split output schemas

- **Wave:** 0 _(Wave-0 Shared Contracts)_
- **Depends On:** _None_
- **Owned Paths:** `src/schemas/config.ts`, `src/schemas/presets.ts`, `src/schemas/workflowLayers.ts`, `src/schemas/workflowLayers.test.ts`, `src/schemas/implementation.ts`, `src/schemas/implementation.test.ts`, `src/schemas/implementationConfig.test.ts`, `src/schemas/artifacts.ts`, `src/schemas/jsonSchemas.ts`, `src/schemas/jsonSchemas.test.ts`, `src/schemas/wireTypes.ts`, `src/schemas/wireTypes.test.ts`, `src/schemas/waves.ts`, `src/schemas/waves.test.ts`, `schemas/smartflows.schema.json`, `src/engine/implementation/hashing.ts`, `src/engine/implementation/hashing.test.ts`, `src/engine/implementation/contracts.ts`, `src/engine/implementation/agentSettingsPaths.ts`, `src/engine/implementation/agentSettingsPaths.test.ts`, `src/engine/implementation/subtaskRunner.ts`, `src/engine/locks.ts`, `src/engine/locks.matrix.test.ts`, `src/engine/engine.test.ts`, `src/engine/implementation/isolation.e2e.test.ts`, `src/engine/implementation/scenarios.e2e.test.ts`, `src/engine/implementation/service.replan.test.ts`, `web/src/model/settingsModel.ts`, `web/src/model/settingsModel.test.ts`, `web/src/model/workflowSettings.ts`, `web/src/model/workflowSettings.test.ts`, `web/src/features/settings/ImplementationTab.tsx`, `web/src/features/settings/implementationSettings.test.ts`
- **Verification Commands:**
  - `pnpm test src/schemas src/engine/implementation/hashing.test.ts src/engine/implementation/agentSettingsPaths.test.ts src/engine/locks.matrix.test.ts`
  - `pnpm test src/engine/engine.test.ts src/engine/implementation/isolation.e2e.test.ts src/engine/implementation/scenarios.e2e.test.ts src/engine/implementation/service.replan.test.ts`
  - `pnpm test web/src/model web/src/features/settings`
  - `pnpm test:browser`

---

# T01: Shared contracts

This is work package **A** of the Master Plan. Read `Contracts and configuration` with all its subsections (`Configuration`, `Records`, `Engine interfaces`, `Wire types`, `HTTP and preview`, `Split output`), `Final checks and their own gate hash`, `Work packages` and `Tests that a package must also own`.

Define contracts only. No behavior of a build changes here, apart from accepting the new config value and storing `pid` in the run history. `pnpm typecheck && pnpm test` must pass with this subtask alone.

## Deliverables

### Configuration
- `implementation.finalChecks: string[]`, default `[]`, overridable by a named workflow like `checks`.
- `implementation.integration.reviewWaves`: add `multi-and-final`. The default stays `every`.
- Change all places named under `Configuration` together, because parity tests compare them: `config.ts`, `presets.ts` (`buildImplementationDefaults`), `workflowLayers.ts`, `smartflows.schema.json`, `settingsModel.ts`, `workflowSettings.ts`, and types, defaults and the third `reviewWaves` option in `ImplementationTab.tsx`. The `finalChecks` editor and the `WorkflowsTab.tsx` label belong to T09.

### `src/schemas/waves.ts`
No imports at all, like `subtaskSizing.ts`, so take structural parameter types. Export:
- `shouldReviewWave(config, graph, wave)`: `every` is always true; `final` only for the last wave; `multi-and-final` for waves with two or more subtasks and for the last wave.
- `coveredWaves(config, graph, wave)`: the wave plus all directly preceding waves that were not reviewed, ascending.
- `longestChain(subtasks)`: subtask IDs of the longest `dependsOn` path, deterministic on ties.

Test a table over all three `reviewWaves` values, single-wave graphs and gaps in wave numbers. Extend the no-imports test in `wireTypes.test.ts` to `waves.ts`.

### Records
Add every field of the `Records` table as **optional**. `pid` goes into `RunHistoryEntrySchema` and is written in both places in `locks.ts` that push to `history` (lease completion and stale-run removal). `ack-baseline` does not change. A passed check record still allows no failed command in `results`.

### Hashes
- `computeGateConfigHash` must return the same value as today for every config. Pin this with a literal hash in a new test, and show that `finalChecks` does not influence it.
- `computeFinalGateConfigHash(config)` equals the normal hash when `finalChecks` is empty, and otherwise hashes `[gateHash, finalChecks]`.

### Engine interfaces
Add the optional fields of the `Engine interfaces` table to `contracts.ts`. `SubtaskRunRequest` lives in `subtaskRunner.ts`; change **only that type** there. For `CheckRunner.run`:
- `configHash?: string`, `final?: boolean`, `changedPaths?: string[]`
- `reuse?: Array<{ scopeId: string; checkId: string; results: CheckCommandResult[] }>`: passed results taken over from other records. The runner executes only commands without a reused result.
- `fingerprints` is a record from command to fingerprint.

### Wire types
Add the types and optional fields listed under `Wire types`. Do not add `cleanup` to the route schemas and do not add the preview fields. Those belong to T07 and T08.

### Agent settings helper
`agentSettingsPaths.ts` exports `findAgentSettingsPaths(ownedPaths)`: the owned patterns that point at files matching `AGENT_SETTINGS_GLOBS`. It must catch literal files and globs such as `.agents/**` or `.agents/skills/x/SKILL.md`, and must not match `src/**`. T02 (preflight) and T03 (split) both use it.

### Split output and escalation E01
- Follow the table under `Split output` for package A: optional in `TaskGraphArtifactSchema`, `.default([])` in `AmendSplitPayloadSchema`, and a **required** array with closed items in both output JSON schemas.
- Add `manualWork: []` to **every** scripted split answer in the four test files of E01, not only to those that fail. In `engine.test.ts` that includes the end-to-end split, all answers in `split sizing`, "rejects the subtask ID", and **both** answers of "recovers an omitted field through the repair attempt". In `scenarios.e2e.test.ts` it is the amend answer and `everything`; in `service.replan.test.ts` it is `amended` and the separate answer.
- **No assertion in these four files changes.** `implementation.test.ts` compares the parsed empty amend payload exactly, so its expected value gains `manualWork: []`.
- Search all tests again for scripted split answers before you finish.
- `manualWork` is accepted but not saved yet. No test may expect it to be saved.

## Acceptance criteria
- Old record, run history, task graph and state fixtures parse unchanged.
- Config, JSON schema, presets and browser copies agree.
- `wireTypes.ts` still imports nothing from `node:*`, Zod or Node-coupled engine modules.
