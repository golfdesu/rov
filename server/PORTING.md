# Rust port record

The Python backend (FastAPI, `src/backend`) was replaced by this workspace. <!-- docs-sync: ignore -->
Each module was ported with a parity test against fixtures recorded from the Python backend
(`tests/fixtures/rust_parity/`). The recorders were deleted with the Python code, and the fixtures are now Rust
snapshots: after a deliberate change (a retrained model, new pro games, a rule change) run
`UPDATE_SNAPSHOTS=1 cargo test --release` in `server/`, review the fixture diff, and commit it with the reason.
`db_scenarios.json` is the exception: its table dumps still come from the Python recording and are edited by hand.
`http_scenarios.json` re-records statuses and bodies only; header changes must be fixed by hand.
The tables below record where each former Python module went.

## Ported (rov-core)

| Python module | Rust | Parity |
| :--- | :--- | :--- |
| `src/shared/draft_mcts.py` (encoding, steps) | `encoding.rs`, `draft_steps.rs`, `model.rs` | `model_parity.rs` (148 rows) |
| `predictor.py`, `predictor_lanes.py`, `predictor_forecast.py`, `predictor_common.py` | `predictor/` | `predict_parity.rs` (276 boards) |
| `skill_mechanics.py` | `combat/skill_mechanics.rs` | `facts_parity.rs` |
| `game_plan_facts.py` (facts, macro knowledge) | `game_plan/facts.rs` | `facts_parity.rs` |
| `seo_data.py` (`HERO_REWORKS`, `_match_date`) | `dates.rs` | unit test |
| `ranked_assistant.py` | `ranked/` | `ranked_parity.rs` (240 boards) |
| `game_plan.py` (`build_game_plan`), `game_plan_macro.py` | `game_plan/plan.rs`, `game_plan/macro_calls.rs` | `game_plan_parity.rs` (260 drafts) |
| `predictor_lanes.py` (`saved_game_lanes`) | `predictor/lanes.rs` | `game_plan_parity.rs` (80 cases) |
| `combat_calculator.py`, `combat_data.py`, `combat_skill_damage.py`, `combat_sim*.py`, `combat_terrain.py`, `combat_runes.py` | `combat/` | `combat_parity.rs` (310 cases) |
| `sample_analytics*.py` | `analytics/sample/` | `sample_analytics_parity.rs` (241 cases) |
| `hero_catalog.py` | `catalog.rs` | `catalog_parity.rs` (130 heroes) |
| `seo_data.py`, `seo_pages.py`, data and payloads of `routes/seo.py` | `seo/` | `seo_parity.rs` (130 heroes, byte-exact HTML) |

## Ported (rov-db)

| Python module | Rust | Parity |
| :--- | :--- | :--- |
| `db.py` (schema, migrations, helpers, `AuthUser`) | `lib.rs`, `conn.rs`, `schema.rs` | `db_scenarios.rs` (sqlite_master compared) |
| `userdb/accounts.py`, `_prune_stale_if_full` | `accounts.rs` | `db_scenarios.rs` |
| `userdb/billing.py`, `userdb/inbox.py` | `billing.rs`, `inbox.rs` | `db_scenarios.rs` |
| `userdb/teams.py`, `userdb/history_log.py`, `userdb/user_state.py` | `teams.rs`, `history_log.rs`, `user_state.rs` | `db_scenarios.rs` |
| `analytics.py`, `analytics_stats.py`, `userdb/admin_stats.py` (`get_admin_statistical_analytics`) | `analytics.rs`, `analytics_stats.rs` | `db_scenarios.rs` (strict float equality) |
| `userdb/telemetry.py`, `userdb/admin_stats.py` (`get_admin_stats`), `userdb/admin_reports.py`, `analytics.exclude_owner_activity` | `telemetry.rs`, `admin_stats.rs`, `admin_reports.rs`, `owner.rs` | `db_scenarios.rs` |

`dump_db_scenarios.py` runs scripted `UserDatabase` calls with a fake clock and fixed tokens (the k-th token call
returns bytes k, k+1, ... mod 256, as `FixedTokens` does) and stores each result and a dump of every table. The Rust
test replays the steps through `rov_db::dispatch` (also behind `rov-cli db`); integers and floats must match by storage class.

Two Python behaviours are injected rather than ported into rov-db:
- `RecordedDraftGameSchema.model_validate(game).model_dump()` (team copies of stored games) is
  `UserDatabase::game_normalizer`; rov-server installs the schema. The test uses a field-order normalizer.
- `_restore_team_games` iterates a Python set of tiers (hash order); Rust restores tiers in first-seen order.

Constant tables were exported mechanically from the Python modules into `server/rov-core/data/` and are embedded
at compile time. Those JSON files are now the source: edit them directly (and keep screenshot evidence for numbers).

