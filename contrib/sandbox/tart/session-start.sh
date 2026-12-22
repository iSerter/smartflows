#!/bin/sh
# Installed in the Tart guest as /opt/smartflows/session-start.sh. The SmartFlows driver
# runs it as root, once, before any project code:
#
#   session-start.sh info
#   session-start.sh start uid=<n> gid=<n> memory=<mb> lifetime=<s> tree=rw|ro
#     [context=<name>]... [iface=<name> address=<ip/prefix> proxy=<ip:port>]
#
# Without `proxy=`, nothing but loopback works. The last line of output is the driver's
# only proof of success, so print it only after every check. Never pass a secret here.
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH

# The guest protocol version (src/sandbox/protocol.ts).
VERSION=1
PREFIX=/opt/smartflows

fail() {
  echo "session-start: $*" >&2
  exit 1
}

number() {
  case "$2" in
    '' | 0* | *[!0-9]*) fail "invalid $1" ;;
  esac
}

finish() {
  image=$(cat "$PREFIX/image-id")
  echo "smartflows-guest $VERSION $1 image=$image arch=$(uname -m)"
  exit 0
}

[ "$(id -u)" = 0 ] || fail 'run this script as root'
for tool in nft ip setpriv prlimit python3 node git systemd-run; do
  PATH="$PATH:/usr/local/bin" command -v "$tool" >/dev/null || fail "$tool is missing"
done

mode=${1:-}
[ $# -eq 0 ] || shift
case "$mode" in
  info) finish info ;;
  start) ;;
  *) fail 'expected info or start' ;;
esac

uid='' gid='' memory='' lifetime='' tree='' contexts='' iface='' address='' proxy=''
for arg in "$@"; do
  value=${arg#*=}
  case "$arg" in
    uid=*) uid=$value ;;
    gid=*) gid=$value ;;
    memory=*) memory=$value ;;
    lifetime=*) lifetime=$value ;;
    tree=*) tree=$value ;;
    context=*)
      case "$value" in '' | *[!a-z0-9-]*) fail 'invalid context' ;; esac
      contexts="$contexts $value"
      ;;
    iface=*) iface=$value ;;
    address=*) address=$value ;;
    proxy=*) proxy=$value ;;
    *) fail 'unknown argument' ;;
  esac
done
number uid "$uid"
number gid "$gid"
number memory "$memory"
number lifetime "$lifetime"
case "$tree" in rw | ro) ;; *) fail 'invalid tree' ;; esac

proxy_ip='' proxy_port='' accept_out='' accept_in=''
if [ -n "$proxy" ]; then
  proxy_ip=${proxy%:*}
  proxy_port=${proxy##*:}
  case "$proxy_ip" in '' | *[!0-9.]*) fail 'invalid proxy address' ;; esac
  number 'proxy port' "$proxy_port"
  case "$iface" in '' | lo | *[!A-Za-z0-9._-]*) fail 'invalid interface' ;; esac
  case "$address" in '' | *[!0-9./]*) fail 'invalid address' ;; esac
  accept_out="ip daddr $proxy_ip tcp dport $proxy_port accept"
  accept_in="ip saddr $proxy_ip tcp sport $proxy_port ct state established accept"
fi

mkdir /run/smartflows 2>/dev/null || fail 'this guest was already started'

# ── Firewall, before anything else ──────────────────────────────────────────

nft -f - <<RULES
flush ruleset
table inet smartflows {
  chain input {
    type filter hook input priority 0; policy drop;
    iif "lo" accept
    $accept_in
  }
  chain forward {
    type filter hook forward priority 0; policy drop;
  }
  chain output {
    type filter hook output priority 0; policy drop;
    oif "lo" accept
    $accept_out
  }
}
RULES

if [ -d /proc/sys/net/ipv6 ]; then
  sysctl -qw net.ipv6.conf.default.disable_ipv6=1 net.ipv6.conf.all.disable_ipv6=1
  sysctl -qw net.ipv6.conf.lo.disable_ipv6=0
fi
# A user namespace would let builder reach kernel network code with full rights in it.
sysctl -qw user.max_user_namespaces=0

# The firewall blocks lease renewals, so the address becomes static.
systemctl stop systemd-networkd.socket systemd-networkd.service 2>/dev/null || :
for device in /sys/class/net/*; do
  device=${device##*/}
  if [ -n "$proxy" ] && [ "$device" = "$iface" ]; then
    ip -4 addr flush dev "$device"
    ip link set dev "$device" up
    ip -4 addr add "$address" dev "$device"
  elif [ "$device" != lo ]; then
    ip link set dev "$device" down
  fi
done

