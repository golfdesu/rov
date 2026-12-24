---
name: arch-perf-auditor
description: >-
  Audits architecture, algorithmic complexity, SQLite query plans, sync concurrency and ML data leakage. Use when optimizing latency, adding tables or queries, changing cross-device sync, or auditing training splits.
---

# Architecture, Data Structures & Best-Practice Auditor

> [!IMPORTANT]
> Run this audit whenever modifying serving inference (`server/rov-core/src/predictor/`, `server/rov-core/src/model.rs`, `src/ml/train_sota_model.py`), database schemas/queries (`server/rov-db/`), cross-device state sync (`server/rov-server/src/routes/sync.rs`, `server/rov-db/src/user_state.rs`, `src/frontend/src/`), or dataset splitting/feature generation (`src/ml/train_sota_model.py`).

## 1. Quick Automated Audit

```bash
# Full audit against the release rov-server (SQLite EXPLAIN QUERY PLAN, /predict latency over HTTP, Cache-Control, ML split leak check, fail-closed & sync invariants)
python .agents/skills/arch-perf-auditor/scripts/audit_arch_perf.py

# Fast check without latency micro-benchmark
python .agents/skills/arch-perf-auditor/scripts/audit_arch_perf.py --skip-bench
```

---

## 2. Five Core Engineering Pillars

### Pillar 1: Serving, Inference Caching & Algorithmic Hot Paths
- **Precomputed GNN Embeddings (training side)**: `RoVDraftGNNTransformer` precomputes `_cached_h_gnn` via `precompute_gnn_embeddings()` in `eval()` mode, avoiding redundant message passing on static hero graphs; the exported ONNX graph is what the server runs.
- **Cache Safety**: `.train(True)` and `._apply(fn)` automatically invalidate `_cached_h_gnn = None` so training gradients and device/dtype transfers never use stale tensors.
- **ONNX Inference in Rust (`server/rov-core/src/model.rs`, `server/rov-core/src/predictor/`)**: one shared `ort` session with one intra-op and one inter-op thread (set in `server/rov-server/src/state.rs`); the predictor reads dense tables loaded once at startup. `rov-server` keeps no `/predict` answer cache (the Python server had a 512-entry LRU); a request costs one model call (`audit_arch_perf.py` prints the median).
- **1 GiB VM Memory Budget (Locked Production Target)**: production runs native `systemd` (`rov-server`, loopback `caddy`, `cloudflared`) on Azure `Standard_B2ats_v2` (2 vCPU, 1 GiB RAM / ~836 MiB usable + 2 GiB swap, 64 GiB P6). Observed steady-state is `~374 MiB` host used (`0 B` swap) with `rov-server` at `~140–180 MiB` peak. Keep `rov-server` peak `<= 300 MiB` and total host RAM `<= 550 MiB`: bound every in-memory cache, live-room table, and rate limiter, keep SQLite connection pools small (`cache_size=-16000`), never add extra resident daemons, and never compile or run Docker on the VM.
- **Thread Budget (`deploy/systemd/rov-server.service`, `deploy/compose.yaml`)**: tokio worker threads follow the host/container CPUs (`TOKIO_WORKER_THREADS` overrides); the ONNX session uses one thread per call, so concurrent requests spread over the workers without oversubscribing the 2-core VM.
- **Pre-Encoded Sample Analytics (`server/rov-server/src/routes/combat.rs`)**: `/analytics/sample` serves encoded bytes cached per dataset in `AppState::sample_bodies`; re-encoding the ~0.5 MB payload per request is avoided.
- **HTTP Caching (`server/rov-server/src/static_files.rs`, `server/rov-server/src/routes/basic.rs`)**: `/heroes` and `/heroes/{hero}/counters` serve `Cache-Control: public, no-cache` with an `ETag` (unchanged data answers `304`); hashed `/assets/*` get `public, max-age=31536000, immutable`, media `public, max-age=86400`, pages `no-cache`.
- **No Per-Request Table Building**: keep hot paths in `server/rov-core/src/predictor/` on the vectors and maps built at startup; never re-read CSV/JSON data per request.

