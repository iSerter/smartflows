# syntax=docker/dockerfile:1
# Image for the SmartFlows Docker sandbox. Build it with `smartflows sandbox build`.
# The build context is this directory. No login ever enters the image.
ARG BASE_IMAGE=node:22.24.0-trixie-slim
FROM ${BASE_IMAGE}

LABEL smartflows.image="sandbox"

# Unset arguments fall back to the pinned versions in install-toolchain.sh.
ARG PNPM_VERSION
ARG CLAUDE_CODE_VERSION
ARG CODEX_VERSION
ARG OPENCODE_VERSION
ARG AGY_VERSION
ARG AGY_BUILD
ARG AGY_SHA512_ARM64
ARG AGY_SHA512_X64

COPY install-toolchain.sh /tmp/toolchain/
COPY bin /tmp/toolchain/bin
RUN sh /tmp/toolchain/install-toolchain.sh && rm -rf /tmp/* /root/.npm

# The driver runs containers with the host user's IDs, so that files in the mounted tree
# belong to that user. Programs that look up their own user need a matching passwd entry.
ARG BUILDER_UID=1000
ARG BUILDER_GID=1000
RUN set -eu; \
  [ "$BUILDER_UID" -gt 0 ]; \
  if id node >/dev/null 2>&1; then userdel --remove node; fi; \
  getent group "$BUILDER_GID" >/dev/null || groupadd --gid "$BUILDER_GID" builder; \
  useradd --no-log-init --non-unique --uid "$BUILDER_UID" --gid "$BUILDER_GID" \
    --home-dir /home/builder --create-home --shell /bin/bash builder

ENV PATH=/opt/smartflows/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  HOME=/home/builder \
  SMARTFLOWS_GUEST_HOME=/home/builder \
  LANG=C.UTF-8

USER ${BUILDER_UID}:${BUILDER_GID}
WORKDIR /workspace
CMD ["sleep", "infinity"]
