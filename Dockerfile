# Pin the Node major on the ECR public mirror, so a floating tag cannot break the build or hit Docker Hub limits
FROM public.ecr.aws/docker/library/node:26-alpine AS base

# Install curl for the health check and tini to run as the first process
RUN apk add --no-cache curl tini

WORKDIR /app

# Build only stage, so pnpm never reaches the runner
FROM base AS tooling

# Node 25+ no longer bundles Corepack, so install pnpm from npm at the packageManager version
RUN npm install --global pnpm@12.26.0

# Install and build
FROM tooling AS builder

# Copy only the manifests first, so the install layer is cached until a dependency changes
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile

# Copy the source, generate the Prisma client (it is not committed) and build
COPY . .
RUN pnpm db:generate && pnpm build

# Drop build and test tooling. prisma stays: it is a dependency because the entrypoint runs migrations
RUN pnpm prune --prod --ignore-scripts

# Final stage holds neither pnpm nor the build tools
FROM base AS runner

ENV NODE_ENV=production \
  PORT=8080 \
  TZ=UTC

# Create the non-root user the app runs as
RUN addgroup --system --gid 1001 app && adduser --system --uid 1001 app --ingroup app

COPY --from=builder --chown=app:app /app/package.json ./package.json
COPY --from=builder --chown=app:app /app/node_modules ./node_modules
COPY --from=builder --chown=app:app /app/dist ./dist
# The schema, migrations and config that `prisma migrate deploy` reads
COPY --from=builder --chown=app:app /app/prisma ./prisma
COPY --from=builder --chown=app:app /app/prisma.config.ts ./prisma.config.ts
COPY --chmod=755 docker/entrypoint.sh /entrypoint.sh

# Drop the base image's npm, which nothing runs
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# The folder LOG_DIR points at, writable by the app user (rotating log files). Set LOG_TO_FILE=false to skip files.
RUN mkdir -p /app/logs && chown app:app /app/logs

USER app

EXPOSE 8080

# Mark the container unhealthy when the API stops answering (start-period covers the migrations)
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/api/health || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
CMD ["node", "dist/main.js"]
