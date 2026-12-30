# Multi-architecture production template for Agent Web Plus
FROM node:22-bookworm-slim AS base

ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=30141 \
    PI_WEB_HOSTNAME=0.0.0.0 \
    PI_WEB_NO_OPEN=1

WORKDIR /app

# Install runtime utilities
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    git \
    python3 \
    && rm -rf /var/lib/apt/lists/*

# Install dependencies and copy built/source workspace
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

# Run production build if .next was not pre-built in CI context
RUN if [ ! -f .next/BUILD_ID ]; then npm run build; fi

EXPOSE 30141

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:30141/api/health || exit 1

CMD ["node", "bin/agent-web.js", "--no-open", "--hostname", "0.0.0.0", "--port", "30141"]
