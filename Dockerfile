# syntax=docker/dockerfile:1
FROM node:20-alpine AS deps

WORKDIR /app
COPY package*.json ./
# npm ci is faster but requires package-lock.json.
# If you have a lock file committed, swap this line to:
#   RUN npm ci --omit=dev --ignore-scripts
RUN npm install --omit=dev --ignore-scripts

# ── Runtime image ─────────────────────────────────────────────────────────────
FROM node:20-alpine AS runtime

# Create a non-root user
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY --chown=appuser:appgroup . .

# Create upload dirs with correct ownership
RUN mkdir -p uploads/temp && chown -R appuser:appgroup uploads

USER appuser

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:3000/api/health || exit 1

CMD ["node", "src/server.js"]
