# T07: GitHub intake: workflow from config or trusted labels, without blocking the queue

- **Wave:** 2
- **Depends On:** `T01`, `T02`
- **Owned Paths:** `src/github/**`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test --maxWorkers=4 --minWorkers=1`

---

# T07: GitHub workflow selection

This is subtask 7 of the Master Plan. It handles untrusted input from GitHub, so it is a separate security boundary.

## Read in the Master Plan

- `### GitHub workflow selection`
- `## Security & Policy Guardrails` (**GitHub** and **Manifests are untrusted**)
- `## Edge Cases & Failure Modes` (rows about labels and queued issues)

## Deliverables

### 1. Selection in `src/github/intake.ts`

After the author check and before the claim, and only if the issue carries a mapped label:

1. Read `/issues/{n}/events` page by page through `Link rel="next"` to the end. The oldest events come first. Do not stop at a fixed number of pages and then treat the result as complete: too many pages count as "cannot be read completely".
2. For each mapped label that is still on the issue, take its latest `labeled` event.
3. Keep it only if `actor.type === 'User'` and `isActorAllowed` accepts the actor. With several left, the newest wins.
4. Otherwise use `github.workflow`, then `github.preset`, then follow the project.

Look up labels in `workflowLabels` with `Object.hasOwn` and by exact name. A `github.preset` value goes through `choiceFromLegacyPreset`. Reuse the pagination and `normalizeNextLinkPath` that the package already has, and move shared code instead of copying it.

### 2. Check, alert and queue

- Check the chosen workflow right after the selection. While no task exists yet, check it again directly before `ensureTaskWorktree`.
- If it cannot be used, raise an alert with the issue, the name, the reason and the valid names, and stop before any worktree, branch or task is created.
- The issue stays `queued`, or returns to `queued` if it was already claimed. An existing claim comment is reused on the next attempt.
- Do not keep the refused choice, so the next attempt selects again.
- `processOne` returns `false` in this case. An exception would end the whole drain, and `true` means that a limit was reached. Label events that cannot be read are handled the same way.
- Clear the alert once an attempt gets past the check. The worker needs an `onClearAlert` option, like the poller. Wire it in `manager.ts`.

### 3. Issue record (`src/github/state.ts`)

Store the choice only after it passed the check, so that a resumed intake does not decide again. The field is optional, because existing state files must stay readable, and "follow the project" must differ from "not decided yet".

### 4. Creation

Pass the choice to `createTask({ workflow })` instead of today's converted `preset`.

## Boundaries

- Mapped labels only select. `triggers.label` and the slash command remain the only triggers.
- Never read a workflow from the issue text, a comment or the arguments of the slash command.
- Allowlists, caps and claims stay as they are, and intake never implements.
- Definitions come from the user's checkout through `configRoot`, never from the worktree.
- Do not edit files outside `src/github/`.

## Tests

Cover the GitHub items in `## Verification Strategy`:

- labels: allowed person, other person, bot, removed label, label applied again by someone else, several labels, events on a later page, a failed page, a mapped label without a trigger, and a name in the issue text
- without a mapped label, no events are requested
- queue: the workflow of the first issue is unknown, unavailable, or deleted after the claim. Each case raises an alert and creates no worktree, and the second issue is still taken in. After the workflow is restored, the first issue is taken in too, with the same claim comment.
- a resumed intake keeps its stored choice
- `github.preset` equal to the default follows the project, and another value now takes effect
- the `plan-deep` proof for an issue task in its own worktree

## Acceptance criteria

- No path lets a person outside `allowedActors`, or a bot, select a workflow.
- One misconfigured issue never stops later issues.
- Typecheck and all unit tests pass.
