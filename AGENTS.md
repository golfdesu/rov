# AGENTS.md — RoV Pro Draft Intelligence (minidraft.app)

Shared agent rules are imported below:

@~/.gemini/config/AGENTS.md

---

## Quick Start

- Repo: `https://github.com/golfdesu/rov.git`. Find code with [`docs/FEATURE.md`](docs/FEATURE.md) (feature -> entry, logic, tests) and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) (every file).
- Before re-opening a settled design question, check the Decisions & experiments section of the matching `.wikiskill/wiki/` article; record new decisions and experiments (including failed ones) there.
- Verify with `uv run python scripts/verify.py fast|changed|test|all` (silent on success; `fast` takes ~7 s; `changed [--since main]` runs only the checks and tests the changed paths can break; `test <file> [-k name]` runs only those tests). Pre-release gate with Playwright: `uv run python .agents/skills/full-stack-bugfix-optimizer/scripts/run_all_audits.py` (`-v` lists every check).
- Work fast: while editing, run `verify.py fast`, `verify.py changed` or the test files you touched. Run one full check at the end (test selection can miss, so the full suite is the safety net): the gate, or `verify.py all` when the UI is untouched, never both (the gate already includes pytest and the cargo build, clippy and tests). Batch independent reads and searches into one step.
- Python env: `uv` (`.python-version` `3.12`, `pyproject.toml` + `uv.lock`, CPU PyTorch by default). Run `uv sync --locked` (`--group e2e` + `uv run playwright install chromium` for Playwright audits, `--group train` for Optuna/MLflow, `--group tools` for ONNX/export/image scripts), and run Python commands via `uv run` (e.g. `uv run python scripts/verify.py fast`). On ERAWAN HPC (login node `/usr/bin/python3` is 3.12 while `compute4` is 3.6.8; `pyproject.toml` sets `python-preference = "only-managed"`), run `uv sync --locked --reinstall --python 3.12 --python-preference only-managed --no-default-groups --group train --group cu126` (or `--group cu124`; `compute4` driver 590.44 / CUDA 13.1 supports `cu126`), verify `readlink -f .venv/bin/python` points under `~/.local/share/uv/python/`, and always use `uv run --offline --no-sync python` or activated `python` (never bare `uv sync` or `uv run`, which would re-sync `.venv` to CPU).
- Rust profiles: use `--release` for local builds and tests (`server/target/release`), and `--profile dist` for production-profile verification and distribution (`server/target/dist`). Docker builds the `dist` profile, and CI tests it before building the local release binaries required by pytest and API generation. Windows MSVC builds use `rust-lld` from `server/.cargo/config.toml`.
- CPU budget: local work uses at most 8 of the 16 logical CPUs so the owner can keep working (cargo `jobs`, test threads and lld threads in `server/.cargo/config.toml`; `verify.py` and the gate pin themselves and every child to 8 CPUs, `ROV_MAX_CPUS` overrides; pytest `-n 8`; vitest `--maxWorkers=8`). Never raise it or use `-n auto` without the owner's approval.
- Slow builds are bugs: if a build or test step takes far longer than usual, or `verify.py` prints `[SLOW]`, stop and report the step and its timings instead of waiting silently.
- Model metrics: never quote from memory; run `python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py`. Data counts live in `.wikiskill/wiki/system_architecture_and_data.md` (kept current by `python scripts/sync_metadata.py`).

---

## 1. Hard Constraints (NON-NEGOTIABLE)

Items marked (enforced) fail `verify` automatically.

### Safety: mistakes here cause real damage

