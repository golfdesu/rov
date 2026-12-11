# AGENTS.md — RoV Pro Draft Intelligence & SOTA GNN-Transformer Manual

Shared agent rules are imported below:

@~/.gemini/config/AGENTS.md

---

## Session Quick Start (Read First)

Repository: **RoV Pro Draft Intelligence** (`https://github.com/golfdesu/rov.git`).

### Current System Status
| Component | Status & Verified Metrics |
| :--- | :--- |
| **Hero & Skill Database** | **130 / 130 Heroes** (`data/heroes_130_full.json`, `data/heroes_130_summary.csv`, `data/hero_skills_full.json`) up to **Evita** (Oct 2026), **Tamyn** (Jul 2026), and **Flowborn (MM & Mage)**, each `>= 4` skills with numerical cooldown/mana, base damage, and AD/AP/HP scaling. |
| **Pro Match Archive** | **4,387 Complete Pro Games** (`data/matches_draft_full.json`) across RPL, APL, AIC, AOG, GCS (2024–2026) with Global Ban tracking and **0 unmapped hero names**. |
| **Curated Training Dataset** | **3,570 Games (2025–2026)** (`data/matches_training.json`). All 817 games from 2024 are strictly excluded to remove legacy meta noise; includes all 1,868 games from 2026 with 100% verified true pick order. **True Pick Order coverage = 52.3%** (1,868 / 3,570 games). |
| **Draft Web UI** | React 19 + Vite + Tailwind 4 (`src/frontend/`), served by FastAPI via `src/frontend/dist` (dev) or `src/frontend/dist-prod` (`VITE_DRAFT_ONLY=true` prod); 130 square icons (`src/frontend/public/avatars/`), Thai canonical names, Guest/Account portal (Username/Password, Google/Discord OAuth 2.0 PKCE, `/privacy`, `logo.png`). |
| **SOTA Architecture** | `RoVDraftGNNTransformer` (`src/ml/sota_model.py`, exported by `src/ml/train_sota_model.py`): Multi-Relational Hero GNN (`adj_copick`, `adj_synergy`, `adj_counter`, `adj_countered_by`) + Transformer + Bounded Neural Temperature Gate + Policy & Win Heads. |
| **H100 Optuna HPO** | 80 Policy-Focused Trials on ERAWAN HPC (`best_params/sota_rov_top5_trials.json`, `configs/selected_production_params.json`, 37-dim hero features, 60d winning recency decay, release-date masking, Global Ban context, Stage-2 full refit). |
| **Champion Performance** | (Selector 2026-12-09) **Served Val Loss = `2.75513`**, WinAcc = `57.04%`, Top-1 = `24.97%`, Top-5 = `63.34%` (60d half-life, release-date masking + Stage-2 Full Refit on 3,570 games through Dec 6, 2026) \| **HPO Rank #1 & Safest (Trial #41) Val = `2.78153`**, Gap = `+0.15366`, Top-1 = `24.03%`, Top-5 = `61.14%`, WinAcc = `58.12%`, `2,643,177` params (Parsimonious SOTA v2, Job 88409). Always re-quote from the selector script (Rule 12). |

---

## 1. Hard Constraints & Anti-Bug Guardrails (NON-NEGOTIABLE)

Every AI agent (including fast models like `3.8flash`) MUST strictly obey these invariants:

