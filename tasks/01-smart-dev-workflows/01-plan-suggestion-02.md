# Plan Suggestion 02: Smart Dev Workflows

- **Author:** Claude (Opus 5.5)
- **Date:** 2026-12-21
- **Input:** `00-task-brief.md`, `docs/problems/weak-planning/weak-planning-problem.md` and the two review screenshots
- **Independence note:** I wrote this without reading `01-plan-suggestion-01.md`, so the two suggestions can be compared and cross-reviewed fairly.

---

## 1. Summary

- **Recommendation:** use **Archon** as the workflow engine and **Pi** as its way to reach models Archon can't run directly, mainly Gemini.
- **The work:** build our own **plan forge** workflow. It is the piece neither tool provides.
- **What this repo holds:** the prompts, the rubric, the folder conventions and the workflow YAML. Archon is only the thing that runs them.
- **What not to build:** a skill-based orchestrator (an agent skill shelling out to other CLIs per a `smartflows.json`). It is fine for a quick experiment but a weak base for a factory.

The process design (section 2) matters more than the tool choice. Plans get better because of independent generation, shared grounding, structured cross-review and a hard stop rule, not because of the orchestrator.

---

## 2. The weak-planning problem and the process that fixes it

### 2.1 What the evidence shows

The two screenshots (`gemini-review-example.png`, `opus-review-example.png`) show that each model caught things the other missed:

- Opus looked at the actual pixels of the example videos. That led it to the "double-plate sandwich" trick, packed-alpha MP4 as the main format, and the CORS/byte-range needs of the asset hub.
- Gemini proposed the breakout layer as a reusable transparent overlay, a WebGL type that uses the user's own assets, tintable effects, and timing cues.

Neither plan was wrong. Each was **partial**. Three kinds of failure explain the gaps:

1. **Grounding gaps.** A model misses what it never looked at. Opus's best ideas came from inspecting real files.
2. **Framing gaps.** Each model picks one framing early and never explores the alternatives. Gemini framed the problem as reuse, Opus as fidelity.
3. **Completeness gaps.** Practical work gets dropped or pushed to "later": headers, guardrails, metadata.

### 2.2 Design principles

| # | Principle | Fixes | How |
|---|---|---|---|
| P1 | **Shared grounding first** | Grounding gaps | A discovery step reads the code, assets and docs and writes `context.md`, a set of checked facts every planner must use. |
| P2 | **Independent generation** | Framing gaps | Two or three planners from **different companies** each write a plan without seeing the others. If they can see each other, they converge early and the variety is lost. |
| P3 | **Structured cross-review** | All three | Each plan is reviewed by a model from a different company, using a fixed template (section 2.4). Never let a model review its own plan. |
| P4 | **One master plan plus a decision log** | Later back-and-forth | One merge step writes `master-plan.md` and `decisions.md`, which records what was rejected and why. Coding agents then don't re-argue settled choices. |
| P5 | **A red-team loop with a hard stop rule** | Completeness gaps | A fresh session from a different company checks the master plan against a rubric. It returns `{approved, blocking_issues[]}`. The loop runs until the reviewer approves or until N rounds (default 3), then goes to a human. |
| P6 | **Few human gates, placed where judgment matters** | Wrong direction, scope drift | A human answers clarifying questions after the brief, approves the master plan, and approves merges. Everything else runs on its own. |
| P7 | **Fresh context per step** | Anchoring, context bloat | Every step is a new agent session that receives only the files it needs. |

### 2.3 What "sufficient" means: the plan rubric

The plan isn't finished when the models feel done. It's finished when it passes this rubric, which the red-team step checks as structured output:

- [ ] Every requirement in `00-task-brief.md` maps to at least one task.
- [ ] No open questions remain. Each one was either answered by a human or recorded as an assumption in `decisions.md`.
- [ ] Every task has a scope, acceptance criteria and a **verification method**: a test, a command or a manual check.
- [ ] Risks and unknowns are listed, each with a mitigation or a spike task.
- [ ] Rejected alternatives are recorded with reasons.
- [ ] Every claim about existing code or assets cites `context.md` or a file path.
- [ ] Tasks are ordered by dependency and sized so one agent session can finish one task.

