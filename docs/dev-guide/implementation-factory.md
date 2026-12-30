# Implementation Factory

> **Experimental.** `smartflows implement` keeps this label until it has been used in more real projects. See [what has been tested](./sandboxing.md#what-has-been-tested).

After a human approves a plan and it is split into subtasks, SmartFlows can build it. AI agents write the code, by default directly on your machine with the CLIs you already use. SmartFlows checks it, has another agent family review it, and puts it on a separate branch, `smartflows/<slug>`. **You merge that branch. SmartFlows never does.**

Your checkout, current branch, index and stash do not change. In your working tree, SmartFlows only writes to `tasks/<slug>/`.

Where the code runs, how to use a sandbox instead, and which risks you accept is in [Sandboxing](./sandboxing.md). Read it before your first build.

---

## Before the first build

1. **Turn it on.** Use the `full-factory` or `quick-build` preset, or add this to `smartflows.json`. Agents alone are not enough: without `checks`, only the subtasks' own verify commands test the code.

   ```json
   {
     "version": 1,
     "implementation": {
       "enabled": true,
       "worktreeSetupCmd": "pnpm install --frozen-lockfile",
       "checks": ["pnpm typecheck", "pnpm test"]
     }
   }
   ```

   A task that [names a workflow](./quickstart.md#precedence-rule) ignores the top-level `enabled`, review pass lists and `reviewWaves`. It builds only if that workflow does.

2. **Check your tools.** You need git 2.41 or later and signed-in CLIs. Use two **different** families: by default, a reviewer comes from another family than the builder. A reviewer that you name in the config may share the builder's family. An author never reviews its own work. `smartflows doctor` shows what is missing.
3. **Agree to local builds**, or choose a sandbox. The first `implement` of a project explains what a build on your machine means and asks once. Tasks from GitHub issues ask each time. For Docker or Tart, see [Use a sandbox](./sandboxing.md#use-a-sandbox).
4. **Commit your work.** A build starts from the committed `HEAD`. Uncommitted changes are not part of it, and SmartFlows warns if a subtask owns such a file.

## Workflow

```bash
smartflows approve 01-my-feature --split   # human approval, then the task graph
smartflows implement 01-my-feature         # build everything
smartflows status 01-my-feature            # progress, pause reason, next command
smartflows check 01-my-feature             # run the checks again, without AI
smartflows stop 01-my-feature              # stop after the current step
smartflows open 01-my-feature              # put the result into a folder you can run
smartflows implement 01-my-feature --cleanup   # optional, once it is ready to merge
```

`implement` first shows the start text, then asks. The start text names the place of the build, the branch, the folder of the copies, the smallest and largest number of agent runs, the builder of each scope with model, effort and where the choice comes from (default, wave, subtask or override), and the longest dependency chain. If earlier baseline records exist, it also shows how long one run of the checks took. That is a measured check time, not the time of the build. The Wave Board in the web UI offers the build actions too.

With `--detach`, the command asks its questions first and returns once the background run has recorded its start. Follow it with `smartflows wait <slug> --until-pause`. If the run ends before that, you get the end of its log and its exit code. After 180 seconds without a record, the command returns with a warning.

> **`smartflows run` can also start builds.** If implementation is enabled, which it is with `full-factory` and `quick-build`, `run` continues into `implement` once a human has approved the plan and confirmed the batch.

```mermaid
flowchart TD
  A[Approved task graph] --> B[Baseline checks on your commit]
  B --> C[Build a subtask in its own copy]
  C --> D[Audit the changed files]
  D --> E[Commit hooks]
  E --> F[Checks on a clean copy]
  F --> G[Code review by another family]
  G --> H[Land on smartflows/slug]
  D & E & F & G -->|problem| C
  H --> I{Wave complete?}
  I -->|no| C
  I -->|yes| J[Wave checks and integration review]
  J -->|next wave| C
  J -->|last wave| K[Ready to merge]
  G -->|plan is wrong| X[Escalate to you]
```

Subtasks of one wave build in parallel, up to `sandbox.maxConcurrent` and the limits of each provider. Landing is one at a time. The next wave starts from the landed code of the previous one.

## Gates

Each gate is tied to the exact content it saw. If the code changes, the gate runs again. No reviewer runs while an earlier gate is red.

| Gate | Uses AI | What it checks |
|---|---|---|
| Audit | No | Every changed path, by the classes below |
| Hooks | No | The repository's own commit hooks |
| Checks | No | The subtask's verify commands and `implementation.checks`, on a clean copy. In a sandbox without a network |
| Code review | Yes | `codeReviewPasses`, in order. Any `BLOCKER` or `MAJOR` finding must be fixed or answered |
| Wave gate | Yes | Checks on the combined code, then `integrationReviewPasses`. The last wave also runs `finalChecks` |

When a gate fails, the builder gets the output and tries again, up to `builder.autoRepairRounds` times per subtask and run. If the same failure comes twice in a row, the repairs stop early. See [early stop](#early-stop).

### Which waves are reviewed

`integration.reviewWaves` decides which waves get the integration review. Checks run for every wave.

| Value | Reviewed waves |
|---|---|
| `every` (default) | All |
| `final` | The last one |
| `multi-and-final` | Waves with two or more subtasks, and always the last one |

A review **covers** its own wave and all directly preceding waves that were not reviewed. Its diff, the subtask specs that the reviewer reads, and the paths that a wave fix may change all come from the covered waves. So do the authors who may not review: everyone who wrote a part of the landed work there, including fallback builders, earlier repairs and wave fixes. If no agent is left to review, the run pauses with `agent-unavailable` before the first builder starts.

### Final checks

`implementation.finalChecks` holds slow checks that only need to pass on the integrated result. They run in the last wave's gate, after `checks`. Subtasks and earlier waves do not run them, and neither does a wave fix. A named workflow may set its own list.

- **Own baseline.** Before any subtask builder starts, the final checks run once in a separate baseline record, after the normal one. This happens only when the run can reach the last wave, so `--wave 0` or `--subtask T01` does not pay for it. A red final baseline pauses with `baseline-red`. `ack-baseline` accepts the record that it names, so accepting the normal baseline never accepts the final one, or the other way round.
- **Known failures.** If the final gate fails only on commands that you accepted, in the same way as in the baseline, there is no repair, because no builder caused it. Fix the check on the branch or change `finalChecks`, then use `--resume`.
- **Own hash.** With a non-empty list, the last wave's gate and the final baseline are bound to a second hash that includes `finalChecks`. Editing the list during a build makes only those two stale. With an empty list the hash is the same as before, so existing results stay valid.
- **Independence.** `finalChecks` **must not depend on files that `checks` created**, because they may run in another copy.

`smartflows check` on the last wave runs both lists.

### Reusing passed checks

A wave does not repeat checks that have just passed on the same code. Results of `checks` may come from the wave's subtasks or from the wave itself. Results of `finalChecks` come only from an earlier final record of the last wave. The wave writes its own record, which names the sources, and runs only the missing commands.

A result is reused only if the code, the task graph and the environment are the same, every command passed in the required order, and no later record of that scope is unreadable. In a sandbox the image must match. With `local` the result must come from the **same run**, because nothing proves that the tools on your machine are unchanged. A wave record that already matches the current code keeps counting, also in a later run.

### Flaky tests

After an ordinary failure of a subtask or wave check, SmartFlows runs the failed commands **once more**, in a fresh copy, if all of this holds:

- the output of each failed command names at least one test file that exists,
- the subtask or wave did not change any of those files (the last wave with `finalChecks`: nothing in the whole build),
- the time left of `checkTimeoutMinutes` covers the first duration of these commands plus 30 seconds.

If the repeat passes, the check passes and `status` and `04-implementation.md` show a **flaky check** warning. If it fails, the first result goes to the builder. Timeouts, memory limits, setup errors, baselines and `smartflows check` are never repeated.

### Early stop

Failures are compared per command, after timings, totals, temporary names and similar noise are removed. Line numbers are kept. A failure is repeated when every command that failed before fails again in the same way. The wave gate passes this on to its fix, so a fix that changes nothing about the failure stops after one round.

### Landing without a commit

If a wave fix or a clean-up leaves the files as they are on the branch, it is recorded as landed without a new commit. Subtasks always get their commit.

**Path classes**

| Class | Paths | Result |
|---|---|---|
| Forbidden | The tasks folder, `.git`, submodules, symlinks that leave the repository | Always refused |
| Protected | `.github/workflows/**`, `.husky/**`, `.claude/**`, `.codex/**`, `.mcp.json`, `opencode.json`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.gitattributes`, `smartflows.json`, tracked hook folders | The subtask must own the path, and you must accept it |
| Owned | The subtask's `ownedPaths` | Allowed |
| Hot | `integration.hotFiles`, by default package manifests and lockfiles | Allowed, but listed |
| Out of scope | Everything else | Sent back to the builder, then paused |

If two subtasks changed the same hot file, the second is merged onto the first and all its gates run again. A real conflict pauses.

## While it runs

`status` shows, for each scope that is being worked on, the phase (setup, building, hooks, checking, reviewing or landing), the agent, how long it has taken and when the agent last wrote something. It also shows the builder and the folder of the copies. A subtask that is being built shows `in-progress`.

After 5 minutes without output, a warning says that the agent may be thinking or the machine may have slept. It never stops anything. SmartFlows keeps the machine awake during a run where it can. See [Sandboxing](./sandboxing.md#keeping-the-machine-awake).

## When it pauses

`implement` exits with `42` and prints the reason, the evidence and the next command. `status` shows them again. Where there is something to look at, the message also names the `smartflows open` command.

| Reason | Meaning | What to do |
|---|---|---|
| `checks-failed` | Checks still fail after all repair rounds | Read the evidence, then `--resume`, with `--note` to guide the builder |
| `scope-violation` | The subtask changes files that it may not change | `--resume` with a note, or change `ownedPaths` through the plan |
| `protected-path` | The subtask changes protected files | Read the diff. To accept: `ack-protected-paths <slug> --subtask T03`. For a wave fix or clean-up, use `W<N>`, then continue |
| `rebase-conflict` | The subtask conflicts with code that has landed | `implement <slug> --subtask T03 --fresh` |
| `review-blocked` | Findings are still open after all rounds | Read the findings, then `--resume` with a note |
| `hook-blocked` | A hook failed, or needs a network or a tool | Fix the hook, or add its hosts to `sandbox.hookAllowedHosts`, then `--resume` |
| `baseline-red` | The checks fail on your own commit, before any subtask | Fix them first, or accept it: `ack-baseline <slug>` |
| `approval-changed` | The plan or task graph changed during the build | Approve and split again, then `--resume` |
| `branch-diverged` | Someone changed the history of the integration branch | Restore the branch. SmartFlows never resets it |
| `sandbox-unavailable` | The chosen backend cannot start | `smartflows doctor`, or `smartflows sandbox build` |
| `local-consent` | Nobody has agreed yet to build this on the machine | Read the notice, then `allow-local <slug>`, or choose a sandbox |
| `agent-unavailable` | No agent can build or review, for example because of a login or quota | `smartflows doctor`, sign in, or choose another agent |
| `resource-limit` | A timeout or too little memory | Raise `checkTimeoutMinutes` or `memoryMb` |
| `wave-complete` | You asked for one wave or subtask, and it is done | `--resume` |
| `batch-time-limit` | `safety.batchPauseAfterMinutes` was reached | `--resume` |
| `stopped` | You stopped it | `--resume` |
| `interrupted` | The process ended without a result, for example in a crash | `--resume` |

### `--resume` and `--fresh`

- **`--resume`** continues all remaining work, or that of `--subtask` or `--wave`. Finished steps that still match are kept, and landed subtasks are not built again.
- **`--fresh --subtask T03`** discards the unlanded work of one subtask and starts it again from the current branch. It never undoes landed code.

A crash is safe: SmartFlows recognises a commit that landed just before the crash and does not land it twice.

## When the plan is wrong

A builder or reviewer can report that the plan itself cannot work. The badge becomes `PLAN_INVALIDATED`, no new subtask starts, and landed work stays. You decide:

- **Change the plan.** `smartflows master <slug> --from-escalation` revises it with the evidence. Read it, then run `smartflows approve <slug> --split` and `smartflows implement <slug> --resume`.
- **Keep the plan.** `smartflows dismiss-escalation <slug> E01 --rationale "…"`, with at least 20 characters. The finding opens again and needs a normal answer.

**Splitting after code has landed (amend mode).** Landed subtasks are frozen: they stay exactly as they are, and a split that changes one is refused. New work goes after the last landed wave. If landed code must change, that becomes a follow-up subtask. The subtask sizing rules apply to new and changed subtasks only, so a split does not merge existing subtasks to reach the target. The notice about too many subtasks counts the whole graph, including landed subtasks.

## Merging

When all waves are done, the badge is `READY_TO_MERGE` and the command prints the branch, the verified commit and the merge command:

```bash
git -C /path/to/repo merge --no-ff -m 'Merge smartflows/01-my-feature' <commit>
```

Use the printed commit rather than the branch name, because a branch can move after the last gate. Review the code as you would review anyone's. **From this moment your own machine runs it**, including changed `package.json` scripts and hooks.

The message also names `smartflows open <slug>`, and lists open findings and work that has to be done by hand, such as changes to agent settings that a build cannot make.

### Trying the result

```bash
smartflows open 01-my-feature                    # the integration branch
smartflows open 01-my-feature --subtask T03      # the unlanded work of one subtask
smartflows open 01-my-feature --path ../try-it   # choose the folder
smartflows open 01-my-feature --remove           # remove it again
```

- The branch opens as a detached worktree under `~/.smartflows/open/`, so it does not block `--resume`. Running `open` again moves a clean folder to the new tip. A GitHub task already has a worktree, and its path is printed.
- A subtask opens as a small repository of its own, with the build's base as its only commit and the build's changes uncommitted: `git -C <dir> diff HEAD` shows them.
- A folder with changes is never overwritten or removed, and only folders that `open` made are touched. To remove a subtask folder, give `--subtask` or `--path` again.
- `open` runs no project code. It prints the setup command and the failed checks. **Whatever you run in that folder runs on this machine, without a sandbox.** Read the code first.

For tasks from GitHub, the pull request is kept up to date and stays a draft. See [GitHub automation](./github-automation.md#implementation).

## Open findings and clean-up

`MODERATE` and `MINOR` findings do not block the merge. With `READY_TO_MERGE`, the CLI, `status` and `04-implementation.md` list those of landed work that nobody has answered. A finding is marked **may already be fixed** when code landed after the review.

If you want them handled, start a clean-up. It never starts by itself.

```bash
smartflows implement 01-my-feature --cleanup
```

- It needs `READY_TO_MERGE` and a non-empty list, and cannot be combined with `--wave`, `--subtask` or `--fresh`.
- It runs where the last build ran. If that does not match your configuration, pass the `--sandbox` that the message names. The printed command includes it.
- A builder, chosen like that of a fix for the last wave, fixes or rejects **every** listed finding. It may change the paths of all subtasks.
- Audit, hooks, checks and the answers are checked as for any build. It then lands on the branch, also when it changes no code.
- **Every clean-up is reviewed.** After it lands, the earlier gate and integration reviews of the last wave no longer count. The last wave's gate runs again with all integration passes, and the reviewer judges each answer. Checks that are still valid do not run again. A reopened finding returns to the list. A new `BLOCKER` or `MAJOR` finding leads to a normal wave fix.
- It uses the normal consent for local builds and asks before a large batch, like any build.

**If it stops before landing,** the branch has not moved and the task **stays `READY_TO_MERGE`**. The command exits with `0`, prints the merge command and a warning with the reason, and `status` keeps showing it. The next command is `implement <slug> --cleanup`, not `--resume`. With protected paths it is `ack-protected-paths <slug> --subtask W<N>` first. An earlier acceptance for `W<N>` does not cover a later change. A cancelled clean-up exits with `42`.

A clean-up cannot change the plan. If the builder reports a plan problem, no escalation is recorded and the run stops with `review-blocked`. The next `--cleanup` asks the builder to fix or reject that finding.

**If it stops after landing,** the task is paused like any wave, and `--resume` continues it. `status` then names the last verified commit, which can still be merged.

## Records

Records are written once and never changed. A new attempt adds a file. State is computed from these files and from git, so there is no progress marker that can go wrong.

```text
tasks/<slug>/
├── 04-implementation.md            # Summary for humans
└── data/04-implementation/
    ├── index.json                  # List of records, rebuilt when needed
    ├── runs/run-01.json            # Start of a run; run-01-end.json says why it ended
    ├── T01/build-01.json           # Also check-, review-, findings-ledger- and landing-NN.json
    ├── W0/…                        # Wave checks, integration reviews and fixes
    ├── escalations/E01.json
    └── decisions/D01.json          # What a human accepted or dismissed
```

Each landed commit carries the trailers `SmartFlows-Subtask`, `SmartFlows-Build` and, for subtasks, `SmartFlows-Spec`. They let an interrupted landing be recovered from git. The value of `SmartFlows-Subtask` is a scope: a subtask ID such as `T03`, or `W<N>` for a fix of wave N.

Full logs are in the gitignored `tasks/<slug>/.smartflows/logs/`. Unlanded work is kept in private git refs under `refs/smartflows/<slug>/`.

## Exit codes

| Code | `implement`, `run` | `check` |
|---|---|---|
| `0` | Ready to merge (`run` also when nothing is left to do) | Checks passed |
| `42` | Paused, cancelled, or the plan is invalidated | — |
| `1` | Refused, or an error | Checks failed, or an error |
| `130` | You stopped watching a run that `smartflows serve` continues | Same |

## Settings

All keys are under `implementation` in `smartflows.json`. The Settings page of the web UI edits them too.

| Key | Default | Purpose |
|---|---|---|
| `enabled` | `false`; `true` in `full-factory` and `quick-build` | Allows builds |
| `builder.agent` | `claude-opus` | Agent that builds |
| `builder.perWave`, `builder.perSubtask` | `{}` | Other builders for single waves or subtasks. A subtask beats a wave |
| `builder.autoRepairRounds` | `2` | Repairs per subtask and run |
| `checks` | `[]` | Commands that must pass for every subtask and wave |
| `finalChecks` | `[]` | Commands that must pass on the integrated result of the last wave. See [Final checks](#final-checks) |
| `worktreeSetupCmd` | `null` | Installs dependencies |
| `setup.timeoutMinutes` | `15` | Limit for the setup command |
| `setup.cacheKeyFiles` | `package.json`, `pnpm-lock.yaml` | Files that decide whether cached dependencies still fit |
| `setup.cachePaths` | `node_modules` | Folders to cache |
| `setup.lockfileCmd` | `null` | Updates the lockfile after a builder changed a key file |
| `codeReviewPasses`, `integrationReviewPasses` | Depends on the preset | Reviews per subtask and per wave |
| `integration.branchPrefix` | `smartflows/` | Start of the branch name |
| `integration.hotFiles` | Package manifests and lockfiles | Files that any subtask may change |
| `integration.reviewWaves` | `every`; `final` in `quick-build` | `every`, `final` or `multi-and-final`. See [which waves are reviewed](#which-waves-are-reviewed) |
| `sandbox.*` | — | See [Sandboxing](./sandboxing.md#settings) |

### Workflows

A [named workflow](./quickstart.md#named-workflows) may set `enabled`, `builder`, `checks`, `finalChecks`, `codeReviewPasses`, `integrationReviewPasses` and `integration.reviewWaves`. These stay **project-only**: `sandbox`, `setup`, `worktreeSetupCmd`, `integration.branchPrefix` and `integration.hotFiles`. A workflow, label or manifest can therefore never move a build to `local`, widen allowed hosts or change setup commands. The consent to build on this machine is unaffected.

**The workflow of a task cannot change after its implementation has started**, that is once any build record exists. If it is removed from `smartflows.json` after that, restore it there. A build that is already running finishes with its configuration, `stop`, details and diffs keep working, and the next step is refused. A changed `checks` list means earlier check results no longer count.

## Limits

- **Submodules** are empty folders in the copies, and subtasks cannot change them.
- **Git LFS** files are pointer files in the copies, not the real content.
- **In a sandbox**, Xcode and other macOS-only tools are not available, and checks have no network. Tools they need must be in the image or in the cached dependencies.
- **On this machine**, parallel subtasks share its ports and services. If your checks use a fixed port or one database, set `sandbox.maxConcurrent` to `1`.
