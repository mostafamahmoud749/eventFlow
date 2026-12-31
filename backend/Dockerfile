# syntax=docker/dockerfile:1

# 1. Production-only dependencies (used by the lean runtime stage)
FROM oven/bun:1-slim AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# 2. Build stage (installs devDependencies, generates Prisma client, compiles NestJS)
FROM oven/bun:1-slim AS builder
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json nest-cli.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" bun --bun run db:generate && bun --bun run build

# 3. One-shot migration target (`docker build --target migrator`)
FROM builder AS migrator
USER bun
CMD ["bun", "--bun", "./node_modules/.bin/prisma", "migrate", "deploy"]

# 4. Minimal non-root production runtime
FROM oven/bun:1-slim AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY --chown=bun:bun package.json ./
COPY --chown=bun:bun --from=prod-deps /app/node_modules ./node_modules
COPY --chown=bun:bun --from=builder /app/dist ./dist
COPY --chown=bun:bun --from=builder /app/prisma ./prisma

USER bun
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "dist/main.js"]
