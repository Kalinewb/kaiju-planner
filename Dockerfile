# Kaiju Planner in a container. Start it with: docker compose up -d --build   (see "Run it with Docker" in README.md)
# test/docker.test.ts starts the server from exactly what the second stage copies: add new run-time folders there.

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
# HOST: inside the container the server has to answer on every address, or the published port cannot reach it.
# What other devices can reach is decided by the "ports" line in compose.yaml.
ENV HOST=0.0.0.0 KAIJU_DATA=/data NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/mcp ./mcp
COPY --from=build /app/dist/web ./dist/web
# A new volume mounted here starts with this owner, so the server can write to it.
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3210
CMD ["node", "server/index.ts"]
