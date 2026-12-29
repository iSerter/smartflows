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

2. **Check your tools.** You need git 2.41 or later and signed-in CLIs of two **different** families, because an agent never reviews its own family's code. `smartflows doctor` shows what is missing.
3. **Agree to local builds**, or choose a sandbox. The first `implement` of a project explains what a build on your machine means and asks once. Tasks from GitHub issues ask each time. For Docker or Tart, see [Use a sandbox](./sandboxing.md#use-a-sandbox).
4. **Commit your work.** A build starts from the committed `HEAD`. Uncommitted changes are not part of it, and SmartFlows warns if a subtask owns such a file.

## Workflow

```bash
smartflows approve 01-my-feature --split   # human approval, then the task graph
smartflows implement 01-my-feature         # build everything
smartflows status 01-my-feature            # progress, pause reason, next command
smartflows check 01-my-feature             # run the checks again, without AI
smartflows stop 01-my-feature              # stop after the current step
```

`implement` first shows how many agent runs it may need and asks before a large batch. The Wave Board in the web UI offers the same actions.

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
| Wave gate | Yes | Checks on the combined code, then `integrationReviewPasses` |

When a gate fails, the builder gets the output and tries again, up to `builder.autoRepairRounds` times per subtask and run. If the same failure comes twice in a row, the subtask pauses early.

**Path classes**

| Class | Paths | Result |
|---|---|---|
| Forbidden | The tasks folder, `.git`, submodules, symlinks that leave the repository | Always refused |
| Protected | `.github/workflows/**`, `.husky/**`, `.claude/**`, `.codex/**`, `.mcp.json`, `opencode.json`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.gitattributes`, `smartflows.json`, tracked hook folders | The subtask must own the path, and you must accept it |
| Owned | The subtask's `ownedPaths` | Allowed |
| Hot | `integration.hotFiles`, by default package manifests and lockfiles | Allowed, but listed |
| Out of scope | Everything else | Sent back to the builder, then paused |

If two subtasks changed the same hot file, the second is merged onto the first and all its gates run again. A real conflict pauses.

## When it pauses

`implement` exits with `42` and prints the reason, the evidence and the next command. `status` shows them again.

| Reason | Meaning | What to do |
|---|---|---|
| `checks-failed` | Checks still fail after all repair rounds | Read the evidence, then `--resume`, with `--note` to guide the builder |
| `scope-violation` | The subtask changes files that it may not change | `--resume` with a note, or change `ownedPaths` through the plan |
| `protected-path` | The subtask changes protected files | Read the diff. To accept: `ack-protected-paths <slug> --subtask T03` |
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

For tasks from GitHub, the pull request is kept up to date and stays a draft. See [GitHub automation](./github-automation.md#implementation).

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
| `worktreeSetupCmd` | `null` | Installs dependencies |
| `setup.timeoutMinutes` | `15` | Limit for the setup command |
| `setup.cacheKeyFiles` | `package.json`, `pnpm-lock.yaml` | Files that decide whether cached dependencies still fit |
| `setup.cachePaths` | `node_modules` | Folders to cache |
| `setup.lockfileCmd` | `null` | Updates the lockfile after a builder changed a key file |
| `codeReviewPasses`, `integrationReviewPasses` | Depends on the preset | Reviews per subtask and per wave |
| `integration.branchPrefix` | `smartflows/` | Start of the branch name |
| `integration.hotFiles` | Package manifests and lockfiles | Files that any subtask may change |
| `integration.reviewWaves` | `every`; `final` in `quick-build` | `final` reviews only the last wave. Checks always run |
| `sandbox.*` | — | See [Sandboxing](./sandboxing.md#settings) |

### Workflows

A [named workflow](./quickstart.md#named-workflows) may set `enabled`, `builder`, `checks`, `codeReviewPasses`, `integrationReviewPasses` and `integration.reviewWaves`. These stay **project-only**: `sandbox`, `setup`, `worktreeSetupCmd`, `integration.branchPrefix` and `integration.hotFiles`. A workflow, label or manifest can therefore never move a build to `local`, widen allowed hosts or change setup commands. The consent to build on this machine is unaffected.

**The workflow of a task cannot change after its implementation has started**, that is once any build record exists. If it is removed from `smartflows.json` after that, restore it there. A build that is already running finishes with its configuration, `stop`, details and diffs keep working, and the next step is refused. A changed `checks` list means earlier check results no longer count.

## Limits

- **Submodules** are empty folders in the copies, and subtasks cannot change them.
- **Git LFS** files are pointer files in the copies, not the real content.
- **In a sandbox**, Xcode and other macOS-only tools are not available, and checks have no network. Tools they need must be in the image or in the cached dependencies.
- **On this machine**, parallel subtasks share its ports and services. If your checks use a fixed port or one database, set `sandbox.maxConcurrent` to `1`.
