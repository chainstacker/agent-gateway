# syntax=docker/dockerfile:1.7

# ---- build: compile TypeScript and produce production-only node_modules ----
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

# ---- runtime: distroless (no shell, no package manager), non-root ----
FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    SANDBOX_DIR=/app/sandbox
# Files are owned by root and not writable by the nonroot (65532) runtime user.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY sandbox ./sandbox
# 555 so directories stay traversable and files stay readable by uid 65532 even
# when the host copy is mode 600.
COPY --chmod=555 public ./public
# Amazon RDS CA bundle, so the app can verify the database certificate (DB_SSL_MODE=verify-full).
ADD --chmod=444 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /app/certs/rds-global-bundle.pem
USER nonroot
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["/nodejs/bin/node", "dist/healthcheck.js"]
CMD ["dist/index.js"]
