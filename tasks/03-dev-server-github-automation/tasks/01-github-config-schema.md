# T01: GitHub config schema, defaults, safety validator, JSON Schema parity

- **Wave:** 0 _(Wave-0 Shared Contracts)_
- **Depends On:** _None_
- **Owned Paths:** `src/schemas/config.ts`, `src/schemas/presets.ts`, `src/schemas/githubSafety.ts`, `src/schemas/jsonSchemas.ts`, `schemas/smartflows.schema.json`, `src/schemas/githubConfig.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/schemas`

---

## Goal
Lock the `github` config contract (master plan §3.1, decision D08) so every later task builds on the same zod types.

## Implementation
1. **`src/schemas/config.ts`**
   - Add `GithubTriggersSchema = z.object({ label: z.string().min(1).nullable(), slashCommand: z.string().min(1).nullable() })`.
   - Add `GithubConfigBaseSchema = z.object({...})`. It must be a plain `z.object`, with **no** `superRefine` (zod 3 `ZodEffects` has no `.partial()`). Fields:
     - `enabled: boolean`, `repo: string|null`, `remote: string`, `baseBranch: string|null`
     - `pollIntervalSeconds: int >= 30`, `triggers`, `allowedActors: string[]`, `requireAllowlistedAuthor: boolean`, `pollerHosts: string[]`
     - `maxIntakesPerHour: int >= 1`, `maxConcurrentIssueTasks: int >= 1`, `branchPrefix: string`, `createDraftPr: boolean`
     - `workbenchBaseUrl: string|null`, `preset: string|null`
   - Raw config: `github: GithubConfigBaseSchema.partial().extend({ triggers: GithubTriggersSchema.partial().optional() }).optional()`. Follow the existing `server` pattern.
   - Effective config: `github: GithubConfigBaseSchema`, always fully resolved.
   - Export the types `GithubConfig` and `RawGithubConfig`.
2. **`src/schemas/presets.ts`**
   - Add `github` defaults to `BASE_SHARED`:
     - `enabled:false`, `repo:null`, `remote:'origin'`, `baseBranch:null`, `pollIntervalSeconds:60`
     - `triggers:{label:'smartflows:plan', slashCommand:'/smartflows plan'}`, `allowedActors:[]`, `requireAllowlistedAuthor:true`, `pollerHosts:[]`
     - `maxIntakesPerHour:4`, `maxConcurrentIssueTasks:1`, `branchPrefix:'smartflows/'`, `createDraftPr:true`, `workbenchBaseUrl:null`, `preset:null`
   - Deep-merge in `resolveEffectiveConfig` the same way as `git`, `safety` and `server`. Merge the nested `triggers` per key, and let an explicit `null` disable a trigger.
3. **`src/schemas/githubSafety.ts`** (new). Export `validateGithubSafety(g: GithubConfig): { ok: true } | { ok: false; issues: { path: string; message: string }[] }`. Rules:
   - When `enabled`, `allowedActors` must contain at least one non-empty entry.
   - `branchPrefix` must not contain `..`, must end with `/`, and must pass a simple ref-safe regex.
   - `repo` is null or matches `^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`.
   - `workbenchBaseUrl` is null or a parseable `http:`/`https:` URL.
   - When enabled, at least one of `triggers.label` and `triggers.slashCommand` is non-null.
   - Also export `effectiveGithubEnabled(g)`, which is `g.enabled && validateGithubSafety(g).ok`. Load-time code uses it to treat an unsafe config as disabled.
4. **`schemas/smartflows.schema.json` and `src/schemas/jsonSchemas.ts`**
   - Add a `github` property with every field above and `additionalProperties:false`.
   - Add `if:{properties:{enabled:{const:true}},required:['enabled']} then:{properties:{allowedActors:{minItems:1}},required:['allowedActors']}`.
   - Keep the top-level `additionalProperties:false` intact.

## Tests (`src/schemas/githubConfig.test.ts`)
- The default effective config has `github.enabled === false` and matches every default above.
- A raw partial merge (only `enabled` + `allowedActors`) resolves the full object.
- The validator rejects: enabled with an empty actor list, a `..` prefix, a prefix without a trailing slash, a bad repo, an `ftp:` URL, and both triggers null. Each issue carries a field path.
- `effectiveGithubEnabled` returns false for an unsafe enabled config.
- **Parity:** every key of `GithubConfigBaseSchema.shape` appears in the JSON Schema `github.properties` and vice versa, and the `if/then` rule is present.