1. **Liquipedia Pick Ordering Trap (`t1h1..t1h5`)**: `t1b1..t1b4` are chronological Bans (`Phase 1 = b1,b2`, `Phase 2 = b3,b4`), but `t1h1..t1h5` are in-game lanes (`DS_Lane, Jungle, Mid, Dragon_Lane, Roam`), NOT pick order. Always use `order_team_picks_by_draft_logic()` (defined in `src/ml/sota_data.py`, imported from `src/ml/train_sota_model.py`) for Phase 1 (`P1..P3`) vs Phase 2 (`P4..P5`).
2. **Data Augmentation Invariant (`augment_factor`)**: **NEVER** set `augment_factor > 2` or shuffle across Phase 1/2 (`Val Loss > 4.30`). Production & H100 HPO use `augment_factor = 1`.
3. **Locked SOTA Capacity**: Production architecture is locked to **`d_model = 256`, `num_layers = 1`, `nhead = 4`** (`head_dim = 64`, 2.47M params; sequence `<= 17` tokens, `>= 3` layers overfit). Edge CPU candidate is **`d_model = 128`, `num_layers = 1`, `nhead = 4`** (643K params).
4. **ERAWAN HPC (`compute4` H100)**: Require `#SBATCH --partition=gpu-h100` and `#SBATCH --gres=gpu:1`. **NEVER** call `torch.compile()` (no `Python.h`). Always use `GPUTensorBatcher` + vectorized `evaluate_sota_model()` (zero `.item()` loops).
5. **CLI Flag Naming (`predict_draft_cli.py`)**: Action flag is `--mode pick` or `--mode ban` (NOT `--action`).
6. **Linting & Frontend Rules**: **Line budgets** (`test_source_file_line_budgets`): every `src/` file stays under 1,500 lines (the legacy exception list is now empty; adding an entry needs a reason in the same commit). Never compress or move code just to fit; split the file instead when practical. `generated.ts` and `englishMessages.ts` are exempt. Size guide: React components about 600–800 lines; pure stats, schema or calculation modules up to 1,500. `run_all_audits.py` lists files over 800 as an advisory; when you edit one, split out the part you are changing (move code verbatim, keep import paths stable with re-exports, update `docs/ARCHITECTURE_MAP.md`). Autonomously run `ruff check --fix .` and `ruff format .` after Python edits; for `src/frontend/` changes follow scoped `src/frontend/AGENTS.md` and run `npm run lint && npm test && npm run build` (after `src/backend/schemas.py` changes also run `npm run gen:api`; after scrim-stat changes keep `tests/test_scrim_parity.py` green). The one-command gate is `python .agents/skills/full-stack-bugfix-optimizer/scripts/run_all_audits.py` (same checks as CI).
7. **Hero Canonical Names (Thai Server Default)**: Canonical default across `data/`, `models/`, `src/`, `src/frontend/` is Thai server naming (`Mortos`, `Celica`, `Riktor`, `Kaine`, `Stuart`, `Helen`). Aliases (`Arthur->Mortos`, `Brunhilda->Celica`, `Richter->Riktor`) normalize in `src/ml/scrape_matches.py` and `src/backend/predictor.py`. Regenerate icons only via `python scripts/fetch_hero_icons.py` (`src/frontend/public/hero_images.json`).
8. **Combat Calculator (`src/backend/combat_calculator.py`; constants and tables in `combat_data.py`, duel sim in `combat_sim_setup.py` + `combat_sim.py`)**: Mitigation is `600 / (600 + max(0, (def - flat_pierce) * (1 - pct_pierce)))`; only `ENCHANTMENT_EFFECTS` entries affect stats (never invent unverified values); base attack speed assumes `BASE_ATTACKS_PER_SEC = 1.0`.
9. **Changelog, Production Log, WikiSkill & English Docs**:
   - Start at the [changelog index](CHANGELOG.md) and read at least the three latest entries before starting. Before finishing, prepend an English entry to its Bangkok date group in the matching `docs/changelog/YYYY-MM-DD.md` file. Use the index's 14-day Sunday-to-Saturday cadence and update the index when a new period starts.
   - Before touching/deploying to `20.2.210.230` / `minidraft.app`, read `.wikiskill/wiki/production_deployment_and_ui.md` Section 6 (environment, VM rules, diagnostics, safety) and the newest entry in `docs/releases/` via the `docs/PRODUCTION_RELEASES.md` index (the newest entry is the live state; there is no snapshot). On release/hotfix prepend an entry stating the deployed commit, served bundle, backup, verification and rollback to the matching 14-day period file; **never** run `git pull` on the VM for docs/wiki/tests/scripts-only commits.
   - Update `.wikiskill/wiki/` (and `.wikiskill/traces/` for major changes) when adding modules/tables/views; sync metrics via `python scripts/sync_metadata.py` and verify via `python .wikiskill/skills/scripts/preflight_check.py`.
   - **STRICT English Requirement**: All markdown docs, `CHANGELOG.md`, `docs/PRODUCTION_RELEASES.md`, and `SKILL.md` MUST be strictly in English.