### 2.4 Cross-review template

Every reviewer answers the same sections:

1. **Ideas to adopt:** good ideas in the plan under review that the other plan missed. This is exactly what the screenshots show.
2. **Errors:** wrong facts, wrong assumptions, steps that won't work. Each with evidence.
3. **Gaps:** requirements or work that is missing.
4. **Risks:** what is most likely to blow up.
5. **Unstated assumptions.**
6. **Verdict:** keep, merge or drop each major design choice.

### 2.5 Pipeline

```
brief ──► [clarify] ──► HUMAN GATE 1 (answer questions)
                │
                ▼
          discovery → context.md
                │
        ┌───────┼────────┐
        ▼       ▼        ▼          (parallel, blind to each other)
     plan-A   plan-B   (plan-C)
     Claude   Gemini   (Codex)
        └───────┼────────┘
                ▼
       cross-reviews (each by a model from another company)
                ▼
     synthesize → master-plan.md + decisions.md
                ▼
     red-team loop (fresh session, other company, rubric, ≤3 rounds)
                ▼
          HUMAN GATE 2 (approve / reject with feedback)
                ▼
     split → tasks/NN-*.md
                ▼
     [later phases] implement → cross-company code review → HUMAN GATE 3 (merge)
```

**Cost control:** don't have every model review every plan. Two plans, two cross-reviews, one merge and one or two red-team rounds capture most of the value. Add a third planner only for high-stakes tasks, controlled by a flag on the brief.

---

## 3. The options compared

### 3.1 Archon (coleam00/Archon)

**What it is now (v0.20.2, 19 Dec 2026, MIT, ~24k stars):** a self-hosted engine for YAML-defined AI coding workflows. The README calls it a "factory builder" and says it is not a coding agent itself. The older Python task-management/RAG version is archived.

**What it gives us:**

- **Workflows:** YAML step graphs. Steps declare `depends_on`, and steps that don't depend on each other run in parallel.
- **Step types:** `prompt`, `command`, `bash`, `script` (TypeScript or Python), `loop`, `loop_group`, `wait`, `cancel`, `include` and sub-`workflow`.
- **Providers:** Claude Code, Codex and Pi, using the CLIs/SDKs you already pay for. Each step can set its own `provider:` and `model:`.
- **Structured output:** a step can declare an `output_format` JSON schema. Later steps read `$node.output.field`.
- **Loops that end on a model's verdict:** `loop: { until_field: approved, max_iterations: N }`, or `until_bash` for checks that don't depend on a model.
- **Human gates:**
  - `wait: { form: approval | message | select }` pauses the run until a human answers.
  - The answer can come from the CLI (`archon workflow answer`), the web console, Slack buttons or the HTTP API.
  - Free-text feedback reaches later steps as `$gate.output.text`.
- **Isolation:** a git worktree per run by default, so several runs can share one repo safely.
- **Operations:** SQLite by default (Postgres optional), a web console (`archon serve`), schedules, webhooks, and GitHub and Slack triggers.

**Gaps and risks:**

- **No Gemini provider.** Work around it with `provider: pi`, which can use Google models (section 3.2).
- **No plan-review workflow ships.**
  - The `archon-plan` workflow writes a plan with no review step.
  - `archon-review` reviews code, not plans.
  - The `sdlc` pack was just deprecated in favour of `dynamous-community/archon-software-factory`. That pack does use cross-company review for code, but I found no step that reviews the plan itself.
- **Fast churn.** v0.18 to v0.20 shipped within three weeks of December 2026, breaking changes are common, and v0.20.0 shipped without binaries.
- **Artifacts go to a fixed run folder** (`~/.archon/workspaces/.../artifacts/runs/<id>/`). Writing to `tasks/<slug>/` inside the worktree has to be done by our prompts or `bash` steps.