1. **Off-limits**: never read, modify, delete, move, tidy, or propose work in `data/vod_analytics/` unless the user asks in the current session.
2. **Billing, owner, secrets, VM**:
   - Live PromptPay tiers `Pro` / `Duo` / `Business`: always say `Business`, never `Team Pro`. Business is `business` in code, data and API; `team_pro` is accepted only as a temporary input alias until 2027-01-01. Free Pro promo `free_pro_1796576400` (Dec 7, 2026).
   - Owner accounts `@chayanin5392` (admin) and `@golfdesu` (test): their orders and feedback are not customers.
   - Auth/state: SQLite via `server/rov-db` (`data/rov_app.db`, prod `/var/lib/rov/rov_app.db` on systemd or `/app/db/rov_app.db` in Docker); secrets stay in gitignored `.env` / `.secrets/` (`test_no_secrets_in_tracked_files`).
   - VM `~/rov` on `20.2.210.230` uses `git sparse-checkout --no-cone` (`24` paths, listed in `scripts/deploy_prod.py`; `src/ml/` never ships). Never disable it, copy non-prod files there, or `git pull` for non-prod commits.
   - **Locked 1 GiB RAM production spec**: `rov-draft-vm` runs native `systemd` (`rov-server`, `caddy`, `cloudflared`) on `Standard_B2ats_v2` (2 vCPU, 1 GiB RAM / ~836 MiB usable + 2 GiB swap, 64 GiB P6). Keep `rov-server` lean (observed ~140–180 MiB peak, budget `<= 300 MiB`): never add unbounded in-memory caches/maps, extra resident daemons, on-VM builds, or re-enable Docker on the VM.
3. **Data provenance**: hero level stats, skills (`data/hero_skills_full.json`, 534) and items (`data/items.json`, 114) come from owner-captured in-game screenshots (`heroes/*/skill/`, `heroes/*/status/`, `item/*/`), not web scrapers; say so truthfully and never alter numbers without screenshot evidence.

### Everyday code

4. **Reuse before you add**: before writing a new function, constant, component, hook, table, endpoint or file, search the code (`rg`, `docs/ARCHITECTURE.md`, `docs/FEATURE.md`) for one that already does the job and use or extend it. Never copy a rule, limit or table into a second place; if the frontend truly needs its own copy, add a test that checks it against the server (as `server/rov-core/tests/frontend_mirrors.rs` does). Name what you reused, or why nothing fit, in the plan.
5. **Lint, size and frontend**:
   - Every `src/` and `server/` file stays under 1,500 lines (`test_source_file_line_budgets`; `generated.ts` and `englishMessages.ts` exempt). Never compress code to fit; split it. Guide: React components 600–800 lines, pure logic up to 1,500. When you edit a file over 800 lines (advisory in `run_all_audits.py`), split out the part you change: move code verbatim, keep import paths stable with re-exports, update `docs/ARCHITECTURE.md`.
   - After Python edits run `ruff check --fix .` and `ruff format .`. After Rust edits (`server/`) run `cargo fmt`, `cargo clippy --all-targets -- -D warnings` and `cargo test --release` in `server/`; the Python tests drive the release binaries, so `cargo build --release` first. The `tests/fixtures/rust_parity/` snapshots change only on purpose: `UPDATE_SNAPSHOTS=1 cargo test --release`, then review the diff. `rov-core` stays free of HTTP crates and `src/shared` must not import `src/ml` (`tests/test_architecture_boundaries.py`).
   - New server tests are Rust: routes and HTTP behavior in `server/rov-server/tests/api/` (in-process, one binary), database rules in `server/rov-db/tests/`. pytest keeps ML, scripts, repo guardrails, and `tests/test_server_smoke.py` (needs the real binaries or two server starts).
   - Frontend: follow `src/frontend/AGENTS.md`. After API schema changes (`server/rov-server/src/schemas/`, `openapi.rs`) run `npm run gen:api`; after scrim-stat changes keep `server/rov-core/tests/scrim_parity.rs` green (`cargo test -p rov-core --test scrim_parity`).
