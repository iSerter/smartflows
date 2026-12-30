# T03: Builder and split prompts, plan review notes, and saved manual work

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/engine/implementation/prompts.ts`, `src/engine/implementation/prompts.test.ts`, `src/engine/rubrics.ts`, `src/engine/implementation/amendSplit.ts`, `src/engine/implementation/amendSplit.test.ts`, `src/engine/workflows.ts`, `src/engine/engine.test.ts`, `src/engine/implementation/service.replan.test.ts`
- **Verification Commands:**
  - `pnpm test src/engine/implementation/prompts.test.ts src/engine/implementation/amendSplit.test.ts src/engine/implementation/service.replan.test.ts src/engine/engine.test.ts`

---

# T03: Prompts and split

This is work package **C**. Read `Prompts and split`, `Split output`, `Split answers` and `Untrusted content and host execution`.

## Builder prompt (`prompts.ts`)
Ask for the typecheck and the tests of the changed files, and say that the engine runs the full suite on a clean copy. In a repair, the failing test runs first.

## Split prompts (`rubrics.ts`: `buildSplitTaskGraphPrompt`, `buildAmendSplitPrompt`)
Both prompts:
- ask for short, targeted `verifyCommands` rather than the full suite,
- ask for a short longest dependency chain,
- say that files matching `AGENT_SETTINGS_GLOBS` cannot be built locally and go into `manualWork`, not into a subtask,
- explain `manualWork` next to `sizeJustification`: always return it, and use an empty array when there is nothing to list.

Keep the existing sentence that a `prompts.test.ts` assertion looks for ("Always return `sizeJustification`").

## Plan review notes
- In the split part of `workflows.ts`, collect `nonBlockingNotes` and `MODERATE`/`MINOR` findings of master plan reviews **whose target hash is the approved plan**. Reviews of older versions do not count.
- Fence them with `fenceUntrusted`, limit them to about 12,000 characters, and state that they must not extend the scope. Without notes, the section is left out.

## Saving `manualWork` (`workflows.ts`, `amendSplit.ts`)
- The Zod payload in `runSplit` gets `manualWork` with `.default([])`, and the list is saved in the graph.
- `applyAmendSplit` merges by path: a returned entry replaces the one with the same path, and a missing one is kept.
- A new split starts a new list.
- After either kind of split, warn if a subtask still owns a path found by `findAgentSettingsPaths` (from T01). Use the engine's existing events for that; CLI output of the list and the chain belongs to T07.

In `workflows.ts` change only the split part. T06 edits the implementation part later.

## Acceptance criteria
- Tests cover: saved list after a new split, merged list after an amended split including an entry that was not returned, notes only from reviews of the approved hash, fencing and the length limit, and a graph without `manualWork`.
- New tests may be added to `engine.test.ts` and `service.replan.test.ts`, but existing assertions stay as they are.
