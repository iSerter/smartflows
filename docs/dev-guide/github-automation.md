# Opt-In GitHub Automation (`smartflows.json` → `github`)

SmartFlows can watch a GitHub repository for allowlisted issue triggers, run blind multi-agent planning in an isolated external git worktree, push artifacts to `smartflows/<slug>`, open a Draft PR at the first human gate, and post Workbench deep links back to the issue.

> **Off by default:** With `github.enabled: false` (the default), SmartFlows makes zero `gh` calls, starts no timers, and creates neither `~/.smartflows/github/` nor `~/.smartflows/worktrees/`.

---

## Configuration Reference (`smartflows.json`)

```jsonc
{
  "version": 1,
  "github": {
    "enabled": false,
    "repo": null,
    "remote": "origin",
    "baseBranch": null,
    "pollIntervalSeconds": 60,
    "triggers": {
      "label": "smartflows:plan",
      "slashCommand": "/smartflows plan"
    },
    "allowedActors": [],
    "requireAllowlistedAuthor": true,
    "pollerHosts": [],
    "maxIntakesPerHour": 4,
    "maxConcurrentIssueTasks": 1,
    "branchPrefix": "smartflows/",
    "createDraftPr": true,
    "workbenchBaseUrl": null,
    "preset": null,
    "workflow": null,
    "workflowLabels": {}
  }
}
```

