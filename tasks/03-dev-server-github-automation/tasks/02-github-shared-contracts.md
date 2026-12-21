# T02: Shared GitHub automation contracts: transport, state, triggers, alerts, wire types, git test fixtures

- **Wave:** 0 _(Wave-0 Shared Contracts)_
- **Depends On:** _None_
- **Owned Paths:** `src/github/types.ts`, `src/schemas/wireTypes.ts`, `src/schemas/wireTypes.test.ts`, `src/github/testing/gitFixtures.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/schemas/wireTypes.test.ts`

---

## Goal
Define every cross-module TypeScript and zod contract for M4A/M4B in one place, so the wave-1+ modules can be built in parallel against locked interfaces.

## `src/github/types.ts` (new; types and zod only, no runtime side effects)
- **Transport (§3.3):**
  - `GhMethod = 'GET'|'POST'|'PATCH'|'DELETE'`.
  - `GhRequest { method; path; etag?; body? }`.
  - `GhResponse { status; etag?; headers: Record<string,string>; json: unknown; link?: Record<string,string> }`.
  - `GhAuthStatus { installed; ok; account?; detail }`.
  - `interface GhTransport { api(req, signal?): Promise<GhResponse>; authStatus(): Promise<GhAuthStatus> }`.
  - `class GhTransportError extends Error { kind: 'spawn'|'parse'|'aborted' }`.
- **Repo coordinates:** `RepoCoords { owner; name; fullName }`.
- **State (§3.4), as zod schemas plus inferred types:**
  - `IssueStageSchema = z.enum(['queued','claimed','snapshotted','worktree-ready','task-created','running','paused','push-blocked','diverged','closed'])`.
  - `TriggerOutcomeSchema = z.enum(['queued','ingested','rejected-actor','rejected-author','not-a-trigger','duplicate-issue','lost-claim'])`.
  - `EndpointCursorSchema { etag?, lastId?: number, seededAt? }`.
  - `IssueRecordSchema { slug?: string, triggerId, actor, stage, queuedAt, queuedNoteCommentId?, claimCommentId?, prNumber?, statusCommentId?, prStatusCommentId?, lastSyncedFingerprint?, lastPingedBadge?, syncError?, githubPostingDisabled?: boolean }`.
  - `GithubStateSchema { version: z.literal(1), repo, instanceId, ghLogin?, defaultBranch?, endpoints: { issueEvents, issueComments }, processedTriggers: Record<string,{at, outcome}>, intakeTimestamps: string[], issues: Record<string /*issue number*/, IssueRecord> }`.
  - Export `PROCESSED_TRIGGERS_CAP = 5000`.
- **Triggers:**
  - `TriggerCandidate { triggerId: `label:${number}` | `comment:${number}`; kind: 'label'|'comment'; sourceId: number; issueNumber; actor; actorType; isPullRequest; createdAt }`.
  - `TriggerClassification { candidate; outcome: TriggerOutcome }`.
- **Worktree index (§3.2):**
  - `TaskWorktreeEntrySchema { slug, worktreeDir, branch, baseBranch, baseSha, issueNumber, createdAt, source: z.literal('github') }`.
  - `TaskWorktreeIndexSchema { version:1, entries: TaskWorktreeEntry[] }`.
- **Provenance:** `GithubIntakeProvenanceSchema { repo, issueNumber, issueUrl, triggerId, actor, author, capturedAt, titleSha256, bodySha256, baseBranch, baseSha }`. It must contain no host-local data.
- **Poller status:** `PollerState = 'disabled'|'standby'|'polling'|'backoff'|'auth-error'|'duplicate-repo'`, plus `GithubProjectStatus { projectId; state; reason?; repo?; lastPollAt?; nextPollAt?; queuedCount; backoffUntil? }`.
- **Trigger API:**
  - `TriggerRequest { projectId?; repoRoot?; issueNumber; commentId?; eventId?; triggerId? }`.
  - `TriggerResponse = { queued: true; slug?; deduplicated: boolean } | { rejected: 'actor'|'author'|'disabled'|'unattributable' }`.
  - CLI exit-code constants: `TRIGGER_EXIT = { OK:0, ERROR:1, OFFLINE:2, REJECTED:3 }`.

## `src/schemas/wireTypes.ts` (additive only)
- `DoctorAlertSeverity = 'critical'|'warning'|'info'`.
- `DoctorAlertSource = 'agent'|'github'|'server'|'automation'`.
- `DoctorAlert { id; severity; source; title; detail; remediation?; expiresAt? }`.
- `AlertsResponseWire { alerts: DoctorAlert[]; generatedAt; cached: boolean }`.
- `TaskOriginWire { kind:'github'; issueNumber; issueUrl; prUrl?; branch; syncState?: IssueStage; syncError? }`.
- Add an optional `origin?: TaskOriginWire` to the task summary and detail wire types wherever they are declared. If they live in `web/src/api.ts`, only export `TaskOriginWire` here; T19 adds the field on the web side.
- `GithubStatusWire` re-exports the shape of `GithubProjectStatus`. Keep it type-only, so web code can import it without pulling in node code.
- `alertSeverityRank(sev)`, a tiny pure helper used for sorting.

## `src/github/testing/gitFixtures.ts` (test helper, not exported from the package)
- `createPrimaryRepoWithBareRemote(tmpDir)`: `git init`, initial commit on `main`, `git init --bare remote.git`, `remote add origin`, `push -u origin main`. Returns `{ primary, bare, cleanup }`.
- `snapshotPrimaryState(primary)` returns `{ head, branch, porcelain, indexSha, stashList }`. It is used by the dirty-checkout safety tests.
- `makeDirty(primary)` creates a `feature-x` branch with staged, unstaged and untracked changes.

## Tests
Extend `src/schemas/wireTypes.test.ts`:
- `DoctorAlert` severity ordering via `alertSeverityRank`.
- `GithubStateSchema` parses a minimal state and rejects a wrong `version`.
- `TaskWorktreeIndexSchema` round-trips.
