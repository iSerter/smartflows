# T01: Implementation config schema, presets and JSON Schema parity

- **Wave:** 0 _(Wave-0 Shared Contracts)_
- **Depends On:** _None_
- **Owned Paths:** `src/schemas/config.ts`, `src/schemas/presets.ts`, `src/schemas/implementationConfig.test.ts`, `schemas/smartflows.schema.json`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/schemas/implementationConfig.test.ts src/schemas/githubConfig.test.ts src/engine/engine.test.ts`

---

## Goal
Lock the `implementation` configuration contract (Master Plan: *Configuration and the `implementation.enabled` flag*).

## Implementation
- Define the config schemas in `src/schemas/config.ts`, next to `ReviewPassConfigSchema`. Do **not** put them in `implementation.ts`: `config.ts` would then import a module that imports it back.
- Export effective schemas and types: `ImplementationBuilderSchema`, `ImplementationSetupSchema`, `ImplementationSandboxSchema`, `ImplementationIntegrationSchema`, `ImplementationConfigSchema` / `ImplementationConfig`, plus `RawImplementationConfigSchema`.
- Fields and defaults must match the plan's `jsonc` block exactly: `enabled`, `builder {agent, perWave, perTask, autoRepairRounds: 2}`, `checks`, `worktreeSetupCmd`, `setup {timeoutMinutes: 15, cacheKeyFiles, cachePaths, lockfileCmd}`, `codeReviewPasses`, `integrationReviewPasses`, `sandbox {...}`, `integration {branchPrefix, hotFiles, reviewWaves}`.
- `sandbox.backend` is `auto | tart | docker | bwrap | relayrunner | fake | unsafe-local`. `fake` is for tests and is never picked by `auto`.
- Record keys in `perWave` are decimal wave strings; keys in `perTask` are task IDs; values are agent IDs.
- Raw rule: every slot is optional. A supplied slot replaces the whole preset slot, and its missing fields take schema defaults (not preset values). A raw `{ implementation: { checks: [...] } }` must parse and leave other slots from the preset.
- `implementation` is always present in `EffectiveSmartFlowsConfig`.
- Presets: disabled in `plan-standard` and `plan-deep`; enabled in `full-factory` and `quick-build`.
  - `full-factory`: `builtin:code-review` then `builtin:security`, integration review with `builtin:integration-review`, `reviewWaves: 'every'`.
  - `quick-build`: one `builtin:code-review` pass, one integration pass, `reviewWaves: 'final'`.
- Extend `resolveEffectiveConfig` and `validateAgentReferences` (builder, overrides, explicit reviewer IDs), checking references only when enabled.
- Mirror everything in `schemas/smartflows.schema.json`.

## Tests
- Planning config of all four presets is unchanged (compare against literal expectations).
- Whole-slot replacement, array replacement, defaults in partial slots, unknown agent rejection only when enabled.
- Recursive key parity between the Zod raw schema and the JSON Schema for the whole `implementation` block.

## Out of scope
Records, badges and rubric text (T02, T10).
