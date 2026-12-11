# System Architecture & SSOT Data Overview

**RoV Pro Draft Intelligence** (`MiniDraft`) is a full-stack machine learning and game-analytics platform for Arena of Valor (RoV) professional drafting under **Global Ban Pick** rules (Bo1–Bo7) plus a deterministic 1v1 combat simulator.

---

## 1. Ground Truth Data Provenance (CRITICAL INVARIANT)

All exact numerical game parameters in this repository come directly from the **project owner's manual in-game screenshots**, NOT from automated web scrapers:

- `heroes/*/skill/` (**566 screenshots**): Exact cooldowns, mana costs, base damages, and AD/AP/HP scaling ratios (`data/hero_skills_full.json`, 534 structured skills across 130 heroes).
- `heroes/*/status/` (**268 screenshots**): Exact Lv. 1 and Lv. 15 hero attributes (`data/hero_status_lv1.json`, `data/hero_status_lv15.json`, `data/hero_level_stats.json`, `data/hero_level_stats.csv`).
- `item/*/` (**159 screenshots**): Exact item stats, gold prices, and passive descriptions (`data/items.json`, 114 items with patch-note overrides in `data/items_overrides.json`).
- **Role of Web Scrapers**: External wikis (Liquipedia, AoV Fandom) were used solely as an initial English text skeleton and are frequently outdated relative to the official Thai server client. Always credit the owner's in-game screenshots as ground truth.

---

## 2. Core Datasets (`data/`)

| File | Contents | Key Scope |
| :--- | :--- | :--- |
| `heroes_130_full.json` / `heroes_130_summary.csv` | Full hero catalog | **130 / 130 heroes** up to Evita (Oct 2026), Tamyn (Jul 2026), and Flowborn (Marksman & Mage) |
| `hero_skills_full.json` | Structured skill attributes | **534 skills** (`>= 4` per hero) with numeric cooldown/mana arrays & scalings |
| `matches_draft_full.json` | Historical pro match archive | **4,387 pro games** (RPL, APL, AIC, AOG, GCS from 2024–2026), 0 unmapped heroes |
| `matches_training.json` | Curated SOTA training set | **3,570 games (2025–2026 only)**; all 817 games from 2024 excluded |
| `true_pick_order.json` | Screenshot-verified pick sequences | **1,868 games** (100% of 2026 games; **52.3%** of training set) |
| `hero_draft_stats.csv` | Meta rates & lane distributions | 5-lane distributions, pick/ban/win/presence rates |
| `synergy_matrix.csv` / `counter_matrix.csv` | Pairwise graph edges | **2,562** ally synergy pairs & **6,212** enemy counter pairs |
| `mechanical_matchups_130x130.csv` | 1v1 simulated combat matrix | **16,770** directional matchups (`8,385` pairs) across Lv.4, Lv.10, Lv.15 |
| `counter_item_flips.csv` | Lv.15 item counter adaptations | **235** single-item matchup reversals |
| `arcana.json` / `enchantments.json` | Rune & enchantment catalogs | **30** Tier-III Arcana & **33** Enchantments across 4 factions |
| `hero_tier_overrides.json` | Manual meta overrides | Tiers for new, reworked, or low-sample heroes (`Evita`, `Zanis`, `Ata`) |
| `dataset_metadata.json` | SSOT metrics cache | Synchronized across docs via `python scripts/sync_metadata.py` |

> **Off-Limits Folder**: `data/vod_analytics/` is the owner's paused WIP. Never read, move, modify, or inspect it unless explicitly requested.

---

## 3. ML & Search Architecture (`src/`)

