# Changelog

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
