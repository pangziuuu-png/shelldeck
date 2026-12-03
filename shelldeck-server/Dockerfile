# ShellDeck server. Multi-stage: build with dev deps, run with production deps only, as a non-root user.
ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE} AS build
ARG NPM_REGISTRY=https://registry.npmjs.org
WORKDIR /app
COPY package.json package-lock.json ./
# Full install for the build stage (compiler + types); the runtime stage below gets production deps only.
RUN npm ci --registry=$NPM_REGISTRY
COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src
COPY admin ./admin
RUN npx tsc -p tsconfig.build.json && node scripts/copy-sql.mjs

FROM ${NODE_IMAGE}
ARG NPM_REGISTRY=https://registry.npmjs.org
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --registry=$NPM_REGISTRY && npm cache clean --force
COPY --from=build /app/dist ./dist
RUN mkdir -p /data/files && chown -R node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "dist/src/index.js"]
