#!/bin/sh
# Installed as `claude`, `codex`, `opencode` and `agy`, ahead of the real CLIs on PATH.
# cli-agents removes proxy variables from the environment of vendor CLIs, and the proxy is
# the only way out of the sandbox, so they are restored here from the runner's file.
# HOME is used instead of XDG_CONFIG_HOME because cli-agents changes the latter for OpenCode.
# install-toolchain.sh replaces the placeholder below with an absolute path.

real_cli='@REAL_CLI@'
proxy_file="${SMARTFLOWS_PROXY_FILE:-${HOME:-/nonexistent}/.smartflows/proxy-url}"

if [ -r "$proxy_file" ]; then
  proxy_url=
  IFS= read -r proxy_url <"$proxy_file" || :
  if [ -n "$proxy_url" ]; then
    HTTPS_PROXY=$proxy_url
    https_proxy=$proxy_url
    HTTP_PROXY=$proxy_url
    http_proxy=$proxy_url
    NO_PROXY=localhost,127.0.0.1,::1
    no_proxy=$NO_PROXY
    export HTTPS_PROXY https_proxy HTTP_PROXY http_proxy NO_PROXY no_proxy
  fi
fi
unset proxy_file proxy_url

exec "$real_cli" "$@"
