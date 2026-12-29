# Changelog

## Unreleased

### Added

- **Named workflows.** `workflows` and `defaultWorkflow` in `smartflows.json`. A task follows the project or names a workflow or built-in preset. See the [Quickstart](./docs/dev-guide/quickstart.md#named-workflows).
- `smartflows workflows`, `smartflows workflow <slug> [<name> | --follow-project]` and `smartflows new <slug> --workflow <name>`.
- A Workflow field in the New Task form, a previewed workflow change on the task page, and a **Workflows** tab in Settings.
- `github.workflow` and `github.workflowLabels` select the workflow of issue tasks.

### Changed

- A task's workflow now takes effect in planning, reviews, builds, previews and run counts.
- `github.preset` now takes effect for new issue tasks if it differs from the project's default.
- A review pass whose rubric changed after its review becomes open again.
- A second planning batch, or `master` while a batch runs, is refused, even with `--force`.
- The old `preset` of existing tasks is ignored. They follow the project.
- The New Task form no longer has an agent picker. Use the Propose sheet or `smartflows plan --agents` for one-off agents.

### Upgrading

- **Teams should upgrade together.** v0.2.0 drops the `workflow` key when it saves a new manifest, so the task follows the project again.
