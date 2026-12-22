#!/bin/sh
# Installs the SmartFlows guest toolchain on Debian or Ubuntu. Shared by the Docker image
# and the Tart Linux guest. Run it as root from any directory; `bin/` must sit next to it.
# It never needs, reads or stores a login.
set -eu

# Every value can be overridden from the environment.
PREFIX="${SMARTFLOWS_PREFIX:-/opt/smartflows}"
# Used only when no Node 22 or later is installed yet, as in a plain Tart guest.
NODE_INSTALL_VERSION="${NODE_INSTALL_VERSION:-22.24.0}"
# 11 or later: the pnpm wrapper relies on `pmOnFail`.
PNPM_VERSION="${PNPM_VERSION:-12.30.1}"
# An empty value leaves that CLI out.
CLAUDE_CODE_VERSION="${CLAUDE_CODE_VERSION-2.1.355}"
CODEX_VERSION="${CODEX_VERSION-0.179.0}"
# 2 or later: cli-agents uses its arguments. The older `opencode-ai` package ends at 1.x.
OPENCODE_VERSION="${OPENCODE_VERSION-2.6.6}"
# The build number is part of the download path. Both checksums come from the vendor's
# release manifest, so change all four together.
AGY_VERSION="${AGY_VERSION-1.6.2}"
AGY_BUILD="${AGY_BUILD:-5702762789470208}"
AGY_SHA512_ARM64="${AGY_SHA512_ARM64:-5c5bdf9015fb5df32726e4e79d87ff19739288135281958f8c79291e2b14421283a454c3933600cc11dc0e4bc905bc62103d09df5b53046604afea968a35d05d}"
AGY_SHA512_X64="${AGY_SHA512_X64:-97ce6d696c04f8cc871a92097c043e0f9d092298963a7ec2af8d9b5f72d83dc2b62ebb067fbf2ab8d4d06bbabb91408504dbfd24f93f557fd39d40088cdae971}"

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
VENDOR="$PREFIX/vendor"

fail() {
  echo "install-toolchain: $*" >&2
  exit 1
}

[ "$(id -u)" = 0 ] || fail 'run this script as root'
command -v apt-get >/dev/null 2>&1 || fail 'only Debian and Ubuntu are supported'
[ -f "$SCRIPT_DIR/bin/vendor-cli.sh" ] || fail "missing $SCRIPT_DIR/bin/vendor-cli.sh"

case "$(uname -m)" in
  aarch64 | arm64) ARCH=arm64 ;;
  x86_64 | amd64) ARCH=x64 ;;
  *) fail "unsupported architecture $(uname -m)" ;;
esac

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates curl g++ git make procps python3 ripgrep xz-utils
rm -rf /var/lib/apt/lists/*

node_major() {
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

if [ "$(node_major)" -lt 22 ]; then
  name="node-v$NODE_INSTALL_VERSION-linux-$ARCH.tar.xz"
  base="https://nodejs.org/dist/v$NODE_INSTALL_VERSION"
  curl -fsSL -o "$WORK/$name" "$base/$name"
  curl -fsSL -o "$WORK/SHASUMS256.txt" "$base/SHASUMS256.txt"
  grep " $name\$" "$WORK/SHASUMS256.txt" >"$WORK/node.sha256" || fail "no checksum for $name"
  (cd "$WORK" && sha256sum -c node.sha256)
  tar -xJf "$WORK/$name" -C /usr/local --strip-components=1 --no-same-owner
  hash -r
  [ "$(node_major)" -ge 22 ] || fail 'the Node installation does not work'
fi

mkdir -p "$PREFIX/bin" "$VENDOR/bin"

# npm verifies each package against the registry's integrity hash.
install_npm() {
  npm install --global --prefix "$VENDOR" --cache "$WORK/npm" --no-audit --no-fund "$1"
}

# Usage: install_wrapper <name> <template>. Installs nothing unless the CLI really works,
# because cli-agents takes any file of that name on PATH for an installed CLI.
install_wrapper() {
  real="$VENDOR/bin/$1"
  [ -x "$real" ] || fail "$1 was not installed at $real"
  HOME="$WORK" "$real" --version || fail "$1 does not start"
  sed "s|@REAL_CLI@|$real|" "$SCRIPT_DIR/bin/$2" >"$PREFIX/bin/$1"
  chmod 0755 "$PREFIX/bin/$1"
}

install_npm "pnpm@$PNPM_VERSION"
install_wrapper pnpm pnpm.sh

if [ -n "$CLAUDE_CODE_VERSION" ]; then
  install_npm "@anthropic-ai/claude-code@$CLAUDE_CODE_VERSION"
  install_wrapper claude vendor-cli.sh
fi
if [ -n "$CODEX_VERSION" ]; then
  install_npm "@openai/codex@$CODEX_VERSION"
  install_wrapper codex vendor-cli.sh
fi
if [ -n "$OPENCODE_VERSION" ]; then
  install_npm "@opencode/cli@$OPENCODE_VERSION"
  install_wrapper opencode vendor-cli.sh
fi
if [ -n "$AGY_VERSION" ]; then
  # The vendor's install.sh always takes the latest release, so its download step is
  # repeated here with a fixed version and checksum.
  if [ "$ARCH" = arm64 ]; then
    agy_path=linux-arm/cli_linux_arm64.tar.gz
    agy_sha512=$AGY_SHA512_ARM64
  else
    agy_path=linux-x64/cli_linux_x64.tar.gz
    agy_sha512=$AGY_SHA512_X64
  fi
  curl -fsSL -o "$WORK/agy.tar.gz" \
    "https://storage.googleapis.com/antigravity-public/antigravity-cli/$AGY_VERSION-$AGY_BUILD/$agy_path"
  echo "$agy_sha512  $WORK/agy.tar.gz" | sha512sum -c -
  tar -xzf "$WORK/agy.tar.gz" -C "$WORK" --no-same-owner antigravity
  install -m 0755 "$WORK/antigravity" "$VENDOR/bin/agy"
  install_wrapper agy vendor-cli.sh
fi

chmod -R a+rX,go-w "$PREFIX"
echo "Toolchain installed. Put $PREFIX/bin first on PATH."
