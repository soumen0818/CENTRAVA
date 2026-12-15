# syntax=docker/dockerfile:1
# Image for the Next.js apps: web, docs.
#
#   docker build -f infra/docker/next-app.Dockerfile --build-arg APP=web --build-arg PORT=3000 -t centrava-web .
#
# Uses Next's `output: "standalone"`: the build traces exactly which files the server needs, so
# the runtime image holds no package manager, no dev dependencies and no source code.

ARG NODE_IMAGE=node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@12.29.0 && npm cache clean --force
WORKDIR /repo

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch

FROM deps AS build
ARG APP
RUN test -n "$APP" || (echo "build-arg APP is required (web | docs)" && exit 1)
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --offline --ignore-scripts
RUN pnpm turbo run build --filter="@centrava/${APP}..."
# Assemble the runtime tree: standalone server + static assets (+ public/ when present).
RUN mkdir -p /out \
 && cp -r "apps/${APP}/.next/standalone/." /out/ \
 && mkdir -p "/out/apps/${APP}/.next" \
 && cp -r "apps/${APP}/.next/static" "/out/apps/${APP}/.next/static" \
 && if [ -d "apps/${APP}/public" ]; then cp -r "apps/${APP}/public" "/out/apps/${APP}/public"; fi

FROM ${NODE_IMAGE} AS runtime
ARG APP
ARG PORT=3000
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=${PORT} HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=root:root /out ./
WORKDIR /app/apps/${APP}
USER node
EXPOSE ${PORT}
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.js"]
