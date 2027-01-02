# RoV (Arena of Valor) Pro Draft Intelligence — SOTA GNN-Transformer

Comprehensive hero database covering all **<!-- meta:total_heroes -->130<!-- /meta:total_heroes --> heroes (up to Evita)**, pro match dataset with **<!-- meta:total_matches -->4,516<!-- /meta:total_matches --> complete games (RPL, APL, AIC, AOG, GCS from 2024–2026)**, and State-of-the-Art architecture (**`RoVDraftGNNTransformer`**) for sequential draft recommendation (Next-Pick / Next-Ban) and win rate estimation (`PredWin%`) under **Global Ban Pick** rules.

---

## Repository Structure

* `data/heroes_130_full.json` & `data/heroes_130_summary.csv` — Full 130-hero dataset with detailed skill descriptions and 10 capability flags.
* `data/matches_draft_full.json` & `data/matches_draft_flat.csv` — <!-- meta:total_matches -->4,516<!-- /meta:total_matches --> pro match drafts with chronological ban/pick sequences and per-series Global Ban tracking.
* `data/matches_training.json` — Curated training set: <!-- meta:training_matches -->2,807<!-- /meta:training_matches --> games from 2025–2026 (2024 excluded), <!-- meta:true_order_pct -->71.1%<!-- /meta:true_order_pct --> with screenshot-verified true pick order. Rebuilt via `python src/ml/build_training_dataset.py --min-year 2025`.
* `data/true_pick_order.json` — <!-- meta:tpo_games -->1,997<!-- /meta:tpo_games --> games with true chronological pick order read from broadcast draft screenshots.
* `data/hero_draft_stats.csv`, `data/synergy_matrix.csv`, `data/counter_matrix.csv` — Lane distribution stats across 5 main lanes, ally synergy matrix (<!-- meta:synergy_pairs -->2,416<!-- /meta:synergy_pairs --> pairs), and enemy counter matrix (<!-- meta:counter_pairs -->5,664<!-- /meta:counter_pairs --> pairs).
* `src/ml/train_sota_model.py` — SOTA **`RoVDraftGNNTransformer`** model (Multi-Relational Hero GNN + Multi-Head Draft Transformer + Bounded Neural Temperature Gate + Dual Policy & Win-Value Heads).
* `src/ml/predict_draft_cli.py` — CLI draft simulator and tournament scenario runner.
* `server/rov-db/` — SQLite multi-user store (`users`, `auth_sessions`, `user_oauth_accounts`, isolated per-user `user_draft_states` and `user_combat_builds`, `RateLimiter`).
* `server/rov-server/src/lib.rs` — Rust (axum) service endpoints (`/health`, `/heroes`, `/auth/*` including Username/Password and Google/Discord OAuth 2.0 PKCE, `/privacy`, `/draft/steps`, `/draft/session`, `/predict`, and dev-only `/combat/*`) plus static serving from `src/frontend/dist` (dev) or `src/frontend/dist-prod` (prod).
* `server/rov-core/src/combat/` — Combat calculations: hero attributes (level + items + Tier-3 arcana + enchantments), mitigated skill damage (armor/magic defense/flat and percentage pierce), and 1v1 duel simulator (**Stat & Duel Lab** tab in web UI, direct link: `/#lab`).
* `src/frontend/` — Broadcast-style draft web UI (React 19 + Vite + Tailwind CSS 4) displaying Thai server names (e.g. Mortos, Celica, Riktor), Guest/Account portal, and Global Ban Bo1–Bo7 series management.
* `deploy/` & `scripts/start_public_15d.ps1` — Production Docker Compose + Caddy TLS stack (`deploy/compose.yaml`, `deploy/Caddyfile`) and local Windows Cloudflare Tunnel runner (`minidraft.app`).
* `docs/ROADMAP.md` — Product and subscription roadmap with completed feature checklist and future backlog.
* `scripts/fetch_hero_icons.py` — Downloads 130 square hero icons to `src/frontend/public/avatars/`.
* `data/items.json` — 114 items (numeric stats, gold price, passives) from rovmeta.com with patch note corrections via `data/items_overrides.json` (rov.in.th).
* `data/hero_patch_history.json` — <!-- meta:patch_changes -->363<!-- /meta:patch_changes --> numerical hero balance adjustments across <!-- meta:patch_heroes -->101<!-- /meta:patch_heroes --> characters translated from official Taiwan patch notes (Garena TW) via `scripts/parse_tw_hero_patches.py`.
* `data/hero_level_stats.json` & `data/hero_level_stats.csv` — Exact level 1–15 stats scaling tables for all <!-- meta:total_heroes -->130<!-- /meta:total_heroes --> heroes (1,950 rows) built via `scripts/build_hero_level_stats.py`.
* `data/hero_skills_full.json` — Structured numerical catalog of <!-- meta:total_skills -->534<!-- /meta:total_skills --> hero skills for all <!-- meta:total_heroes -->130<!-- /meta:total_heroes --> heroes (cooldowns, mana costs, base damage, and AD/AP/HP scaling ratios across all skill levels) built via `scripts/build_hero_skills_catalog.py`.
* `data/arcana.json` — <!-- meta:arcana_tier3 -->30<!-- /meta:arcana_tier3 --> Tier-III Arcana runes (10 Red / 10 Purple / 10 Green, Thai server names) with exact numerical stats and icon mappings.
* `data/enchantments.json` — 33 official Enchantments across 4 factions (Veda, Lokheim, Afata, League of Humans).
* `scripts/fetch_arcana_and_enchantments.py` — Scrapes and parses Arcana runes and 33 Enchantments.
* `scripts/build_hero_skills_catalog.py` — Multi-source parser extracting and calculating exact skill numbers, cooldowns, and level scalings for all 130 heroes.
* `scripts/download_rov_apk.py` — Inspects APK/XAPK package structure and downloads official Garena RoV game client assets via HTTP Range Requests.
* `run_sota_rov_h100.sbatch` — SLURM job script for large-scale training on **NVIDIA H100 (`gpu-h100`)** nodes on **ERAWAN HPC**.

