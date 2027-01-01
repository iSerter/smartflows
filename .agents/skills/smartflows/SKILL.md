---
name: smartflows
description: Orchestrate multi-agent blind planning, cross-family code/plan reviews, verified Master Plan synthesis, subtask DAG decomposition, and implementation over subscription coding CLIs (claude, agy, codex, opencode) using SmartFlows.
---

# SmartFlows Agent Skill

Use `smartflows` whenever the user asks for airtight multi-agent planning, cross-family plan reviews, Master Plan synthesis with 100% findings-ledger verification, or subtask DAG decomposition. It can also build an approved task graph (`implement`, experimental).

## Core Guardrails

1. **Subscriptions Only:** `smartflows` spawns vendor CLIs (`claude`, `agy`, `codex`, `opencode`) using existing subscriptions and strips ambient `*_API_KEY` variables automatically. Never inject raw AI API keys.
2. **Never Block Foreground Shell Tool Timeouts:** Multi-agent planning and synthesis batches take several minutes. Always launch long batches with `--detach` and wait via `smartflows wait <slug> --until-pause`.
3. **Exit Code `42` Means Human Gate Reached (Not a Crash):** `smartflows plan`, `smartflows run`, `smartflows master`, `smartflows implement`, `smartflows resolve-conflict`, and `smartflows wait --until-pause` exit with code `42` when cleanly paused at the **Clarify Gate**, a **CAS Conflict**, the **Planning Workbench**, a **paused implementation**, or an **invalidated plan**. `smartflows resolve-conflict` exits with `42` when the task still has a conflict afterwards, for example because the plan was edited again during a merge. Show it to the human and let them choose again.
4. **Ask Before Building:** Ask the human before you start `smartflows implement`, and before `smartflows run` on an approved and split task when implementation is enabled, because both use many agent runs. Show them the run counts that the command prints. Add `--yes` only after they agreed. `--detach` still asks: without a terminal, a large batch needs `--yes`.
5. **Human Decisions Stay Human:** Never run `approve`, `allow-local`, `ack-protected-paths`, `ack-baseline` or `dismiss-escalation` on your own. Show the reason and the evidence, and run the command only when the human tells you to.
6. **Local Builds Need the Human's Consent:** By default, `implement` runs model-written code directly on the human's machine, without a sandbox. If it pauses with `local-consent`, show the human the whole notice. Run `smartflows allow-local <slug>` only after they agreed to it for this task. Never switch from `docker`, `tart` or `auto` to `local` unasked.

## Standard Workflow Commands

*(Note: invoke `smartflows` directly when installed globally, or `npx @iserter/smartflows` otherwise.)*

```bash
# 1. Verify subscription health & quotas
smartflows doctor

# 2. Create a task and write tasks/<slug>/00-task-brief.md
#    Without --workflow, the task follows the project's default. See "Workflows" below
smartflows new <slug> --brief-file /path/to/brief.md

# 3. Launch blind multi-agent planning + cross-reviews without foreground timeout
smartflows plan <slug> --detach
smartflows wait <slug> --until-pause

# 4. Inspect task status (JSON)
smartflows status <slug> --json

# 5. If badge === "NEEDS_CLARIFICATION", surface data/00-clarifications.json to the user, then record answers:
smartflows clarify <slug> --answer Q1="Chosen option"

# 6. From the Open Planning Workbench, trigger unbounded iterations as directed by the human:
#    - Request extra proposals (blind or informed, with or without notes):
smartflows propose <slug> --agents claude-opus,agy-gemini --notes "Focus on ..." --detach
smartflows wait <slug> --until-pause

#    - Request additional reviews with any rubric:
smartflows review <slug> --target P01 --rubric builtin:security --detach
smartflows wait <slug> --until-pause

#    - Synthesize / revise 02-master-plan.md + 02-findings-ledger.json + ordered masterReviewPasses[]:
smartflows master <slug> --detach
smartflows wait <slug> --until-pause

# 7. After explicit human approval, record approval and decompose into a Subtask DAG
#    (soft target of 3-10 subtasks; Wave 0 only when several subtasks share a contract):
smartflows approve <slug> --split

# 8. Manually mark a task completed (e.g. implemented directly), cancel it, or reopen it:
smartflows complete <slug> --note "Implemented directly"
smartflows cancel <slug> --note "Superseded"
smartflows reopen <slug>
```

## Workflows

A workflow decides which planners, reviews and passes a task gets, and whether it is built. It is a built-in preset (`plan-standard`, `plan-deep`, `full-factory`, `quick-build`) or an entry of `workflows` in `smartflows.json`.

