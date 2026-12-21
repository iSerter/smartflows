# T11: Deployment docs, systemd unit template, RelayRunner example

- **Wave:** 1
- **Depends On:** `T01`, `T02`
- **Owned Paths:** `docs/dev-guide/github-automation.md`, `docs/dev-guide/dev-server-tailscale.md`, `contrib/systemd/smartflows-serve.service`, `contrib/relayrunner/smartflows-trigger.yml`, `README.md`, `docs/dev-guide/architecture.md`
- **Verification Commands:**
  - `test -f docs/dev-guide/github-automation.md && test -f docs/dev-guide/dev-server-tailscale.md && test -f contrib/systemd/smartflows-serve.service && test -f contrib/relayrunner/smartflows-trigger.yml`
  - `! grep -n 'ubuntu-latest' contrib/relayrunner/smartflows-trigger.yml`

---

## Goal
Deliver the documentation and template deliverables for M4A and M4B (§3.7, §3.8).

## `contrib/systemd/smartflows-serve.service`
A user unit template with placeholders `@NODE@`, `@SMARTFLOWS_CLI@`, `@REPO@` and `@PATH@`. These exact placeholder names are shared with T18's generator.
```
[Unit]
Description=SmartFlows dev server
After=network-online.target
[Service]
Type=simple
ExecStart=@NODE@ @SMARTFLOWS_CLI@ --repo @REPO@ serve
Environment=PATH=@PATH@
EnvironmentFile=-%h/.smartflows/env
UMask=0077
Restart=on-failure
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=30
[Install]
WantedBy=default.target
```
The unit contains no secrets.

## `contrib/relayrunner/smartflows-trigger.yml`
- Mark it clearly as an **illustrative** example: "verify RelayRunner keys upstream".
- `on: issues: [labeled]` and `issue_comment: [created]`.
- `runs-on: [self-hosted, smartflows]`, with a comment explaining RelayRunner routing (MacBook first, Linux second). **GitHub-hosted fallback is explicitly disabled. No `ubuntu-latest`.**
- The step runs `smartflows trigger --issue ${{ github.event.issue.number }}`, adding `--comment-id ${{ github.event.comment.id }}` for comments.
- Document the exit codes: 2 means retry on the next host, 3 means policy.

## `docs/dev-guide/github-automation.md`
Cover:
- The config reference, including every `github.*` field and its default.
- Safety rules and the ToS note: list only the subscription owner.
- Triggers: the label (actor from issue events) and the slash command (line start, outside code and quotes).
- Cold start: re-apply the label after enabling.
- The lifecycle: claim comment, worktree in `~/.smartflows/worktrees`, Draft PR at the first gate, status comment upsert, and pings on badge change.
- Hooks: `push-blocked` and running `pnpm install` in the worktree.
- `diverged`, plus cleanup via the Workbench "Remove worktree" action.
- Caps.
- Multi-host behaviour: `pollerHosts` and claim tie-breaking.
- **Choosing the poller or RelayRunner** per repo.
- `smartflows trigger` usage and exit codes.
- Non-goals: no GitHub-side gate commands, no webhooks.

## `docs/dev-guide/dev-server-tailscale.md`
Cover:
- Linux prerequisites and `loginctl enable-linger $USER`.
- `smartflows serve --print-systemd-unit > ~/.config/systemd/user/smartflows-serve.service`, then `systemctl --user daemon-reload && systemctl --user enable --now smartflows-serve`.
- `~/.smartflows/env` with `0600` permissions and an optional `GH_TOKEN`.
- **Option A:** bind to the Tailscale IP or MagicDNS name.
- **Option B (recommended):** bind to `127.0.0.1` and run `tailscale serve --bg --https=443 http://127.0.0.1:4317`.
- Adding `<machine>.<tailnet>.ts.net` to `server.allowedHosts`, and setting `github.workbenchBaseUrl`.
- The `0600` `server.token` and the `#token=` bootstrap.
- Headless sign-in for each CLI: `claude setup-token`, `$CODEX_HOME/auth.json` permissions, `agy login --no-browser`, `opencode auth list`, `gh auth login`.
- `journalctl --user -u smartflows-serve`.
- Doctor alerts.
- Never bind `0.0.0.0`.

## README / architecture
Add short sections linking to both guides, and a note that the feature is off by default.