10. **Off-Limits Folder (`data/vod_analytics/`)**: **NEVER** read, modify, delete, move, tidy, or propose work in `data/vod_analytics/` unless explicitly requested by the user in the current session.
11. **Reading Draft Screenshots (`data/draft_screenshots/`)**:
    - Captured at last hero lock BEFORE lane swaps: on-screen order is chronological (`B1..B5` / `R1..R5`), NOT HUD/lane order (`h1..h5`). **NEVER** bind player name under a screen slot to their Liquipedia `h1..h5` lane.
    - Path layout: `<tournament>/week<N>/<year>_w<week>_d<day>_m<match>_g<game>_<season>_<league>_<teamA>_vs_<teamB>.png` (e.g. `2026_rpl_winter/week1/2026_w1_d1_m1_g1_win_rpl_kog_vs_bru.png`), lowercase team codes (`kog`, `bru`, `gjc`, `hd`, `ten`, `fs`, `bac`, `ea`, `slx`). **Keep `<teamA>_vs_<teamB>` identical across G1–G5** (anchored on Game 1, never swap on side switch). Saigon Phantom = `sgp` (never `sp`), Supernova = `spn`.
    - Identify games by 10-hero set in `data/matches_draft_full.json` (+ screen title) and resolve blue/red per `series_id` + `game_number` there (never assume from filename). Rename unnamed captures into the matching folder.
    - Store in `data/true_pick_order.json` (`series_id`, `game_number`, `blue_picks`, `red_picks`, `source`, relative `screenshot`). Do not rewrite Liquipedia chronological bans.
    - **Left (Blue)** reads L->R; **Right (Red)** reads R->L (mirrored). Pick order: `B1 | R1 R2 | B2 B3 | R3 | (bans) | R4 | B4 B5 | R5`.
    - Verify portraits against `src/frontend/public/avatars/` (`src/frontend/public/hero_images.json`); hero set must match Liquipedia (flag mismatches; safe elimination only if 4 slots certain & 1 hidden).