1. **`RoVDraftGNNTransformer` (`src/ml/sota_model.py`; training entry `src/ml/train_sota_model.py`, shared setup in `src/ml/sota_common.py`, data loading in `src/ml/sota_data.py`; Parsimonious SOTA v2 + `--legacy-v1` compat)**:
   - **Multi-Relational Hero GNN**: Computes hero embeddings across four typed graphs (`adj_copick`, `adj_synergy`, `adj_counter`, `adj_countered_by`) plus leak-free 37-dimensional rich hero features (`ref_ord=ref_train_ord`) and 35-day fast patch priors (`w_patch`), alongside causal ban graphs (`ban_response_mat`, `ban_unlock_mat`, `ban_chain_mat`).
   - **Sequence Transformer**: 1-layer Post-Norm Transformer (`d_model = 256`, `nhead = 4`, `num_layers = 1`, `norm_first = False`) encoding the sequential 18-step ban/pick trajectory alongside compact Dual-Side Global Ban pool context (`d_model + 12`: `acting_gb_emb` + ally/enemy lane/count).
   - **Policy & Anti-Symmetric Detached Value Heads**: Bounded neural temperature dot-product policy logits (`max_neural_temp = 3.0`, partner-guided label smoothing on `SIMULTANEOUS_PARTNER_STEP`) paired with a ~34K-param zero-sum anti-symmetric value MLP (`use_anti_sym_value=True`, detached backbone gradients), Rolling Elo/side deconfounding, and post-hoc `calibrate_value_head_temperature` (`win_logit_scale`).
2. **Inference & Lookahead (`src/backend/predictor.py` with `predictor_common.py`, `predictor_lanes.py`, `predictor_forecast.py` and `predictor_matrix.py`, `src/backend/search/draft_mcts.py`, `scripts/export_onnx.py`)**:
   - `RoVDraftPredictor` and `OnnxDraftModel` forward both `ally_global_bans` and `enemy_global_bans` (14-input ONNX graph when `use_dual_global_ban` is enabled), handle canonical Thai server hero name normalization, phase masking, Global Ban filtering, and synergy/counter/mechanical-matchup explanations.
   - `DraftMinimaxSearch` performs multi-step lookahead over `DRAFT_STEPS` to anticipate opponent counter-picks.
3. **Data Builders, Scrapers & Baselines (`src/ml/build_training_dataset.py`, `src/ml/build_draft_stats.py`, `src/ml/scrape_matches.py`, `src/ml/scrape_heroes.py`, `src/ml/train_draft_model.py`)**:
   - Construct the 2025–2026 training set, compute pairwise synergy/counter/lane matrices, normalize Liquipedia/AoV hero data, and benchmark against the legacy baseline model.

---

## 4. Backend, Persistence & Frontend

- **Generated API contract**: Run `npm --prefix src/frontend run gen:api` with the pinned Python dependencies installed after changing FastAPI schemas. The generator imports `app.openapi()` locally and writes `src/frontend/src/api/generated.ts`. CI regenerates it and checks for a diff. The frontend uses generated types for team membership, match-copy responses, and Ranked counter items.