6. **Changelog, releases, wiki, English**:
   - Read at least the three latest entries before starting (`python scripts/gen_changelog.py latest`; index in [`CHANGELOG.md`](CHANGELOG.md)). Before finishing, add an English entry with `gen_changelog.py add`, which picks the Bangkok date group and 14-day period file.
   - Before touching or deploying to `20.2.210.230` / `minidraft.app`, read `.wikiskill/wiki/production_deployment_and_ui.md` Section 6 and the newest entry in `docs/releases/` (via `docs/PRODUCTION_RELEASES.md`; newest entry = live state). On release or hotfix prepend an entry (deployed commit, served bundle, backup, verification, rollback). Never `git pull` on the VM for docs/wiki/tests/scripts-only commits.
   - Update `.wikiskill/wiki/` (and `.wikiskill/traces/` for major changes) when adding modules, tables or views; check with `python .wikiskill/skills/scripts/preflight_check.py`.
   - All markdown docs, changelogs, release logs and `SKILL.md` files are strictly English.
7. **Thai canonical hero names** across `data/`, `models/`, `src/`: `Mortos`, `Celica`, `Riktor`, `Kaine`, `Stuart`, `Helen`. Aliases (`Arthur->Mortos`, `Brunhilda->Celica`, `Richter->Riktor`) normalize in `src/ml/scrape_matches.py` and `server/rov-core/src/catalog.rs`. Regenerate icons only via `python scripts/fetch_hero_icons.py`.
8. **Combat calculator** (`server/rov-core/src/combat/`: tables in `data.rs` + `rov-core/data/combat_data.json`, duel sim in `side.rs` + `sim.rs`; scripts call it through `rov-cli combat`): mitigation `600 / (600 + max(0, (def - flat_pierce) * (1 - pct_pierce)))`; only `ENCHANTMENT_EFFECTS` entries change stats (never invent values); `BASE_ATTACKS_PER_SEC = 1.0`.
9. **Skills**: edit only in `.agents/skills/`, then run `python scripts/sync_skills.py` (`tests/test_skills_sync.py`). End every skill with `**Related Skills**` and update neighbors and Section 2 on additions.

### ML and pro-match data (only when training or updating data)

10. **Liquipedia pick order trap**: `t1b1..t1b4` are chronological bans (Phase 1 = b1,b2; Phase 2 = b3,b4), but `t1h1..t1h5` are lanes (`DS_Lane, Jungle, Mid, Dragon_Lane, Roam`), NOT pick order. Use `order_team_picks_by_draft_logic()` (`src/ml/sota_data.py`, imported from `src/ml/train_sota_model.py`) for Phase 1 (`P1..P3`) vs Phase 2 (`P4..P5`).
11. **Training data**: `data/matches_draft_full.json` (<!-- meta:total_matches -->4,516<!-- /meta:total_matches --> games, 2024–2026) is archival. Never train production on 2024 data. `data/matches_training.json` (<!-- meta:training_matches -->2,807<!-- /meta:training_matches --> games, 2025-08-01..2026; <!-- meta:true_order_pct -->71.1%<!-- /meta:true_order_pct --> true pick order) is auto-loaded by `src/ml/train_sota_model.py`; regenerate only via `python src/ml/build_training_dataset.py --min-year 2025 --min-date 2025-08-01`.
12. **`augment_factor`**: never above 2, never shuffle across Phase 1/2 (val loss > 4.30). Production and HPO use 1. (enforced: `tests/test_hard_constraints.py`, CLI choices)
13. **Locked capacity**: production `d_model=256, num_layers=1, nhead=4` (2.47M params; 3+ layers overfit). Edge CPU candidate `d_model=128` (643K). (enforced)
14. **CLI flag**: `predict_draft_cli.py --mode pick|ban`. (enforced)
15. **ERAWAN H100 (`compute4`)**: `#SBATCH --partition=gpu-h100` and `--gres=gpu:1`; never `torch.compile()` (no `Python.h`; enforced by ruff TID251); use `GPUTensorBatcher` and vectorized `evaluate_sota_model()` (no `.item()` loops).
16. **Draft screenshots** (`data/draft_screenshots/`; full procedure in the `draft-screenshot-reader` skill):
    - Captured at last lock BEFORE lane swaps: screen order is chronological (`B1..B5` / `R1..R5`), not lanes; never bind a player under a slot to a Liquipedia `h1..h5` lane.
    - Path: `<tournament>/week<N>/<year>_w<week>_d<day>_m<match>_g<game>_<season>_<league>_<teamA>_vs_<teamB>.png`, lowercase team codes; keep `<teamA>_vs_<teamB>` identical across G1–G5 (anchored on Game 1). Saigon Phantom = `sgp`, Supernova = `spn`.
    - Identify games by the 10-hero set in `data/matches_draft_full.json`; resolve blue/red by `series_id` + `game_number` (never from the filename). Store in `data/true_pick_order.json`; never rewrite Liquipedia bans.
    - Blue reads L->R, Red reads R->L. Pick order: `B1 | R1 R2 | B2 B3 | R3 | (bans) | R4 | B4 B5 | R5`. Verify portraits against `src/frontend/public/avatars/`; the hero set must match Liquipedia.

