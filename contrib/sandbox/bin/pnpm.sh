#!/bin/sh
# When a project's `packageManager` names another pnpm version, pnpm downloads that version
# first. Checks have no network, so there it would hang. This is a script rather than an
# image variable because cli-agents removes unknown variables before it starts a vendor CLI.
# install-toolchain.sh replaces the placeholder below with an absolute path.

: "${pnpm_config_pm_on_fail:=ignore}"
export pnpm_config_pm_on_fail

exec '@REAL_CLI@' "$@"