- **FastAPI (`src/backend/api.py` with routers in `src/backend/routes/`, `src/backend/config.py`, `src/backend/schemas.py`, `src/backend/analytics.py`, `src/backend/sample_analytics.py`)**: Serves `src/frontend/dist` in dev and `src/frontend/dist-prod` in production. Draft Board and Ranked separately use `/predict` and `/predict/ranked`. Account state uses `/draft/session` and `/draft/ranked-pool`; the legacy `/draft/practice-history` remains available for compatibility. The application also exposes `/auth/*`, `/billing/*`, `/inbox/*`, `/analytics/sample`, `/telemetry/*`, and `/feedback`. Owner-only API requests (including `/admin/growth`) fail closed with `404`. Combat APIs are dev-only.
- **Server-Side Sample Scrim Analytics (`src/backend/sample_analytics.py` with `sample_analytics_core.py`, `sample_analytics_advanced.py` and `sample_analytics_period.py`)**: Computes read-only Scrim Analytics (`get_sample_analytics`) for the anonymized RPL 2026 Summer sample (`configs/sample_scrim_rpl_2026_summer.json`, `SAMPLE LEAGUE 2026`) behind `GET /analytics/sample` (`_sample_analytics_limiter`: 60 requests / 60s per IP, `Cache-Control: public, max-age=300`). Raw match arrays stay strictly server-side; only aggregated `stats`, `allStats`, `advanced`, and `periodDiff` payloads are returned, constrained to coarse `datePreset` scopes (`all`, `last7`, `last30`) and validated `team` / `opponent` names.
- **Stochastic & Statistical Analytics Engine (`src/backend/analytics.py`)**: Pure-Python (`math`) quantitative engine computing Fader-Hardie BG/NBD `P(Alive)` & 7-day repeat forecasts, Pfeifer-Carraway 3x3 Markov retention transitions & 14-day finite-horizon expectations, right-censored Kaplan-Meier survival curves (`S(t)` with Greenwood 95% CIs), Bayesian `Beta(1, 3)` WTP posteriors with Wilson 95% CIs, Katz log-RR CIs, Kohavi statistical power (`MDE = 10pp`) & `p95 <= 500ms` latency guardrails, Sifa behavioral feature-to-WTP Spearman correlations/lifts, and piecewise-linear latency quantiles (`p50`/`p95`).
- **SQLite Store (`src/backend/db.py`, per-domain mixins in `src/backend/userdb/`)**: Stores `users` (`scrypt`), `auth_sessions`, `user_oauth_accounts` (Google & Discord OAuth 2.0 PKCE), isolated `user_draft_states`, `user_practice_histories`, `user_combat_builds`, `daily_visits` (`client_id`, `visit_date`, `user_id`, `predict_count`, `device_type`), `user_usage_daily` (per-member daily `predict_count`, `draft_save_count`, `practice_complete_count`, `rank_game_count`), `page_visits_daily` (one row per `client_id`, `visit_date`, `page` and account `user_key`, with optional `user_id`, from `POST /telemetry/page`; 90-day retention), `site_events_daily`, `pricing_survey_responses`, `user_feedback`, and `RateLimiter` state (`data/rov_app.db` locally or `/app/db/rov_app.db` in Docker).
- **Stripe Billing & Free Pro Promo (`src/backend/billing.py`, `src/backend/api.py`, `src/backend/db.py`, `src/backend/config.py`)**: Dual-mode `/billing` routes create one-time PromptPay Checkout Sessions (sandbox in development, live when `ROV_ENV=production` + `ROV_STRIPE_LIVE_ENABLED` + live keys). Signed webhooks record payments in `billing_orders` and activate `billing_passes` in the same SQLite transaction. Promotional Free Pro claims (controlled by `ROV_FREE_PROMO_UNTIL`, default `2026-12-07T00:00:00+07:00`) record idempotent per-account grants in `promo_claims` via `POST /billing/promo/claim` and activate a `pro` row in `billing_passes` until expiry without overwriting existing paid passes. Duo and Business (`team_pro`) use `team_invites`, `team_memberships`, and `team_history`, while `hero_pools` stores per-account and shared team 5-lane Hero Pools keyed by normalized team name. Membership and history access depend on the owner's active group pass, and seat and history capacity checks run in write transactions.
- **Paid workspaces (`BillingSandbox.tsx`, `TeamSandbox.tsx`, `DraftHistoryModal.tsx` + `components/history/`)**: Profile displays billing, member management, and invitations. The Draft Board switches between personal and shared history for active group members; shared history renders through `DraftHistoryTeamList`, with export, overlays, footer and hero previews split into `components/history/`. Copies preserve the original personal game. Opening a shared game on the Draft Board does not add it to personal history. The account and shared workspace enforce independent capacity limits.
- **Team Global Ban previews**: Each newly recorded game stores an optional snapshot of both teams' used heroes and the universal bans. Team History reads that snapshot directly when displaying or opening a shared game. Legacy games can lack a snapshot, and the viewer's personal series history cannot supply one.
- **Tournament and series identity**: Active drafts and saved game payloads carry an optional tournament reference. New series use stable IDs so rematches with identical names keep separate game counts and Global Bans. Legacy series keep their name-based grouping and appear under No tournament until assigned. Users can create a tournament from multiple saved series in History. Personal assignment updates selected series in the draft state. Team assignment resolves all selected series within the active team and updates their games in one transaction after validating permissions. Later shared games inherit their series tournament. Existing SQLite tables store the optional fields in their JSON payloads.
- **History names**: Tournament renames keep the tournament ID and update all games in its history source. The series editor updates the display title, shared game name, and Team A and Team B names. It keeps the legacy grouping name as a stable key and maps team names to the blue and red sides of each game. Later games inherit the edited names. Shared edits validate permissions across all affected games and apply the requested changes in one transaction.
- **Draft history compatibility**: Session sync and history reads preserve archived pick and ban slots, including legacy games with a hero in both lists, and preserve existing games above the current Free cap. The server rejects additional games when the account is at or above capacity. Team History copies, JSON imports, and prediction requests retain their duplicate-hero checks. On startup the draft board retries a newer browser snapshot when the server has an older revision.