# The guest agent runs commands as root for whoever reaches it over vsock.
modprobe -r vsock_loopback 2>/dev/null || :
[ ! -e /sys/module/vsock_loopback ] || fail 'the guest agent could be reached from inside the guest'

# ── User, memory and mounts ─────────────────────────────────────────────────

groupmod --non-unique --gid "$gid" builder
usermod --non-unique --uid "$uid" --gid "$gid" builder
# macOS group numbers have other meanings here. One that owns disks would open the guest.
[ -z "$(find /dev -type b -gid "$gid")" ] || fail "group $gid owns disks in this guest"

# Logins are kept in memory only.
swapoff -a

memory_fs() {
  size=$((memory / $2))
  [ "$size" -ge 64 ] || size=64
  mkdir -p "$1"
  mount -t tmpfs -o "nosuid,nodev,mode=$3,uid=$uid,gid=$gid,size=${size}m" tmpfs "$1"
}
memory_fs /home/builder 2 0700
memory_fs /tmp 4 1777
memory_fs /var/tmp 8 1777

shared() {
  mkdir -p "$2"
  mount -t virtiofs -o "nosuid,nodev,$3" "$1" "$2"
}
shared workspace /workspace "$tree"
shared runtime "$PREFIX/runtime" ro
index=0
for name in $contexts; do
  shared "context$index" "/context/$name" ro
  index=$((index + 1))
done

systemd-run --quiet --on-active="$lifetime" systemctl poweroff

# ── Checks, as the unprivileged user ────────────────────────────────────────

as_builder() {
  setpriv --reuid="$uid" --regid="$gid" --clear-groups --inh-caps=-all --ambient-caps=-all \
    --bounding-set=-all --no-new-privs "$@"
}

# Without --no-new-privs, so that this finds a sudo rule instead of hiding it.
if setpriv --reuid="$uid" --regid="$gid" --init-groups sudo -n true >/dev/null 2>&1; then
  fail 'builder can use sudo'
fi
if as_builder nft flush ruleset >/dev/null 2>&1; then
  fail 'builder can change the firewall'
fi

# The framework reports files as owned by whoever asks, or by the host user. Ask as builder,
# and retry because the kernel may still remember the answer that root got while mounting.
tries=5
until [ "$(as_builder stat -c %u /workspace)" = "$uid" ]; do
  tries=$((tries - 1))
  [ "$tries" -gt 0 ] || fail 'the build tree does not belong to builder'
  sleep 1
done
if [ "$tree" = rw ]; then
  as_builder test -w /workspace || fail 'builder cannot write to the build tree'
else
  case "$(findmnt -n -o OPTIONS /workspace)" in
    ro | ro,*) ;;
    *) fail 'the build tree is not read-only' ;;
  esac
fi

[ "$(nft list tables)" = 'table inet smartflows' ] || fail 'unexpected firewall tables'
[ "$(nft list table inet smartflows | grep -c 'policy drop;')" = 3 ] ||
  fail 'the firewall is not active'

as_builder python3 -I - "$proxy_ip" "$proxy_port" <<'PYTHON' || fail 'the firewall could not be confirmed'
import socket
import sys

proxy_ip, proxy_port = sys.argv[1:]


def leaks_udp(family, target):
    # A packet that the firewall drops makes the call fail at once.
    try:
        with socket.socket(family, socket.SOCK_DGRAM) as s:
            s.sendto(b"x", target)
    except OSError:
        return False
    return True


def leaks_tcp(target):
    try:
        with socket.create_connection(target, 1):
            return True
    except ConnectionRefusedError:
        return True
    except OSError:
        return False


udp = [(socket.AF_INET, ("192.0.2.1", 53)), (socket.AF_INET6, ("2001:db8::1", 53))]
for index, name in socket.if_nameindex():
    if name != "lo":
        udp.append((socket.AF_INET6, ("ff02::1", 53, 0, index)))
tcp = [("192.0.2.1", 443)]
if proxy_ip:
    udp.append((socket.AF_INET, (proxy_ip, 53)))
    tcp.append((proxy_ip, 22 if proxy_port != "22" else 23))

for family, target in udp:
    if leaks_udp(family, target):
        sys.exit(f"UDP to {target[0]} is not blocked")
for target in tcp:
    if leaks_tcp(target):
        sys.exit(f"TCP to {target[0]}:{target[1]} is not blocked")
if proxy_ip:
    try:
        socket.create_connection((proxy_ip, int(proxy_port)), 5).close()
    except OSError as err:
        sys.exit(f"the egress proxy cannot be reached: {err}")
PYTHON

if [ -n "$proxy" ]; then finish proxy; else finish none; fi
