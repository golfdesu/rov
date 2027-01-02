# RoV Pro Draft Intelligence — Architecture

> [!IMPORTANT]
> **AI Agent Navigation Index (Progressive Disclosure)**
> Referenced by [AGENTS.md](file:///C:/Users/chaya/Documents/Program/Project/ROV/AGENTS.md). Read this file when locating modules, datasets, frontend components, scripts, or test suites.
>
> For user workflows and the tests that cover them, see the [feature map](FEATURE.md).

---

## 1. Bird's-eye view

MiniDraft helps RoV players and coaches draft under Global Ban Pick rules, explore hero matchups, and analyze recorded games. Its online application runs in Rust and React, with Python used for offline model training and data preparation. The [feature map](FEATURE.md) traces individual user workflows.

```text
Online:
  Browser (React SPA + service worker)
    -> Caddy (TLS reverse proxy)
      -> rov-server (axum HTTP, auth, billing, SPA assets)
        -> rov-core (ONNX Runtime predictor, combat, analytics, SEO)
        -> rov-db (SQLite accounts, sessions, billing, user state)

Offline:
  Historical matches + verified pick order -> src/ml (training on ERAWAN)
    -> PyTorch checkpoint -> scripts/export_onnx.py
      -> models/ (ONNX graph + metadata) -> rov-core
```

The browser calls the same server that delivers its built SPA. Its service worker manages the offline shell and asset updates. Production serves the ONNX graph and curated data from disk, with combat APIs limited to development. See the wiki decisions on [Rust serving](../.wikiskill/wiki/system_architecture_and_data.md#rust-replaces-python-for-serving-2026-12-16) and [single-VM deployment](../.wikiskill/wiki/production_deployment_and_ui.md#deploy-to-a-single-vm-with-a-production-only-checkout-2026-11-22).

## 2. Codemap

**`server/rov-core`** owns draft encoding, inference, ranking, combat, sample analytics and SEO computations. Start at [lib.rs](../server/rov-core/src/lib.rs), then `model.rs` and `predictor/` for inference. Keep it free of HTTP, database and other workspace crates.

**`server/rov-db`** owns SQLite connections, schema, migrations, accounts, sessions, billing, sync and owner analytics. Start at [lib.rs](../server/rov-db/src/lib.rs) and `conn.rs` (`UserDatabase`). Its only allowed workspace dependency is rov-core.

**`server/rov-server`** owns HTTP routes, request/response schemas, authentication, security middleware, billing integrations and static files. Start at [main.rs](../server/rov-server/src/main.rs) and `lib.rs` (`build_app`). It uses core and DB APIs. Keep CLI commands and Python training outside the serving path.

**`server/rov-cli`** provides offline and support commands for DB operations, combat, backups, subscriptions and restoring games. Start at [main.rs](../server/rov-cli/src/main.rs). It may call the other three crates and stays independent of frontend source. Other crates must keep CLI orchestration out of their dependencies.

**`src/shared`** contains Python draft encoding, league conditioning and shared inference/data helpers. Start at [draft_mcts.py](../src/shared/draft_mcts.py) and [league_utils.py](../src/shared/league_utils.py). These modules are reusable by training and export without importing ML implementation code.

**`src/ml`** owns training, HPO, scrapers and dataset builders. Start at [train_sota_model.py](../src/ml/train_sota_model.py), `hpo_sota_optuna.py` or `build_training_dataset.py` for the relevant pipeline. It can import shared helpers but must stay independent of frontend source and outside the production image.

**`src/frontend/src`** is the React application. Start at [main.tsx](../src/frontend/src/main.tsx), then `App.tsx` and `Workspace.tsx`. `api/` contains typed endpoint clients, `components/` implements views and modals, `hooks/` encapsulates UI state and effects, `utils/` holds shared logic, and `i18n/` owns localization. API, utils and i18n must stay free of components and hooks, while hooks must stay free of components. The SPA works through HTTP contracts and browser APIs, independent of Rust and Python internals.

**`scripts/`** contains repository, data, export, verification and release tooling. Start at [verify.py](../scripts/verify.py) for checks, [export_onnx.py](../scripts/export_onnx.py) for export, and [deploy_prod.py](../scripts/deploy_prod.py) for release preflight. Keep production tooling independent of offline-only paths on the VM.

**`tests/`** contains Python ML, tooling and repository guards, real-binary smoke tests, and shared fixtures. Start at [test_architecture_boundaries.py](../tests/test_architecture_boundaries.py) for layer rules. Tests use local fixtures and binaries, independent of live production state. Rust tests live alongside their crates.

**`deploy/`** defines the production stack. Start at [compose.yaml](../deploy/compose.yaml) and [Caddyfile](../deploy/Caddyfile). The image and VM use only production build/runtime inputs, without offline training, docs or test dependencies.

**`data/`** stores hero catalogs, recorded games, derived statistics and local SQLite state. Start at `dataset_metadata.json` and the [data wiki](../.wikiskill/wiki/system_architecture_and_data.md). Serving data are prepared artifacts, independent of live scraping. Keep archival matches separate from production training input.

**`models/`** holds checkpoints and their exported serving artifacts. Start with `sota_draft_gnn_transformer.onnx` and its `.meta.npz` companion for inference. Production loads these without Python or PyTorch.

## 3. Crate dependency graph

Arrows point from a crate to its direct workspace dependencies.

```text
rov-core   -> (none)
rov-db     -> rov-core
rov-server -> rov-core, rov-db
rov-cli    -> rov-core, rov-db, rov-server
```

## 4. Architecture invariants

The following are the boundaries and operational constraints in [AGENTS.md](../AGENTS.md). The tests named below are repository checks. Where a check covers only part of a rule, the remaining owner or contributor obligation is marked explicitly.

| Invariant | Enforcement |
| :--- | :--- |
| Core stays free of HTTP crates and any `rov-*` dependency. DB depends only on core among workspace crates. No workspace crate depends on CLI, including server. | `test_rov_core_has_no_http_dependencies`, `test_workspace_crate_dependency_direction` |
| Python shared code stays independent of ML. Server, shared and ML code stay out of frontend source (they may use public assets and built output). | `test_shared_python_does_not_import_ml`, `test_server_and_ml_do_not_reach_into_the_frontend_source` |
| The production image ships Rust serving code without Python or training code. | `test_prod_image_ships_the_rust_server_and_no_python` |
| Frontend `api/`, `utils/` and `i18n/` stay free of imports from `components/` and `hooks/`. Hooks stay free of components. | `test_frontend_imports_follow_layer_direction` |
| Liquipedia bans are chronological, while pick columns represent lanes. Infer Phase 1/2 order with `order_team_picks_by_draft_logic()`. | Correct interpretation and use of the helper (not enforced) |
| Augmentation is at most 2, with 1 for production and HPO. Picks stay within their phase when augmented. | `test_augment_factor_never_exceeds_two`, training CLI choices, WikiSkill preflight. Phase separation (not enforced) |
| Production capacity stays at 256 dimensions, 1 layer and 4 heads. | `test_production_capacity_is_locked`, WikiSkill preflight |
| ERAWAN jobs target `gpu-h100` with one GPU. No `torch.compile()`. Use GPU-resident batching and vectorized evaluation. | WikiSkill preflight, Ruff TID251. Batching and evaluation implementation choice (not enforced) |
| Draft CLI uses `--mode pick\|ban`. | `test_predict_cli_uses_mode_flag_not_action` |
| Source files stay within 1,500 lines, with the generated API types and English dictionary exempt. Split rather than compress oversized files. | `test_source_file_line_budgets`. Advisory 800-line threshold and splitting method (not enforced) |
| Code obeys Python and Rust lint/format checks. Server HTTP and DB tests live in Rust, while ML, tooling and smoke tests live in pytest. | Ruff, cargo fmt and Clippy. Test placement convention (not enforced) |
| Thai canonical hero names include Mortos, Celica, Riktor, Kaine, Stuart and Helen. | `test_matches_draft_integrity` validates catalog membership; Rust `test_legacy_hero_alias_resolution` checks legacy aliases. All files using canonical names and the icon-regeneration procedure (not enforced) |
| Combat mitigation is `600 / (600 + max(0, (def - flat_pierce) * (1 - pct_pierce)))`. Only modeled enchantments modify stats, and base attacks per second is 1.0. | Rust `test_mitigation_formula`, `test_enchantment_rules` and combat parity snapshots |
| Screenshots are read in chronological pick order (Blue left to right, Red right to left). Match hero sets and teams using series ID and game number before recording true order. | `test_true_pick_order_matches_liquipedia`, `test_screenshots_manifest_integrity`. Visual order, naming and untouched Liquipedia bans (not enforced) |
| Production training starts 2025-08-01. The full match archive remains separate, including 2024. | `test_training_datasets_and_draft_stats_parity`, `test_trainer_missing_curated_dataset_raises_file_not_found`. Regeneration command (not enforced) |
| Numerical hero and item ground truth comes from owner-captured in-game screenshots. | Data integrity checks (for example `test_hero_base_stats_match_ingame_status`). Evidence for changes (not enforced) |
| Keep the owner's paused VOD analytics work off-limits. | `test_vod_analytics_stays_denied_to_agents` checks agent deny rules |
| Skills live in the canonical directory and are mirrored. Keep their registry and related links current. | `test_claude_skills_mirror_agents_skills`, `test_every_skill_has_frontmatter_name_matching_folder`, strict docs drift audit |
| Markdown is English and uses the current billing names Pro, Duo and Business. | `test_markdown_is_english_except_quoted_ui_labels`, `test_business_tier_uses_current_display_name` |
| Secret and local owner data stay outside tracked files. | `test_no_secrets_in_tracked_files`, `test_local_only_files_are_gitignored` |
| Exclude owner accounts from customer measurements. Keep the production DB on its persistent volume and back it up before schema changes. | Rust `test_owner_accounts_are_left_out_of_every_admin_figure`, `test_online_backup_writes_to_unique_files`. Volume preservation and taking backups on the VM (not enforced) |
| Use the generated API types, keep scrim analytics in sync across languages, and use the browser storage wrapper. | CI generation diff, `typescript_and_rust_scrim_analytics_agree`, oxlint restricted globals/properties |
| The VM uses the production-only sparse checkout. Docs-only changes require no VM pull. | `test_production_paths_match_the_wiki_and_exclude_docs_tests_and_offline_code`, `test_dry_run_has_no_network_and_refuses_docs_only`, deployment preflight |
| Read and update the changelog, keep the wiki current, and record production releases. Read deployment safety rules before operating the VM. | `test_living_docs_have_no_drift`, WikiSkill preflight, strict docs drift audit. Manual changelog/release workflow (not enforced) |
| Use scoped test fixtures and keep deployment tooling independent of production-excluded paths. Use local `release`, production `dist`, and the 8-CPU local cap. | Build profiles, Cargo config and verification runner CPU pin. Developer adherence outside these entry points (not enforced) |

## 5. Cross-cutting concerns

- **Auth and sessions:** see [Feature Map](FEATURE.md) and [system wiki, Backend, Persistence & Frontend](../.wikiskill/wiki/system_architecture_and_data.md#4-backend-persistence--frontend) for account isolation, session state and client synchronization.
- **Billing:** Pro, Duo and Business are the paid tiers. See the [billing setup wiki](../.wikiskill/wiki/production_deployment_and_ui.md#3-stripe-promptpay-billing-setup-sandbox--live-production) and [Feature Map](FEATURE.md).
- **i18n:** follow [frontend AGENTS.md](../src/frontend/AGENTS.md) for translation coverage and UI copy. The copy audit checks dictionary completeness; oxlint enforces browser-storage and hooks rules.
- **API schemas:** [frontend AGENTS.md](../src/frontend/AGENTS.md) documents regeneration of `generated.ts` from Rust OpenAPI. CI checks generated output drift. Scrim statistics also have [Rust/TS parity tests](../server/rov-core/tests/scrim_parity.rs).
- **Rust parity snapshots:** see [snapshot helpers](../server/rov-core/tests/common/mod.rs), [HTTP scenario tests](../server/rov-server/tests/http_scenarios.rs) and [AGENTS.md](../AGENTS.md) for intentional updates to `tests/fixtures/rust_parity/`. Unexpected differences fail cargo tests.
- **CPU and builds:** see the wiki's [build profile decision](../.wikiskill/wiki/production_deployment_and_ui.md#separate-local-and-distribution-rust-build-profiles-2026-12-19) and [AGENTS.md](../AGENTS.md) for local `release`, production `dist`, the CPU cap and slow-step reporting.
- **Deployment:** see [VM operations](../.wikiskill/wiki/production_deployment_and_ui.md#6-production-vm-operations-rov-draft-vm), the wiki decisions on [SQLite persistence](../.wikiskill/wiki/production_deployment_and_ui.md#persist-application-state-in-sqlite-2026-11-15) and [single-VM deployment](../.wikiskill/wiki/production_deployment_and_ui.md#deploy-to-a-single-vm-with-a-production-only-checkout-2026-11-22), and the [release index](PRODUCTION_RELEASES.md) for the sparse checkout, database safety and live state.

## 6. Full Directory & File Tree

```text
ROV/
├── AGENTS.md                        # Master operational manual & guardrails for AI agents
├── CHANGELOG.md                     # Index of recent and previous changelog periods
├── CLAUDE.md                        # Pointer to @AGENTS.md
├── DESIGN.md                        # Draft UI design system (tokens, typography, layout)
├── Dockerfile                       # Multi-stage: builds src/frontend/ and the Rust server (rov-server + rov-cli), then a Debian slim serving image
├── .python-version                  # Pinned Python 3.12 runtime for uv
├── pyproject.toml                   # Python project, uv dependency groups, Ruff & Pytest config
├── uv.lock                          # Locked Python dependencies (training, scripts, tests; the server is Rust)
├── run_hpo_rov_h100.sbatch          # SLURM job: Optuna HPO (100 trials), multi-seed comparison with production, refit; writes cand_* files only
├── run_sota_rov_h100.sbatch         # SLURM job: Direct SOTA training on ERAWAN H100
├── .agents/
│   └── skills/                      # Progressive-disclosure workspace skills (SOURCE OF TRUTH)
│       ├── rov-data-guardian/       # Data integrity: 130 heroes, 4,516 matches, true_pick_order.json & tier overrides audit
│       ├── hpo-parsimony-selector/  # Top-5 HPO parsimony selector + served-checkpoint vs config check
│       ├── erawan-hpc-ops/          # ERAWAN HPC H100 SLURM, MLflow & Git sync runbook
│       ├── rov-draft-serving/       # CLI, rov-server + web UI, golden test & pytest runbook
│       ├── draft-screenshot-reader/ # Read true pick order from broadcast screenshots
│       ├── security-audit/          # Cloudflare-based 5-phase security auditing & threat verification
│       ├── frontend-e2e-inspector/  # UI & asset verification: React 19 draft board, combat modals & hero media
│       ├── moba-meta-intel/         # Esports tournament intelligence CLI (tier lists, flex picks, duo synergies)
│       ├── regression-guard/        # Regression testing: 72 golden draft states & combat duel simulation stability
│       ├── arch-perf-auditor/       # Architecture, complexity, SQLite query-plan, sync & ML leakage audit
│       ├── full-stack-bugfix-optimizer/ # One-command audit runner (scripts/run_all_audits.py) & bug-hunt loop
│       └── docs-sync/               # Docs/skills/wiki drift audit (scripts/audit_docs_drift.py; tests/test_docs_drift.py)
├── .claude/
│   ├── settings.json                # Tracked agent permissions: denies Read/Edit on data/vod_analytics/**
│   └── skills/                      # Copy of .agents/skills/ for Claude Code (kept in sync by tests/test_skills_sync.py)
├── .wikiskill/                      # 3-Layer LLM Wiki (Google Research WikiSkill)
│   ├── wiki/                        # Compiled knowledge articles (INDEX.md, architecture, invariants, HPO, HPC, combat, prod UI)
│   ├── traces/                      # Empirical H100 HPO and production cutover/UX traces
│   └── skills/                      # SKILL.md + scripts/ (preflight_check.py, validate_gating.py)
├── configs/
│   └── selected_production_params.json  # Curated production hyperparameters (Safest & Compact)
├── best_params/
│   ├── sota_rov_best_params.json    # Raw Optuna HPO best output from ERAWAN H100
│   └── sota_rov_top5_trials.json    # Top 5 HPO candidates with Overfit Gap & safety metrics
├── deploy/
│   ├── Caddyfile                    # Reverse proxy TLS + security headers -> app:8000 (Docker Compose)
│   ├── compose.yaml                 # Production Compose stack (app + Caddy + persistent /app/db volume)
│   └── systemd/
│       ├── Caddyfile                # Loopback-only Caddy config for native systemd + cloudflared tunnel
│       └── rov-server.service       # Native systemd unit for rov-server on 1 GiB B2ats_v2 VM
├── docs/
│   ├── changelog/                   # 14-day work logs, named by the opening Sunday
│   ├── ARCHITECTURE.md              # Complete file-by-file repository & architecture index (this file)
│   ├── FEATURE.md               # User workflows, frontend entry points, API routes, and verification
│   ├── PRODUCTION_RELEASES.md       # Production release period index (CHANGELOG-style; newest entry = live state)
│   ├── releases/                    # 14-day production deploy/hotfix logs, named by the opening Sunday
│   ├── MECHANICAL_MATCHUP_DISCOVERY.md # 130x130 combat simulation matchup & counter-item flip report
│   ├── COMPETITORS.md               # Competitive landscape vs other draft tools
│   └── ROADMAP.md                   # Product, subscription tiers, completed checklist & future backlog
├── data/
│   ├── dataset_metadata.json        # Auto-generated SSOT metrics (matches, heroes, skills, true order %)
│   ├── heroes_130_full.json         # Full 130 RoV heroes + skills + capability flags
│   ├── heroes_130_summary.csv       # Tabular summary of all 130 heroes
│   ├── matches_training.json        # Curated training set: 2,807 games (2025–2026 only, 2024 excluded, 71.1% true order)
│   ├── matches_training_heuristic.json # 0% true pick order experiment set (3,483 games, lane-heuristic order only)
│   ├── matches_draft_full.json      # Full historical archive: 4,516 pro tournament draft games (2024–2026)
│   ├── matches_draft_flat.csv       # Flattened match draft table
│   ├── true_pick_order.json         # 1,997 screenshot-verified chronological pick orders (draft-screenshot-reader)
│   ├── screenshots_manifest.json    # Hero skill/status & item card screenshot manifest (scripts/build_screenshots_manifest.py)
│   ├── hero_draft_stats.csv         # 5-lane distributions, pick/ban/win/presence rates
│   ├── synergy_matrix.csv           # Pairwise ally synergy matrix (2,416 pairs)
│   ├── counter_matrix.csv           # Pairwise enemy counter matrix (5,664 pairs)
│   ├── mechanical_matchups_130x130.csv # 16,770 directional 1v1 combat matchups across Lv.4, Lv.10, Lv.15
│   ├── counter_item_flips.csv       # 235 Lv.15 single-item adaptation matchup reversals
│   ├── mechanical_matchup_summary.json # Structured summary of same-lane, cross-lane, hidden gems & item flips
│   ├── items.json                   # 114 items: rovmeta.com + patch-note overrides (numeric stats, price, passives)
│   ├── items_overrides.json         # Hand-maintained corrections from official Garena TH/TW patch notes
│   ├── hero_names_zh_tw.json        # Traditional Chinese -> canonical English hero name dictionary
│   ├── hero_patch_translations.json # Translation dictionary for patch note phrases & sentences
│   ├── hero_patch_history.json      # 363 historical balance adjustments across 101 heroes from TW patch notes
│   ├── hero_level_stats.json        # Exact level 1-15 stats table for all 130 heroes (JSON catalog)
│   ├── hero_level_stats.csv         # 1,950 row level 1-15 scaling table (130 heroes * 15 levels)
│   ├── hero_status_lv1.json         # In-game status panel values at level 1
│   ├── hero_status_lv15.json        # In-game status panel values at level 15
│   ├── hero_skills_full.json        # 534 structured hero skills with numerical cooldowns, mana costs & scalings
│   ├── arcana.json                  # 30 Tier-III Arcana runes (10 Red, 10 Purple, 10 Green, Thai server names)
│   └── enchantments.json            # 33 official Enchantments across 4 factions (Veda, Lokheim, Afata, Humans)
├── src/frontend/                    # React 19 + Vite + Tailwind 4 draft UI (see src/frontend/README.md, src/frontend/AGENTS.md)
│   ├── package.json                 # Scripts: dev, build, lint (oxlint), test (vitest), gen:api, gen:scrim-parity
│   ├── .oxlintrc.json               # oxlint rules: rules-of-hooks, exhaustive-deps, no direct localStorage
│   ├── vite.config.ts               # Dev proxy & VITE_DRAFT_ONLY production asset pruning
│   ├── scripts/gen-api.mjs          # `rov-server --openapi` (via cargo) -> src/api/generated.ts (openapi-typescript; CI drift check)
│   ├── src/
│   │   ├── App.tsx                  # Auth portal, session refresh, inbox/announcements & app-level modals
│   │   ├── Workspace.tsx            # Top navigation, promo badges & lazy tab routing (draft/practice/rank/room/analytics/profile/plans/admin)
│   │   ├── appTabs.ts               # Tab/DraftToolModal types, visible tab list and initial tab from the URL
│   │   ├── api/
│   │   │   ├── client.ts            # Typed fetch wrapper (getJson/postJson/putJson/deleteJson, X-Expected-User)
│   │   │   ├── generated.ts         # GENERATED from `rov-server --openapi` via `npm run gen:api` (do not edit)
│   │   │   ├── rooms.ts             # Live room HTTP requests, fragment invite links, persistent client identity, stored tokens and recorded-game conversion
│   │   │   ├── rooms.test.ts        # Room link parsing, storage expiry/cap and history conversion
│   │   │   └── billing.ts, team.ts, ranked.ts, tierLists.ts, heroCounters.ts, heroPools.ts, sampleAnalytics.ts, gameLanes.ts # Endpoint clients
│   │   ├── hooks/                   # useDraft (board state, /predict and /practice/predict), useDraftSessionSync (/draft/session load, save, retry & merge), useDraftSeriesActions (series, saved games, history sync), useDraftHistoryActions, useDraftBoardTurn (board dialogs, slot editing, timer, hero pools, locking a hero), useDraftBoardSeries (series score and unlocks, saving results, team columns, share card), useDraftBoardShortcuts (board keyboard shortcuts), useDraftHistoryModal (history dialog state, team history, export and import), useAuthSession (guest entry, /auth/me refresh, sign-in & BroadcastChannel cross-tab sync), useVersionedSync (shared versioned load/retry/conflict sync core for Ranked pool and Tier Lists), useRankedPoolSync (Ranked position, pool mode & comfort pool sync), useTierListSync (subscriber-only custom Tier List multi-board sync), usePolledFeed (shared visibility-aware polling core for Inbox and Admin Notifications), useHeroCatalog, useDraftTimer, useInbox, useAdminNotifications (owner-only /admin/notifications polling and read state), useGameLanes (lanes of games saved without them, for /analytics), usePracticeBotTurn (Draft vs AI bot turn with a local tier-ranked pick when AI suggestions are locked)
│   │   ├── i18n/                    # language.ts (t(), Message), LanguageProvider.tsx, englishMessages.ts (Thai key -> English)
│   │   ├── hooks/useAnimatedNumber.ts # Reduced-motion-aware win percentage interpolation with frame cancellation
│   │   ├── hooks/usePopover.ts      # Shared outside-click and Escape dismissal for menus and popovers
│   │   ├── hooks/useLiveRoom.ts      # Room WebSocket, team seats, config and swap actions, revisioned locks, reconnect and seat-aware private AI
│   │   ├── hooks/useTurnCue.ts       # One-shot "your turn" cue: replay key, vibration and hidden-tab title
│   │   ├── hooks/useLiveRoom.test.ts # WebSocket mock tests for authentication, clock offset, hover, revisions and reconnect
│   │   ├── types/rooms.ts           # Live room config, state, public seats, participants, tokens and WebSocket messages
│   │   ├── test/scrimArbitraries.ts # fast-check generators of valid recorded games for property tests
│   │   ├── utils/
│   │   │   ├── lastLiveRoom.ts      # Per-tab memory of the joined live room, so the Live tab returns to the draft
│   │   │   ├── lastLiveRoom.test.ts # Remember, validate and forget the last room path
│   │   │   ├── liveRoomPermissions.ts # Team-seat control, readiness, swap approval, series score and Global Ban rules
│   │   │   ├── liveRoomPermissions.test.ts # Permission truth table and Global Ban decider tests
│   │   │   ├── roomTestFixtures.ts  # Shared room state, seats and actors for frontend tests
│   │   │   ├── draft.ts             # Pure draftReducer, Global Ban helpers & payload builder
│   │   │   ├── draftTurningPoints.ts # Picks and bans that swung the win rate most, for the finished-draft card
│   │   │   ├── draftTurningPoints.test.ts # Ranking, acting-side sign and gaps in the win-rate history
│   │   │   ├── draftSeries.ts       # Series identity, tournament grouping, scores, game unlocks and Global Ban reconciliation
│   │   │   ├── draftSession.ts      # Session normalization, guest migration and saved snapshots
│   │   │   ├── draftImport.ts       # History JSON import parser (loaded with the history window)
│   │   │   ├── gameNotes.ts         # Game notes/tags normalization, unique-tag collection and filtering (`gameNotes.test.ts`)
│   │   │   ├── opponentPrep.ts      # Opponent prep plan builder (must-bans, P1 comfort, lane squeeze vs Hero Pool) and Discord/LINE text export (`opponentPrep.test.ts`)
│   │   │   ├── practicePersona.ts   # Draft vs AI persona/difficulty selection, league mapping and player comfort-hero extraction (`practicePersona.test.ts`)
│   │   │   ├── draftReplay.ts       # Step-by-step draft replay frames and win probability series merger (`draftReplay.test.ts`)
│   │   │   ├── metaExplorer.ts      # Pro Meta Explorer filtering and sorting helpers (`metaExplorer.test.ts`)
│   │   │   ├── draftLanes.ts        # Lane keys and labels, Hero Pool lanes & the lane a recommendation fills
│   │   │   ├── draftSync.ts         # Sync marker, unfinished-board check & three-way merge of saved games
│   │   │   ├── gamePlanQuota.ts     # Predict quota text formatting and network-quota detection reading `planCatalog.ts`
│   │   │   ├── planCatalog.ts       # Store and fallback for `/auth/me` `plan_catalog` (prices and limits from server constants)
│   │   │   ├── appStorage.ts        # Guest/account draft storage, announcement state, OAuth error copy & auth sync
│   │   │   ├── storage.ts           # browserStorage: the only allowed localStorage access (oxlint enforced)
│   │   │   ├── theme.ts             # 3-theme switcher (violet, onyx, navy) persisted in browserStorage & applied via data-theme
│   │   │   ├── emptyDefaults.ts     # Frozen EMPTY_LIST / EMPTY_RECORD for optional prop defaults (oxlint no-object-type-as-default-prop)
│   │   │   ├── scrimStats.ts        # Scrim analytics for one team (W/L, side, CI, Bayesian hero rates, EWMA form); re-exports the three modules below
│   │   │   ├── scrimStatsTypes.ts   # Result types of the scrim analytics
│   │   │   ├── scrimStatsMath.ts    # Intervals, tests, Bradley-Terry and the per-hero accumulators
│   │   │   ├── scrimAllTeamsStats.ts # Scrim analytics over every team
│   │   │   ├── scrimAdvancedStats.ts # Lane pools, draft slots, flex, comps (mirrored by server/rov-core/src/analytics/sample/); re-exports the four modules below
│   │   │   ├── scrimAdvancedTypes.ts # Result types of the advanced scrim analytics
│   │   │   ├── scrimPerspectives.ts # One team's side of each game: lanes, draft slots, comp archetype
│   │   │   ├── scrimPeriodDiff.ts   # Period-over-period diff (mirrored by server/rov-core/src/analytics/sample/)
│   │   │   ├── scrimScoutingReport.ts # Markdown scouting report and comp archetype labels
│   │   │   ├── scrimInsights.ts     # Rule-based strength/weakness cards for /analytics
│   │   │   ├── customTierList.ts    # Custom Tier List builder state, Pro Meta prefill, row mutations & browserStorage persistence
│   │   │   ├── *.test.ts            # vitest + fast-check suites (scrimStats, scrimInsights, scrimAdvancedStats, scrimParity, storage, draftSession, draftSync, customTierList, analytics, serviceWorker, pwa; heroPools.test.ts and gameLanes.test.ts are in api/, useDraft.test.ts, useTierListSync.test.ts and useLiveRoom.test.ts are in hooks/ and run in jsdom with Testing Library)
│   │   │   ├── pwa.ts               # Waiting Service Worker lifecycle, update-availability store, safe client-side auto-update coordinator (route + idle return + stale-chunk recovery) and install prompt
│   │   │   ├── telemetry.ts         # Client ID persistence, device detection & batched /telemetry/event emitter
│   │   │   ├── heroNames.ts         # Canonical <-> Thai server display name mapping & search matching (other names mirror `rov-core` `HERO_OTHER_NAMES`)
│   │   │   ├── matchupReasons.ts    # Bilingual matchup reason code catalog & formatters (mirrors `rov-core` `REASON_CATALOG`)
│   │   │   ├── bangkokTime.ts       # Bangkok time zone, calendar date and quota-week helpers shared by every date display and local quota
│   │   │   ├── dialogRegistry.ts    # Open-dialog registry (useSyncExternalStore) coordinating announcements and board shortcuts across native <dialog> modals
│   │   │   ├── id.ts                # Shared createRandomId helper (crypto.randomUUID with fallback)
│   │   │   └── *ShareCard.ts, scoutingReportPdf.ts # Canvas share cards (draft, series, scrim, tier) & printable scouting report
│   │   └── components/
│   │       ├── ui/                 # Shared UI primitives
│   │       │   ├── Button.tsx       # Button / ButtonLink action hierarchy
│   │       │   ├── IconButton.tsx   # Accessible icon-only actions with inset focus rings
│   │       │   ├── ModalHeader.tsx  # Dialog titles, subtitles, actions and localized close controls
│   │       │   ├── TierBadge.tsx    # Token-based tier labels with compact or standard sizing
│   │       │   ├── Badge.tsx        # Tokenized chamfered status badges/pills
│   │       │   ├── Card.tsx         # Chamfered surface-card shell with standardized padding scale
│   │       │   ├── EmptyState.tsx   # Polite-status empty state message (plain, dashed, card variants)
│   │       │   ├── Spinner.tsx      # Decorative animated loading spinner (always aria-hidden)
│   │       │   ├── MenuRow.tsx      # Borderless menu rows (optional icon and description)
│   │       │   ├── Tabs.tsx         # Underlined tabs
│   │       │   ├── ToggleChip.tsx   # Selectable filter chips with consistent active and inactive styles
│   │       │   ├── SectionJumpNav.tsx # Sticky left sidebar (xl+) and mobile dropdown jump nav with scrollspy for Admin & Scrim dashboards
│   │       │   ├── SegmentedControl.tsx # Accessible radiogroup switch with roving tabIndex and arrow keys
│   │       │   ├── Select.tsx       # Native select with >=16px mobile font and inset gold focus ring
│   │       │   ├── TextInput.tsx    # Forward-ref text input with >=16px mobile font and inset gold focus ring
│   │       │   ├── FormField.tsx    # Label, hint and error wrapper wired via id / aria-describedby
│   │       │   ├── tableStyles.ts   # Shared data-table header, row and cell class constants
│   │       │   ├── LaneBar.tsx      # Lane selector with optional counts, All filter and sliding indicator
│   │       │   ├── HeroTile.tsx     # Hero portrait tiles with shared variants and interaction states
│   │       │   └── SearchField.tsx  # Controlled search input with localized clear action and Escape handling
│   │       ├── AppDock.tsx         # Desktop elevated floating bottom navigation dock with minimize toggle & Keyline Sharp icons
│   │       ├── AppBottomNav.tsx    # Mobile icon-only chamfer bottom bar; collapses to a logo pill (remembered), floats over draft boards and hides while content scrolls down
│   │       ├── tabIcons.ts         # One idle/active icon pair per page, shared by AppDock, AppBottomNav and MobileNavDrawer
│   │       ├── MobileNavDrawer.tsx # Mobile account, navigation, and tools using Button and MenuRow
│   │       ├── DraftBoardView.tsx   # Main broadcast-style draft board (composes header, modals, workspace, mobile nav); state lives in hooks/useDraftBoardTurn.ts and useDraftBoardSeries.ts
│   │       ├── DraftBoardHeader.tsx # Stable-width series/history/share toolbar and draft result actions
│   │       ├── ScoreBar.tsx         # Draft step, timer, win estimate, league, assistant, undo/redo, and reset; phone slot for the Draft Board view switch
│   │       ├── DraftBoardModals.tsx # Lazy modal aggregator, loaded after the board and mounted while a dialog is open (hasOpenDialog): confirm, history, share, finish, Global Ban, pools, new series, pick lane, hero picker
│   │       ├── DraftBoardWorkspace.tsx # Backdrop + main board: matchup bar, alerts, team columns, hero grid & Game Plan
│   │       ├── BroadcastBoardGrid.tsx # Shared 3-column broadcast draft grid shell used by DraftBoardWorkspace and PracticeDraftView
│   │       ├── WinRateBar.tsx       # Shared animated Blue/Red win-rate bar used by ScoreBar and PracticeDraftView
│   │       ├── DraftBoardMobileNav.tsx # Phone icon switch (heroes/AI/board) placed in the ScoreBar win-rate row
│   │       ├── TimerSettingsDialog.tsx # Lazy draft timer settings dialog opened from the ScoreBar clock
│   │       ├── InlineTeamName.tsx   # Inline editable team name with locked read-only state
│   │       ├── TeamPoolButton.tsx   # Hero Pool open/create affordance for each team
│   │       ├── PracticeDraftView.tsx # Draft vs AI practice board, Bo1-Bo7 series & synced history
│   │       ├── practice/            # PracticeHeaderBar (series length, game and weekly quota chips, side switcher, hints, new round)
│   │       ├── room/                # Live Room creation, team seat management and synchronized draft
│   │       │   ├── LiveRoomView.tsx # Room routing, connection header, state-driven screens, closed-room notice and swap toast
│   │       │   ├── LiveRoomCountdown.tsx # Five-second start countdown overlay with the game's Blue and Red teams
│   │       │   ├── LiveRoomSides.tsx # Blue and Red side boxes with team names and a swapped badge
│   │       │   ├── LiveRoomLobby.tsx # Room creation with fixed tournament timer toggle and join form
│   │       │   ├── LiveRoomWaitingRoom.tsx # Team seat cards, spectators, readiness and lobby actions
│   │       │   ├── LiveRoomRulesPanel.tsx # Owner-only lobby config editor and read-only rule summary
│   │       │   ├── LiveRoomBoard.tsx # Live turn banner and cue, fixed-height hero grid and team-specific draft permissions
│   │       │   ├── LiveRoomHostBar.tsx # LiveRoomControlBar: pause, resume and owner undo
│   │       │   ├── LiveRoomShareModal.tsx # Shared join link and private owner link
│   │       │   ├── LiveRoomGameCompleteModal.tsx # Optional winner, next-game sides, readiness, history, series score and owner series restart
│   │       │   ├── LiveRoomSwapDialog.tsx # Current and swapped sides, opposing coach or owner approval and requester cancellation
│   │       │   ├── LiveRoomWaitingRoom.test.tsx # Seat claims and rule editing permissions
│   │       │   ├── LiveRoomCountdown.test.tsx # Countdown seconds and sides
│   │       │   ├── LiveRoomGameCompleteModal.test.tsx # Optional winner, minimization, ready, history, swapped sides and restart actions
│   │       │   └── LiveRoomSwapDialog.test.tsx # Approval, cancellation and before/after sides
│   │       ├── PracticeReview.tsx   # Post-match practice review with the lazy share card modal
│   │       ├── practiceShared.ts    # Practice side labels and shared button class
│   │       ├── RankAssistantView.tsx # Live Ranked Pick Assistant (/rank)
│   │       ├── ranked/              # RankedSuggestionStrip (horizontal suggestion cards, card reason lines and scroll fade)
│   │       ├── RankedCardInspect.tsx # Ranked card inspector modal (reasons, matchup lines, hide/upgrade)
│   │       ├── TierListView.tsx     # /tier, /meta & /pro-pools shell (Pro Meta | Custom switcher), tab-scoped restoration (hooks/useTierListViewState.ts), and routing for /counter/{slug}
│   │       ├── MetaExplorerView.tsx # Unified Pro Meta view: Pro Tier (ProTierSection.tsx), hero overview, duos, counters, flex picks, and 2026 Pro Hero Pools (meta/ProHeroPoolsPanel.tsx)
│   │       ├── meta/                # 2026 Pro Hero Pools UI: ProHeroPoolsPanel.tsx, ProPlayerCard.tsx, ProTeamRosterView.tsx (safe Merge/Replace import into Draft Board Hero Pools)
│   │       ├── ProTierSection.tsx   # Pro Tier grid & ProTierTable view embedded as the first sub-tab of MetaExplorerView
│   │       ├── TierListBuilder.tsx  # Custom Tier List with drag previews, tap placement, and Hero Pool filtering (hooks/useTierListDrag.ts and hooks/useTierListCardMotion.ts)
│   │       ├── TierShareModal.tsx   # Lazy share modal exporting custom Tier Lists as PNG cards
│   │       ├── HeroCounterPage.tsx  # /counter/{slug}: one hero's counters, partners, 1v1 duels and items; HeroLink
│   │       ├── rankedReasons.ts     # Ranked recommendation reason copy shared by the board and inspector
│   │       ├── ScrimDashboardView.tsx # /analytics shell: filter bar, advanced switch, results; state lives in scrim/useScrimDashboard.ts
│   │       ├── scrim/               # /analytics state hook (useScrimDashboard: filters, data loading, derived statistics) and results: ScrimDashboardResults, ScrimAllTeamsResults, ScrimTeamResults, ScrimTeamOverview, ScrimDashboardCards, ScrimSharedSections, ScrimAdvancedCards (lane pools, flex, blind/counter slots; re-exports the rest), ScrimCardShell, ScrimCompositionCards, ScrimPeriodDiffCard, scrimCardFormat, ScoutingReportModal, ScrimShareModal, ScrimSeriesPicker (multi-match filter), scrimFilters (saved filter defaults & parsing)
│   │       ├── AppOverlays.tsx      # App-level modal stack (drawer, inbox, admin notifications, announcements, feedback, auth, migration)
│   │       ├── AdminDashboardView.tsx # Full-screen owner analytics dashboard shell (state, responsive report navigation, toolbar, composer)
│   │       ├── admin/               # Owner dashboard panels: AdminKpiCards, AdminBillingPanel, AdminFeedbackInbox, AdminUsersTable, AdminAnalyticsPanel, AdminFooterPanels, AdminHistoryLog, AdminGrowthSection, AdminAnnouncementsPanel, AdminNotificationsModal, adminFormat
│   │       ├── history/             # Draft history modal parts: DraftHistoryPersonalList, DraftHistoryTeamList, DraftHistoryTrash, DraftHistoryExportPicker, DraftHistoryOverlays, DraftHistoryFooter, DraftHistoryPreviews
│   │       ├── AiPanel.tsx          # Top-K AI recommendations, synergy/counter badges & opponent forecasts
│   │       ├── PredictQuotaLock.tsx # Lazy chunk: AI quota lock with sign-in or plans CTA, and the remaining-drafts counter
│   │       ├── PredictQuotaNotice.tsx # Entry-side wrappers that lazy-load PredictQuotaLock with a plain-text fallback if the chunk fails
│   │       ├── HeroGrid.tsx         # 130-hero filterable grid with Global Ban & rank overlays
│   │       ├── TeamColumn.tsx       # Team pick/ban slots (full & compact variants), timeout & conflict outlines
│   │       ├── TeamColumnSlotParts.tsx # TeamColumn slot pieces: conflict outline, lock stamp, hovered-hero preview tile and row
│   │       ├── TeamGlobalBanSummary.tsx # On-board Global Ban list and Hero Pool lane summary under a team column
│   │       ├── GlobalBanModal.tsx   # Bo1-Bo7 Team A/B used heroes & Universal Ban manager
│   │       ├── GuestMigrationNotice.tsx # Lazy toast after sign-in when a full account history left guest games in guest storage
│   │       ├── AuthModal.tsx        # Login/Register + Google/Discord OAuth 2.0 PKCE modal & landing
│   │       ├── BillingPlanControls.tsx # Payment method and prepaid pass duration selectors
│   │       ├── BillingSandbox.tsx   # Profile checkout, claims for personal pass gifts, recent orders, and plans preview
│   │       ├── BillingSandbox.test.tsx # Gift claim, blocked status and refresh flows on Profile and Plans
│   │       ├── ProfileUsageCard.tsx # Profile "My usage": this week against quotas, all-time totals, last 8 weeks chart
│   │       ├── ProfileUsageCard.test.tsx # Quotas, totals and weekly bars from GET /auth/me/usage
│   │       ├── PassGiftCard.tsx     # Personal gift claim, blocked status and manual refresh card
│   │       ├── TenacityCelebration.tsx # Time-boxed Tenacity AIC 2026 celebration top strip (auto-expires Jan 2, 2027)
│   │       ├── TenacityCelebration.test.tsx # Celebration banner expiry/dismiss and PassGiftCard extension copy tests
│   │       ├── TenacityConfetti.tsx # Lazy-loaded one-time canvas confetti burst (respects reduced motion and open modals)
│   │       ├── PlanComparisonTable.tsx # What each plan includes (plans page)
│   │       ├── BusinessSetupGuide.tsx # Three first steps for the owner of a Business team (inside TeamSandbox)
│   │       ├── lab/                 # Combat Lab
│   │       └── ...                  # Remaining modals and views (see docs/FEATURE.md)
│   └── public/
│       ├── avatars/                 # 130 square 160x160 hero icons
│       ├── items/                   # 114 item icons (scripts/fetch_item_icons.py)
│       ├── skills/                  # Hero skill icons
│       ├── enchantments/            # 33 enchantment icons
│       ├── logo.png                 # 512x512 PNG MiniDraft logo (rendered from favicon.svg)
│       ├── seo.css                  # Styles of #prerender, the server copy of /tier and /counter pages before the app loads
│       ├── seo-tier-startup.js      # Shows the loading state before first paint when /tier resumes the Custom builder
│       ├── privacy.html             # Public Privacy Policy page (also served at GET /privacy)
│       └── hero_images.json         # Hero name -> /avatars/<file> (also read by rov-server)
├── heroes/                          # Local, gitignored: in-game skill/status screenshots per hero (served at /heroes-media)
├── item/                            # Local, gitignored: in-game item card screenshots (served at /items-media)
├── models/
│   ├── sota_draft_gnn_transformer.onnx # Served ONNX graph (production inference, ROV_INFERENCE_BACKEND=onnx)
│   ├── sota_draft_gnn_transformer.meta.npz # Served metadata companion for the ONNX graph
│   └── sota_draft_gnn_transformer.pt # Production SOTA RoVDraftGNNTransformer PyTorch checkpoint (export source)
├── src/
│   ├── __init__.py
│   ├── shared/                      # Python shared by training, scripts and the ONNX export (Rust twins in rov-core)
│   │   ├── __init__.py              # Package note: league.rs, encoding.rs and draft_steps.rs are the server's copies
│   │   ├── league_utils.py          # League code helpers (encode_league_id, get_league_vector, weights)
│   │   ├── draft_mcts.py            # DRAFT_STEPS, ModelInput/encode_batch/run_model, find_matching_step
│   │   ├── match_meta.py            # Shared match date parsing and tournament/year normalization
│   │   └── tiers.py                 # tier_for: hero tier from pro presence (S+ 45, S 25, A 12, B 4), as the server shows it
│   └── ml/                          # OFFLINE only (never on the VM or in the image)
│       ├── train_sota_model.py      # SOTA training entry point (CLI args, main); re-exports the public names of the modules below
│       ├── sota_common.py           # MLflow probe, repo paths, global seed, DRAFT_STEPS, league helpers
│       ├── sota_data.py             # Graph adjacency, protective/exposure priors, team Elo (2025+), recency weights, hero features, dataset loading
│       ├── sota_tensors.py          # Target-independent 14-input tensor builder, pick ordering (legacy + propensity), simultaneous-pair metadata
│       ├── sota_model.py            # Relational hero GNN and RoVDraftGNNTransformer (v2 + v2.1 flags; re-exports GPUTensorBatcher/eval from sota_eval.py)
│       ├── sota_eval.py             # GPUTensorBatcher (with GPU sim-swap), CleanMultiheadAttention, policy loss, global/grouped calibration, single-sync GPU eval
│       ├── sota_refit.py            # Stage-2 matched-step budget, EMA/tail floating-point weight averager
│       ├── censor_imputation.py     # Shared right-censored match-duration imputation helpers
│       ├── v21_recipe.py            # Shared SOTA v2.1 recipe flags, defaults, and CLI wiring (train, HPO, compare_candidates)
│       ├── hpo_sota_optuna.py       # GPU-resident Optuna HPO engine (45d default, recipe-aware, saves Top 5 trials)
│       ├── compare_candidates.py    # Ablation matrix (`ablate`), rolling-fold selection (`select`, series bootstrap CI), unseen scoring (`score`)
│       ├── predict_draft_cli.py     # CLI draft simulator & tournament scenario runner (--mode pick|ban)
│       ├── build_training_dataset.py # Builds data/matches_training.json (2025+ filter, true pick order merge)
│       ├── build_draft_stats.py     # Lane distribution & synergy/counter matrix builder
│       ├── hero_releases.py         # Hero release dates for release-date masking
│       ├── scrape_heroes.py         # Liquipedia 130-hero & skill scraper
│       └── scrape_matches.py        # Liquipedia pro tournament match scraper
├── tools/aic_runes/                 # Local AIC broadcast capture, board selection, portrait checks and archive join
├── server/                          # The served backend in Rust (replaced the Python FastAPI backend)
│   ├── Cargo.toml                   # Workspace; incremental local release profile and ThinLTO dist profile
│   ├── .cargo/config.toml           # Windows MSVC linker selection (rust-lld)
│   ├── PORTING.md                   # Where each former Python module went and what was deliberately not ported
│   ├── rov-core/                    # Library with no HTTP or DB code
│   │   ├── data/skill_mechanics.json # Curated skill tables (compiled in; originally exported from skill_mechanics.py)
│   │   ├── data/game_plan_facts.json # Macro overrides and hero sets exported from game_plan_facts.py
│   │   ├── data/game_plan_text.json # Game plan copy ([Thai, English] pairs) exported from game_plan*.py
│   │   ├── data/matchup_capabilities.json # Audited hero kit capability sets for evidence-first matchup reasons (compiled in)
│   │   ├── data/combat_data.json    # Combat aliases, stack passives, skill effects, enchantment effects (combat_data.py)
│   │   ├── src/combat/skill_mechanics.rs # Per-(hero, slot) shields, heals, buffs from hero_skills_full.json + curated rules
│   │   ├── src/combat/mod.rs        # Combat module index (CombatEngine, Build)
│   │   ├── src/combat/data.rs       # Combat constants, tables, mitigation, pierce parsing, kite parameters
│   │   ├── src/combat/build.rs      # Build input and build_stats result types
│   │   ├── src/combat/engine.rs     # CombatEngine: data loading, catalog, validation, build_stats
│   │   ├── src/combat/presets.rs    # Build presets: lane selection, composed runes + items, stage-budget items (offline tools)
│   │   ├── src/combat/skill_damage.rs # Skill rows, basic attack, procs, burst
│   │   ├── src/combat/side.rs       # Duel side state, live damage, heals, shields, attack timing
│   │   ├── src/combat/sim_damage.rs # Damage dealt/taken, reactive items, effect heals and shields
│   │   ├── src/combat/sim_effects.rs # Hero skill effects, post-hit effects, Yan recast, Skud S2
│   │   ├── src/combat/sim.rs        # 50 ms duel loop with timers and terrain
│   │   ├── src/combat/terrain.rs    # Walls, dashes across walls, detour steps
│   │   ├── src/combat/duel.rs       # duel(): simulation plus per-side summaries
│   │   ├── src/combat/runes.rs      # Arcana recommendation for a lane matchup
│   │   ├── src/analytics/mod.rs     # Analytics module index
│   │   ├── src/catalog.rs           # Hero catalog for /heroes: role, lanes, tiers, pro rates, ranks; the one hero other-name table (`HERO_OTHER_NAMES`, `HERO_DATA_ALIASES`)
│   │   ├── src/seo/mod.rs           # SEO facts: pro pairings, counters, allies, duels, item tips, slugs, data loading
│   │   ├── src/seo/pages.rs         # /tier, /counter/{slug}, 404 and sitemap HTML
│   │   ├── src/seo/payloads.rs      # /heroes/{hero}/counters and /tier/stats JSON bodies
│   │   ├── src/pyjson.rs            # Python json.dumps text (default and compact separators)
│   │   ├── src/analytics/sample/mod.rs # Scrim Analytics sample datasets: loading, team lookup, response assembly
│   │   ├── src/analytics/sample/stats.rs # Wilson CI, z-tests, Bradley-Terry, pick/duo/lane aggregation helpers
│   │   ├── src/analytics/sample/team.rs # One team's scrim analytics
│   │   ├── src/analytics/sample/league.rs # League-wide view when no team is selected
│   │   ├── src/analytics/sample/advanced.rs # Lane pools, blind/counter picks, draft slots, flex, trios, comps
│   │   ├── src/analytics/sample/period.rs # Period-over-period pick and win-rate shifts
│   │   ├── src/dates.rs             # Match date parser and hero rework cut-offs
│   │   ├── src/game_plan/facts.rs   # Macro knowledge, lane matchup lookup, hero macro scores and kit traits
│   │   ├── src/game_plan/plan.rs    # build_game_plan: tempo, archetypes, combos, lanes, alerts
│   │   ├── src/game_plan/macro_calls.rs # Early and mid/late macro calls
│   │   ├── src/game_plan/text.rs    # Lookup into data/game_plan_text.json
│   │   ├── src/game_plan/types.rs   # GamePlanRequest / GamePlanResponse
│   │   ├── src/ranked/scorer.rs     # Ranked per-hero tables: meta prior, safety confidence, pair games, kit flags
│   │   ├── src/ranked/predict.rs    # Ranked recommendations (port of RankedScorer.predict)
│   │   ├── src/ranked/tips.rs       # Pro 1v1 matchup tips, counter items, lane marginals
│   │   ├── src/ranked/types.rs      # RankedPredictRequest / RankedPredictResponse
│   │   ├── src/draft_steps.rs       # 18 tournament draft steps, find_matching_step and last_action (the step that placed the last hero)
│   │   ├── src/draft_room.rs        # Authoritative live room draft state machine, revision, role permissions, timers, series score and the Free room rule (`paid_feature_required`)
│   │   ├── src/meta.rs              # Pro Meta Explorer aggregations from match and pro CSV datasets
│   │   ├── src/pro_pools.rs         # Precomputed 2026 Pro Player & Team Hero Pools artifact loader and compact SSR summary
│   │   ├── src/draft_room/flow.rs   # Ready-up, five-second start countdown, next game and owner series restart
│   │   ├── src/encoding.rs          # ModelInput, sequence_events, encode_batch (training layout)
│   │   ├── src/league.rs            # League id and 4-dim regional vector
│   │   ├── src/matchup_reasons.rs   # Evidence-first ReasonCode engine shared across /counter, /predict/ranked, /predict and /draft/game-plan
│   │   ├── src/model.rs             # ONNX Runtime session, numpy-order masked softmax and sigmoid
│   │   ├── src/npz.rs               # Reader for models/*.meta.npz (f4 and unicode arrays)
│   │   ├── src/pyfloat.rs           # Python round(), sum(), float repr, numpy argsort/argmax order
│   │   ├── src/predictor/mod.rs     # Predictor: load, model input, recommendation cards, pick triggers
│   │   ├── src/predictor/predict.rs # predict() for /predict (port of _predict_uncached)
│   │   ├── src/predictor/forecast.rs # Next pick/ban forecasts, settling, ban-unlocked heroes
│   │   ├── src/predictor/lanes.rs   # Flex-lane solver, needed lanes, lane filter and quota, next pick choice
│   │   ├── src/predictor/intel.rs   # Ban->pick and pick->phase-2 ban statistics
│   │   ├── src/predictor/tables.rs  # Hero CSV tables, lane constants, alias lookup
│   │   ├── src/predictor/types.rs   # DraftStateRequest / DraftPredictionResponse
│   │   ├── tests/lanes.rs           # Pick lane assignment, saved-game lanes, hero aliases and one-hero-per-lane manual locks
│   │   ├── tests/draft_room.rs      # Live-room state transitions, roles, timeout modes, side swaps and series Global Ban rules
│   │   ├── tests/meta_explorer.rs   # Pro Meta Explorer filtering, win-rate thresholds and hero pair aggregations
│   │   ├── tests/model_parity.rs    # Encoding and model output parity on the golden boards
│   │   ├── tests/combat_calculator.rs # Combat engine calls: mitigation, stat stacking, pierce, CDR cap, arcana/enchantment rules, skill damage, procs, burst, duels, rune presets
│   │   ├── tests/combat_parity.rs   # Combat parity: stats, duels, terrain, rune recommendations (310 cases)
│   │   ├── tests/combat_rules.rs    # Combat rules: presets, stage budgets, walls, Yan recast ranks, Skud S2, December patch, item survival effects, hero passives, effect table
│   │   ├── tests/catalog_parity.rs  # Hero catalog and tier thresholds parity
│   │   ├── tests/frontend_mirrors.rs # Frontend copies (hero other names, 18 draft steps) match the Rust tables
│   │   ├── tests/seo_parity.rs      # SEO facts, HTML pages and payloads parity (130 heroes)
│   │   ├── tests/seo_rules.rs       # SEO page rules on hand-made games: thresholds, ranking, rework cut-offs, escaping
│   │   ├── tests/sample_analytics_parity.rs # Scrim Analytics sample parity (241 cases, SHA-256 of canonical JSON)
│   │   ├── tests/scrim_parity.rs            # Scrim analytics vs the TS snapshot (tests/fixtures/scrim_parity_*.json); full lists kept, period-diff ties by name
│   │   ├── tests/common/mod.rs      # Shared JSON diff (one 0.01 rounding step allowed), repo path, and UPDATE_SNAPSHOTS fixture rewriting
│   │   ├── tests/facts_parity.rs    # Skill mechanics and hero facts parity
│   │   ├── tests/game_plan_parity.rs # Game plan (260 drafts) and saved-game lanes (80) parity
│   │   ├── tests/game_plan_rules.rs # Early macro scoring and the macro knowledge file
│   │   ├── tests/board_win.rs       # board_win_rate_pct: 50 on an empty board, then the value of each action as it was recommended
│   │   ├── tests/predict_parity.rs  # Full /predict parity on 276 golden-board variants
│   │   ├── tests/ranked_parity.rs   # Ranked Assistant parity on 240 random boards
│   │   ├── tests/matchup_reasons.rs # Capability table validation, negative controls, pro-vs-duel disagreement and multi-opponent attribution
│   │   └── tests/ranked_rules.rs    # Ranked Assistant rules: safe picks, lane marginals, pools, insight floors, rework cut-offs
│   ├── rov-db/                      # SQLite accounts, sessions and per-user state (port of db.py + userdb/)
│   │   ├── src/lib.rs               # Constants, username/password/session helpers, AuthUser, DbError
│   │   ├── src/clock.rs             # Injectable Clock and TokenSource (system and deterministic test versions)
│   │   ├── src/conn.rs              # UserDatabase: pooled connection, RAII read(&Connection) / write(&mut Transaction), ensure_schema
│   │   ├── src/schema.rs            # CREATE script, PRAGMA user_version fast-path, and schema migrations
│   │   ├── src/accounts.rs          # Registration, display names, OAuth users, login, sessions, user cap
│   │   ├── src/billing.rs           # PromptPay orders, pass status, history/practice limits
│   │   ├── src/gifts.rs             # Per-account pass gifts in the shared grant ledger: creation, pending lookup and atomic claim
│   │   ├── src/grants.rs            # Grant ledger: Free Pro campaign claims, support grants, shared grant rules and pass source
│   │   ├── src/inbox.rs             # Pricing survey, feedback, inbox, pass reminders
│   │   ├── src/teams.rs             # Duo/Business teams, team history, hero pools, Ranked comfort pool
│   │   ├── src/history_log.rs       # Saved-game change log, deleted-game trash and restore
│   │   ├── src/user_state.rs        # Draft session, combat builds, practice history, tier lists
│   │   ├── src/usage.rs             # One account's own usage: totals, last 8 Bangkok weeks, Game Plan this week
│   │   ├── src/rooms.rs             # Live room persistence, token hashes, expiry and creation limits
│   │   ├── src/telemetry.rs         # Admin feedback list, daily/page visits, site events, predict telemetry
│   │   ├── src/announcements.rs     # Broadcast announcements persistence, active list and per-user read state
│   │   ├── src/admin_notifications.rs # In-app admin notifications (dedupe, per-admin reads, 500-row retention cap)
│   │   ├── src/admin_stats.rs       # Owner dashboard statistics (users, survey, passes, retention)
│   │   ├── src/admin_reports.rs     # Growth report, per-user usage counters, users report
│   │   ├── src/analytics.rs         # Owner statistical analytics (retention, survival, willingness to pay, telemetry)
│   │   ├── src/analytics_stats.rs   # Wilson/Beta/Z-test, Spearman, Gini, Markov, Kaplan-Meier, BG/NBD, forecasts
│   │   ├── src/owner.rs             # OwnerFilter SQL exclusion predicates (via SQLite json_each) leaving owner/test accounts out
│   │   ├── src/util.rs              # Python value semantics (==, truthiness, casefold) and row-to-dict helpers
│   │   ├── src/dispatch.rs          # Feature-gated (`dispatch`) JSON method dispatcher with typed DispatchError (tests, rov-cli)
│   │   ├── tests/accounts.rs        # Stale account pruned at the user cap (from test_security.py)
│   │   ├── tests/admin_notifications.rs # Admin notifications deduplication, per-admin reads, retention, OAuth/survey change detection
│   │   ├── tests/billing_rules.rs   # Gift claims, paid_until backfill, win-back list, prune, weekly quotas (settable clock)
│   │   ├── tests/hero_pool_rules.rs # Hero pool versions move forward on every save, by id or by team name
│   │   ├── tests/schema.rs          # SQLite indexes the hot queries need, checked by query plan
│   │   ├── tests/live_rooms.rs      # Live room persistence, token hashes, expiry and limits
│   │   └── tests/db_scenarios.rs    # Replays Python UserDatabase scenarios; compares results and every table
│   ├── rov-server/                  # axum HTTP server: routes, auth, billing, static UI and SEO pages
│   │   ├── src/main.rs              # Binary: .env, config, state, listener (ROV_BASE_DIR, ROV_HOST, ROV_PORT)
│   │   ├── src/lib.rs               # build_app: routes and middleware in api.py order
│   │   ├── src/admin_notify.rs      # Fail-safe event emitters for in-app admin notifications (feedback, subscriptions, signups, promos, gifts, surveys)
│   │   ├── src/config.rs            # Settings from the environment (config.py)
│   │   ├── src/state.rs             # AppState: config, database, shared predictor, /heroes bodies, rate limiters
│   │   ├── src/stripe.rs            # Stripe Checkout calls (form encoding, one retry, error classes) and webhook signatures
│   │   ├── src/security.rs          # Lockdown, origin checks, security headers, body size limit, client IP (api_security.py)
│   │   ├── src/ratelimit.rs         # Sliding-window RateLimiter (db.RateLimiter)
│   │   ├── src/answer_cache.rs      # LRU of draft/practice (512) and ranked (256) answers keyed by the validated request
│   │   ├── src/predict_usage.rs     # 30-minute actor and request deduplication, striped actor locks and bounded guest IP quotas (AI calls per day, Draft vs AI games per week)
│   │   ├── src/request_log.rs       # Daily request log without IPs, cookies or bodies (request_log.py)
│   │   ├── src/ctx.rs               # Ctx extractor: request metadata extracted once per request (IP, cookies, expected-user, headers)
│   │   ├── src/auth.rs              # Session cookie, current-user helpers, AuthUserSchema
│   │   ├── src/error.rs             # PyJson (Starlette JSON bytes) and ApiError ({"detail": ...})
│   │   ├── src/extract.rs           # ValidatedJson<T>, Validate trait, zero-amplification bounded vec deserializers, PatchField<T>, query/path parsers, auth/billing/dev route middleware
│   │   ├── src/static_files.rs      # Built UI and media folders via tower-http ServeDir + CachedSpaIndex + metadata ETag
│   │   ├── src/schemas/common.rs    # Shared field types (HeroStr, LaneKey, FinitePct, PickLaneAssignments, hero alias keys, literal enum macro)
│   │   ├── src/schemas/auth.rs      # Account, profile, appearance, usage, inbox, and health request/response schemas
│   │   ├── src/schemas/seo.rs       # /heroes, /draft/steps, /tier/stats, /heroes/{hero}/counters, /meta/explorer, /meta/pro-pools schemas
│   │   ├── src/schemas/history.rs   # Draft session, saved game, trash and Draft vs AI history models (schemas_history.py)
│   │   ├── src/schemas/sync.rs      # Ranked pool and custom tier list models
│   │   ├── src/schemas/rooms.rs     # Live room create requests, token response and public room metadata
│   │   ├── src/rooms/               # Live room HTTP routes, WebSocket hub and frame handling
│   │   │   ├── mod.rs               # Room modules
│   │   │   ├── routes.rs            # POST /rooms, GET /rooms/{code}, WebSocket upgrade
│   │   │   ├── ai.rs                # Private AI request built from the room for a seated side (no player quota)
│   │   │   ├── hub.rs               # Active rooms, presence, pre-masked RoomBroadcast::{Shared, HoverAware}, persistence and timeout handling
│   │   │   └── ws.rs                # Typed AuthFrame/ClientMsg/RoomConfigPatch handling and WsSession<'a> dispatch
│   │   ├── src/schemas/billing.rs   # Checkout, billing summary, team and hero pool models, package prices
│   │   ├── src/schemas/admin.rs     # Telemetry, survey, feedback, admin inbox and owner dashboard models
│   │   ├── src/schemas/combat.rs    # Combat lab request/response models and synced combat builds
│   │   ├── src/openapi.rs           # OpenAPI 3.1 spec derived via utoipa::OpenApi; `rov-server --openapi` prints it
│   │   ├── src/schemas/predict.rs   # Draft, Ranked Helper, game plan and saved-game lane requests with their validators
│   │   ├── src/routes/basic.rs      # /health, /heroes, /draft/steps, /privacy, /robots.txt
│   │   ├── src/routes/auth.rs       # /auth/me, profile, register, login, logout, /inbox, /inbox/read
│   │   ├── src/routes/sync.rs       # /draft/session (+ trash), /draft/practice-history, /draft/ranked-pool, /tier-lists
│   │   ├── src/routes/combat.rs     # Combat lab (dev only), /combat/builds, hero/item screenshots, /analytics/sample
│   │   ├── src/routes/predict.rs    # /predict, /practice/predict, /predict/ranked (free-tier locking), /draft/game-plan, /draft/lanes
│   │   ├── src/routes/oauth.rs      # Google and Discord sign-in: PKCE redirects, signed state cookie, RS256 ID token checks
│   │   ├── src/routes/seo.rs        # /tier, /counter/{slug}, /sitemap.xml pages and /heroes/{hero}/counters, /tier/stats JSON
│   │   ├── src/routes/billing.rs    # /billing, promo and personal gift claims, checkout, cancel, Stripe webhook, /practice/start
│   │   ├── src/routes/billing_team.rs # /billing/team/*, team history and /billing/hero-pools
│   │   ├── src/routes/admin.rs      # /telemetry/*, /survey/pricing, /feedback, /admin/* (owner only), Cloudflare stats
│   │   ├── tests/api/main.rs        # API tests in-process (one binary; moved from pytest); new backend tests go in its modules
│   │   ├── tests/api/common.rs      # TestApp (temp DB, config overrides, shared model and runtime), Client with cookie jar, fresh_ip, golden_payloads
│   │   ├── tests/api/predictor_golden.rs # /predict pinned on 36 replayed states (fixtures/predict_golden.json; UPDATE_SNAPSHOTS=1 rewrites), answer cache, forecasts, pick lanes
│   │   ├── tests/api/history_log.rs # Saved-game change log, deleted-game copies, trash and restore, request log
│   │   ├── tests/api/api_predict.rs # Shared read-only app: health, /predict scenarios, static UI and SEO files, heroes, tiers, combat routes
│   │   ├── tests/api/api_board.rs   # /predict boards: lane filtering, step-17 matchup, open lanes, trigger reasons, lane quotas, name checks
│   │   ├── tests/api/api_media.rs   # Guest draft session file; hero and item screenshot routes with mock media folders
│   │   ├── tests/api/api_accounts.rs # Accounts and state isolation, removed model routes, production lockdown, display-name quota
│   │   ├── tests/api/api_admin.rs   # Pricing survey, feedback inbox, visit telemetry and retention, owner reports, practice sync
│   │   ├── tests/api/api_pools.rs   # Hero pools in /predict, sample scrim analytics, production body limits, predict telemetry
│   │   ├── tests/api/api_oauth.rs   # Discord sign-in against a local Discord stand-in
│   │   ├── tests/api/billing_checkout.rs # Sandbox checkout, webhook fulfillment, order ownership, Duo and Business seats, history limits
│   │   ├── tests/api/billing_team.rs # Hero pool limits and sharing; Business team history tournaments, renames, series edits, batch copies
│   │   ├── tests/api/billing_admin.rs # Live mode, free Pro promo, owner billing and growth reports, practice limits, 7-day pass, /plans prices
│   │   ├── tests/api/bugfix_http.rs # Regressions over HTTP: validation bounds, stale writes, ranked gating, telemetry, OAuth state
│   │   ├── tests/api/predict_quota.rs # AI suggestion quota: Free weekly and practice limits, per-board dedupe, guest daily and IP limits, concurrency
│   │   ├── tests/api/bugfix_db.rs   # Database regressions: pass precedence, orders, promos, saved state, usage caps, visits, admin reports
│   │   ├── tests/api/inbox_game_plan.rs # Inbox broadcasts/replies/read state, pass and invite notices, game plan
│   │   ├── tests/api/security.rs    # Path traversal, media containment, combat input bounds, body cap, CSRF, CSP, multi-IP lockout, CORS, updatedAt bounds
│   │   ├── tests/api/stripe.rs      # Local Stripe stand-in (checkout sessions), shared with rov-cli tests
│   │   ├── tests/api/perf.rs        # /predict repeats, /heroes ETag, SPA routes, cached /analytics/sample, ONNX model served, /combat/duel wall scenario
│   │   ├── tests/api/tier_lists.rs  # Subscriber-gated GET/PUT /tier-lists sync, 401/403/409/422 guards
│   │   ├── tests/api/live_rooms.rs # Room creation and metadata, role tokens and WebSocket behavior
│   │   ├── tests/api/live_rooms_hardening.rs # Live room anti-spoof coach identity, spectator Game Plan WS correlation, capacity 503 and timer/guard safety
│   │   ├── tests/checkout.rs        # Checkout retry after a lost Stripe reply closes the stuck order (settable clock)
│   │   ├── tests/openapi.rs         # The spec equals its openapi.json snapshot (first recorded from FastAPI)
│   │   └── tests/http_scenarios.rs  # Replays http_scenarios.json through the app (status, headers, body bytes)
│   └── rov-cli/                     # `rov-cli db <path>` (UserDatabase calls as JSON lines for tests), `backup <db> <dir>` (checked online copy for releases), `combat` (combat engine as JSON lines, combat.rs), `restore-games list|restore`, `subscription` (support tool for passes and orders, subscription.rs)
│       └── tests/subscription.rs    # Runs `rov-cli subscription` against a local Stripe stand-in: grants, gifts, revokes, dry runs, action log, reconciliation
├── output/AIC2026/                  # Local rune and enchantment PNGs, manifest.json and per-hero heroes.csv
├── scripts/
│   ├── verify.py                    # Quiet verification: fast (ruff, cargo fmt, oxlint, tsc), test (cargo clippy + test, release build, pytest, vitest; or only the given files), all (+ vite build, docs drift), changed (only the checks and test groups the changed paths can break; unknown paths run all)
│   ├── load_test.py                 # Requests per second and latency of rov-server (release build) on a temporary database, pinned to 2 cores
│   ├── outline.py                   # Symbols of a .py/.ts/.tsx/.md file with line ranges; -s NAME prints one symbol
│   ├── gen_changelog.py             # `latest` prints the 3 newest entries; `add` writes one in the right period & date group
│   ├── gen_i18n.py                  # add/find/remove English UI copy in englishMessages.ts without opening it (remove refuses keys a source still quotes)
│   ├── sync_skills.py               # Mirrors .agents/skills/ into .claude/skills/
│   ├── deploy_prod.py               # Release preflight: dry run by default; --runtime docker|systemd, --ssh/--post-deploy read-only VM & site checks, DB-backup and release-log drafts
│   ├── ship_release.py              # Deploy: --runtime systemd (local build -> /opt/rov/releases/<commit> + atomic symlink) or docker (--build-on vm|local); backup, rollback, site check
│   ├── export_onnx.py               # Exports the served PyTorch checkpoint to models/*.onnx + meta.npz
│   ├── discover_mechanical_matchups.py # 130x130 3-stage duel sweep + counter-item flip generator (Rust engine via `rov-cli combat` fast_duel) -> data/mechanical_matchups_130x130.csv
│   ├── fetch_hero_icons.py          # Square hero icons (rovmeta/Garena TH + Liquipedia overrides)
│   ├── fetch_items.py               # Item catalog from rovmeta.com -> data/items.json
│   ├── fetch_item_icons.py          # 114 item icons -> src/frontend/public/items/
│   ├── parse_tw_hero_patches.py     # Crawls Garena TW balance notices -> data/hero_patch_history.json
│   ├── build_hero_level_stats.py    # Builds 1-15 level stats scaling tables -> data/hero_level_stats.*
│   ├── download_rov_apk.py          # Garena RoV TH official APK/XAPK inspector & downloader
│   ├── build_hero_skills_catalog.py # Multi-source scraper/parser for 534 numerical hero skills, cooldowns & scalings
│   ├── fetch_arcana_and_enchantments.py # Scrapes Arcana & 33 Enchantments from Garena TW & MediaWiki
│   ├── process_draft_screenshots.py # Hungarian-matching screenshot reader -> data/true_pick_order.json (`--refresh` chains full artifact refresh)
│   ├── refresh_draft_artifacts.py   # Unified post-ingest refresh: training set, draft stats, macro config, incremental pro pools, Master/Sample Excel + ZIP, SEO CSVs, metadata/skills & audits
│   ├── build_screenshots_manifest.py # Hero skill/status + item card screenshots -> data/screenshots_manifest.json
│   ├── normalize_team_names.py      # Team abbreviation normalization across datasets
│   ├── export_commercial_package.py # 2026 analytics bundle export
│   ├── sync_metadata.py             # SSOT dataset metadata syncer + `--rebuild-derived` post-ingest pipeline
│   ├── start_public_15d.ps1         # Launches the release rov-server + Cloudflare Tunnel (minidraft.app) with auto-restart
│   ├── build_broadcast_templates.py # Hero card templates from verified pro draft screenshots
│   ├── build_macro_knowledge.py     # configs/macro_knowledge.json from match durations, map rules & macro profiles
│   ├── export_sample_package.py     # 2026 pro draft commercial sample package export
│   ├── extract_minimap_rotations.py # Minimap 10-hero rotation tracker (paused experiment)
│   ├── fetch_hero_cards.py          # Vertical hero portraits for the draft share card
│   ├── fetch_hero_skills.py         # Skill icons & Thai descriptions (rovmeta.com, Liquipedia)
│   ├── classify_items.py / make_item_groups.py # Item categories & screenshot groups -> scripts/item_categories.json, item_groups.json
│   ├── crop_all_item_panels.py / crop_enchantments_circle.py # Crop item card panels & circular enchantment icons
│   ├── merge_and_apply_items.py     # Merge extracted item cards into data/items.json (+ items_overrides.json)
│   ├── build_pro_pools_2026.py      # Offline 2026 Pro Player & Team Hero Pool builder (rosters + verified lineups + 2026 matches -> data/pro_hero_pools_2026.json)
│   ├── extract_pro_lineups_2026.py  # Offline 2026 per-game broadcast screenshot lineup extractor (WinRT OCR + NCC cluster verification -> data/pro_lineups_2026.json)
│   └── update_lv15_status.py        # Apply level-15 status panels -> data/hero_status_lv15.json
└── tests/
    ├── test_data_integrity.py       # Verifies 130 heroes, skills, 4,516 match mappings, and item catalog
    ├── test_pro_pools_data.py       # Archive invariants, verified lineup attribution, BRU/TEN fixtures & offline determinism for data/pro_hero_pools_2026.json
    ├── test_refresh_draft_artifacts.py # Post-ingest refresh step ordering, CLI flags & incremental lineup preservation
    ├── test_load_test.py            # scripts/load_test.py: local targets only, statistics, paced latency
    ├── test_model_pipeline.py       # Training code, the PyTorch checkpoint, the draft CLI, and the served predictor over HTTP
    ├── test_compare_candidates.py   # Rules for replacing production hyperparameters/recipes, bootstrap CIs, overlap guard, and mocked ablate
    ├── test_sota_v21.py             # SOTA v2.1 target independence, missing-ban slots, cutoff scoping, GPU sim-swap, neural invariants, ONNX 24-row parity, refit averager
    ├── test_ranked_assistant.py / test_ranked_telemetry.py # Ranked request checks and pool sync (Rust server) & telemetry
    ├── test_aic_runes.py            # AIC screenshot utility and its link to archived matches
    ├── test_server_smoke.py         # Drives the real binaries: rov-cli restore-games against a running rov-server; identical answers across two server starts; Google sign-in with signed ID tokens
    ├── test_live_room_e2e.py        # Real server and isolated Playwright host/coach/spectator contexts, hover and lock synchronization, mobile overflow
    ├── test_mobile_boards_e2e.py    # Phone viewports: Draft Board and Draft vs AI keep the hero grid tall; the floating bottom nav hides on scroll down
    ├── conftest.py                  # rust_backend fixture: start rov-server + rov-cli db with config overrides; marks tests ml/server/frontend/scripts for `verify.py changed`
    ├── rust_backend.py              # RustServer (rov-server on a free port) and RustDb (UserDatabase calls via rov-cli)
    ├── rust_combat.py               # RustCombat: the combat engine through `rov-cli combat` for Python scripts and the regression guard (Build, build_stats, skill_damage, duel, catalog, presets, fast_duel)
    ├── oauth_stand_in.py            # Local Google sign-in stand-in (real RS256 ID tokens + JWKS) for the smoke test
    ├── golden_scenarios.py          # The 4 pro games x 9 steps replayed by the golden test and regression-guard
    ├── test_deploy_prod.py          # scripts/deploy_prod.py: path filter, dry run, sparse check, SSH key, backup
    ├── test_ship_release.py         # scripts/ship_release.py: local build context = sparse paths, default target has production changes
    ├── test_architecture_boundaries.py # rov-core has no HTTP crates; src/shared never imports src/ml; the prod image ships the Rust server and no Python
    ├── test_hard_constraints.py     # AGENTS.md hard constraints: locked capacity, augment_factor <= 2, CLI --mode flag
    ├── test_repo_guardrails.py      # Business tier naming, English-only markdown, vod_analytics deny, gitignored data, file line budgets, no Rust comments naming deleted Python files
    ├── test_seo_pages.py            # /tier and /counter pages on the Rust server: tags, aliases, 404, sitemap, counts vs match file
    ├── test_security.py             # Production checkpoint present and no secrets in tracked files (server checks: tests/api/security.rs)
    ├── test_docs_drift.py           # Living docs match the repo (docs-sync: paths, links, counts, skill registry)
    ├── test_helper_scripts.py       # outline, gen_changelog, gen_i18n and sync_skills
    └── test_skills_sync.py          # Fails if .claude/skills/ drifts from .agents/skills/
```