- **In-app inbox**: SQLite stores broadcasts and targeted messages in `inbox_messages`, with read state in `inbox_reads` for members. The inbox returns the latest 30 messages visible to the current session. Guest reads stay in browser storage. Feedback quotes are scoped to their original author. Account deletion cascades to targeted messages so they cannot become broadcasts. The admin inbox routes use the same fail-closed authorization as the feedback dashboard.

- **Post-draft game plan**: `POST /draft/game-plan` uses `src/backend/game_plan.py` to build a plan from the finalized picks, lane overrides, hero skill facts, and the served draft graph. Explicit lane selections take precedence. The endpoint runs without model inference or external services. The hero grid remains the default after 18 steps, with a toggle for opening the Game Plan. Editing a slot or invalidating the completed board closes the panel. Saving the result is a separate action.

- **Automated inbox notices**: PromptPay settlement and team invite creation write localized private notices inside the transaction that changes the order or invite. Loading the inbox checks for a pass expiring within 72 hours and falls back to the team owner's pass for members without active passes of their own. The inbox shows the latest invitation for an active invite or membership. The browser refreshes when it becomes visible and every five minutes while visible. A partial unique index on recipient and deduplication key protects retried events and concurrent reminder checks.

- **Optional Coach Brief**: `POST /draft/coach-brief` sends server-computed game plan facts to Gemini after an eligible user's manual request. `coach_brief_usage_daily` tracks account quota and cooldown. `coach_brief_global_daily` tracks the global spend cap. Both quotas reset at midnight in Bangkok. Provider failures restore the account's quota while the global attempt and 20-second cooldown remain. Complete responses with long fields are trimmed before validation. `coach_brief_cache` leases requests across workers and retains validated briefs for up to 30 days. Cache hits bypass provider limits. The regular plan remains available when the provider fails.
- **Tournament analytics**: Selecting a tournament starts with every team in its history source. The overview counts each game once, shows Blue and Red results, and counts picks and bans across both sides. Series and saved-date filters apply before aggregation. Selecting a team brings back its team-specific analytics.
- **Scrim presentation and browser storage**: `ScrimDashboardView.tsx` owns filters, source selection, and requests. `scrim/ScrimDashboardResults.tsx` keeps the insight header and dispatches to `ScrimAllTeamsResults.tsx` or `ScrimTeamResults.tsx`; the team overview tab is in `ScrimTeamOverview.tsx`. These components use shared cards from `ScrimDashboardCards.tsx` and `ScrimAdvancedCards.tsx`. Insight links scroll after React commits the selected tab. Frontend browser-storage calls pass through `utils/storage.ts`, preserving existing keys and leaving blocked-storage recovery with the caller. The `/analytics` tab bar is right-aligned and pinned on desktop. Stats return full lists (lane pools, pick-slot heroes, comp matchups, rising/falling heroes), and cards show a short preview with a View All toggle. The Python twin `sample_analytics.py` must stay uncapped too; `tests/test_scrim_parity.py` and `scrimAdvancedStats.test.ts` enforce this.
- **Draft sessions**: `useDraft.ts` coordinates board state, prediction, and sync. `utils/draftSession.ts` handles JSON imports, payload normalization, guest migration, and browser snapshots. `hooks/useDraftSeriesActions.ts` owns series switching, saved games, snapshots, imports and history clearing, `hooks/useDraftHistoryActions.ts` owns history edits and removal, while `hooks/useHeroCatalog.ts` shares the hero request cache.
- **React 19 UI (`src/frontend/src/`)**: Built with TypeScript, Vite, and Tailwind CSS 4. Includes `DraftBoardView`, `PracticeDraftView` (`/practice`), `RankAssistantView` (`/rank`), `ProfileView` (`/profile`), `AdminDashboardView` (`/admin`), `ScrimDashboardView` (`/analytics`), and the dev-only `CombatLab`, `MetaLab`, and `TierListView`. `telemetry.ts` batches events for the first-party dashboard, while `analytics.ts` handles PostHog for client product analytics.

---

## Related Wiki Articles

- [`sota_v2_architecture_and_principles.md`](sota_v2_architecture_and_principles.md)
- [`draft_invariants_and_pitfalls.md`](draft_invariants_and_pitfalls.md)
- [`production_hyperparameters_and_hpo.md`](production_hyperparameters_and_hpo.md)
- [`combat_engine_and_mechanics.md`](combat_engine_and_mechanics.md)
- [`production_deployment_and_ui.md`](production_deployment_and_ui.md)
