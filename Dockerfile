# The hosted app: one container serves the web app and the API on one origin.
# Needs at runtime: NODE_ENV=production, DATABASE_URL, BANTER_KEYS (JSON), WEB_ORIGIN.
# Secrets are never build arguments, so nothing secret can end up in the image.
FROM node:24-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @banter/web build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8787
# HTTPS to Stellar and the football data, and to a database that asks for TLS.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /app/node_modules node_modules
COPY --from=build --chown=node:node /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build --chown=node:node /app/server server
COPY --from=build --chown=node:node /app/web/dist web/dist
COPY --from=build --chown=node:node /app/web/public web/public
COPY --from=build --chown=node:node /app/deployments deployments
COPY --from=build --chown=node:node /app/fixtures/replay fixtures/replay
RUN mkdir -p .data && chown node:node .data
USER node
EXPOSE 8787
WORKDIR /app/server
# Node directly, not through pnpm, so the host's stop signal reaches the server.
CMD ["node", "--import", "tsx", "src/index.ts"]
