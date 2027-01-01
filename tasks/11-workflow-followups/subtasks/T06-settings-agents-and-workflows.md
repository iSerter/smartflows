# T06: Settings: agent references, unknown agents, preset lookup and selection

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `web/src/model/settingsModel.ts`, `web/src/model/settingsModel.test.ts`, `web/src/model/workflowSettings.ts`, `web/src/model/workflowSettings.test.ts`, `web/src/features/settings/PlanningTab.tsx`, `web/src/features/settings/PassesTab.tsx`, `web/src/features/settings/ImplementationTab.tsx`, `web/src/features/settings/WorkflowsTab.tsx`, `web/src/features/settings/unknownAgents.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test web/src/model/settingsModel.test.ts web/src/model/workflowSettings.test.ts web/src/features/settings/unknownAgents.test.ts web/src/features/settings/implementationSettings.test.ts web/src/guards.test.ts`

---

# T06: Settings (findings #3, #4, #6, #9)

Master Plan sections: "Settings (#3, #4, #6, #9)", the #4, #6 and #9 rows of "Edge Cases & Failure Modes", and rows 3, 4, 6 and 9 of "Test matrix". The browser part of row 4 belongs to T08.

Write each regression test first and see it fail.

## #3 `findAgentReferences` in project scope (`settingsModel.ts`)

Keep both call forms, so that `AgentsTab.tsx` needs no change: four arguments for the project scope and two for the workflow scope. In project scope, compute the references from `raw` and `presets`, not from the passed preview, which leaves out the default workflow.

- **Project:** check `computePreviewEffective(raw, presets, null)`. If the default workflow has its own `agents`, check only `raw.fallbacks`.
- **Each project workflow without its own `agents`:** check `computePreviewEffective(raw, presets, name)`, as today.
- **Place of each reference:**
  - The workflow defines the slot: `workflows.<name>.<path>`.
  - The slot comes from the project: the plain path. For a named workflow that applies only to project facts, such as `fallbacks` and `implementation.builder`. `getWorkflowSlotSource` already knows this.
  - A named workflow takes the slot from its preset: `workflows.<name>.<path>`.
- **Default workflow without its own `agents`:** in the project check, a slot that it takes from its preset gets the same prefix `workflows.<defaultWorkflow>.` as in the workflow loop, so that removing duplicates merges both entries. When the default is a built-in preset, or none is set, use the plain path.
- Drop duplicates and keep a stable order. No path may point to a place that is wrong for the user to edit.

`workflowSettings.ts` imports only types from `settingsModel.ts` today. If you import `getWorkflowSlotSource` the other way, keep it like that, so that no runtime import cycle appears.

## #4 Unknown agents

Add a shared pure helper in `settingsModel.ts`. It takes the defined agents and the used IDs and returns the defined ones first, then the unknown ones, each marked. Unknown IDs appear as `<id> (not defined)`, like `BuilderSelect` (`ImplementationTab.tsx:335`) does.

- `PlanningTab`: clarify agent, synthesizer and decomposer selects, and the proposal agent buttons.
- `PassesTab`: explicit reviewers.
- `ImplementationTab`: explicit reviewers in `PassListEditor`. They are already listed, but without the label.

The option value stays the plain ID. An unknown agent can be deselected. The rule that the last agent cannot be removed stays: the user adds a known one first. A new explicit list must start with a defined agent, not an unknown one.

## #6 Preset lookup

- `computePreviewEffective`: use the preset name only if it is a string and an own property of `presets`. Otherwise use `plan-standard`, also in the returned `preset` field.
- `computeProjectPreviewEffective`: use `raw.defaultWorkflow` for lookups only if it is a string. A number, object or `null` must not break the preview. The same applies to `raw.preset` as its base.

## #9 Selected workflow

- `resolveSelectedWorkflow` returns the first of these that exists: the user's pick, the first project workflow, the default, `raw.preset`, the first preset. Check the default and `raw.preset` against the project workflows and presets, and accept only strings.
- `handleConfirmRemove` in `WorkflowsTab.tsx` calls `setSelectedName(null)` and drops its own logic.

## Tests

- `settingsModel.test.ts`, #3: the default workflow overrides a slot, so an agent used only by the masked project slot or preset can be removed. The default workflow turns on implementation, so a used reviewer is blocked. The default workflow has its own `agents`: only `raw.fallbacks` counts. Assert the **exact** list, without duplicates, including a preset slot of the default workflow.
- `settingsModel.test.ts`, #6: `extends: 'constructor'`, `preset: 'toString'` and `null` give the `plan-standard` preview. A `defaultWorkflow` that is a number or an object does not throw.
- `workflowSettings.test.ts`, #9: an unknown default with and without project workflows, a valid and an unknown `raw.preset`, and the state after a removal.
- `unknownAgents.test.ts` (new, with `renderToStaticMarkup` and `createElement` as in `implementationSettings.test.ts`): `ghost (not defined)` appears in every select and list of the three editors.

`implementationSettings.test.ts` belongs to T02. Do not edit it, but it must keep passing. The two-argument tests of `findAgentReferences` must pass unchanged.
