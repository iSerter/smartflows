# Task Brief: Named workflows and working task presets

## Problem

A project has one configuration. Different kinds of tasks, such as a feature, a bug fix or a risky refactoring, need different agents, reviews and build settings, but a task cannot choose them.

It looks as if it can. `smartflows new --preset`, the "Workflow preset" field in the New Task form and `github.preset` all accept a preset. That value is only stored in the task's `manifest.json` and shown in the task list.

### What happens today (checked in v0.2.0)

- `SmartFlowsEngine.getConfig()` in `src/engine/workflows.ts` takes no task and always returns the project's configuration. No engine step reads `manifest.preset`.
- In a repository without `smartflows.json`, tasks created with `plan-standard`, `plan-deep` and `full-factory` all get the `plan-standard` configuration: 2 planners, 1 review per proposal, only the `sufficiency` pass, and no implementation.
- `web/src/features/home/NewTaskSheet.tsx` offers only `plan-standard` and `plan-deep`. It sends its own `reviewsPerPlan` (`1` or `all-peers`) and so overrides `planning.crossReview`. In a `full-factory` project it preselects `plan-standard` and lowers `all-peers` to 1. "Start planning" on the task page sends no overrides, so the same task can run differently depending on where it is started.
- `plan-deep` in that form promises a security pass, which does not run in a `plan-standard` project.
- `smartflows new --preset nonsense` exits with 0 and writes a manifest that can no longer be read. The task then shows as `UNREADABLE`.
- CLI help for `--preset` names only `plan-standard` and `plan-deep`, although four presets exist.
- Preset names are a fixed enum, so a project cannot define its own.

## Goals

1. **The choice of a task takes effect.** Every step uses the configuration that belongs to the task: clarify, proposals, cross-reviews, synthesis, master review passes, split, implementation, code reviews, state evaluation, previews and run counts. This holds for the CLI, the server, the Web UI, `smartflows run` and GitHub tasks in their own worktrees.
2. **Projects can define named workflows** in `smartflows.json`, each based on a built-in preset or possibly another workflow, and choose a default one.
3. **A workflow can be chosen** in the New Task form, with `smartflows new`, and for GitHub issues, ideally by label.
4. **Workflows can be managed in the Web UI settings:** list, add, edit, remove, and choose the default.
5. **Invalid names are refused early** with a readable message that lists the valid names, before anything is written.

A possible shape, as a starting point and not a decision:

```json
{
  "version": 1,
  "defaultWorkflow": "feature",
  "workflows": {
    "feature": { "extends": "full-factory" },
    "bugfix": { "extends": "quick-build", "planning": { "masterReviewPasses": [] } }
  }
}
```

## Questions the plan must answer

- How do the project's own `planning` and `implementation` overrides combine with a workflow, and which one wins? The rule must stay easy to explain, and fit the existing rule that a slot replaces the preset slot as a whole.
- Which settings can a workflow contain? `server`, `github`, `concurrency` and `tasksDir` probably belong to the project only.
- What happens to a running or finished task when its workflow is changed, renamed or deleted? Compare reading the workflow live with storing a copy in the task.
- Can a task change its workflow after it was created, and until which step?
- What happens to existing tasks? Their stored `preset` had no effect so far. If it suddenly counts, open tasks may change their agents, review passes or approval state.
- Does `preset` stay next to `workflow`, or does one replace the other?

## Constraints

- An existing `smartflows.json` with `version: 1` and only `preset` and overrides must keep working unchanged. Existing manifests must stay readable.
- Zod schemas and `schemas/smartflows.schema.json` stay in sync. Unknown keys are still refused.
- State stays computed. No "current step" is stored.
- A workflow must not weaken safety rules: human approval before a build, the user's consent to run builds without a sandbox (see task `09-local-implementation`), and the GitHub safety checks. A text in a GitHub issue must not be able to choose arbitrary settings.
- Subscriptions only. The supported CLIs stay `claude`, `agy`, `codex` and `opencode`.

## Out of scope

- A shorter lifecycle that skips the master plan, approval or split. A light workflow may only use what the existing slots already allow, such as fewer planners or no extra passes.
- Making Codex or Antigravity work as reviewers in a sandbox.
- Rewriting the built-in review rubrics.
- Workflows shared between projects.

## Acceptance criteria

- In a `plan-standard` project, a task created with `plan-deep` runs with the planners, effort, reviews and passes of `plan-deep`. Tests with fake agents prove this for the CLI, the server and a GitHub worktree task.
- Two tasks in one project with different workflows can run side by side, each with its own configuration.
- A task started from the New Task form and the same task started from the task page use the same configuration, and the preview shows the run count that is really planned.
- The form lists all built-in presets and the project's workflows, and preselects the project's default.
- An unknown name fails with a clear message in the CLI, the API and the config, and leaves no task folder behind.
- A project that uses no workflows behaves as before, apart from the bugs described above.
- `pnpm typecheck`, `pnpm test` and `pnpm test:browser` pass. README, `docs/dev-guide/`, `SKILL.md` and the CLI help describe workflows.
