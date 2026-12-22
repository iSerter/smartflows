# Tart sandbox image

Runs builders, checks, hooks and reviewers in a disposable Linux VM on a Mac. It uses the same toolchain script and CLI wrappers as the [Docker image](docker-README.md).

**Status: not yet run on a real Tart installation.** The driver and recipe were written from Tart's documentation and source code. See [Not confirmed](#not-confirmed) before you rely on them. The Docker backend is the fallback.

| File | Purpose |
|---|---|
| `tart/smartflows.pkr.hcl` | Packer template for the image. |
| `tart/provision.sh` | Runs in the VM during the build. Installs everything and removes the login. |
| `tart/session-start.sh` | Runs as root once per session. Sets up the firewall, user and mounts. |
| `install-toolchain.sh`, `bin/` | Shared with Docker. |

## Requirements

- macOS 26 or later. Tart's host-only network (`--net-host`) needs it.
- Tart 2.40.1 or later. Older releases ran `--net-host` through a helper with root rights.
- Packer, to build the image.
- SmartFlows must run as a normal user.
- `tart` must be able to start VMs in your session. On a Mac without a screen, the login keychain must exist and be unlocked (see Tart's FAQ).
- If the macOS firewall is on, it must allow incoming connections to `node`. Otherwise phases with a network are refused.

## Build

From the root of the package:

```bash
packer init contrib/sandbox/tart/smartflows.pkr.hcl
packer build contrib/sandbox/tart/smartflows.pkr.hcl
```

The result is a local VM named `smartflows-sandbox-1`. The number is the guest protocol version. When it changes, build the image again. To replace an image, run `tart delete smartflows-sandbox-1` first.

The build starts from `ghcr.io/cirruslabs/debian:trixie`, whose login is public (`admin`/`admin`). The last step deletes that user, `sudo`, the SSH host keys and the SSH service start, then powers the VM off. Packer may report that its own shutdown command failed. That is expected.

The image holds no login for any agent. Logins arrive over stdin for one run and are written to memory only.

## Use another image

Set its name as `implementation.sandbox.image`. SmartFlows never downloads images by itself, so run `tart pull` first for a remote one. The image must be stopped, and its name must not start with `sf-`.

To add tools, run a copy of the image, change it with `tart exec`, which runs as root, and stop it:

```bash
tart clone smartflows-sandbox-1 my-sandbox
tart run my-sandbox --no-graphics &
tart exec my-sandbox sh -c 'apt-get update && apt-get install -y postgresql-client'
tart exec my-sandbox sh -c 'head -c 32 /dev/urandom | sha256sum | cut -d " " -f 1 > /opt/smartflows/image-id'
tart stop my-sandbox
```

The second `exec` gives the image a new ID. Tart has no digest for local images, so SmartFlows uses this ID in its records and to decide whether cached dependencies still fit.

**macOS guests** are possible with Tart but untested, and there is no recipe for them. Such an image needs its own `/opt/smartflows/session-start.sh` with the same arguments, checks and last line, a guest agent that runs as root, and replacements for the Linux commands that the driver calls (`ip`, `prlimit`, `setpriv` and `/proc/vmstat`).

## How a session runs

1. SmartFlows writes an owner record, clones the image to a name that starts with `sf-`, and sets its CPU and memory limits. The image itself is never started or changed.
2. The VM starts without a window, on a host-only network. It shares only the build tree, the read-only context folders and the folder with the guest runner. The build tree is read-only in reviews.
3. For phases with allowed hosts, SmartFlows starts a proxy on the host. It listens only on the host's address in the VM's own network, on a free port.
4. `session-start.sh` sets the firewall first. It then gives `builder` your user and group ID, puts `/home/builder`, `/tmp` and `/var/tmp` in memory, mounts the shared folders, and tests all of this as `builder`. If any test fails, the VM is deleted and the phase does not run.
5. Commands run through `tart exec` as `builder`, without capabilities and with `no_new_privs`.
6. When the session ends, times out, is cancelled or runs out of memory, the VM is stopped and deleted.

| Phase | Firewall in the guest |
|---|---|
| No allowed hosts | No proxy starts. Only loopback works, and the network device is off. |
| Allowed hosts | Only TCP to the proxy's address and port. The proxy allows HTTPS to the listed hosts. |

IPv6 is off except on loopback. There is no DNS in the guest.

If SmartFlows crashes, the VM powers itself off after the session's time limit. The next `serve` or `doctor` deletes it. To look for leftovers:

```bash
tart list --source local
```

## Check of the guest agent

`tart exec` needs `tart-guest-agent` in the guest. SmartFlows can only see that it works by starting a VM, so the first readiness check of each SmartFlows process clones the image, starts it and deletes it. This takes some seconds.

## Shared folders

macOS performs all access to shared folders as the user who runs Tart, so files that the guest writes belong to you. Inside the guest, `builder` gets your user ID, so tools such as git accept the files.

If a guest reports another owner, the phase is refused. SmartFlows does not copy the tree to the guest's disk instead.

## Not confirmed

Command names and options were checked against Tart 2.41 and guest agent 0.16.0 source code. The following needs a test on a real host:

- That the Packer build finishes, including the removal of the login while Packer is still connected.
- That the host's end of a `--net-host` network is an interface named `bridge<number>` with an address in the guest's subnet. SmartFlows refuses to start the proxy if it does not find exactly one.
- That the guest gets its address over DHCP in this mode, and keeps working after `session-start.sh` makes it static.
- That macOS lets the guest connect to the proxy without a prompt.
- Which owner the guest sees on shared folders. Developer forum posts say it is the user who asks.
- That output of `tart exec` streams without delay and that its exit code and stdin behave as documented.
- That a stopped or killed `tart run` always releases the VM for deletion.
- That each vendor CLI works in this guest.
