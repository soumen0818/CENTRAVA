# syntax=docker/dockerfile:1
# Image for the NestJS services: api, indexer, worker.
#
#   docker build -f infra/docker/nest-app.Dockerfile --build-arg APP=api --build-arg PORT=4000 -t centrava-api .
#
# Stages: deps (download packages, cached on the lockfile) → build (compile the app and the
# workspace packages it uses) → runtime (production dependencies only, non-root user).

ARG NODE_IMAGE=node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN npm install --global pnpm@12.29.0 && npm cache clean --force
WORKDIR /repo

FROM base AS deps
# Only the lockfile: this layer is reused until dependencies change.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch

FROM deps AS build
ARG APP
RUN test -n "$APP" || (echo "build-arg APP is required (api | indexer | worker)" && exit 1)
COPY . .
# --ignore-scripts: no install scripts run inside the image (allowBuilds denies them anyway).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --offline --ignore-scripts
RUN pnpm turbo run build --filter="@centrava/${APP}..."
# A self-contained copy of the app with production dependencies only.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter="@centrava/${APP}" deploy --prod --ignore-scripts /out

FROM ${NODE_IMAGE} AS runtime
ARG APP
# Port probed by the container health check; keep it equal to the app's *_PORT variable
# (api 4000, indexer 4100, worker 4200).
ARG PORT=4000
ENV NODE_ENV=production HEALTHCHECK_PORT=${PORT}
WORKDIR /app
COPY --from=build --chown=root:root /out/package.json ./package.json
COPY --from=build --chown=root:root /out/node_modules ./node_modules
COPY --from=build --chown=root:root /out/dist ./dist
# Files are owned by root and read-only for the app user: the process cannot modify its code.
USER node
EXPOSE ${PORT}
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.HEALTHCHECK_PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
