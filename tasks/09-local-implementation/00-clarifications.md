# Task Clarifications

- **Generated At:** 2026-12-27T14:05:21.133Z
- **Clarifier Agent:** `claude-opus`
- **Brief SHA-256:** `4d36f50105a7`

## auto-backend-migration: What should happen in local-by-default SmartFlows to projects whose config says `backend: "auto"` or names no backend, and that may be using Docker or Tart today?

- **Why code cannot answer:** The brief makes local the default but forbids silently leaving a sandbox, and leaves the migration open. The code shows that `auto` picks Tart or Docker and that a missing key becomes `auto`. It cannot say how much disruption is acceptable for existing projects.
- **Default:** Explicit `auto` keeps meaning sandbox only (Tart or Docker). A missing backend becomes `local`, but a project with earlier sandboxed build records must confirm the change once before its next build
- **Options:**
  - Explicit `auto` keeps meaning sandbox only (Tart or Docker). A missing backend becomes `local`, but a project with earlier sandboxed build records must confirm the change once before its next build
  - Explicit `auto` keeps meaning sandbox only. A missing backend becomes `local`, with only the normal one-time local mode notice
  - `auto` and a missing backend both become `local`, and any project with earlier sandboxed build records must confirm once
  - `auto` uses a sandbox if one is ready and otherwise local mode, and says which one was chosen before each build
- **Answer:** **Explicit `auto` keeps meaning sandbox only. A missing backend becomes `local`, with only the normal one-time local mode notice** _(answered at 2026-12-27T14:07:29.916Z)_

## github-task-local-opt-in: What should allow a task that came from a GitHub issue to build in local mode?

- **Why code cannot answer:** The brief requires a sandbox or an extra opt-in, but asks which one it should be. This is a decision about how much risk to accept from issue text written by other people, and nothing in the repository settles it.
- **Default:** Either a sandbox, or a confirmation by a human for each GitHub task before its first local build
- **Options:**
  - Either a sandbox, or a project setting that is off by default and allows local builds for all GitHub tasks
  - Either a sandbox, or a confirmation by a human for each GitHub task before its first local build
  - Either a sandbox, or both the project setting and a confirmation for each task
  - Always a sandbox, with no local opt-in for GitHub tasks
- **Answer:** **Either a sandbox, or a confirmation by a human for each GitHub task before its first local build** _(answered at 2026-12-27T14:07:29.916Z)_

## local-builder-permissions: How much freedom should builder CLIs get in local mode when they need to run shell commands, such as tests, without a terminal to ask for approval?

- **Why code cannot answer:** The brief rules out `dangerousSkipPermissions` and asks for each CLI's own protection. CLI behaviour can be tested, but if a CLI has no such protection, choosing between broad shell access and a less capable builder is a decision about risk.
- **Default:** Use the CLI's own protection where it exists. Otherwise allow file edits and only the project's configured checks, setup and subtask verify commands
- **Options:**
  - Use the CLI's own protection where it exists. Otherwise allow file edits and all shell commands through the CLI's permission rules, covered by the one-time notice
  - Use the CLI's own protection where it exists. Otherwise allow file edits and only the project's configured checks, setup and subtask verify commands
  - Never let builders run shell commands. They only edit files, and SmartFlows runs the checks and returns the output
  - Use the CLI's own protection where it exists, and do not offer a CLI without it as a local builder
- **Answer:** **Use the CLI's own protection where it exists. Otherwise allow file edits and all shell commands through the CLI's permission rules, covered by the one-time notice** _(answered at 2026-12-27T14:07:29.916Z)_
