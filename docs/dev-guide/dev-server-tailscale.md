# Always-On Linux Dev Server & Tailscale Guide

This guide covers running `smartflows serve` unattended on a headless Linux box under user `systemd` and accessing the Planning Workbench securely over Tailscale HTTPS.

---

## 1. Linux Prerequisites & User Linger

Enable systemd user lingering so `smartflows-serve.service` stays running after SSH logout and starts on boot:

```bash
sudo loginctl enable-linger "$USER"
```

Verify lingering and headless environment signals anytime with:

```bash
smartflows doctor
```

---

## 2. Generate & Enable the User `systemd` Unit

SmartFlows prints a ready-to-use user unit resolved from your current Node binary, CLI path, repository root, and `PATH` (handling `nvm`, `volta`, and Homebrew paths automatically):

```bash
mkdir -p ~/.config/systemd/user
smartflows --repo /path/to/your-repo serve --print-systemd-unit \
  > ~/.config/systemd/user/smartflows-serve.service

systemctl --user daemon-reload
systemctl --user enable --now smartflows-serve.service
```

Inspect logs with:

```bash
journalctl --user -u smartflows-serve -f
```

### Optional Environment File (`~/.smartflows/env`)

The unit loads `EnvironmentFile=-%h/.smartflows/env` if present. Keep it strictly private (`0600`):

```bash
install -m 600 /dev/null ~/.smartflows/env
# Optional: supply GH_TOKEN if not using `gh auth login` keyring on a headless server
# echo 'GH_TOKEN=github_pat_...' >> ~/.smartflows/env
```

Never place tokens inside `smartflows.json` or the `.service` unit file.

---

## 3. Tailscale Networking (Never Bind `0.0.0.0`)

> **Warning:** Never bind `server.host` to `0.0.0.0` or a public interface. `smartflows doctor` raises a critical alert for any bind host outside loopback (`127.0.0.1` / `::1`) and Tailscale ranges (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`, `*.ts.net`).

### Option B (Recommended): Loopback + `tailscale serve` HTTPS

1. Keep `server.host` at `127.0.0.1` (default) and port `4317`.
2. Add your MagicDNS hostname to `server.allowedHosts` in `smartflows.json`:
   ```json
   {
     "server": {
       "host": "127.0.0.1",
       "port": 4317,
       "allowedHosts": ["devbox.your-tailnet.ts.net"]
     },
     "github": {
       "workbenchBaseUrl": "https://devbox.your-tailnet.ts.net"
     }
   }
   ```
3. Expose localhost over tailnet-only HTTPS:
   ```bash
   tailscale serve --bg --https=443 http://127.0.0.1:4317
   ```
   Because `tailscale serve` connects from loopback with `X-Forwarded-Proto: https`, SmartFlows automatically adds the `Secure` attribute to `sf_session` cookies alongside `HttpOnly; SameSite=Strict`.

### Option A: Direct Tailscale IP or MagicDNS Bind

Alternatively, set `server.host` to your Tailscale IP (e.g. `100.x.y.z`) or MagicDNS hostname and include it in `server.allowedHosts`.

---

## 4. Browser Bootstrap (`server.token`)

SmartFlows stores a `0600` bootstrap token at `~/.smartflows/server.token`. Open the Workbench on your laptop or phone by appending `#token=<token>` once:

```text
https://devbox.your-tailnet.ts.net/#token=<contents-of-~/.smartflows/server.token>
```

The `#token=` fragment is exchanged via `POST /api/session` for an `HttpOnly; SameSite=Strict; Secure` session cookie and stripped from the URL bar. Never share or commit `#token=` URLs.

---

## 5. Headless CLI Authentication

Sign in each vendor CLI over your personal subscription without needing a desktop browser on the server:

- **Claude Code:** `claude setup-token`
- **Codex:** Authenticate locally or copy `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`) and lock permissions:
  ```bash
  chmod 600 "${CODEX_HOME:-$HOME/.codex}/auth.json"
  ```
- **Antigravity:** `agy login --no-browser`
- **OpenCode:** `opencode auth list`
- **GitHub CLI (`gh`, only when `github.enabled: true`):** `gh auth login` (or `GH_TOKEN` in `0600` `~/.smartflows/env`)

---

## 6. Monitoring & Doctor Alerts

- `smartflows doctor` and the Web UI **Home → System health** strip surface structured alerts (`critical`, `warning`, `info`) for:
  - Agent subscription logins expiring within 7 days (warning) or 24 hours / expired (critical).
  - Missing agent binaries on systemd's `PATH`.
  - Unauthenticated or missing `gh` when GitHub automation is enabled.
  - Unsafe bind hosts, empty `pollerHosts`, or live automation errors (`push-blocked`, `diverged`, `poll-gap`, `auth-error`).
