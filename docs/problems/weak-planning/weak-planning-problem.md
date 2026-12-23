
## Problem of AI agents creating weak plans (or worse: incorrect plans)
Some tasks need air-tight planning before AI agents invest too much in the wrong direction.
AI agents miss significant points when they prepare implementation plans.
I sometimes have different AI models write multiple plans and have them review each others work.
A fine example of how they miss things and compliment each other are documented as screenshots: `docs/problems/weak-planning/gemini-review-example.png`, `docs/problems/weak-planning/opus-review-example.png`.

## Potential Solution
I think that we can have multiple AI agents work on the same problem in one folder until a sufficient plan is written.
Eg:
```
tasks/
└── task-slug/
    ├── 00-task-brief.md
    ├── 01-plan-proposal-01.md
    ├── 01-plan-proposal-02.md # preferably done by another model
    ├── 01-plan-proposal-01-review-01.md
    ├── 01-plan-proposal-02-review-01.md
    ├── master-plan.md
    ├── subtasks/T01-<slug>.md
    ├── subtasks/T02-<slug>.md
    ... 
```

Of course, I don't want to prompt for all of it manually, so I am thinking about creating an automated workflow.
I am considering: 
- Pi Agent (https://pi.dev/)
- https://github.com/coleam00/Archon 
- Agent Skills (claude code, antigravity CLI, OpenCode, etc) that can call other AI agent CLIs as per a configured `smartflows.json` or something like that.

I am not sure which would be the best way. We'll do some research and thinking to decide.