- A task that **follows the project** gets everything the project's configuration says.
- A task that **names a workflow** gets that workflow, plus the project's repository facts, such as agents, builder, checks, setup and sandbox. The project's `planning` slots, `implementation.enabled`, review passes and `reviewWaves` do not apply to it.

```bash
smartflows workflows                               # what is available, the default, and why an entry is unavailable
smartflows new <slug> --workflow plan-deep --brief-file /path/to/brief.md
smartflows workflow <slug>                         # show the workflow of a task
smartflows workflow <slug> <name>                  # show the effects of a change, then ask
smartflows workflow <slug> --follow-project        # return to the project's configuration
```

- Follow the project unless the human asks for another workflow. A more thorough one uses more agent runs.
- A change can reopen review passes, withdraw the approval, and turn builds on or off. Without a terminal it needs `--yes`: run it without `--yes` first, show the human the effects, and add `--yes` only after they agreed.
- A change is refused while a run is live, for closed tasks, and once implementation has started.
- If a task's workflow is missing from `smartflows.json`, its commands stop. Ask the human whether to restore the entry or to choose another workflow.

## Implementation (Experimental)

Needs `implementation.enabled: true` in the task's configuration (see "Workflows"), a plan that a human approved, a task graph (`split`), and signed-in CLIs of two different families. Builds run on this machine unless `implementation.sandbox.backend` names a sandbox (`docker`, `tart` or `auto`). The result is a separate branch. The human's checkout and current branch do not change, and SmartFlows never merges.

```bash
# 1. Check the CLIs. Only for a sandbox: build its image once if it is missing (downloads several hundred MB)
smartflows doctor
smartflows sandbox build

# 2. After the human agreed: build, check, review and land all subtasks
smartflows implement <slug> --detach --yes
smartflows wait <slug> --until-pause --timeout-minutes 600

#    Narrow it down, or guide the builders:
smartflows implement <slug> --wave 0
smartflows implement <slug> --subtask T03 --note "Use the existing parser"
smartflows implement <slug> --resume            # continue all remaining work
smartflows implement <slug> --subtask T03 --fresh  # discard its unlanded work and build again

# 3. Look at wave progress, the pause reason, its evidence and the suggested next command
smartflows status <slug>

# 4. Run only the deterministic checks, without AI
smartflows check <slug> --subtask T03

# 5. Stop after the current step. `cancel` would close the whole task
smartflows stop <slug>

# 6. Only when the human decided so:
smartflows allow-local <slug>                             # build this task on this machine, without a sandbox
smartflows ack-protected-paths <slug> --subtask T03          # accept changes to protected files
smartflows ack-baseline <slug>                            # accept checks that failed before any subtask was built
smartflows master <slug> --from-escalation --detach       # revise a plan that turned out wrong, then approve --split again
smartflows dismiss-escalation <slug> E01 --rationale "…"  # keep the plan (at least 20 characters)

# 7. Remove leftover sandboxes and unused dependency caches. Live runs are never touched
smartflows sandbox prune
```

When the branch is ready, the command prints its name, its commit and merge commands. Give them to the human, and do not merge on your own.

| Exit code | `implement`, `run` | `wait` | `check` |
|---|---|---|---|
| `0` | `READY_TO_MERGE` (`run` also when nothing is left to do) | `READY_TO_MERGE`, `APPROVED`, `SPLIT_COMPLETE`, `COMPLETED` or `CANCELLED` | Checks passed |
| `42` | Paused, cancelled, or plan invalidated | Any other badge, such as `IMPLEMENTATION_PAUSED` or `PLAN_INVALIDATED` | — |
| `1` | Refused, or an error | Error or timeout | Checks failed, or an error |
| `130` | The terminal stopped watching a run that `smartflows serve` continues | — | Same as `implement` |

## Reading Canonical Task Artifacts

- **Executive 1-page digest:** `tasks/<slug>/02-decision-summary.md`
- **Master Plan (IDE-editable native Markdown):** `tasks/<slug>/02-master-plan.md`
- **100% Adoption/Rejection Findings Ledger:** `tasks/<slug>/02-findings-ledger.md` (`data/02-findings-ledger.json`)
- **Artifact-hash manifest:** `tasks/<slug>/data/manifest.json`
- **Subtask DAG:** `tasks/<slug>/data/03-task-graph.json` and `tasks/<slug>/subtasks/TNN-*.md`
- **Implementation summary:** `tasks/<slug>/04-implementation.md` (records in `data/04-implementation/`)