---

## Agent Skills & Audits

Operational runbooks for AI agents live in `.agents/skills/` (mirrored to `.claude/skills/`, enforced by `tests/test_skills_sync.py`). `AGENTS.md` is the master manual. The cross-session log is grouped into 14-day periods under `docs/changelog/`. [Changelog index](CHANGELOG.md)

| Skill | Audit / entry command |
| :--- | :--- |
| `rov-data-guardian` | `python .agents/skills/rov-data-guardian/scripts/audit_rov_data.py` |
| `draft-screenshot-reader` | Reads true pick order from `data/draft_screenshots/` into `data/true_pick_order.json` |
| `rov-draft-serving` | CLI, rov-server, web UI, and `pytest -v` runbook |
| `regression-guard` | `python .agents/skills/regression-guard/scripts/audit_regression_guard.py` |
| `frontend-e2e-inspector` | `python .agents/skills/frontend-e2e-inspector/scripts/inspect_frontend_e2e.py` |
| `security-audit` | `python .agents/skills/security-audit/scripts/audit_security.py` |
| `moba-meta-intel` | `python .agents/skills/moba-meta-intel/scripts/query_meta_intel.py --tier-list` |
| `hpo-parsimony-selector` | `python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py` (source of truth for model metrics) |
| `erawan-hpc-ops` | SLURM / H100 training and HPO runbook |
| `arch-perf-auditor` | `python .agents/skills/arch-perf-auditor/scripts/audit_arch_perf.py` |
| `docs-sync` | `python .agents/skills/docs-sync/scripts/audit_docs_drift.py` (stale docs, skills and wiki) |
| `full-stack-bugfix-optimizer` | `python .agents/skills/full-stack-bugfix-optimizer/scripts/run_all_audits.py` (one-command gate, same checks as CI) |

---

## Running on ERAWAN HPC (NVIDIA H100)

```bash
git clone https://github.com/golfdesu/rov.git
cd rov
sbatch run_sota_rov_h100.sbatch
```

Monitor job output:
```bash
tail -f logs/rov_sota_h100_*.out
```

---

## Inference via CLI

1. **Run 4 preset pro league draft scenarios:**
```bash
python src/ml/predict_draft_cli.py --demo
```

2. **Custom draft scenario:**
```bash
python src/ml/predict_draft_cli.py \
  --mode pick \
  --side blue \
  --phase 1 \
  --ally-bans "Rouie,Eland'orr" \
  --enemy-bans "Valhein,Florentino" \
  --ally-picks "Skud,Billow" \
  --enemy-picks "TeeMee,Hayate" \
  --global-bans "Toro,Marja"
```

---

## Web UI

```bash
cd src/frontend
npm install
npm run build
cd ../../server
cargo run --release -p rov-server
```

Open `http://localhost:8000`.

The local `release` profile uses incremental compilation. Run `cargo test --release` from `server/` for local tests, or `cargo test --profile dist` to verify the production configuration. Docker builds both Rust binaries with the `dist` profile, which uses ThinLTO and one codegen unit. The Windows MSVC linker is `rust-lld`.

**Stat & Duel Lab Tab**: Select heroes for both sides, configure level, 6-slot items, Tier-3 arcana (10 slots per color), and enchantments (Primary core 1-3 + Secondary 1-2) to inspect real-time stats, mitigated skill damage, effective HP (EHP), combo damage curves, and duel outcomes. (Note: parsed enchantment numbers originate from descriptions and are pending in-game verification in `ENCHANTMENT_EFFECTS` inside `server/rov-core/src/combat/`).

Keyboard shortcuts: `/` search hero, `Enter` lock top AI recommendation, `Ctrl+Z` undo last step.

Frontend hot reload development: run `rov-server` on port 8000, then in a separate terminal:
```bash
cd src/frontend && npm run dev
```
Open `http://localhost:3000`.

Or run via Docker (automatically builds frontend):
```bash
docker build -t rov-draft .
docker run -p 8000:8000 rov-draft
```
