#!/bin/sh
# Turns a Debian Tart VM into the SmartFlows sandbox image. smartflows.pkr.hcl uploads
# this script with its neighbours and runs it through sudo as the last build step. It removes
# the login that ran it and powers the VM off, so nothing can run after it.
set -eu

# The checksums come from the release's checksums file, so change all three together.
AGENT_VERSION=0.16.0
AGENT_SHA256_ARM64=c95d17d307b93e39f985e99cff447c649681bda03d444eaccf5048edda7fe4df
AGENT_SHA256_AMD64=293b506c4fb5da1ed97ce697f350ecbd820b8ae10ad2acfe38afaf5485ecd1bb

PREFIX=/opt/smartflows
SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
BUILD_USER="${SUDO_USER:-}"

fail() {
  echo "provision: $*" >&2
  exit 1
}

[ "$(id -u)" = 0 ] || fail 'run this script as root'
# It would lock the owner out of a real machine.
[ "${1:-}" = --disposable-vm ] || fail 'pass --disposable-vm to confirm that this is one'
for file in install-toolchain.sh session-start.sh bin/vendor-cli.sh; do
  [ -f "$SCRIPT_DIR/$file" ] || fail "missing $SCRIPT_DIR/$file"
done

case "$(uname -m)" in
  aarch64) arch=arm64 sha256=$AGENT_SHA256_ARM64 ;;
  x86_64) arch=amd64 sha256=$AGENT_SHA256_AMD64 ;;
  *) fail "unsupported architecture $(uname -m)" ;;
esac

export DEBIAN_FRONTEND=noninteractive
sh "$SCRIPT_DIR/install-toolchain.sh"
apt-get update
apt-get install -y --no-install-recommends iproute2 kmod nftables procps util-linux

# ── Guest agent ─────────────────────────────────────────────────────────────

package="tart-guest-agent_${AGENT_VERSION}_linux_$arch.deb"
curl -fsSL -o "$SCRIPT_DIR/$package" \
  "https://github.com/cirruslabs/tart-guest-agent/releases/download/v$AGENT_VERSION/$package"
echo "$sha256  $SCRIPT_DIR/$package" | sha256sum -c -
dpkg -i "$SCRIPT_DIR/$package"
# The package runs it as `admin`. As root it can prepare a session; the driver drops all
# rights again for every other command.
mkdir -p /etc/systemd/system/tart-guest-agent.service.d
cat >/etc/systemd/system/tart-guest-agent.service.d/smartflows.conf <<'UNIT'
[Service]
User=root
Restart=always
UNIT
systemctl daemon-reload
systemctl enable tart-guest-agent.service
# Keeps the agent out of reach of programs in the guest.
echo 'install vsock_loopback /bin/false' >/etc/modprobe.d/smartflows.conf

# ── Session script and user ─────────────────────────────────────────────────

id builder >/dev/null 2>&1 ||
  useradd --user-group --home-dir /home/builder --create-home --shell /bin/bash builder
passwd --lock builder
install -o root -g root -m 0755 "$SCRIPT_DIR/session-start.sh" "$PREFIX/session-start.sh"
mkdir -p "$PREFIX/runtime" /workspace /context
# Names this build in SmartFlows' records and dependency caches.
head -c 32 /dev/urandom | sha256sum | cut -d ' ' -f 1 >"$PREFIX/image-id"
chmod 0644 "$PREFIX/image-id"

# ── Network ─────────────────────────────────────────────────────────────────

mkdir -p /etc/cloud /etc/systemd/network
touch /etc/cloud/cloud-init.disabled
rm -f /etc/netplan/*.yaml
cat >/etc/systemd/network/10-smartflows.network <<'NETWORK'
[Match]
Name=en*

[Link]
RequiredForOnline=no

[Network]
DHCP=ipv4
LinkLocalAddressing=no
IPv6AcceptRA=no

[DHCPv4]
ClientIdentifier=mac
NETWORK
systemctl enable systemd-networkd.service

# ── Remove every way in and every leftover ──────────────────────────────────

for unit in ssh.service ssh.socket; do
  systemctl disable "$unit" 2>/dev/null || :
done
rm -f /etc/ssh/ssh_host_*
passwd --lock root
SUDO_FORCE_REMOVE=yes apt-get purge -y sudo
rm -rf /etc/sudoers /etc/sudoers.d
apt-get clean
rm -rf /var/lib/apt/lists/* /root/.npm /root/.cache /root/.ssh /root/.bash_history
case "$BUILD_USER" in
  '' | root | builder) ;;
  *) userdel --force --remove "$BUILD_USER" || fail "could not remove the user $BUILD_USER" ;;
esac
journalctl --rotate --vacuum-time=1s >/dev/null 2>&1 || :

# Later, so that Packer still receives the result of this script.
systemd-run --quiet --on-active=10 systemctl poweroff
rm -rf "$SCRIPT_DIR"
echo 'The image is ready. The VM powers off in 10 seconds.'
