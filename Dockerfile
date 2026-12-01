# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts/sync-stockfish.mjs ./scripts/sync-stockfish.mjs
RUN npm ci
COPY index.html tsconfig.json tsconfig.server.json vite.config.ts ./
COPY public ./public
COPY shared ./shared
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

# Maia3 (human-like opponent for Spar & Coach): a self-contained Python 3.12 venv with CPU-only
# PyTorch and the Maia3-5M checkpoint, all pinned to the versions tested locally.
FROM node:22-bookworm-slim AS maia
COPY --from=ghcr.io/astral-sh/uv:0.5.11 /uv /usr/local/bin/uv
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/*
ENV UV_PYTHON_INSTALL_DIR=/opt/maia3/python \
  UV_LINK_MODE=copy \
  HF_HOME=/opt/maia3/huggingface
ARG MAIA3_COMMIT=1e13597c42d4858b7cfd7cfdae01e297263364b2
ARG MAIA3_WEIGHTS_REVISION=b6559de2398d7140b985f28fd2c19fb5e47ddabe
RUN uv venv --python 3.12 /opt/maia3/venv \
  && uv pip install --python /opt/maia3/venv/bin/python --no-cache \
    --index-url https://download.pytorch.org/whl/cpu torch==2.15.0 \
  && uv pip install --python /opt/maia3/venv/bin/python --no-cache \
    "maia3 @ git+https://github.com/CSSLab/maia3.git@${MAIA3_COMMIT}" \
    chess==1.11.2 huggingface-hub==2.4.0 numpy==2.5.4
# Fetch the weights at the pinned revision and point `main` at it, so the server runs offline.
RUN /opt/maia3/venv/bin/maia3-cache --model maia3-5m --revision "${MAIA3_WEIGHTS_REVISION}" \
  && mkdir -p /opt/maia3/huggingface/hub/models--UofTCSSLab--Maia3-5M/refs \
  && printf '%s' "${MAIA3_WEIGHTS_REVISION}" \
    > /opt/maia3/huggingface/hub/models--UofTCSSLab--Maia3-5M/refs/main \
  && rm -rf /opt/maia3/huggingface/xet

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
COPY --from=maia /opt/maia3 /opt/maia3
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY package.json ./
COPY server ./server
COPY shared ./shared

RUN mkdir -p /data && chown node:node /data

ENV NODE_ENV=production \
  HOST=0.0.0.0 \
  PORT=4001 \
  DATA_DIR=/data \
  STATIC_DIR=/app/dist \
  ALLOWED_ORIGINS=https://chess.frk.gg \
  MAIA3_PATH=/opt/maia3/venv/bin/maia3-uci \
  HF_HOME=/opt/maia3/huggingface \
  HF_HUB_OFFLINE=1

USER node
EXPOSE 4001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4001/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--import", "tsx", "server/index.ts"]