12. **Skills Mirror & Metric Quoting**: Edit skills only in `.agents/skills/`, then mirror via `cp -r .agents/skills/. .claude/skills/` (`tests/test_skills_sync.py` enforces parity). End every skill with `**Related Skills**` (updating neighbors & Section 2 on additions). Always quote model metrics from `python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py`.
13. **Curated Training Dataset (`data/matches_training.json`)**: `data/matches_draft_full.json` (4,387 games) is archival (2024–2026). **STRICTLY FORBIDDEN to train production on 2024 data**: All 817 games from 2024 are excluded due to legacy meta noise. `data/matches_training.json` is active, containing **3,570 games strictly from 2025–2026** (1,702 from 2025 + 1,868 from 2026, through Dec 6, 2026 AIC) with **52.3% True Pick Order coverage** (1,868 / 3,570 games = 100% of 2026 games, verified from broadcast screenshots) — auto-loaded by `src/ml/train_sota_model.py`. Regenerate only via `python src/ml/build_training_dataset.py --min-year 2025`.
14. **Hero/Skill/Item Data Provenance (In-Game Screenshots Ground Truth)**: Exact hero level scalings (`data/hero_level_stats.*`, `hero_status_lv1.json`, `hero_status_lv15.json`), skills (`data/hero_skills_full.json`, 534 skills), and items (`data/items.json`, 114 items) come directly from **owner-captured in-game screenshots** (`heroes/*/skill/` 566, `heroes/*/status/` 268, `item/*/` 159). External wikis (Liquipedia/Fandom) were only a rough EN skeleton and are outdated; **always tell the truth** that these numbers come from owner in-game screenshots, never web scrapers.
15. **Billing, Owner Identity, Retired Controls, OAuth Secrets & VM Sparse-Checkout Lock**:
    - `minidraft.app` runs live PromptPay billing (`Pro`/`Duo`/`Business` — **STRICTLY use `Business` everywhere in UI, docs, and agent replies; never say `Team Pro`**, preserving `team_pro` only as the legacy SQLite/API enum) alongside a time-limited Free Pro promo (`free_pro_1796576400`, Dec 7, 2026). **Owner / Admin accounts are `@chayanin5392` (Admin) and `@golfdesu` (owner secondary/test account)** (do not mistake their test orders or feedback for external customers). **The `useLookahead` UI toggle was retired/removed** — never propose adjusting/moving a Lookahead button (see `.wikiskill/wiki/production_deployment_and_ui.md`).
    - Auth/state live in SQLite (`src/backend/db.py` -> `data/rov_app.db` or `/app/db/rov_app.db`): `scrypt` Username/Password + Google & Discord OAuth 2.0 PKCE (`user_oauth_accounts`). Secrets (`ROV_GOOGLE_*`, `ROV_DISCORD_*`, JSON) stay in gitignored `.env` / `.secrets/` (`test_no_secrets_in_tracked_files`).
    - **Production VM Lock (`~/rov` on `20.2.210.230`)**: Uses `git sparse-checkout --no-cone` limited to `/Dockerfile`, `/.dockerignore`, `/requirements.txt`, `/requirements-prod.txt`, `/deploy/**`, `/configs/**`, `/src/__init__.py`, `/src/backend/**`, `/src/frontend/**`, `/models/sota_draft_gnn_transformer.onnx`, `/models/sota_draft_gnn_transformer.meta.npz`, and the 13 serving `/data/*` files (`24` paths total; `src/ml/` never goes to the VM). **STRICTLY FORBIDDEN** to disable sparse-checkout, copy non-prod files (`tests/`, `scripts/`, `docs/`, `.wikiskill/`, `.agents/`, `.claude/`, `best_params/`, `models/archive/`, `models/*heuristic*`, `data/draft_screenshots/`), or `git pull` on VM for non-prod commits.

---

## 2. Repository Structure & Architecture

