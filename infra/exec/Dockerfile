# The exec jail — the machine's own PC (docs/COMPUTER.md): the world
# every call and resident runs in. A computer that cannot clone, fetch
# or run the ecosystem's servers is a PC in name only, so the everyday
# toolchain is here by construction: node with npm/npx and uv with uvx
# (BOTH ecosystem runners — a #! shim "npx -y @scope/server" or
# "uvx <package>" must run), git, curl, jq, ripgrep, python3, procps,
# certificates. The browser rides the same law: the jail has no root
# and no package install, so chromium is hardware the image carries or
# capability the machine never has — a headless binary a browser
# server drives (boot/browser-skill.md; the adapter's surface names
# it), with the fonts a real page needs.
#
#   docker build -t berry-exec:3 infra/exec
#   COMPUTER_IMAGE=berry-exec:3 <serve/dev command>
FROM node:24-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates curl file git jq procps python3 ripgrep wget \
       chromium fonts-liberation fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*
