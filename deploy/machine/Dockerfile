# The ordinary machine entry point is the process boundary. Cloud owns its
# container, persistent mount and network admission; no Cloud server code enters it.
FROM node:24.21.0-bookworm@sha256:3d27e5c11e5786e309ec3e03f93ae536eb36e6e5eb3714d5eb3300a36157add0 AS build
WORKDIR /opt/berry
COPY package.json package-lock.json ./
COPY vendor/berry-cloud-client-0.1.0.tgz ./vendor/berry-cloud-client-0.1.0.tgz
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
RUN npm_config_jobs=2 MAKEFLAGS=-j2 npm rebuild node-pty --foreground-scripts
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
COPY evals/lease.ts evals/evidence.ts ./evals/
COPY clients/app/ ./clients/app/
COPY clients/shared/ ./clients/shared/
COPY clients/ui-kit/ ./clients/ui-kit/
RUN npm --prefix clients/app ci --ignore-scripts --no-audit --no-fund
RUN npm --prefix clients/ui-kit ci --ignore-scripts --no-audit --no-fund
COPY evals/host/mode.ts ./evals/host/mode.ts
RUN npm run ui:build
RUN rm -rf clients scripts evals .build-cache

FROM node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20
WORKDIR /opt/berry
COPY --from=build /opt/berry/ ./
ENV NODE_ENV=production HOME=/data/home BERRY_SERVER_PORT=8080
USER 1000:1000
STOPSIGNAL SIGTERM
ENTRYPOINT ["node", "composition/serve.ts"]
CMD ["/data/state/machine.sqlite", "assemblies/hosted/machine.yaml", "/data/workspace"]