### 3.2 Pi (pi.dev, earendil-works/pi)

**What it is:** a minimal, extensible, MIT-licensed coding-agent harness. It supports many providers (Anthropic, OpenAI, Google, Bedrock, OpenRouter, Ollama and more) and can be driven headless (`pi -p`, `--mode json`, `--mode rpc` speaking JSONL) or from code with a TypeScript SDK (`createAgentSession()`).

**Strengths:** the widest model coverage, a clean headless/RPC interface, and extensions written in TypeScript.

**Weaknesses as a factory base:** by design there are no subagents, no plan mode, no permission system and no workflow engine in the core. A subagent *example extension* exists (single, parallel and chained modes), but a durable, resumable workflow with approval gates would be ours to build and maintain.

**Verdict:** an excellent **provider under Archon**. It is how Gemini and other models get into the workflow. It is not the base.

### 3.3 Agent Skills + `smartflows.json` (a skill that shells out to other CLIs)

**Strengths:** no new infrastructure, works inside the tools you already use, and fast to prototype.

**Weaknesses:**

- **The orchestrator is a model, not a program.** A model decides whether to run each step, in what order, and whether a loop has ended. Runs vary, and steps get skipped quietly.
- **No saved state.** There is no resume after a crash, no run history and no clean way to pause for days at a human gate.
- **Context bloat.** The orchestrating agent's context fills up with every step's output.
- **Gates are improvised.** Approvals mean a human watching a terminal.

**Verdict:** good for **Phase 0**, to check the process cheaply. Not the long-term engine.

### 3.4 Others noted

- **Desktop orchestrators:** T3 Code, Emdash, Orca, Orchestrator.inc and Conductor (Conductor is winding down). None does multi-model plan generation plus cross-review **before** implementation. None has workflow graphs with approval gates. They are mostly UIs for running agents in parallel worktrees.
- **Claude Code plugins** (Codex Peer Review, Claude Octopus and others): they review code after it's written, not plans.
- **Running only Claude Code** (subagents plus hooks): it can't do cross-company review by itself, and cross-company review is the core of the fix.

### 3.5 Decision matrix

| Criterion | Archon (+ Pi) | Pi alone | Skills + config |
|---|---|---|---|
| Fixed, repeatable order of steps | ✅ | ❌ build it | ❌ the model decides |
| Different company/model per step | ✅ (Gemini through Pi) | ✅ | ✅ |
| Loops with a hard stop rule | ✅ `until_field` | build it | unreliable |
| Human gates (async, with feedback) | ✅ CLI/web/Slack | build it | ❌ |
| Resume and run history | ✅ SQLite | build it | ❌ |
| Worktree isolation | ✅ | build it | manual |
| Triggers (GitHub/Slack/schedule) | ✅ | build it | ❌ |
| Stability | ⚠️ fast churn | ✅ | ✅ |
| Effort to first useful run | Low to medium | High | Low |

---

## 4. Recommended architecture

### 4.1 What lives where

- **This repo (`smartflows`)** holds what can be carried to another engine: the prompts, the rubric, the folder layout and the workflow YAML.
- **Archon** is the runner. It is pinned to a version and treated as replaceable.
- **Pi** is a provider for Gemini and other models.
- **Target project repos** get a `tasks/<slug>/` folder for each piece of work.

```
smartflows/
  prompts/
    clarify.md
    discover.md
    plan.md
    cross-review.md
    synthesize.md
    redteam.md
    split-tasks.md
  rubrics/
    plan-rubric.md
  schemas/
    redteam-verdict.json
  workflows/
    plan-forge.yaml          # Archon workflow
  docs/
```

### 4.2 Task folder layout

This builds on the layout in the problem statement:

