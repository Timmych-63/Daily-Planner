# ── Build ────────────────────────────────────────────────────────────
FROM node:22-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@11
WORKDIR /repo

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
# Not shipped in the image, but it is a workspace member: the lockfile lists it
# and --frozen-lockfile refuses to install with its package.json missing.
COPY apps/mcp/package.json apps/mcp/
RUN pnpm install --frozen-lockfile

COPY apps ./apps
RUN pnpm --filter @reorganizo/web build \
  && pnpm --filter @reorganizo/server build \
  && pnpm --filter @reorganizo/server --prod deploy --legacy /out/server \
  && mkdir -p /out/web && cp -r apps/web/dist /out/web/dist

# ── Runtime ──────────────────────────────────────────────────────────
FROM node:22-slim
WORKDIR /app
COPY --from=build /out /app

ENV NODE_ENV=production
ENV DATABASE_PATH=/data/reorganizo.db
ENV PORT=8080
VOLUME /data
EXPOSE 8080

# C-2: run as the unprivileged "node" user (uid 1000). The image-side chown
# covers named volumes; for a bind mount the HOST directory must be owned by
# uid 1000 (compose.yaml documents this).
RUN mkdir -p /data && chown -R node:node /data
USER node

# /health with node's built-in fetch: node:22-slim ships no curl/wget.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/dist/index.js"]