> Full directory map: [`docs/ARCHITECTURE_MAP.md`](file:///C:/Users/chaya/Documents/Program/Project/ROV/docs/ARCHITECTURE_MAP.md).
> User workflows, API routes, and test coverage: [`docs/FEATURE_MAP.md`](docs/FEATURE_MAP.md).

| Path | Purpose |
| :--- | :--- |
| `AGENTS.md` / `src/frontend/AGENTS.md` / `DESIGN.md` | Root and scoped agent rules, UI design spec |
| `CHANGELOG.md` / `docs/changelog/` | Changelog index and 14-day work logs |
| `docs/PRODUCTION_RELEASES.md` / `docs/releases/` / `docs/ARCHITECTURE_MAP.md` | Release period index; 14-day deploy/hotfix logs (newest entry = live state); full file map |
| `.agents/skills/` (mirrored to `.claude/skills/`) | 12 skills: `rov-data-guardian`, `hpo-parsimony-selector`, `erawan-hpc-ops`, `rov-draft-serving`, `draft-screenshot-reader`, `security-audit`, `frontend-e2e-inspector`, `moba-meta-intel`, `regression-guard`, `arch-perf-auditor`, `full-stack-bugfix-optimizer`, `docs-sync` (run it after refactors or when docs look stale) |
| `.wikiskill/` | LLM Wiki (`wiki/INDEX.md`, `traces/`, `skills/scripts/`) |
| `src/backend/` | Served code only: FastAPI (`api.py` + `routes/` routers, `db.py` + `userdb/` mixins, `schemas.py`, `config.py`, `billing.py`, `sample_analytics.py`), Predictor/MCTS (`predictor.py`, `search/draft_mcts.py`), Combat Engine (`combat_calculator.py`, `skill_mechanics.py`). Must not import `src/ml/` (enforced by `tests/test_architecture_boundaries.py`; the prod image ships without it) |
| `src/ml/` | Offline only: Trainer/HPO (`train_sota_model.py` entry + `sota_common.py`/`sota_data.py`/`sota_model.py`, `hpo_sota_optuna.py`), dataset builders, scrapers, `predict_draft_cli.py` |
| `src/frontend/` | React 19 + TS + Vite + Tailwind 4 UI (`DraftBoardView`, `/analytics` in `ScrimDashboardView` + `components/scrim/`, OAuth/Accounts; `dist/`, `dist-prod/`); vitest + fast-check tests (`npm test`), generated OpenAPI types (`src/api/generated.ts`), `utils/storage.ts` as the only localStorage access |
| `data/` & `models/` & `configs/` & `best_params/` | 130 heroes, 534 skills, 114 items, 30 arcana, 33 enchantments, 4,387 pro games, 3,570 training games, `true_pick_order.json`, 130x130 matchups; served checkpoint, `selected_production_params.json`, HPO trials |
| `scripts/` (`+ scripts/archive/`), `deploy/`, `Dockerfile`, `tests/` | Pipelines (`discover_mechanical_matchups.py`, `sync_metadata.py`, `export_onnx.py`), release preflight (`deploy_prod.py`, dry run by default), Docker/Caddy prod configs, Pytest suite incl. repo guardrails (`test_repo_guardrails.py`), backend/ml boundary and TS/Python scrim parity |

---

## 3. Common Development & Verification Commands

```bash
# 0. Quiet verification (silent on success, failing lines only; also npm run verify:fast|test|all)
python scripts/verify.py fast                                                  # ruff, ruff format, oxlint, tsc (~7 s)
python scripts/verify.py test                                                  # pytest -q -x, vitest
python scripts/verify.py all                                                   # fast + test + vite build + docs drift

# 1. Automated tests & data/HPO/meta/regression/security/perf audits
pytest -v
python .agents/skills/rov-data-guardian/scripts/audit_rov_data.py
python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py
python .agents/skills/regression-guard/scripts/audit_regression_guard.py
python .agents/skills/full-stack-bugfix-optimizer/scripts/run_all_audits.py   # one-command gate (add --fast while iterating)
python .agents/skills/docs-sync/scripts/audit_docs_drift.py                    # stale docs/skills/wiki (paths, links, counts, skill registry)
python scripts/deploy_prod.py --live <live commit>                             # release preflight dry run (no network)
python .agents/skills/security-audit/scripts/audit_security.py
python .agents/skills/arch-perf-auditor/scripts/audit_arch_perf.py
python .agents/skills/moba-meta-intel/scripts/query_meta_intel.py --tier-list --top 25
python .agents/skills/moba-meta-intel/scripts/query_meta_intel.py --emerging --top 15
python .wikiskill/skills/scripts/preflight_check.py
python .wikiskill/skills/scripts/validate_gating.py

# 2. CLI demo & SOTA training
python src/ml/predict_draft_cli.py --demo
python src/ml/train_sota_model.py --preset h100 --use-safest
python src/ml/train_sota_model.py --preset h100 --top-rank 1

# 3. Backend / Frontend servers & QA
cd src/frontend && npm install && npm run lint && npm test && npm run build && cd ../..
cd src/frontend && npm run gen:api && cd ../..          # after src/backend/schemas.py changes; CI fails on drift
uvicorn src.backend.api:app --reload --port 8000     # http://localhost:8000
cd src/frontend && npm run dev                   # http://localhost:3000 (hot reload)
python .agents/skills/frontend-e2e-inspector/scripts/audit_copy_i18n.py
python .agents/skills/frontend-e2e-inspector/scripts/inspect_frontend_e2e.py
python .agents/skills/frontend-e2e-inspector/scripts/audit_ux_ui.py

# 4. Python lint & format (Autonomous verification)
ruff check --fix . && ruff format .
```
