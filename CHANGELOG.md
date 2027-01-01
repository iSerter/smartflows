# Changelog

## Unreleased

### Fixed

- **CAS conflicts.** The conflict stays until a choice is committed, so a failed merge can be retried. Each choice applies only to the conflict you saw, and `keep-human` and `accept-candidate` are refused while a `master` run is live. `accept-candidate` no longer overwrites an edit made after the conflict was detected. `resolve-conflict` exits with code 42 if a conflict remains. "Watch live" is offered for a `master` run started from the CLI.
- The build view no longer reports a task whose workflow is missing as ready to merge.
- A `smartflows.json` that breaks during a run no longer turns finished work into a failed command.
- **Alerts and Doctor.** Builder login alerts match the agent, provider and OpenCode model. Every workflow that cannot build or review on this machine is named.
- A refused save points at the place in `smartflows.json` that holds the broken setting.
- **Settings.** Removing an agent is allowed or blocked according to the configurations the server checks. Unknown agents are shown as `(not defined)` and can be removed. Unusual values of `extends`, `preset` or `defaultWorkflow` no longer break the preview, and a missing workflow is never selected.
- **New Task form.** "Open the task" works when the chosen workflow has become unavailable or was deleted. The hint that a workflow differs from the project default compares the full configurations.
- `smartflows workflow` checks the task after a lost connection to the server instead of assuming that the change was not applied.
- **GitHub intake.** An existing task is no longer queued again because of its workflow. A workflow removed during worktree creation queues the issue again. Workflow alerts are cleared when a record is closed. A failed pass raises a warning instead of ending `smartflows serve`, and no kick is lost. Saving in Settings starts queued issues, also on a standby host.

## 0.3.0 - 2026-12-29

### Added

- **Named workflows.** `workflows` and `defaultWorkflow` in `smartflows.json`. A task follows the project or names a workflow or built-in preset. See the [Quickstart](./docs/dev-guide/quickstart.md#named-workflows).
- `smartflows workflows`, `smartflows workflow <slug> [<name> | --follow-project]` and `smartflows new <slug> --workflow <name>`.
- A Workflow field in the New Task form, a previewed workflow change on the task page, and a **Workflows** tab in Settings.
- `github.workflow` and `github.workflowLabels` select the workflow of issue tasks.
- **Builds without Docker or Tart.** The new sandbox backend `local` runs builders, setup and checks on this machine. It asks a human for consent once per project, and for each task from a GitHub issue (`smartflows allow-local <slug>`). See [Sandboxing](./docs/dev-guide/sandboxing.md).

### Changed

- **`local` is now the default backend, and it has no sandbox:** nothing limits what built code can reach. To keep building in a sandbox, set `implementation.sandbox.backend` to `docker`, `tart` or `auto`. Those never fall back to `local`.
- Checks and accepted baseline failures count only in the environment they ran in.
- A task's workflow now takes effect in planning, reviews, builds, previews and run counts.
- `github.preset` now takes effect for new issue tasks if it differs from the project's default.
- A review pass whose rubric changed after its review becomes open again.
- A second planning batch, or `master` while a batch runs, is refused, even with `--force`.
- The old `preset` of existing tasks is ignored. They follow the project.
- The New Task form no longer has an agent picker. Use the Propose sheet or `smartflows plan --agents` for one-off agents.

### Fixed

- A broken save of `smartflows.json` no longer stops a planning batch that is already running.

### Upgrading

- Restart `smartflows serve` after the update, and run `smartflows install` to update the agent skill.
- **Teams should upgrade together.** v0.2.0 drops the `workflow` key when it saves a new manifest, so the task follows the project again.
