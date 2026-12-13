# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# Verification-only scanner. The full multi-platform release index is pinned, so the
# host selects its native image without a movable tag and nothing enters the release.
FROM docker.io/aquasec/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb AS scanner

# Node.js 24 LTS pinned by digest. The toolchain stage that scripts/verify.sh runs
# every Node check inside and the release stage that Compose deploys both resolve to
# this exact image, so verification and the shipped artifact never run different runtimes.
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
# The pinned Node build predates these Bookworm security rebuilds. Keep both
# build and runtime on the same packages until they ship in the base digest.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --only-upgrade --no-install-recommends \
      libc6=2.36-9+deb12u15 libc-bin=2.36-9+deb12u15 \
      libpam0g=1.5.2-6+deb12u3 libpam-modules=1.5.2-6+deb12u3 \
      libpam-modules-bin=1.5.2-6+deb12u3 libpam-runtime=1.5.2-6+deb12u3 \
      bsdutils=1:2.38.1-5+deb12u4 libblkid1=2.38.1-5+deb12u4 \
      libmount1=2.38.1-5+deb12u4 libsmartcols1=2.38.1-5+deb12u4 \
      libuuid1=2.38.1-5+deb12u4 mount=2.38.1-5+deb12u4 \
      util-linux=2.38.1-5+deb12u4 util-linux-extra=2.38.1-5+deb12u4 \
      libzstd1=1.5.4+dfsg2-5+deb12u1 zlib1g=1:1.2.13.dfsg-1+deb12u1 \
 && rm -rf /var/lib/apt/lists/*
ENV COREPACK_HOME=/usr/local/corepack \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

# The pinned package manager is provisioned through corepack from the workspace
# manifest, so the manifest stays the single source of truth for its version.
FROM base AS toolchain
WORKDIR /workspace
COPY package.json ./package.json
RUN corepack enable --install-directory /usr/local/bin \
 && corepack install \
 && chmod -R a+rX "$COREPACK_HOME"

# Manifests alone, so that editing a source file never invalidates an installed
# dependency layer. The build set and the shipped set are installed independently
# from the same lockfile rather than one being pruned out of the other.
FROM toolchain AS manifests
COPY pnpm-workspace.yaml pnpm-lock.yaml .npmrc .pnpmfile.mjs ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/agent/package.json ./apps/agent/package.json
COPY apps/web/package.json ./apps/web/package.json

FROM manifests AS dependencies
RUN pnpm install --frozen-lockfile

# Only what the deployed process loads. The frontend is compiled to static assets, so
# none of its dependencies belong in the image that serves them.
FROM manifests AS runtime-dependencies
RUN pnpm install --frozen-lockfile --prod --filter @valtally/server

FROM dependencies AS build
ARG VALTALLY_APP_COMMIT
ENV VALTALLY_APP_COMMIT=$VALTALLY_APP_COMMIT
COPY tsconfig.base.json ./
# The committed message catalogs, which the frontend bundles the selected locale from.
COPY locales ./locales
COPY apps/server ./apps/server
COPY apps/web ./apps/web
COPY apps/agent ./apps/agent
RUN pnpm --filter @valtally/server --filter @valtally/web --filter @valtally/agent --workspace-concurrency=1 run build

# The verification browser. It carries the pinned Playwright's own Chromium and the
# system libraries that browser needs, so a browser check never depends on what the
# host happens to have installed, and nothing from it reaches the release image.
FROM dependencies AS browser
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN pnpm --filter @valtally/web exec playwright install --with-deps chromium \
 && chmod -R a+rX /ms-playwright

# Optional standalone agent runtime. Linux-only filesystem/socket checks execute
# inside Docker on macOS and Linux; no host Node or package installation is needed.
# This stage is never copied into the server release.
FROM base AS agent
WORKDIR /opt/valtally
COPY apps/agent/src/valtally/scripts ./scripts
COPY apps/agent/.agent/valtally ./
COPY docker/agent/connect.js docker/agent/local-connect.js ./
RUN mkdir -p /run/valtally-agent \
 && chown node:node /run/valtally-agent \
 && chmod 700 /run/valtally-agent
USER node

# One deployable artifact. It carries no package manager, no compiler, and no test
# tooling, and it serves or migrates depending only on the command it is given.
FROM base AS release
ARG VALTALLY_APP_COMMIT
ENV VALTALLY_APP_COMMIT=$VALTALLY_APP_COMMIT
ENV NODE_ENV=production
WORKDIR /workspace
COPY --from=runtime-dependencies /workspace/node_modules ./node_modules
COPY --from=runtime-dependencies /workspace/apps/server/node_modules ./apps/server/node_modules
COPY --from=build /workspace/apps/server/dist ./apps/server/dist
COPY --from=build /workspace/apps/web/dist ./apps/web/dist
COPY apps/server/migrations ./apps/server/migrations
# Allowlisted, credential-free import executor downloaded with the hosted skill.
COPY apps/agent/src/valtally/scripts/problem-details.ts apps/agent/src/valtally/scripts/import-runner.ts apps/agent/src/valtally/scripts/import-bridge.js apps/agent/src/valtally/scripts/import-data.ts apps/agent/src/valtally/scripts/easyfinance.ts apps/agent/src/valtally/scripts/easyfinance-limits.ts apps/agent/src/valtally/scripts/migration.ts ./apps/agent/src/valtally/scripts/
COPY apps/agent/.agent/valtally/references/import-runner.md ./apps/agent/.agent/valtally/references/import-runner.md
# Where the one-time setup authority is written for an operator to read once. Owned by
# the unprivileged runtime user and readable by nobody else on the container.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && install --directory --owner node --group node --mode 700 /run/valtally
USER node
EXPOSE 8080
ENTRYPOINT ["node", "apps/server/dist/main.js"]
CMD ["serve"]