---

## 2. Repository Structure

| Path | Purpose |
| :--- | :--- |
| `server/` | The served backend in Rust: `rov-server` (axum HTTP, routes, auth, billing), `rov-core` (predictor, combat engine, analytics, SEO), `rov-db` (SQLite), `rov-cli` (offline commands: `db`, `combat`, `backup`, `subscription`, `restore-games`) |
| `src/shared/` | League conditioning and draft encoding shared by `src/ml`, scripts and the ONNX export |
| `src/ml/` | Offline only: `train_sota_model.py` (+ `sota_common/data/tensors/model/eval/refit.py`), `hpo_sota_optuna.py`, `compare_candidates.py`, dataset builders, scrapers, `predict_draft_cli.py` |
| `src/frontend/` | React 19 + TS + Vite + Tailwind 4 (scoped rules in `src/frontend/AGENTS.md`) |
| `data/`, `models/`, `configs/`, `best_params/` | Hero data, pro games, served ONNX model, production params, HPO trials |
| `.wikiskill/` | LLM wiki (`wiki/INDEX.md`) |
| `.agents/skills/` (mirrored to `.claude/skills/`) | 12 skills: `rov-data-guardian`, `hpo-parsimony-selector`, `erawan-hpc-ops`, `rov-draft-serving`, `draft-screenshot-reader`, `security-audit`, `frontend-e2e-inspector`, `moba-meta-intel`, `regression-guard`, `arch-perf-auditor`, `full-stack-bugfix-optimizer`, `docs-sync` (run after refactors or when docs look stale) |

---

## 3. Commands

```bash
uv sync --locked                                                              # sync Python 3.12 .venv (CPU torch + dev group)
uv run python scripts/outline.py <file> [-s NAME]                             # symbols with line ranges, or one symbol; use before reading a long file
python scripts/gen_changelog.py latest                                        # the three newest entries (rule 6); `add` writes one (-h for the format)
python scripts/gen_i18n.py add "<Thai>" "<English>"                           # UI copy; `find <text>` looks one up, `remove "<Thai>"` drops one no source uses
python scripts/sync_skills.py                                                 # after editing .agents/skills/ (rule 9)
python .agents/skills/regression-guard/scripts/audit_regression_guard.py      # predictor/combat numbers
python .agents/skills/rov-data-guardian/scripts/audit_rov_data.py             # data integrity
python scripts/deploy_prod.py --live <live commit> --runtime systemd          # release preflight dry run (no network)
python scripts/ship_release.py --build-on local --runtime systemd [--dry-run] # deploy (owner approval); local Docker build -> native systemd VM
cd src/frontend && npm run gen:api && cd ../..                                # after API schema changes
cd server && cargo run --release -p rov-server                                # backend + built UI on :8000
cd src/frontend && npm run dev                                                # UI hot reload on :3000
python src/ml/predict_draft_cli.py --demo
python src/ml/train_sota_model.py --preset h100 --use-safest                  # ERAWAN only
```
