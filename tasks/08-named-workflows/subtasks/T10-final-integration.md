# T10: Final integration: browser tests, README, developer guides and release notes

- **Wave:** 6
- **Depends On:** `T01`, `T02`, `T03`, `T04`, `T05`, `T06`, `T07`, `T08`, `T09`
- **Owned Paths:** `web/e2e/**`, `web/src/**`, `README.md`, `CHANGELOG.md`, `docs/dev-guide/architecture.md`, `docs/dev-guide/quickstart.md`, `docs/dev-guide/github-automation.md`, `docs/dev-guide/implementation-factory.md`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test --maxWorkers=4 --minWorkers=1`
  - `pnpm test:browser`

---

# T10: Final integration

This is subtask 10 of the Master Plan. It is the only one that changes `web/e2e` and runs `pnpm test:browser`.

## Read in the Master Plan

- `## Verification Strategy` (**Browser, only in the final subtask** and **Documentation**)
- `### Subtasks and order`
- `### The precedence rule`, `### CLI`, `### GitHub workflow selection`
- `## Edge Cases & Failure Modes`

## Deliverables

### 1. Browser tests

Use the existing `harness.ts`, the `fake` provider and a temporary `SMARTFLOWS_HOME`. Add a file such as `web/e2e/workflows.e2e.ts` for the new flows:

- The form lists all entries, preselects the project's default, and starts the same runs as the task page.
- Settings: add, edit, rename, set as default, a blocked removal, and reload.
- The change sheet shows its effects before saving.
- A task with a missing workflow appears under "Needs your attention" and can be recovered.

Adapt the existing tests:

- `forms.e2e.ts` uses the label "Workflow" instead of "Workflow preset". Its `plan-deep` task now runs Clarify, because the `clarify` override of the test project no longer applies to a task that names a workflow.
- Update any other test that uses a renamed label, such as "Project preset", or that writes a preset (`secondary-views.e2e.ts`).

Fix a test by adapting it to the planned behavior, not by weakening its assertion.

### 2. Defects in the UI

`web/src/**` is owned only to fix small defects that the browser tests reveal, each with a unit test where possible. Add no features there. If the cause lies in `src/`, escalate.

### 3. Documentation

Update the README and the four guides:

- the config example, and which settings a workflow may contain
- the precedence rule, with the difference between following the project and naming a workflow
- the new CLI commands and options
- `github-automation.md`: `github.workflow`, `workflowLabels`, who may set a label, that the workflow label must be set **before** the planning label, and what happens to an issue with an unusable workflow
- `architecture.md`: `workflowLayers.ts`, the three accessors, the lease check, the `plan` lease, the `workflowIssue` state and the change token
- `implementation-factory.md`: which fields stay project-only, and that a workflow cannot change after the implementation has started

Check commands and defaults against the code instead of copying them from the plan.

### 4. Release notes

The repository has no release notes yet. Create `CHANGELOG.md` with an "Unreleased" section. Do not change the version in `package.json`. Mention:

- `github.preset` now takes effect for new issue tasks if it differs from the project's default
- a pass whose rubric changed after its review becomes open again
- a second batch, or `master` during a batch, is refused even with `--force`
- v0.2.0 drops the `workflow` key when it saves a new manifest, so teams should upgrade together
- the old `preset` of existing tasks is ignored, and they follow the project
- the New Task form no longer has an agent picker

## Boundaries

- Do **not** change `.agents/skills/smartflows/SKILL.md`. A human updates it on the finished branch, after this subtask and before the merge. An outdated file is expected and is not a finding.
- Do not change `smartflows.json`, `AGENTS.md` or `CLAUDE.md`.

## Acceptance criteria

- `pnpm typecheck`, all unit tests and `pnpm test:browser` pass on the integrated result.
- The documentation, the CLI help and the behavior agree.