Python 3.12+ `sum()` over floats uses compensated summation: use `pyfloat::py_sum` where the Python code calls
`sum()`. Fixtures are read with serde_json `float_roundtrip`, so expected floats parse exactly.

Sample analytics payloads are 200-600 KB, so their fixture stores a SHA-256 of a canonical text form (floats as
`.9e`) per case. Run `dump_sample_analytics.py --full` to write the payloads to `server/target/parity/` and the test
prints differing paths. `math.erfc` is the C library `erfc` on both sides.

## Ported (rov-server)

| Python module | Rust | Parity |
| :--- | :--- | :--- |
| `config.py` (`Config`), `api_security.py`, `request_log.py`, `db.RateLimiter` | `config.rs`, `security.rs`, `request_log.rs`, `ratelimit.rs` | `http_scenarios.rs` |
| `api.py` (state, static mounts, SPA routes), first routes of `routes/auth.py` | `state.rs`, `static_files.rs`, `routes/basic.rs` | `http_scenarios.rs` |
| `routes/auth.py` (account and inbox routes), request validation (pydantic, FastAPI 422) | `routes/auth.rs`, `validate.rs`, `auth.rs` | `http_scenarios.rs` (`auth_accounts`) |
| `app.openapi()` (FastAPI + pydantic JSON schema) | `openapi.rs`, `openapi_ops.rs`, `schemas/spec_only.rs` | `tests/openapi.rs` (whole spec); `generated.ts` from the Rust spec has an empty diff |
| OAuth routes of `routes/auth.py` (Google, Discord) | `routes/oauth.rs` | `http_scenarios.rs` (`oauth_google`, `oauth_discord`, `oauth_off`; provider requests compared) |
| `routes/seo.py` | `routes/seo.rs` (pages and payloads from `rov-core::seo`) | `http_scenarios.rs` (`seo_pages`) |
| `routes/billing.py`, `billing.py` (Stripe Checkout and webhook) | `routes/billing.rs`, `routes/billing_team.rs`, `schemas/billing.rs`, `stripe.rs` | `http_scenarios.rs` (`billing_checkout`, `billing_team`, `billing_off`; Stripe requests compared) |
| `routes/admin.py`, `schemas_admin.py`, Cloudflare stats of `api.py` | `routes/admin.rs`, `schemas/admin.rs` | `http_scenarios.rs` (`admin_routes`) |
| Coach brief (`routes/predict.py`, `coach_brief_facts` and `generate_coach_brief` of `game_plan.py`) | `routes/coach.rs`, `pyjson::dumps_ascii` | `http_scenarios.rs` (`coach_brief` with a Gemini stand-in, `coach_disabled`, `coach_cache_keys_match_python`) |
| `routes/predict.py` (all but the coach brief), request models of `schemas.py` and `schemas_game_plan.py` | `routes/predict.rs`, `schemas/predict.rs` | `http_scenarios.rs` (`predict_routes`, `predict_production`) |
| `routes/combat.py`, combat builds of `routes/sync.py`, `schemas_combat.py` | `routes/combat.rs`, `schemas/combat.rs`, `Proc::to_json` | `http_scenarios.rs` (`combat_routes`, `combat_production`) |
| `routes/sync.py` (all but combat builds), `schemas_history.py`, `schemas_common.py`, sync models of `schemas.py` | `routes/sync.rs`, `model.rs`, `schemas/` | `http_scenarios.rs` (`sync_routes`) |

`dump_http_scenarios.py` runs requests through Starlette's TestClient with a fixed environment, the fake clock and
fixed tokens, and a small UI build (`tests/fixtures/rust_parity/http_dist/`). The Rust test replays them with
`tower::ServiceExt::oneshot` and compares the status, selected headers and the exact body bytes. File ETags hash the
modification time, so they are skipped for static files. ONNX Runtime allows one environment per process, so the
test loads the predictor once (`AppState::load_predictor`) and shares it.

## Not ported, by decision

- `predictor_matrix.py` (`predict_matrix`): only tests call it; no route uses it.
- The Ranked matchup index reloads on CSV change in Python; Rust loads it once at start-up (the server restarts on deploy).

## Deferred to rov-server

- `/combat/stats` returns `procs` dicts; Rust keeps procs as a struct, so the route needs a serializer.
- FastAPI `response_model` coerces some ints to floats (for example `sources.level` on `/combat/stats`); match it in the route layer.
- `game_plan.py` coach brief (`coach_brief_facts`, `_trim_brief_text`, `generate_coach_brief`): the cache key hashes
  Python `json.dumps` output, so it needs a Python-compatible JSON writer and the Gemini HTTP client.

## Remaining

Nothing: the Python backend is deleted. Offline scripts use `rov-cli combat` / `rov-cli db`, tests drive the release
binaries (`tests/rust_backend.py`, `tests/rust_combat.py`), and `src/shared/` keeps the Python twins training needs.
Deploying the cutover is a separate release (see `docs/releases/`).
