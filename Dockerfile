# CloudNest Enterprise Multi-Stage Dockerfile
# Stage 1: Build Application & Native Dependencies
FROM node:24-bookworm-slim AS builder
WORKDIR /app

# Native build tools for better-sqlite3 compilation (kept out of runtime image)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build && npm prune --omit=dev

# Stage 2: Minimal Hardened Production Runtime
FROM node:24-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data \
    CLOUDNEST_DATA_DIR=/data

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Non-root service user for container hardening
RUN groupadd -g 1001 cloudnest && \
    useradd -u 1001 -g cloudnest -s /bin/bash -m cloudnest && \
    mkdir -p /data && chown -R cloudnest:cloudnest /data /app

# Copy compiled production artifacts, frontend bundle (web/dist), and prebuilt prod node_modules
COPY --from=builder --chown=cloudnest:cloudnest /app/package*.json ./
COPY --from=builder --chown=cloudnest:cloudnest /app/node_modules ./node_modules
COPY --from=builder --chown=cloudnest:cloudnest /app/dist ./dist
COPY --from=builder --chown=cloudnest:cloudnest /app/web/dist ./web/dist
COPY --from=builder --chown=cloudnest:cloudnest /app/bin ./bin
COPY --from=builder --chown=cloudnest:cloudnest /app/scripts ./scripts

USER cloudnest
VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server/src/index.js"]
