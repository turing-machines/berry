# One pool hosts ordinary machine kernels. Cloud owns placement, persistent
# mounts and network admission; no Cloud server code enters the machine image.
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
COPY deploy/machine/prepare.mjs ./deploy/machine/prepare.mjs
# Node validates cached modules against its version, options and source bytes.
# Its namespace also includes the UID, so prepare as the runtime user.
RUN mkdir /opt/berry/.node-compile-cache && chown 1000:1000 /opt/berry/.node-compile-cache /opt/berry/assemblies/hosted
USER 1000:1000
RUN NODE_COMPILE_CACHE=/opt/berry/.node-compile-cache NODE_COMPILE_CACHE_PORTABLE=1 node deploy/machine/prepare.mjs
USER 0:0
RUN chown -R 0:0 /opt/berry/.node-compile-cache && chmod -R a+rX,a-w /opt/berry/.node-compile-cache
RUN chown -R 0:0 /opt/berry/assemblies/hosted && chmod 0444 /opt/berry/assemblies/hosted/machine.bundle
RUN rm -rf clients scripts evals deploy .build-cache

FROM node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20
WORKDIR /opt/berry
COPY --from=build /opt/berry/ ./
ENV NODE_ENV=production HOME=/data/home BERRY_SERVER_PORT=8080 \
    NODE_COMPILE_CACHE=/opt/berry/.node-compile-cache NODE_COMPILE_CACHE_PORTABLE=1
USER 1000:1000
STOPSIGNAL SIGTERM
ENTRYPOINT ["node", "composition/serve-pool.ts"]
CMD ["/data/pool.json"]
