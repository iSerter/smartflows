# T01: Catalog contract: the server and CLI share `differsFromProject`

- **Wave:** 0 _(Wave-0 Shared Contracts)_
- **Depends On:** _None_
- **Owned Paths:** `src/schemas/wireTypes.ts`, `src/schemas/workflowCatalog.ts`, `src/schemas/workflowLayers.test.ts`, `src/cli/workflowCommands.ts`, `src/cli/bin.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test src/schemas/workflowLayers.test.ts src/schemas/wireTypes.test.ts src/cli/workflowCommands.test.ts src/engine/configLoader.workflows.test.ts`

---

# T01: Catalog contract (finding #7, server and CLI part)

Master Plan sections: "Difference from the project default (#7)", "Proposed Architecture & Data Flow", and row 7 of "Test matrix".

This lands first because T07 reads the new flag, and T03 and T04 continue to edit `bin.ts` and `workflowCommands.ts` after the imports have moved.

## Changes

1. `src/schemas/wireTypes.ts`: add `differsFromProject?: boolean` to `WorkflowCatalogEntryWire`, with a short comment: set only on the entry named like the project's default when its full config differs from following the project. The file must stay free of imports from Node, Zod and the engine.
2. `src/schemas/workflowCatalog.ts`: move `stableStringify` and `namedDefaultDiffersFromProject(raw, workflowName)` here from `src/cli/workflowCommands.ts:21-56`, with their doc comment. Export `namedDefaultDiffersFromProject`. Keep `stableStringify` private.
3. `describeWorkflows`: set `differsFromProject: true` on the entry whose name is the project's default and whose full config differs. That can be a project workflow or a built-in preset. Otherwise **omit the key** (do not write `false`). Never set it on the `project-default` entry (`choice: null`) or on an unavailable entry. `describeWorkflows` must still never throw because of a broken workflow.
4. `src/cli/workflowCommands.ts` and `src/cli/bin.ts` (import near line 41, use near line 359): import the function from `../schemas/workflowCatalog`. Do not leave a re-export behind. CLI output stays the same, except that `smartflows workflows --json` now includes the new optional field.

Leave the separate `stableStringify` in `src/engine/workflowChange.ts` alone. The browser part (`web/`) belongs to T07: its function of the same name in `workflowModel.ts` stays until then.

## Tests (`workflowLayers.test.ts`)

Write them first.

- The project's default is a named workflow or preset, and a top-level slot changes only the synthesis agent. The summaries are equal, but `differsFromProject` is `true` on the default's named entry and absent on every other entry.
- Equal configs: the key is absent (check with `'differsFromProject' in entry`).
- A broken default workflow: no throw and no flag.

## Acceptance criteria

- There is exactly one implementation of the full-config comparison for the server and CLI.
- Existing CLI tests pass unchanged.