### Pillar 2: SQLite Data Structures, Pragmas & Query Plans
- **WAL Pragmas & One-Time Setup (`server/rov-db/src/conn.rs`)**: every new connection applies `PRAGMA synchronous=NORMAL`, `temp_store=MEMORY`, `cache_size=-16000`, `foreign_keys=ON` and `busy_timeout=5000`; the schema is ensured once, never per query.
- **Pooled Connections**: `UserDatabase` keeps idle connections in a small pool and runs each call inside one transaction on a borrowed connection. Opening a connection per call re-parses the schema and checkpoints the WAL when the last connection closes.
- **Lock-Free WAL Reads**: read-only queries (`get_user_by_token`, user JSON state, `get_admin_*`) take no global lock; rely on SQLite WAL snapshot isolation.
- **Composite Indexing & Pruning**: Query patterns MUST pass `EXPLAIN QUERY PLAN` without unexpected `SCAN` or `USE TEMP B-TREE` (`idx_auth_sessions_user_created`, `idx_billing_orders_user_status`, `idx_billing_orders_created`, `idx_billing_passes_expires_at`, `idx_daily_visits_user_date`, `idx_users_created_at`, `idx_pricing_survey_updated`, `idx_team_invites_owner_tier_exp`). Avoid strict-prefix redundant indexes (e.g., `idx_hero_pools_owner` dropped in favor of `idx_hero_pools_owner_sort`).
- **SQL CTE Aggregation & Endpoint Consolidation**: Aggregate retention/DAU inside SQLite CTEs (`get_admin_stats()`) and avoid double `json_extract()` parsing in `ORDER BY` (`get_admin_users_report()` uses a `user_rows` CTE). Consolidate multi-query auth/billing checks into single-connection snapshots (`get_auth_user_context()`, `get_billing_snapshot()` -> `<= 2` DB connections per `/auth/me` or `/billing`).

### Pillar 3: Sync Concurrency, Fail-Closed Defaults & Atomic I/O
- **Monotonic Server Revision on Merge**: `save_user_practice_history` (`server/rov-db/src/user_state.rs`) merges concurrent device entries by `id`/`signature` (honoring `deletedIds` and `clearedAt` tombstones) and strictly bumps `merged_updated_at > existing_updated_at` whenever the stored set changes, even if an incoming client timestamp is older.
- **Client Ordering & Reconciliation**: `PracticeDraftView.tsx` enforces a sequence guard (`pushSeqRef`) on `PUT` responses and persists pending `deletedIds` in `localStorage` until acknowledged; `useDraft.ts` reconciles with authoritative newer server state returned by `PUT /draft/session`.
- **Fail-Closed Admin Config**: `ROV_ADMIN_USERNAMES` (`server/rov-server/src/config.rs`, `deploy/compose.yaml`) defaults to empty, so owner routes answer `404` until it is set; no username is hard-coded.
- **Atomic / Complete Manifests**: Scripts generating production manifests (such as `scripts/fetch_hero_icons.py` writing `src/frontend/public/hero_images.json`) MUST fail cleanly (`SystemExit(1)`) without overwriting existing intact manifests when required assets are missing.

### Pillar 4: ML Pipeline & Data-Leakage Hygiene
- **Zero 2024 Fallback**: `load_sota_data_and_graphs()` raises `FileNotFoundError` if `data/matches_training.json` is missing rather than silently falling back to `data/matches_draft_full.json`.
- **Series-Boundary Chronological Split**: Split train/validation chronologically grouped by `series_id` so `train_sids & val_sids == set()`.
- **Train-Only Node Statistics**: Compute `lane_probs`, `meta_stats`, and `priority_scores` exclusively from `train_games` after splitting.

### Pillar 5: Frontend Bundle Splitting, Waterfall & Rendering Hygiene
- **EN-Only Dynamic Dictionary (`language.ts`, `LanguageProvider.tsx`)**: Dynamically `import("./englishMessages")` only when `language === "en"` so Thai users never download/parse the `~202 KB` EN translation chunk (keeping `createLucideIcon-*.js` `< 10 KB`).
- **Vendor & Modal Splitting (`vite.config.ts`, `App.tsx`, `ScrimDashboardView.tsx`, `PracticeDraftView.tsx`)**: Isolate `react`/`react-dom`/`scheduler` into `react-vendor` via `rolldownOptions.output.manualChunks`, and `React.lazy()`-load rare/heavy modals (`AuthLanding`, `AuthModal`, `DonateModal`, `MobileNavDrawer`, `PricingSurveyModal`, `UserGuideModal`, `ScoutingReportModal`, `PracticeHistoryModal`).
- **Zero Cold-Load Waterfall**: Trigger `fetchHeroCatalogOnce()` in parallel with `GET /auth/me` on app mount instead of waiting for auth resolution before requesting `/heroes`.
- **Main-Thread & Memo Guardrails**: Gate `document.body` `MutationObserver` only when auto-survey eligibility applies (`App.tsx`), keep `useCallback` + module-level constants in `PracticeDraftView.tsx` so `React.memo(HeroGrid)` holds, wrap hero search `query` in `useDeferredValue`, use `decoding="async"` on `HeroPortrait`, and share `Intl.Collator` in `HeroPickerModal`.

---

## 3. Related Skills

**Related Skills**: [`full-stack-bugfix-optimizer`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/full-stack-bugfix-optimizer/SKILL.md), [`rov-draft-serving`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/rov-draft-serving/SKILL.md), [`regression-guard`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/regression-guard/SKILL.md), [`security-audit`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/security-audit/SKILL.md), [`rov-data-guardian`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/rov-data-guardian/SKILL.md), [`hpo-parsimony-selector`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/hpo-parsimony-selector/SKILL.md)
