# The exec jail — the machine's own PC (docs/COMPUTER.md): the world
# every call and resident runs in. A computer that cannot clone, fetch
# or run the ecosystem's servers is a PC in name only, so the everyday
# toolchain is here by construction: node with npm/npx and uv with uvx
# (BOTH ecosystem runners — a #! shim "npx -y @scope/server" or
# "uvx <package>" must run), git, curl, jq, ripgrep, python3 with pip,
# ffmpeg (a companion meets voice notes, stickers and video daily),
# procps, certificates. The jail runs as ROOT and the package managers
# are UNLOCKED — the container is the wall (SECURITY.md prices it):
# apt-get installs system packages, pip installs python ones
# (PIP_BREAK_SYSTEM_PACKAGES lifts Debian's externally-managed refusal
# — a lock below a granted root is only friction), and what an install
# writes outside /work lives in the container layer: it lasts while
# the jail stands and reverts at a jail reboot, warm to redo from the
# persistent $HOME caches. The browser is still hardware the image
# carries — a headless binary a browser server drives
# (boot/browser-skill.md), with the fonts a real page needs.
#
#   docker build -t berry-exec:1 infra/exec
#   COMPUTER_IMAGE=berry-exec:1 <serve/dev command>
FROM node:24-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/
ENV PIP_BREAK_SYSTEM_PACKAGES=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates curl file git jq procps python3 python3-pip ripgrep wget \
       ffmpeg chromium fonts-liberation fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*
