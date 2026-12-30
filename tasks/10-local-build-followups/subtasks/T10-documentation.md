# T10: Guides and README for the new local build behavior

- **Wave:** 4
- **Depends On:** `T01`, `T04`, `T05`, `T06`, `T07`, `T08`
- **Owned Paths:** `docs/dev-guide/architecture.md`, `docs/dev-guide/implementation-factory.md`, `docs/dev-guide/quickstart.md`, `docs/dev-guide/sandboxing.md`, `docs/dev-guide/FindingsLedgerVerifier.md`, `docs/dev-guide/github-automation.md`, `README.md`
- **Verification Commands:**
  - `grep -q finalChecks docs/dev-guide/implementation-factory.md`
  - `grep -q multi-and-final docs/dev-guide/implementation-factory.md`
  - `grep -q -e '--cleanup' docs/dev-guide/implementation-factory.md`
  - `grep -q 'smartflows open' docs/dev-guide/quickstart.md`
  - `grep -qi 'global store' docs/dev-guide/sandboxing.md`

---

# T10: Documentation

This is work package **I**. Read `Reviewer message and documentation`, and take the behavior from the landed code. Where code and plan differ, describe the code and mention the difference in your build result.

## Deliverables
- **`implementation-factory.md`:** correct the statement near line 30 (item 22): a different family is the default, a reviewer named in the config may share the family, and an author never reviews its own work. Describe `finalChecks` with its own baseline and hash, `multi-and-final` and covered waves, reuse of passed checks, the flaky repeat, the early stop, landing without a commit, activity and silence, the findings list, and the clean-up with its review, pauses and next commands.
- State that `finalChecks` must not depend on files that `checks` created, because they may run in another copy.
- **`architecture.md`:** the activity file and why no decision reads it, the overlay in the read path, `buildId` and the server probe, the `open` folder and its index, and `pid` in the run history.
- **`quickstart.md` and `README.md`:** `smartflows open`, `implement --cleanup`, the start text, `split` with manual work and longest chain, and `--detach`. Planning commands now ask for the batch confirmation before they detach, which is a visible change.
- **`sandboxing.md`:** local builds share pnpm's global store with other projects (item 6). Keeping the machine awake on macOS and Linux, that closing the lid can still put a laptop to sleep, and that the Linux part is untested until someone tries it there.
- **`FindingsLedgerVerifier.md`:** answers to findings of other scopes in a clean-up. **`github-automation.md`:** a clean-up that stops before landing sends no milestone. Change these two only where their text is no longer right.

## Not here
`.agents/skills/smartflows/SKILL.md` cannot be built locally. Do **not** edit it. List in your build result which passages a human has to update by hand: new commands and options (`open`, `--cleanup`), `finalChecks`, `multi-and-final`, `manualWork`, the refusal by an outdated server, and the detach confirmation.

## Acceptance criteria
- Use the terms of `AGENTS.md`: *proposal*, *findings ledger*, *subtask*.
- Every command and option shown exists in the CLI. Check them against `src/cli/`.
- Nothing promises an estimate of the build time, an automatic clean-up or an automatic merge.
