# Master Plan Review `M-R01` — APPROVED

- **Pass ID:** `sufficiency` · **Rubric:** `builtin:plan-sufficiency`
- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`)
- **Target Master SHA-256:** `0f568f15c26a`

## Summary

Approved `02-master-plan.md` on the sufficiency pass (`M-R01`). The plan is concrete across file layout, config/artifact schemas, git/sandbox isolation, concurrency/conflict rules, error handling, escalation/amend-mode split, GitHub milestone sync, and deterministic verification, with zero `BLOCKER` or `MAJOR` issues. All 10 spot-checked `adopted` entries from `data/02-ledger.json` are verified in substance under their cited headings.

## Rubric Checks

| Criterion | Passed | Notes |
|---|---|---|
| Data contracts, file paths, and schemas are concrete enough for deterministic task decomposition | PASS | All new module paths under `src/schemas/`, `src/engine/implementation/`, `src/sandbox/`, and `contrib/sandbox/`, plus all modified existing files, config schemas (`implementation.enabled`, raw vs effective slots, preset defaults), artifact layouts (`data/04-implementation/...`), `SandboxDriver`/`SandboxSession` interfaces, API endpoints, and wire types are specified without hand-waving. |
| Error handling, concurrency, and state-machine invariants are explicitly specified | PASS | Concurrency (short `task.lock`, per-slug landing mutex, `inFlight[]` lease, `RunQueue` provider slots, `sandbox.maxConcurrent`), exhaustive `CommandKind` conflict matrix, CAS branch landing with crash-recovery trailers, 16 typed pause reasons, bounded `autoRepairRounds` with duplicate-failure early stop, and cross-process `stop-implementation` are all concretely defined. |
| Security boundaries and host isolation are consistent and enforceable | PASS | Invariant 1 (host never executes builder-authored code) is applied consistently across setup, builders, repository hooks, checks, and reviewers; host git plumbing disables hooks/fsmonitor/attributes/ext-diff; guest gets synthetic single-commit repo; credentials are streamed into guest memory with env allowlisting; egress uses an allowlisting CONNECT proxy or networkless mode. |
| Verification strategy covers all deliverables and edge cases deterministically | PASS | Specifies a Slice 0 dependency spike with concrete fallbacks for every unproven external assumption, a 20-area zero-token test matrix using `FakeProvider` + fake driver + real temporary git repos, an opt-in `pnpm smoke:sandbox` live test, and a 3-wave acceptance run. |
| Ledger adoption spot-check confirms adopted findings appear in substance under their cited headings | PASS | Sampled 10 adopted entries across `S01-R01` and `S02-R01` (both `must_adopt` and `finding` entries); all cited headings match verbatim in `02-master-plan.md` and every item is implemented in full substance. |

## Adoption Spot-Checks

| Finding ID | Target Heading | Verified in Substance | Notes |
|---|---|---|---|
| `S01-R01-A01` | `### Git model: checkpoint refs, disposable build trees and CAS landing` | YES | Specifies private `refs/smartflows/<slug>/T01/build-01` checkpoints, disposable `0700` `~/.smartflows/work/<repoId>/<runId>/` trees materialized via private index (`git read-tree`/`git checkout-index`) without `git worktree add`, and owner-file-first creation. |
| `S01-R01-F01` | `### Git hook routing for commits, artifact sync and push` | YES | Separates repository vs global/system hook routing and defines all three paths: guest commits + host `git commit-tree`, async `GateSyncer` `commitTaskArtifacts()` once landings exist, and `pre-push` verification bound to the exact pushed SHA. |
| `S01-R01-F02` | `### Locks, badges and typed pause reasons` | YES | Defines `IMPLEMENTING` badge taking precedence over `RUNNING`, conditional `implement` stage in `LifecycleStageId` after `approved`, and explicit branches in `deriveNextAction()` and `deriveLifecycleStages()`. |
| `S01-R01-F03` | `### Tart Linux guest specifics` | YES | Specifies `tart-guest-agent` installation and `probe()` check, VirtioFS UID/GID remapping with archive-copy fallback, host-only networking to gateway-bound proxy with root-owned firewall (no `sudo`), and drop-all firewall for networkless phases. |
| `S02-R01-F01` | `### Git model: checkpoint refs, disposable build trees and CAS landing` | YES | Local mode advances `refs/heads/smartflows/<slug>` via CAS `git update-ref` with no persistent worktree, no worktree index entry, and no remote requirement, keeping `tasks/<slug>/` in the primary checkout. |
| `S02-R01-F03` | `### `PLAN_INVALIDATED` escalation and amend-mode split` | YES | Defines amend-mode `split` (including via `approve --split`) once any task has landed: decomposer returns only delta, engine splices landed/unchanged nodes byte-for-byte, and `validateAndNormalizeTaskGraph` gains `frozenTaskIds`. |
| `S02-R01-F04` | `### Guest runner and the host-side `SandboxedProvider`` | YES | Specifies bundled `guest/runner.ts` invoking `cli-agents` inside the sandbox over stdin/stdout paired with a host-side `SandboxedProvider` override in a run-specific `CliAgentRegistry`, validated in Slice 0. |
| `S02-R01-F08` | `### Credential bridge` | YES | Streams filtered credentials over stdin into memory-backed writable guest home with per-provider locations/filters (Claude Linux/macOS, Codex, OpenCode, Antigravity Slice 0), refresh-token stripping, and host+guest env allowlists. |
| `S02-R01-F10` | `### Exact diff audit with path classes and hot files` | YES | Adds the `Hot` path class for unowned files matching `integration.hotFiles` (defaulting to manifests/lockfiles only), flagged and landed serially with re-checks, plus split-prompt guidance not to claim hot files in `ownedPaths`. |
| `S02-R01-F11` | `### GitHub milestone sync` | YES | Adds awaited `onMilestone` -> `GateSyncer.syncMilestone()` ignoring only the calling `implement` lease under the shared landing mutex, `codeTreeSha` excluding `tasksDir`, ancestry-based landed checks, and implementation digest in `computeSyncFingerprint`. |

## Blocking Issues

_None._

## Non-Blocking Notes

- Under `tasks/<slug>/data/04-implementation/W0/...`, consider mirroring the explicit per-task filenames (`check-01.json`, `review-01.json`, `ledger-01.json`, `fix-01.json`, `landing-01.json`) and specifying whether wave-level fix commits use `SmartFlows-Wave` trailers analogous to `SmartFlows-Task` so Slice 1 schema authoring and Slice 4 crash recovery stay uniform.
- When implementing Slice 5, ensure `tsup.config.ts` adds the `sandbox/guest/runner` entry point alongside `index` and `cli/bin` and bundles/resolves `@iserter/cli-agents` cleanly inside the guest image.
- In `evaluateCommandConflict`, verify symmetry for `suggest`, `review-suggestion`, and `review-master` when `implement` is already in flight (the table lists `implement` as allowed alongside them, so the inverse cells should explicitly be `allow` in the exhaustive matrix).