```
tasks/<slug>/
  00-task-brief.md              # written by a human
  00-clarifications.md          # questions + human answers (gate 1)
  01-context.md                 # shared discovery facts
  02-plan-a.claude.md
  02-plan-b.gemini.md
  02-plan-c.codex.md            # optional
  03-review-of-a.by-gemini.md
  03-review-of-b.by-claude.md
  04-master-plan.md
  05-decisions.md               # rejected alternatives + reasons, assumptions
  06-redteam-r1.md              # r2, r3 ...
  07-approval.md                # human decision + feedback (gate 2)
  tasks/
    01-<name>.md                # scope, acceptance criteria, verification
    02-<name>.md
```

The file names say which model wrote what, so you can trace authorship and later compare models over time.

### 4.3 Model assignment (default, can be changed per workflow)

| Step | Default | Why |
|---|---|---|
| clarify, discover | Claude (Claude Code) | Strong at exploring code and tools |
| plan-A | Claude Opus | |
| plan-B | Gemini via Pi | A different company gives a different framing |
| plan-C (optional) | Codex | A third viewpoint for high-stakes work |
| review of A | Gemini | Never the plan's own author |
| review of B | Claude | |
| synthesize | Claude Opus | |
| red-team | Codex | A fresh viewpoint, and its JSON output is enforced (Pi's is only best effort) |

### 4.4 Workflow sketch (approximate Archon syntax; check against v0.20 docs)

```yaml
name: plan-forge
description: Multi-model planning with cross-review and a red-team loop
nodes:
  - id: clarify
    provider: claude
    prompt: file:prompts/clarify.md        # reads 00-task-brief.md
    output_format: { type: object, properties: { questions: { type: array } } }

  - id: gate_clarify
    depends_on: [clarify]
    wait:
      form: message
      attention: "Clarifying questions:\n$clarify.output.questions"

  - id: discover
    depends_on: [gate_clarify]
    provider: claude
    prompt: file:prompts/discover.md       # writes 01-context.md

  - id: plan_a
    depends_on: [discover]
    provider: claude
    model: opus
    prompt: file:prompts/plan.md

  - id: plan_b
    depends_on: [discover]
    provider: pi
    model: google/<gemini-model-id>
    prompt: file:prompts/plan.md

  - id: review_of_a
    depends_on: [plan_a, plan_b]
    provider: pi
    model: google/<gemini-model-id>
    prompt: file:prompts/cross-review.md

  - id: review_of_b
    depends_on: [plan_a, plan_b]
    provider: claude
    prompt: file:prompts/cross-review.md

  - id: synthesize
    depends_on: [review_of_a, review_of_b]
    provider: claude
    model: opus
    prompt: file:prompts/synthesize.md     # writes 04-master-plan.md, 05-decisions.md

  - id: redteam
    depends_on: [synthesize]
    provider: codex
    output_format:
      type: object
      properties:
        approved: { type: boolean }
        blocking_issues: { type: array }
      required: [approved, blocking_issues]
    loop:
      prompt: file:prompts/redteam.md      # checks the rubric, revises the master plan if blocked
      until_field: approved
      max_iterations: 3
      on_exhausted: complete               # then a human decides at the gate

  - id: gate_approve
    depends_on: [redteam]
    wait:
      form: approval
      attention: "Master plan ready. Red-team: $redteam.output"

  - id: split
    depends_on: [gate_approve]
    provider: claude
    prompt: file:prompts/split-tasks.md    # writes tasks/NN-*.md
```

A rejection at `gate_approve` should send the work back to `synthesize` with the human's text. Wrap `synthesize → redteam → gate_approve` in a `loop_group` and pass the feedback through `$LOOP_PREV.gate_approve.output.text`.

### 4.5 Human gates

| Gate | When | Required? |
|---|---|---|
| G1: Clarify | After the brief | Skip it automatically if the clarify step has no questions |
| G2: Approve plan | After the red-team | Always, for now. Relax it later per project once trust exists. |
| G3: Merge | After implementation and code review | Always |
| Escalation | The red-team still blocks after N rounds, or planners disagree on something basic | Automatic |

You can answer from the CLI, the web console or Slack, so the run can sit and wait at a gate without blocking anything else.

---

## 5. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Archon churn or breaking changes | Pin the version. Keep the prompts, rubric and layout engine-independent in this repo; only `workflows/*.yaml` is Archon-specific. Fallback: a ~200-line script calling `claude -p`, `codex exec` and `pi -p` with the same prompts and folders. |
| Pi's structured output is best effort | Give yes/no verdicts (the red-team) only to providers that enforce the schema (Claude, Codex). |
| Cost and latency of several models | Default to 2 planners and at most 3 red-team rounds. Turn plan-C on per brief. Track tokens per run. |
| Models agree on bad ideas | Require a different company for every review. The red-team gets a fresh context. Use the rubric rather than an open-ended "looks good?". |
| Weak evidence for cross-model review (mostly practitioner reports) | Measure it ourselves in Phase 0, on tasks with known gaps. |
| Synthesis loses good ideas | The synthesizer must list every "ideas to adopt" item from the reviews and either use it or reject it in `decisions.md`. The red-team checks this. |
| Discovery gets facts wrong and the error spreads | Planners may question `context.md`. A disputed fact becomes a blocking issue for the red-team. |

---

## 6. Rollout

**Phase 0: prove it (days, no infrastructure).**
Write the prompts and the rubric. Run the plan forge by hand, or with a throwaway script, on 2–3 past tasks where we already know what the single-model plan missed, such as the breakout-video planning from the screenshots. Measure two things: the share of known gaps the forge catches, and its cost. Stop or change course if it doesn't clearly beat a single plan.

**Phase 1: plan forge on Archon.**
Install Archon at a pinned version and configure the Claude, Codex and Pi providers. Turn the prompts into `workflows/plan-forge.yaml`. Implementation stays manual: a human or Claude Code works from `master-plan.md` and `tasks/`.

**Phase 2: implementation loop.**
Feed the approved `tasks/*.md` into a build workflow with a fixed rule: the model that wrote the code doesn't review it.

- Build: Claude Code or Codex.
- Review: a fresh critic from another company, which sees only the spec, the tests and the diff.
- Loop: up to 3 rounds, then a human.
- End: a merge gate (G3).

Borrow from `archon-software-factory` where it fits.

**Phase 3: factory triggers.**
Start runs from a GitHub issue label or a Slack message. Add schedules for draining the backlog. Relax G2 per project for low-risk work.

---

## 7. Open questions for the human

1. **Gemini route:** Pi with an API key (usage billing), or a subscription login? This affects cost and rate limits.
2. **Codex:** is a Codex subscription available? If not, the red-team step falls back to Claude in a fresh session. That gives a fresh context but no difference in company.
3. **Where tasks live:** `tasks/<slug>/` in each target project repo, committed and reviewable as a PR, or in one central smartflows workspace?
4. **Antigravity / OpenCode:** Archon has dropped OpenCode support. Do you need either, or are Claude, Codex and Pi enough?
5. **First real target:** which upcoming task should be the Phase 0/1 pilot?

---

## 8. Sources

- Archon: https://github.com/coleam00/Archon · workflow language: https://archon.diy/reference/workflow-language/ · releases: https://github.com/coleam00/Archon/releases
- archon-software-factory: https://github.com/dynamous-community/archon-software-factory
- Pi: https://pi.dev/ · https://github.com/earendil-works/pi (RPC and SDK docs under `packages/coding-agent/docs/`)
- Cross-Model Adversarial Review: https://codex.danielvaughan.com/2026/03/28/cross-model-adversarial-review/
- Cross-Provider Review study (arXiv pilot; results not read): https://arxiv.org/pdf/2610.10961
- Best AI Coding Agent Orchestrators 2026: https://openalternative.co/blog/best-ai-coding-agent-orchestrators
- Multi-model coding agent stack 2026: https://wavect.io/blog/multi-model-ai-coding-agent-stack-2026/
- Claude Code orchestration plugins compared: https://chenguangliang.com/en/posts/claude-code-multi-agent-orchestration-plugins/
