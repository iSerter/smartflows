# T03: GhCliTransport, FakeGhTransport, and repo coordinate resolution

- **Wave:** 1
- **Depends On:** `T02`, `T01`
- **Owned Paths:** `src/github/ghTransport.ts`, `src/github/ghTransport.test.ts`, `src/github/repoCoords.ts`, `src/github/repoCoords.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/github/ghTransport.test.ts src/github/repoCoords.test.ts`

---

## Goal
The single network seam (§3.3), plus a zero-network way to parse repo coordinates.

## `src/github/ghTransport.ts`
- **`GhCliTransport implements GhTransport`.** Constructor `{ ghBinary?='gh', env?, execFileImpl? }`. `execFileImpl` is injectable for tests.
- **`api(req, signal)`:**
  - Calls `execFile(gh, ['api','--include','--method',M,'-H','Accept: application/vnd.github+json','-H','X-GitHub-Api-Version: 2022-11-28', ...(etag?['-H',`If-None-Match: ${etag}`]:[]), path, ...(body?['--input','-']:[])])`.
  - Uses no shell, **never `--cache`** and never `--paginate`.
  - Writes `JSON.stringify(body)` to stdin when a body is present.
  - Passes `signal` to `execFile`. An abort raises `GhTransportError('aborted')`.
- **`parseIncludeOutput(stdout: string): GhResponse`** (exported, pure):
  - Parse the `HTTP/x.y NNN` status line and the headers up to the first blank line. Header names are lower-cased.
  - The body is the remainder, `JSON.parse`d when non-empty (304 gives `null`).
  - Parse `Link` into `{ next, last, ... }`.
  - Keep only these headers: `etag`, `link`, `x-ratelimit-*`, `retry-after`, `x-poll-interval`, `content-type`.
  - **Parse whatever the exit code is**, because `gh` exits non-zero on 304 and 4xx. Use stdout from the error object.
  - If there is no status line, throw `GhTransportError('parse')`. **Never** map unparseable output to 304.
- **`authStatus()`:**
  - `execFile(gh, ['auth','status','--hostname','github.com'])`.
  - `installed:false` on ENOENT. `ok` from the exit code. `account` parsed from the output (`Logged in to github.com account X` / `as X`).
  - Never call `gh auth token`.
- **Logging:** never log request bodies or anything beyond the kept headers.
- **`FakeGhTransport implements GhTransport`** (exported for tests):
  - An in-memory GitHub: issues, issue events, comments, pulls, and each authenticated login.
  - Route handlers for every endpoint used in §3.4–3.7: `GET /repos/{o}/{r}/issues/events`, `GET .../issues/comments?sort=created&direction=desc`, `GET/POST/PATCH/DELETE .../issues/comments/{id}`, `GET .../issues/{n}`, `GET .../issues/{n}/comments`, `GET .../issues/{n}/events`, `GET .../issues/events/{id}`, `GET/POST .../pulls`, `GET /repos/{o}/{r}` (default branch), `GET /user`.
  - ETag per collection URL. It changes on mutation, and a matching `If-None-Match` returns 304 with null json.
  - `per_page` pagination with a `Link rel=next`.
  - Records every request in `calls[]` with the exact path string.
  - Hooks: `failNext(status, headers)`, `setRateLimited()`, `setAuth(ok, login)`.
  - Seeding helpers: `addIssue`, `addLabelEvent`, `addComment`.

## `src/github/repoCoords.ts`
- `parseGithubRemoteUrl(url): RepoCoords | null` handles:
  - `git@github.com:o/r(.git)`
  - `ssh://git@github.com/o/r(.git)`
  - `https://github.com/o/r(.git)`
  - Non-github.com hosts return null.
- `resolveRepoCoords({ repoRoot, config })`: if `config.github.repo` is set, use it. Otherwise run `git -C repoRoot remote get-url <remote>` (no network). Throws a typed error when unresolvable.
- `resolveDefaultBranch(transport, coords, signal)`: `GET /repos/{o}/{r}` returns `default_branch`. The caller caches it in state.

## Tests
- **Parser:** 200 with ETag and Link; 304 with an empty body via the error path; 403/429 with rate-limit headers; garbage throws a parse error and is never a 304.
- **argv:** contains no `--cache`, `--paginate` or `shell` option (assert on the mock `execFileImpl` calls).
- **Fake:** an ETag round-trip gives 304, and pagination works.
- **`repoCoords`:** every URL form parses, and a gitlab host returns null.