| Field | Default | Description |
|---|---|---|
| `enabled` | `false` | Master switch for GitHub intake and gate sync. |
| `repo` | `null` | `"owner/name"`. When `null`, auto-detected locally from `git remote get-url <remote>` (no network). |
| `remote` | `"origin"` | Git remote used for `fetch`, `push`, and repo auto-detection. |
| `baseBranch` | `null` | Base branch for new worktrees. When `null`, resolved once from GitHub and cached locally. |
| `pollIntervalSeconds` | `60` | Base polling interval (minimum `30`, ±10% jitter; respects larger `X-Poll-Interval`). |
| `triggers.label` | `"smartflows:plan"` | Issue label trigger (set to `null` to disable). Actor is read from `/issues/events`. |
| `triggers.slashCommand` | `"/smartflows plan"` | Comment trigger matched at trimmed line start outside code fences and quotes (set to `null` to disable). |
| `allowedActors` | `[]` | **Required non-empty when `enabled: true`.** Case-insensitive GitHub user logins permitted to trigger planning. |
| `requireAllowlistedAuthor` | `true` | Require `issue.user.login` to also be in `allowedActors`. |
| `pollerHosts` | `[]` | Optional `os.hostname()` allowlist for polling. Empty polls on any host (Doctor warns). |
| `maxIntakesPerHour` | `4` | Sliding 1-hour intake cap to protect subscription quotas. |
| `maxConcurrentIssueTasks` | `1` | Maximum issue tasks with in-flight agent runs concurrently. |
| `branchPrefix` | `"smartflows/"` | Must end with `/` and be ref-safe (no `..`). |
| `createDraftPr` | `true` | Open a Draft PR at the first human gate (`Refs #n`, never `Closes #n`). |
| `workbenchBaseUrl` | `null` | Base URL for deep links posted to GitHub. Defaults to `http://<server.host>:<server.port>`. Set to your `https://<host>.<tailnet>.ts.net` URL when using Tailscale. |
| `workflow` | `null` | [Workflow](./quickstart.md#named-workflows) that issue tasks name: a preset or an entry of `workflows`. |
| `preset` | `null` | Older alias of `workflow`, with one difference: if it equals the project's default, the task follows the project. Two different values of `preset` and `workflow` are a safety issue. |
| `workflowLabels` | `{}` | Maps exact label names to workflow names, such as `{ "workflow:bugfix": "bugfix" }`. |

---

## Safety Rules & Single-User Subscription Policy

- **List only the subscription owner in `allowedActors`.** SmartFlows runs vendor CLIs (`claude`, `agy`, `codex`, `opencode`) over your personal subscriptions. Doctor warns if more than one login is listed.
- **No actor spoofing:** Label actors are verified from GitHub's `/issues/events` endpoint; comment actors come from `comment.user.login`; `/api/github/trigger` re-fetches from GitHub and never accepts an `actor` field from callers.
- **Outsider issues:** By default (`requireAllowlistedAuthor: true`), labeling an issue opened by someone outside `allowedActors` is rejected silently on GitHub (`rejected-author`) with a local Inbox info alert. If you opt out, untrusted issue text is still snapshotted once, capped at 64 KB, stripped of HTML comments, and fenced as untrusted data while agents remain `mode: 'read-only'`.
- **Unsafe config fail-safe:** Saving an unsafe config via the API/UI returns HTTP `400`. If `smartflows.json` is hand-edited into an unsafe state, SmartFlows loads it with GitHub automation disabled and raises a critical alert without breaking local workflows.

---

## Triggers & Cold Start

- **Label trigger:** Polls `GET /repos/{o}/{r}/issues/events?per_page=100` with `If-None-Match` ETags. Idle polls return `304 Not Modified`.
- **Slash command trigger:** Polls `GET /repos/{o}/{r}/issues/comments?sort=created&direction=desc&per_page=100` with ETags. Matches `/smartflows plan` only at the start of a line outside fenced code blocks (` ``` ` / `~~~`) and blockquotes (`>`).
- **Cold start:** On first enable, cursors are seeded to the current maximum event/comment ID and **no historical issues are ingested**. Re-apply the label or post a new comment after enabling.

---

## Choosing the Workflow of an Issue

`triggers.label` and the slash command are the only triggers. A label in `workflowLabels` only **selects**, and issue text and slash command arguments are never read for a workflow.

1. A mapped label counts only if it is still on the issue and its **latest** `labeled` event was made by a user in `allowedActors` (a person, not a bot). Label events are read to the last page. If several labels count, the newest wins.
2. Otherwise `github.workflow` applies, then `github.preset`, and otherwise the task follows the project.

> **Set the workflow label before the planning label.** Once the planning label is seen, the issue may already be taken in. You can still [change the workflow of the task](./quickstart.md#choosing-and-changing-the-workflow-of-a-task) in the Workbench or the CLI.

**Unusable workflow.** If the chosen workflow is unknown or unavailable, SmartFlows raises a local alert and creates no worktree, branch or task. The issue stays queued and is tried again, so a corrected `smartflows.json` takes effect without labeling again. Later issues are processed normally. The same happens if the label events cannot be read completely. An unknown name in `github.workflow` or `workflowLabels` is refused on save. If it is edited into the file by hand, GitHub automation is off until it is corrected, and local work continues.

A workflow that is removed or becomes unavailable while the worktree is being created is handled the same way: the issue is queued again with the alert, the worktree is reused on the next attempt, and the pass goes on with the next issue.

**Existing tasks.** If the issue's worktree already holds its task, intake skips the workflow selection and checks and clears the workflow alert. A missing workflow is then reported on the task itself, where you can [change it](./quickstart.md#choosing-and-changing-the-workflow-of-a-task). A task that already has proposals gets no second planning batch. Closing an issue's record, removing the task or finishing it also clears the alert.

---

## When Queued Issues Are Processed

The start of `smartflows serve`, the poller, `smartflows trigger`, a task update and the end of an agent run start an intake pass. Saving in Settings starts one too, also on a standby host that does not poll (see `pollerHosts`), so a queued issue starts after you correct the configuration there. Editing `smartflows.json` by hand starts nothing.

If a pass fails, for example on a GitHub server error, `smartflows serve` keeps running and raises the warning `github-intake-error-<projectId>`. The next successful pass clears it.

---

## Lifecycle: Worktree → Draft PR → Human Gates

1. **Claim:** Posts a short claim comment carrying a hidden `smartflows:claim` marker. If two hosts race, the lowest comment ID authored by the authenticated `gh` user wins and the loser deletes its claim.
2. **Worktree:** Fetches `<remote> <baseBranch>` and runs `git worktree add -b <branchPrefix><slug> ~/.smartflows/worktrees/<parentRepoId>/<slug> <remote>/<baseBranch>`. Your primary working tree is **never** mutated.
3. **Plan:** Creates the task inside the worktree (`includeWorkingTree: false`) and runs `runPlanBatch`. The task appears directly inside the parent project in the Web UI with an `Issue #n` pill.
4. **First human gate:** Once `inFlightRuns === 0` and the task reaches `NEEDS_CLARIFICATION`, `WORKBENCH_READY`, `CONFLICT`, or `MASTER_VERIFIED`:
   - Commits `tasks/<slug>` in the worktree with hooks enabled (never `--no-verify`).
   - Pushes `refs/heads/<branch>` (never `--force`).
   - Opens a **Draft PR** (`Refs #n`).
   - Upserts a single status comment (`<!-- smartflows:status:<slug> -->`) on the issue and PR, and posts one short ping comment whenever the badge changes into a human gate.

### Hooks (`push-blocked`), Divergence (`diverged`), and Cleanup

- **Hook failure (`push-blocked`):** Fresh worktrees do not contain `node_modules`. If a `pre-commit` or `pre-push` hook (e.g. husky / lint-staged) fails, SmartFlows never bypasses hooks; it marks the task `push-blocked`, raises an Inbox alert, and posts a note on GitHub. Run `pnpm install` inside the worktree or fix the hook, then click **Retry sync** in the Workbench Info tab.
- **Diverged branch (`diverged`):** If the remote branch was updated independently and a fast-forward push is rejected, automatic pushing pauses and an alert is raised.
- **Cleanup:** Click **Remove worktree** in the Workbench Info tab (`DELETE /api/github/tasks/:slug`). SmartFlows refuses if the worktree is dirty and never deletes your remote branch or PR.

---

## Implementation

If `implementation.enabled` is `true`, you can build an approved issue task with the [implementation factory](./implementation-factory.md). **No GitHub event can start a build.** Only the CLI or the Workbench can.

- With the default backend `local`, each issue task needs your confirmation before its code runs on this machine, because someone else may have written the issue. Read the plan, then run `smartflows allow-local <slug>` or confirm in the Workbench. Until then, the build pauses with `local-consent`. In a sandbox no confirmation is needed.
- The landed commits go to the task's own branch, so they appear in its pull request. The pull request stays a draft until you change it.
- The status comment is updated after each wave, and when the build pauses, the plan is invalidated or the branch is ready to merge. Only the last three also post a ping. A clean-up (`implement --cleanup`) that stops before landing sends no milestone, because the branch has not moved.
- Updates come from `smartflows serve`. If you build from the CLI without a server, the server catches up at its next sync.
- After code has landed, repository hooks such as `pre-push` run where the code was built. In a sandbox, a hook that needs a network pauses the push. Add its hosts to `implementation.sandbox.hookAllowedHosts`.
- SmartFlows never merges, never force-pushes and never pushes to the base branch.

---

## Multi-Host Usage: Built-In Poller vs. RelayRunner

Choose **either** the built-in poller **or** RelayRunner dispatch per repository:

- **Built-in poller (recommended, zero workflow files):** Set `pollerHosts: ["my-linux-box"]` so only one host polls if both your MacBook and Linux dev server run `smartflows serve`.
- **Optional RelayRunner dispatch:** See [`contrib/relayrunner/smartflows-trigger.yml`](../../contrib/relayrunner/smartflows-trigger.yml) for an illustrative example. Route jobs to self-hosted runners only (never GitHub-hosted cloud runners). `pollerHosts` does not block `POST /api/github/trigger`; the claim comment still prevents duplicate runs if hosts race.

### `smartflows trigger` CLI

```bash
smartflows trigger --issue 42 [--comment-id 123456 | --event-id 789012] [--repo /path/to/repo] [--server-url http://127.0.0.1:4317]
```

Exit codes:
- `0`: Queued or deduplicated.
- `2`: Local server offline or `~/.smartflows/server.token` missing (retryable on a fallback host).
- `3`: Rejected by allowlist/policy or GitHub automation disabled.
- `1`: Unexpected error or invalid arguments.

---

## Explicit Non-Goals

- **No GitHub-side gate commands:** Approvals, clarification answers, and cancellations happen exclusively in the SmartFlows Workbench UI or local CLI.
- **No inbound webhooks or tunnels:** All GitHub communication is outbound via `gh api`.
- **No auto-merge or branch deletion:** Draft PR lifecycle after creation belongs entirely to the human.
