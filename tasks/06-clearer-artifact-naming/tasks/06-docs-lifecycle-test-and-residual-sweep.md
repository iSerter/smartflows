# T06: Update docs and skill, add the zero-token naming test and run the final sweep

- **Wave:** 6
- **Depends On:** `T05`
- **Owned Paths:** `README.md`, `.agents/skills/smartflows/SKILL.md`, `docs/**`, `contrib/**`, `scripts/**`, `src/**`, `web/src/**`, `schemas/smartflows.schema.json`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test`
  - `pnpm build`
  - `test -f docs/dev-guide/FindingsLedgerVerifier.md && test ! -e docs/dev-guide/LedgerVerifier.md`
  - `test -z "$(git grep -nE '02-ledger|plan-suggestion|SmartFlows-Task|smartflows suggest|archive-suggestion|--task ' -- README.md .agents docs contrib scripts)"`

---

## Goal
Make the docs match the new names, prove that a full run produces no old name, and close every remaining gap.

Master Plan sections: **Documentation**, **Zero-token flow**, **Residual search**, **Expected exceptions**, **Final gate** and **Upgrade and bootstrap risk**.

## Work
1. **Docs:** `git mv` `docs/dev-guide/LedgerVerifier.md` to `FindingsLedgerVerifier.md` and fix all links. Update `README.md`, `SKILL.md`, `architecture.md`, `quickstart.md`, `implementation-factory.md`, `github-automation.md` where needed, and the example names in `weak-planning-problem.md`. Cover commands, flags, file trees, config keys, `PNN` IDs, `subtasks/TNN-<slug>.md`, the trailer and the `W<N>` scope value. Check each documented command against the CLI help.
2. **Zero-token lifecycle test:** extend the `FakeProvider` test in `engine.test.ts` from brief to split. Walk every generated file outside `.smartflows/logs`. Assert that the expected new files exist, that no path contains `suggestion` or `02-ledger` or lies in a nested `tasks/` folder, and that no JSON key at any depth uses an old name. Check paths relative to the task folder, because the top-level `tasks/` folder keeps its name.
3. **Residual sweep:** run all five commands from the plan, with `--hidden`. Fix leftovers in code, comments, prompts, CLI help, UI text and docs. Read the remaining uses of "task" by hand and apply the vocabulary rule. Check lines that mix an old and a new ledger name.
4. **Final gate:** run `pnpm typecheck && pnpm test && pnpm build`. Then open a fake-provider task in the Web UI and check the items in the plan, with attention to `NewTaskSheet`, `ReviewSheet` and `PlanningTab`.
5. **Decomposer CLIs:** confirm that each supported decomposer CLI accepts the subtask ID `pattern` in its output schema. This needs signed-in CLIs. If they are not available where you work, report the check as open for the human to do before merging. Do not claim that it passed.

## Change description
Report for the pull request:
- all residual exceptions beyond the plan's list;
- stop `smartflows serve` before using the new CLI, because an old server would strip `subtaskId` and could start a full build;
- finish or discard in-flight implementation runs first;
- the result of each manual check, including those not done.

## Constraints
- Do not edit anything under `tasks/`, and do not run the new CLI against `tasks/06-clearer-artifact-naming`.
- Do not add aliases, migration notes that promise support, or old-name hints.
- Ordinary-English exceptions stay as they are.

## Acceptance criteria
- All verify commands pass.
- The residual searches return only expected or reported exceptions.
- No doc link points to the old verifier file, and all examples use the new names.
