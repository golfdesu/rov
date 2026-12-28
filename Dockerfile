# Stage 1: build the React draft UI
FROM node:24-slim AS frontend

WORKDIR /frontend

COPY src/frontend/package.json src/frontend/package-lock.json ./
RUN npm ci

COPY src/frontend/ ./
ARG VITE_DRAFT_ONLY=true
ARG VITE_OUT_DIR=dist-prod
ARG VITE_POSTHOG_KEY=""
ARG VITE_POSTHOG_HOST=""
ENV VITE_DRAFT_ONLY=$VITE_DRAFT_ONLY
ENV VITE_OUT_DIR=$VITE_OUT_DIR
ENV VITE_POSTHOG_KEY=$VITE_POSTHOG_KEY
ENV VITE_POSTHOG_HOST=$VITE_POSTHOG_HOST
RUN npm run build

# Stage 2: build the Rust server (ONNX Runtime is linked into the binary by the ort crate)
FROM rust:1-slim-trixie AS server

# ort's build script downloads ONNX Runtime over TLS (needs OpenSSL headers), and the static library links libstdc++ (g++) and needs glibc 2.38+, hence trixie.
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /server
COPY server/ ./
RUN cargo build --profile dist --locked -p rov-server -p rov-cli

# Stage 3: serving image
FROM debian:trixie-slim

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=server /server/target/dist/rov-server /server/target/dist/rov-cli /usr/local/bin/
COPY \
    data/heroes_130_summary.csv \
    data/hero_draft_stats.csv \
    data/dataset_metadata.json \
    data/matches_training.json \
    data/heroes_130_full.json \
    data/hero_level_stats.json \
    data/hero_skills_full.json \
    data/items.json \
    data/arcana.json \
    data/enchantments.json \
    data/mechanical_matchups_130x130.csv \
    data/counter_item_flips.csv \
    data/pro_counter_matchups.csv \
    data/pro_direct_lane_counters.csv \
    data/pro_synergy_combos.csv \
    data/pro_hero_pools_2026.json \
    ./data/
COPY models/sota_draft_gnn_transformer.onnx models/sota_draft_gnn_transformer.meta.npz ./models/
COPY configs/ ./configs/
COPY src/frontend/public/hero_images.json ./src/frontend/public/hero_images.json
ARG VITE_OUT_DIR=dist-prod
ENV ROV_ENV=production
ENV ROV_DB_PATH=/app/db/rov_app.db
ENV ROV_BASE_DIR=/app
COPY --from=frontend /frontend/${VITE_OUT_DIR}/ ./src/frontend/${VITE_OUT_DIR}/

RUN mkdir -p /app/db && useradd -m appuser && chown -R appuser:appuser /app
USER appuser

EXPOSE 8000

CMD ["rov-server"]
