---
name: smartflows
description: Orchestrate multi-agent blind planning, cross-family code/plan reviews, verified Master Plan synthesis, and task DAG decomposition over subscription coding CLIs (claude, agy, codex, opencode) using SmartFlows.
---

# SmartFlows Agent Skill

Use `smartflows` whenever the user asks for airtight multi-agent planning, cross-family plan reviews, Master Plan synthesis with 100% ledger verification, or task DAG decomposition.

## Core Guardrails

1. **Subscriptions Only:** `smartflows` spawns vendor CLIs (`claude`, `agy`, `codex`, `opencode`) using existing subscriptions and strips ambient `*_API_KEY` variables automatically. Never inject raw AI API keys.
2. **Never Block Foreground Shell Tool Timeouts:** Multi-agent planning and synthesis batches take several minutes. Always launch long batches with `--detach` and wait via `smartflows wait <slug> --until-pause`.
3. **Exit Code `42` Means Human Gate Reached (Not a Crash):** `smartflows plan`, `smartflows run`, `smartflows master`, and `smartflows wait --until-pause` exit with code `42` when cleanly paused at the **Clarify Gate**, a **CAS Conflict**, or the **Planning Workbench**.

## Standard Workflow Commands

*(Note: invoke `smartflows` directly when installed globally, or `npx @iserter/smartflows` otherwise.)*

```bash
# 1. Verify subscription health & quotas
smartflows doctor

# 2. Create a task and write tasks/<slug>/00-task-brief.md
smartflows new <slug> --preset plan-standard --brief-file /path/to/brief.md

# 3. Launch blind multi-agent planning + cross-reviews without foreground timeout
smartflows plan <slug> --detach
smartflows wait <slug> --until-pause

# 4. Inspect task status (JSON)
smartflows status <slug> --json

# 5. If badge === "NEEDS_CLARIFICATION", surface data/00-clarifications.json to the user, then record answers:
smartflows clarify <slug> --answer Q1="Chosen option"

# 6. From the Open Planning Workbench, trigger unbounded iterations as directed by the human:
#    - Request extra suggestions (blind or informed, with or without notes):
smartflows suggest <slug> --agents claude-opus,agy-gemini --notes "Focus on ..." --detach
smartflows wait <slug> --until-pause

#    - Request additional reviews with any rubric:
smartflows review <slug> --target S01 --rubric builtin:security --detach
smartflows wait <slug> --until-pause

#    - Synthesize / revise 02-master-plan.md + 02-ledger.json + ordered masterReviewPasses[]:
smartflows master <slug> --detach
smartflows wait <slug> --until-pause

# 7. After explicit human approval, record approval and decompose into Wave-0 + parallel Task DAG:
smartflows approve <slug> --split

# 8. Manually mark a task completed (e.g. implemented directly), cancel it, or reopen it:
smartflows complete <slug> --note "Implemented directly"
smartflows cancel <slug> --note "Superseded"
smartflows reopen <slug>
```

## Reading Canonical Task Artifacts

- **Executive 1-page digest:** `tasks/<slug>/02-decision-summary.md`
- **Master Plan (IDE-editable native Markdown):** `tasks/<slug>/02-master-plan.md`
- **100% Adoption/Rejection Ledger:** `tasks/<slug>/02-ledger.md` (`data/02-ledger.json`)
- **Artifact-hash manifest:** `tasks/<slug>/data/manifest.json`
- **Decomposed Task DAG:** `tasks/<slug>/data/03-task-graph.json` and `tasks/<slug>/tasks/NN-*.md`
