# Stage 1: build the React draft UI
FROM node:22-slim AS frontend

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

# Stage 2: FastAPI serving image (Pure ONNX Runtime, no PyTorch)
FROM python:3.12-slim

WORKDIR /app

COPY requirements-prod.txt .
RUN pip install --no-cache-dir -r requirements-prod.txt

COPY src/__init__.py ./src/__init__.py
COPY src/backend/ ./src/backend/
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
    ./data/
COPY models/sota_draft_gnn_transformer.onnx models/sota_draft_gnn_transformer.meta.npz ./models/
COPY configs/ ./configs/
COPY src/frontend/public/hero_images.json ./src/frontend/public/hero_images.json
ARG VITE_OUT_DIR=dist-prod
ENV ROV_ENV=production
ENV ROV_DB_PATH=/app/db/rov_app.db
ENV ROV_INFERENCE_BACKEND=onnx
COPY --from=frontend /frontend/${VITE_OUT_DIR}/ ./src/frontend/${VITE_OUT_DIR}/

RUN mkdir -p /app/db && useradd -m appuser && chown -R appuser:appuser /app
USER appuser

EXPOSE 8000

CMD ["uvicorn", "src.backend.api:app", "--host", "0.0.0.0", "--port", "8000", "--no-server-header"]
