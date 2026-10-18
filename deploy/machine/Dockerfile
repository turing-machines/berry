# Two images from one build. The pool (the default target) hosts ordinary
# machine kernels; the sandbox runs one hosted machine's programs. Cloud owns
# placement, persistent mounts and network admission; no Cloud server code
# enters either image.

# A hosted machine's sandbox: every program, MCP server and the browser of one
# machine runs here under gVisor, with only that machine's workspace and home
# mounted. The full Debian userland, Chromium and ffmpeg serve those programs.
# Development mounts the checkout's code into this base instead of copying it.
FROM node:24.21.0-bookworm@sha256:3d27e5c11e5786e309ec3e03f93ae536eb36e6e5eb3714d5eb3300a36157add0 AS sandbox-base
COPY package.json package-lock.json /tmp/browser/
COPY vendor/berry-cloud-client-0.1.0.tgz /tmp/browser/vendor/berry-cloud-client-0.1.0.tgz
RUN cd /tmp/browser && npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright node node_modules/playwright-core/cli.js install --with-deps chromium --no-shell \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/* /tmp/browser /root/.npm && chmod -R a+rX /opt/ms-playwright
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright

# The pool image this build replaces. Cloud supplies it as the named build
# context `predecessor`; a first build has none.
FROM scratch AS predecessor

FROM node:24.21.0-bookworm@sha256:3d27e5c11e5786e309ec3e03f93ae536eb36e6e5eb3714d5eb3300a36157add0 AS build
WORKDIR /opt/berry
COPY package.json package-lock.json ./
COPY vendor/berry-cloud-client-0.1.0.tgz ./vendor/berry-cloud-client-0.1.0.tgz
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
RUN npm_config_jobs=2 MAKEFLAGS=-j2 npm rebuild node-pty --foreground-scripts
COPY clients/app/package.json clients/app/package-lock.json ./clients/app/
COPY clients/ui-kit/package.json clients/ui-kit/package-lock.json ./clients/ui-kit/
RUN npm --prefix clients/app ci --ignore-scripts --no-audit --no-fund
RUN npm --prefix clients/ui-kit ci --ignore-scripts --no-audit --no-fund
COPY machine/ ./machine/
COPY server/ ./server/
COPY adapters/ ./adapters/
COPY components/ ./components/
COPY native/ ./native/
COPY utils/ ./utils/
COPY bundles/ ./bundles/
COPY composition/ ./composition/
COPY assemblies/ ./assemblies/
COPY distribution.yaml ./distribution.yaml
COPY scripts/build-cache.ts scripts/workload.ts ./scripts/
COPY evals/lease.ts evals/evidence.ts evals/timing.ts ./evals/
COPY clients/app/ ./clients/app/
COPY clients/shared/ ./clients/shared/
COPY clients/ui-kit/ ./clients/ui-kit/
COPY evals/host/mode.ts ./evals/host/mode.ts
RUN npm run ui:build
# Retained machines' generated views name the UI catalog they were made with.
# Carry every catalog of the replaced image forward, as desktop delivery does.
COPY scripts/ui-catalogs.ts ./scripts/ui-catalogs.ts
RUN --mount=type=bind,from=predecessor,target=/predecessor \
    if [ -d /predecessor/opt/berry/adapters/json-render/dist ]; then \
      node scripts/ui-catalogs.ts /predecessor/opt/berry/adapters/json-render/dist adapters/json-render/dist; fi
COPY deploy/machine/prepare.mjs ./deploy/machine/prepare.mjs
# Node validates cached modules against its version, options and source bytes.
# Its namespace also includes the UID, so prepare as the runtime user.
RUN mkdir /opt/berry/.node-compile-cache && chown 1000:1000 /opt/berry/.node-compile-cache /opt/berry/assemblies
USER 1000:1000
RUN NODE_COMPILE_CACHE=/opt/berry/.node-compile-cache NODE_COMPILE_CACHE_PORTABLE=1 node deploy/machine/prepare.mjs
USER 0:0
RUN chown -R 0:0 /opt/berry/.node-compile-cache && chmod -R a+rX,a-w /opt/berry/.node-compile-cache
RUN chown -R 0:0 /opt/berry/assemblies && chmod 0444 /opt/berry/assemblies/hosted/machine.yaml /opt/berry/assemblies/hosted/machine.bundle
RUN rm -rf clients scripts evals deploy .build-cache

FROM sandbox-base AS sandbox
WORKDIR /opt/berry
COPY --from=build /opt/berry/ ./
ENV NODE_ENV=production NODE_COMPILE_CACHE=/opt/berry/.node-compile-cache NODE_COMPILE_CACHE_PORTABLE=1
USER 1000:1000
CMD ["sleep", "infinity"]

# The pool: trusted kernels only, never tenant programs.
FROM node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20 AS pool
WORKDIR /opt/berry
COPY --from=build /opt/berry/ ./
ENV NODE_ENV=production HOME=/data/home BERRY_SERVER_PORT=8080 \
    NODE_COMPILE_CACHE=/opt/berry/.node-compile-cache NODE_COMPILE_CACHE_PORTABLE=1
USER 1000:1000
STOPSIGNAL SIGTERM
ENTRYPOINT ["node", "composition/serve-pool.ts"]
CMD ["/data/pool.json"]
