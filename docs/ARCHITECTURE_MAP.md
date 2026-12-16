# RoV Pro Draft Intelligence — Complete Repository & Architecture Map

> [!IMPORTANT]
> **AI Agent Navigation Index (Progressive Disclosure)**
> Referenced by [AGENTS.md](file:///C:/Users/chaya/Documents/Program/Project/ROV/AGENTS.md). Read this file when locating modules, datasets, frontend components, scripts, or test suites.
>
> For user workflows and the tests that cover them, see the [feature map](FEATURE_MAP.md).

---

## 1. Full Directory & File Tree

```text
ROV/
├── AGENTS.md                        # Master operational manual & guardrails for AI agents
├── CHANGELOG.md                     # Index of recent and previous changelog periods
├── CLAUDE.md                        # Pointer to @AGENTS.md
├── DESIGN.md                        # Draft UI design system (tokens, typography, layout)
├── Dockerfile                       # Multi-stage: builds src/frontend/, then FastAPI serving image
├── pyproject.toml                   # Ruff & Pytest configuration
├── requirements.txt                 # Locked Python dependencies
├── run_hpo_rov_h100.sbatch          # SLURM job: Optuna HPO (100 trials), multi-seed comparison with production, refit; writes cand_* files only
├── run_cand_w2025_h100.sbatch       # SLURM job: Test Trial #62 with --train-from 2025-08-01 across 45/60/90d x 3 seeds + refit; writes cand_w2025_*
├── run_sota_rov_h100.sbatch         # SLURM job: Direct SOTA training on ERAWAN H100
├── run_hpo_heuristic_h100.sbatch    # SLURM job: 0% true pick order heuristic baseline HPO
├── .agents/
│   └── skills/                      # Progressive-disclosure workspace skills (SOURCE OF TRUTH)
│       ├── rov-data-guardian/       # Data integrity: 130 heroes, 4,448 matches, true_pick_order.json & tier overrides audit
│       ├── hpo-parsimony-selector/  # Top-5 HPO parsimony selector + served-checkpoint vs config check
│       ├── erawan-hpc-ops/          # ERAWAN HPC H100 SLURM, MLflow & Git sync runbook
│       ├── rov-draft-serving/       # CLI, FastAPI + web UI, golden test & pytest runbook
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
│   ├── sota_rov_top5_trials.json    # Top 5 HPO candidates with Overfit Gap & safety metrics
│   └── heuristic_sota_*.json        # H100 HPO results for the 0% true pick order heuristic experiment model
├── deploy/
│   ├── Caddyfile                    # Reverse proxy TLS + security headers -> app:8000
│   └── compose.yaml                 # Production Compose stack (app + Caddy + persistent /app/db volume)
├── docs/
│   ├── changelog/                   # 14-day work logs, named by the opening Sunday
│   ├── ARCHITECTURE_MAP.md          # Complete file-by-file repository & architecture index (this file)
│   ├── FEATURE_MAP.md               # User workflows, frontend entry points, API routes, and verification
│   ├── PRODUCTION_RELEASES.md       # Production release period index (CHANGELOG-style; newest entry = live state)
│   ├── releases/                    # 14-day production deploy/hotfix logs, named by the opening Sunday
│   ├── MECHANICAL_MATCHUP_DISCOVERY.md # 130x130 combat simulation matchup & counter-item flip report
│   ├── COMPETITORS.md               # Competitive landscape vs other draft tools
│   └── ROADMAP.md                   # Product, subscription tiers, completed checklist & future backlog
├── data/
│   ├── dataset_metadata.json        # Auto-generated SSOT metrics (matches, heroes, skills, true order %)
│   ├── heroes_130_full.json         # Full 130 RoV heroes + skills + capability flags
│   ├── heroes_130_summary.csv       # Tabular summary of all 130 heroes
│   ├── matches_training.json        # Curated training set: 2,739 games (2025–2026 only, 2024 excluded, 70.4% true order)
│   ├── matches_training_heuristic.json # 0% true pick order experiment set (3,483 games, lane-heuristic order only)
│   ├── matches_draft_full.json      # Full historical archive: 4,448 pro tournament draft games (2024–2026)
│   ├── matches_draft_flat.csv       # Flattened match draft table
│   ├── true_pick_order.json         # 1,929 screenshot-verified chronological pick orders (draft-screenshot-reader)
│   ├── screenshots_manifest.json    # Hero skill/status & item card screenshot manifest (scripts/build_screenshots_manifest.py)
│   ├── hero_draft_stats.csv         # 5-lane distributions, pick/ban/win/presence rates
│   ├── synergy_matrix.csv           # Pairwise ally synergy matrix (2,394 pairs)
│   ├── counter_matrix.csv           # Pairwise enemy counter matrix (5,620 pairs)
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
│   │   ├── Workspace.tsx            # Top navigation, promo badges & lazy tab routing (draft/practice/rank/analytics/profile/plans/admin)
│   │   ├── appTabs.ts               # Tab/DraftToolModal types, visible tab list and initial tab from the URL
│   │   ├── api/
│   │   │   ├── client.ts            # Typed fetch wrapper (getJson/postJson/putJson/deleteJson, X-Expected-User)
│   │   │   ├── generated.ts         # GENERATED from src/backend/schemas.py via `npm run gen:api` (do not edit)
│   │   │   └── billing.ts, team.ts, ranked.ts, tierLists.ts, heroCounters.ts, heroPools.ts, sampleAnalytics.ts, gameLanes.ts # Endpoint clients
│   │   ├── hooks/                   # useDraft (board state, /predict), useDraftSessionSync (/draft/session load, save, retry & merge), useDraftSeriesActions (series, saved games, history sync), useDraftHistoryActions, useDraftBoardTurn (board dialogs, slot editing, timer, hero pools, locking a hero), useDraftBoardSeries (series score and unlocks, saving results, team columns, share card), useDraftBoardShortcuts (board keyboard shortcuts), useDraftHistoryModal (history dialog state, team history, export and import), useAuthSession (guest entry, /auth/me refresh, sign-in & cross-tab sync), useRankedPoolSync (Ranked position, pool mode & comfort pool sync with retry), useTierListSync (subscriber-only custom Tier List multi-board sync), useHeroCatalog, useDraftTimer, useInbox, useGameLanes (lanes of games saved without them, for /analytics)
│   │   ├── i18n/                    # language.ts (t(), Message), LanguageProvider.tsx, englishMessages.ts (Thai key -> English)
│   │   ├── test/scrimArbitraries.ts # fast-check generators of valid recorded games for property tests
│   │   ├── utils/
│   │   │   ├── draft.ts             # Pure draftReducer, Global Ban helpers & payload builder
│   │   │   ├── draftSession.ts      # Session normalization, guest migration and saved snapshots
│   │   │   ├── draftImport.ts       # History JSON import parser (loaded with the history window)
│   │   │   ├── draftLanes.ts        # Lane keys and labels, Hero Pool lanes & the lane a recommendation fills
│   │   │   ├── draftSync.ts         # Sync marker, unfinished-board check & three-way merge of saved games
│   │   │   ├── appStorage.ts        # Guest/account draft storage, announcement state, OAuth error copy & auth sync
│   │   │   ├── storage.ts           # browserStorage: the only allowed localStorage access (oxlint enforced)
│   │   │   ├── emptyDefaults.ts     # Frozen EMPTY_LIST / EMPTY_RECORD for optional prop defaults (oxlint no-object-type-as-default-prop)
│   │   │   ├── scrimStats.ts        # Scrim analytics for one team (W/L, side, CI, Bayesian hero rates, EWMA form); re-exports the three modules below
│   │   │   ├── scrimStatsTypes.ts   # Result types of the scrim analytics
│   │   │   ├── scrimStatsMath.ts    # Intervals, tests, Bradley-Terry and the per-hero accumulators
│   │   │   ├── scrimAllTeamsStats.ts # Scrim analytics over every team
│   │   │   ├── scrimAdvancedStats.ts # Lane pools, draft slots, flex, comps (mirrored by src/backend/sample_analytics_advanced.py); re-exports the four modules below
│   │   │   ├── scrimAdvancedTypes.ts # Result types of the advanced scrim analytics
│   │   │   ├── scrimPerspectives.ts # One team's side of each game: lanes, draft slots, comp archetype
│   │   │   ├── scrimPeriodDiff.ts   # Period-over-period diff (mirrored by src/backend/sample_analytics_period.py)
│   │   │   ├── scrimScoutingReport.ts # Markdown scouting report and comp archetype labels
│   │   │   ├── scrimInsights.ts     # Rule-based strength/weakness cards for /analytics
│   │   │   ├── customTierList.ts    # Custom Tier List builder state, Pro Meta prefill, row mutations & browserStorage persistence
│   │   │   ├── *.test.ts            # vitest + fast-check suites (scrimStats, scrimInsights, scrimAdvancedStats, scrimParity, storage, draftSession, draftSync, customTierList; heroPools.test.ts and gameLanes.test.ts are in api/)
│   │   │   ├── telemetry.ts         # Client ID persistence, device detection & batched /telemetry/event emitter
│   │   │   ├── heroNames.ts         # Canonical <-> Thai server display name mapping & search matching
│   │   │   └── *ShareCard.ts, scoutingReportPdf.ts # Canvas share cards (draft, series, scrim, tier) & printable scouting report
│   │   └── components/
│   │       ├── DraftBoardView.tsx   # Main broadcast-style draft board (composes header, modals, workspace, mobile nav); state lives in hooks/useDraftBoardTurn.ts and useDraftBoardSeries.ts
│   │       ├── DraftBoardHeader.tsx # Series/history/share toolbar, Global Ban conflict CTA & result button
│   │       ├── DraftBoardModals.tsx # Lazy modal aggregator, loaded after the board and mounted while a dialog is open (hasOpenDialog): confirm, history, share, finish, Global Ban, pools, new series, pick lane, hero picker
│   │       ├── DraftBoardWorkspace.tsx # Backdrop + main board: matchup bar, alerts, team columns, hero grid & Game Plan
│   │       ├── DraftBoardMobileNav.tsx # Mobile footer tabs (draft/AI/teams) & game-plan sheet trigger
│   │       ├── TimerSettingsDialog.tsx # Lazy draft timer settings dialog opened from the ScoreBar clock
│   │       ├── InlineTeamName.tsx   # Inline editable team name with locked read-only state
│   │       ├── TeamPoolButton.tsx   # Hero Pool open/create affordance for each team
│   │       ├── PracticeDraftView.tsx # Draft vs AI practice board, Bo1-Bo7 series & synced history
│   │       ├── practice/            # PracticeHeaderBar (series length, game and weekly quota chips, side switcher, hints, new round)
│   │       ├── PracticeReview.tsx   # Post-match practice review with the lazy share card modal
│   │       ├── practiceShared.ts    # Practice side labels and shared button class
│   │       ├── RankAssistantView.tsx # Live Ranked Pick Assistant (/rank)
│   │       ├── ranked/              # RankedSuggestionStrip (horizontal suggestion cards, card reason lines and scroll fade)
│   │       ├── RankedCardInspect.tsx # Ranked card inspector modal (reasons, matchup lines, hide/upgrade)
│   │       ├── TierListView.tsx     # /tier modes, tab-scoped restoration (hooks/useTierListViewState.ts), and routing for /counter/{slug}
│   │       ├── TierListBuilder.tsx  # Custom Tier List with drag previews, tap placement, and Hero Pool filtering (hooks/useTierListDrag.ts and hooks/useTierListCardMotion.ts)
│   │       ├── TierShareModal.tsx   # Lazy share modal exporting custom Tier Lists as PNG cards
│   │       ├── HeroCounterPage.tsx  # /counter/{slug}: one hero's counters, partners, 1v1 duels and items; HeroLink
│   │       ├── rankedReasons.ts     # Ranked recommendation reason copy shared by the board and inspector
│   │       ├── ScrimDashboardView.tsx # /analytics shell: filter bar, advanced switch, results; state lives in scrim/useScrimDashboard.ts
│   │       ├── scrim/               # /analytics state hook (useScrimDashboard: filters, data loading, derived statistics) and results: ScrimDashboardResults, ScrimAllTeamsResults, ScrimTeamResults, ScrimTeamOverview, ScrimDashboardCards, ScrimAdvancedCards (lane pools, flex, blind/counter slots; re-exports the rest), ScrimCardShell, ScrimCompositionCards, ScrimPeriodDiffCard, scrimCardFormat, ScoutingReportModal, ScrimShareModal, ScrimSeriesPicker (multi-match filter), scrimFilters (saved filter defaults & parsing)
│   │       ├── AdminDashboardView.tsx # Full-screen owner analytics dashboard shell (state, toolbar, composer)
│   │       ├── admin/               # Owner dashboard panels: AdminKpiCards, AdminBillingPanel, AdminFeedbackInbox, AdminUsersTable, AdminAnalyticsPanel, AdminFooterPanels, AdminHistoryLog, AdminGrowthSection, adminFormat
│   │       ├── history/             # Draft history modal parts: DraftHistoryPersonalList, DraftHistoryTeamList, DraftHistoryTrash, DraftHistoryExportPicker, DraftHistoryOverlays, DraftHistoryFooter, DraftHistoryPreviews
│   │       ├── AiPanel.tsx          # Top-K AI recommendations, synergy/counter badges & opponent forecasts
│   │       ├── HeroGrid.tsx         # 130-hero filterable grid with Global Ban & rank overlays
│   │       ├── TeamColumn.tsx       # Team pick/ban slots (full & compact variants), timeout & conflict outlines
│   │       ├── TeamGlobalBanSummary.tsx # On-board Global Ban list and Hero Pool lane summary under a team column
│   │       ├── GlobalBanModal.tsx   # Bo1-Bo7 Team A/B used heroes & Universal Ban manager
│   │       ├── AuthModal.tsx        # Login/Register + Google/Discord OAuth 2.0 PKCE modal & landing
│   │       ├── BillingSandbox.tsx   # Profile checkout, payment status, recent orders, and the signed-out plans preview
│   │       ├── PlanComparisonTable.tsx # What each plan includes (plans page)
│   │       ├── BusinessSetupGuide.tsx # Three first steps for the owner of a Business team (inside TeamSandbox)
│   │       ├── lab/                 # Combat Lab
│   │       └── ...                  # Remaining modals and views (see docs/FEATURE_MAP.md)
│   └── public/
│       ├── avatars/                 # 130 square 160x160 hero icons
│       ├── items/                   # 114 item icons (scripts/fetch_item_icons.py)
│       ├── skills/                  # Hero skill icons
│       ├── enchantments/            # 33 enchantment icons
│       ├── logo.png                 # 512x512 PNG MiniDraft logo (rendered from favicon.svg)
│       ├── seo.css                  # Styles of #prerender, the server copy of /tier and /counter pages before the app loads
│       ├── seo-tier-startup.js      # Shows the loading state before first paint when /tier resumes the Custom builder
│       ├── privacy.html             # Public Privacy Policy page (also served at GET /privacy)
│       └── hero_images.json         # Hero name -> /avatars/<file> (also read by src/backend/api.py)
├── heroes/                          # Local, gitignored: in-game skill/status screenshots per hero (served at /heroes-media)
├── item/                            # Local, gitignored: in-game item card screenshots (served at /items-media)
├── models/
│   ├── sota_draft_gnn_transformer.onnx # Served ONNX graph (production inference, ROV_INFERENCE_BACKEND=onnx)
│   ├── sota_draft_gnn_transformer.meta.npz # Served metadata companion for the ONNX graph
│   ├── sota_draft_gnn_transformer.pt # Production SOTA RoVDraftGNNTransformer PyTorch checkpoint (export source)
│   ├── sota_draft_gnn_transformer_heuristic.pt # 0% true pick order experiment checkpoint
│   └── archive/                     # Previous production checkpoints
├── src/
│   ├── __init__.py
│   ├── shared/                      # Python shared by training, scripts and the ONNX export (Rust twins in rov-core)
│   │   ├── __init__.py              # Package note: league.rs, encoding.rs and draft_steps.rs are the server's copies
│   │   ├── league_utils.py          # League code helpers (encode_league_id, get_league_vector, weights)
│   │   ├── draft_mcts.py            # DRAFT_STEPS, ModelInput/encode_batch/run_model, find_matching_step
│   │   └── tiers.py                 # tier_for: hero tier from pro presence (S+ 45, S 25, A 12, B 4), as the server shows it
│   ├── backend/                     # SERVED code only (the prod image copies just this); must not import src/ml (tests/test_architecture_boundaries.py; ruff TID251 via src/backend/ruff.toml)
│   │   ├── api.py                   # FastAPI app: middleware, CSP/cache headers, shared state, rate limiters & auth helpers; includes routes/ in order, then serves src/frontend/dist[-prod]
│   │   ├── routes/                  # APIRouter modules, included by api.py in the original route order
│   │   │   ├── auth.py                  # Health, heroes, draft steps, privacy/robots, password/Google/Discord auth, inbox
│   │   │   ├── seo.py                   # /tier and /counter/{slug} (app HTML with the page content; aliases and /meta 301, unknown 404), /sitemap.xml, GET /heroes/{hero}/counters
│   │   │   ├── billing.py               # Billing, PromptPay checkout, promo, team membership, team history, hero pools
│   │   │   ├── sync.py                  # Draft session, practice history, ranked pool, subscriber tier lists, and combat build sync
│   │   │   ├── admin.py                 # Telemetry, pricing survey, feedback, owner-only admin dashboard
│   │   │   ├── predict.py               # Game plan, saved-game lanes (/draft/lanes), coach brief, /predict/ranked and /predict
│   │   │   └── combat.py                # Dev-only combat lab and /analytics/sample
│   │   ├── config.py                # Centralized configuration (paths, model, HPO, auto-.env load, OAuth env)
│   │   ├── request_log.py           # Daily request log on the DB volume (ROV_LOG_DIR): time, account id, build, status; no IP or query
│   │   ├── restore_games.py         # Support CLI: list/restore an account's deleted games (runs inside the app container)
│   │   ├── manage_subscription.py   # Support CLI: inspect accounts and orders, grant/revoke passes, reconcile an order with Stripe
│   │   ├── db.py                    # SQLite UserDatabase: schema & migrations, connection, AuthUser, RateLimiter, limits/constants; composes the userdb/ mixins
│   │   ├── userdb/                  # UserDatabase mixins by domain (SQL lives here; deploy_prod.py asks for a DB backup)
│   │   │   ├── billing.py               # Free Pro promo, PromptPay orders, pass status, history/practice limits
│   │   │   ├── teams.py                 # Duo/Business teams, team history, hero pools, ranked comfort pool
│   │   │   ├── accounts.py              # Registration, display names, OAuth users, password login, sessions
│   │   │   ├── user_state.py            # Per-user draft session, combat builds, practice history
│   │   │   ├── history_log.py           # Saved-game change log (90 days), copies of deleted games (30 days), restore
│   │   │   ├── inbox.py                 # Pricing survey, feedback, inbox, pass reminders, coach brief quota
│   │   │   ├── telemetry.py             # Admin feedback list, visits, site events, predict telemetry
│   │   │   ├── admin_stats.py           # Owner dashboard statistics and analytics
│   │   │   └── admin_reports.py         # Growth report, per-user usage, users report
│   │   ├── api_security.py          # Client address, HTTPS and origin checks, body size limit, security headers middleware (re-exported by api.py)
│   │   ├── hero_catalog.py          # build_hero_details: hero roles, lanes, tiers and pro rates served by /heroes
│   │   ├── seo_data.py              # Facts for the public pages: pro matchups, rates, 1v1 duels, counter items, slugs, index threshold
│   │   ├── seo_pages.py             # Writes the tags, JSON-LD and #prerender content of those pages into index.html; sitemap XML
│   │   ├── schemas.py               # Pydantic V2 schemas: draft, ranked, auth; re-exports the schemas_*.py modules (source of src/frontend/src/api/generated.ts)
│   │   ├── schemas_common.py        # Shared field types: hero names, bounded numbers, lane assignments
│   │   ├── schemas_combat.py        # Combat lab and synced build models
│   │   ├── schemas_history.py       # Draft session, saved games, restore and practice history models
│   │   ├── schemas_admin.py         # Owner dashboard, telemetry, survey, feedback and inbox models
│   │   ├── schemas_game_plan.py     # Game plan, game lanes and coach brief models
│   │   ├── billing.py               # PromptPay pass prices (Pro/Duo/Business), checkout & order confirmation
│   │   ├── analytics.py             # Owner analytics report (build_statistical_analytics) and owner exclusion
│   │   ├── analytics_stats.py       # Its statistical methods (BG/NBD, Markov, Kaplan-Meier, Wilson/Katz)
│   │   ├── sample_analytics.py      # Server-side /analytics sample-mode entry (get_sample_analytics; Python twin of scrimStats/scrimAdvancedStats; server/rov-core/tests/scrim_parity.rs)
│   │   ├── sample_analytics_core.py # Sample datasets, loaders, stat helpers, core and all-teams scrim stats (twin of scrimStats.ts)
│   │   ├── sample_analytics_advanced.py # Comp archetypes, perspectives, advanced stats (twin of scrimAdvancedStats.ts)
│   │   ├── sample_analytics_period.py # Period-over-period diff (twin of the period diff in scrimAdvancedStats.ts)
│   │   ├── predictor.py             # Production inference engine (RoVDraftPredictor; ONNX in prod, lazy PyTorch fallback), predict & ranked
│   │   ├── predictor_common.py      # Lane labels, flex-lane thresholds, TeamDraft
│   │   ├── predictor_lanes.py       # Predictor mixin: next pick/ban inputs, lane resolution, flex-lane assignment, lane shown per pick, lane quotas
│   │   ├── predictor_forecast.py    # Predictor mixin: ban forecasts, forecast evaluation, ban-unlock heroes, predict cache key
│   │   ├── predictor_matrix.py      # Predictor mixin: full pick/ban recommendation matrix (predict_matrix)
│   │   ├── ranked_assistant.py      # Ranked Pick Assistant scoring
│   │   ├── game_plan.py             # Post-draft Game Plan & Coach Brief (build_game_plan, generate_coach_brief)
│   │   ├── game_plan_facts.py       # Hero facts: macro knowledge tables, macro scores, catalog traits
│   │   ├── game_plan_macro.py       # Early, mid and late game macro calls
│   │   ├── combat_calculator.py     # CombatEngine: stat builder (level+items+T3 arcana+enchantments) and duel; composes the two mixins and re-exports the modules below
│   │   ├── combat_build.py          # Build dataclass
│   │   ├── combat_skill_damage.py   # CombatEngine mixin: skill, basic attack, proc and burst damage
│   │   ├── combat_runes.py          # CombatEngine mixin: arcana advice for a lane matchup
│   │   ├── combat_data.py           # Combat constants, stat/arcana/enchantment tables, mitigation/pierce/kite helpers
│   │   ├── combat_sim_setup.py      # Duel sim setup: keywords, live damage, heal/shield, side state, attack timing
│   │   ├── combat_sim.py            # Duel sim loop: per-tick timers, simulate_duel
│   │   ├── combat_sim_damage.py     # Duel sim: damage dealt and taken, effect heals and shields
│   │   ├── combat_sim_effects.py    # Duel sim: hero skill effects and on-hit effects
│   │   ├── combat_presets.py        # Hero build presets: lane choice, composition, stage budgets
│   │   ├── combat_terrain.py        # 2D terrain: walls, hits across walls, detour routing
│   │   └── skill_mechanics.py       # 130-hero/534-skill mechanics extractor, curated skill effects & passives
│   └── ml/                          # OFFLINE only (never on the VM or in the image)
│       ├── train_sota_model.py      # SOTA training entry point (CLI args, main); re-exports the public names of the three modules below
│       ├── sota_common.py           # MLflow probe, repo paths, global seed, DRAFT_STEPS, league helpers
│       ├── sota_data.py             # Graph adjacency, team Elo, recency weights, hero features, dataset loading, order_team_picks_by_draft_logic, tensor dataset
│       ├── sota_model.py            # GPUTensorBatcher, relational hero GNN, RoVDraftGNNTransformer, policy loss, temperature calibration, vectorized evaluation
│       ├── hpo_sota_optuna.py       # GPU-resident Optuna HPO engine (saves Top 5 trials)
│       ├── compare_candidates.py    # Decides if new HPO settings beat production on new seeds; scores a checkpoint on unseen games
│       ├── predict_draft_cli.py     # CLI draft simulator & tournament scenario runner (--mode pick|ban)
│       ├── build_training_dataset.py # Builds data/matches_training.json (2025+ filter, true pick order merge)
│       ├── build_draft_stats.py     # Lane distribution & synergy/counter matrix builder
│       ├── hero_releases.py         # Hero release dates for release-date masking
│       ├── scrape_heroes.py         # Liquipedia 130-hero & skill scraper
│       └── scrape_matches.py        # Liquipedia pro tournament match scraper
├── tools/aic_runes/                 # Local AIC broadcast capture, board selection, portrait checks and archive join
├── server/                          # Rust backend port (branch rust-backend; replaces src/backend/ at cutover)
│   ├── Cargo.toml                   # Workspace: rov-core, rov-db, rov-server, rov-cli; rustfmt.toml sets width 120
│   ├── PORTING.md                   # Port status per Python module and what is deliberately not ported
│   ├── rov-core/                    # Library with no HTTP or DB code
│   │   ├── data/skill_mechanics.json # Curated skill tables exported from skill_mechanics.py (export_constants.py)
│   │   ├── data/game_plan_facts.json # Macro overrides and hero sets exported from game_plan_facts.py
│   │   ├── data/game_plan_text.json # Game plan copy ([Thai, English] pairs) exported from game_plan*.py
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
│   │   ├── src/catalog.rs           # Hero catalog for /heroes: role, lanes, tiers, pro rates, ranks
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
│   │   ├── src/draft_steps.rs       # 18 tournament draft steps and find_matching_step
│   │   ├── src/encoding.rs          # ModelInput, sequence_events, encode_batch (training layout)
│   │   ├── src/league.rs            # League id and 4-dim regional vector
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
│   │   ├── tests/model_parity.rs    # Encoding and model output parity on the golden boards
│   │   ├── tests/combat_parity.rs   # Combat parity: stats, duels, terrain, rune recommendations (310 cases)
│   │   ├── tests/combat_rules.rs    # Combat rules: presets, stage budgets, walls, Yan recast ranks, Skud S2, December patch, item survival effects, hero passives, effect table
│   │   ├── tests/catalog_parity.rs  # Hero catalog and tier thresholds parity
│   │   ├── tests/seo_parity.rs      # SEO facts, HTML pages and payloads parity (130 heroes)
│   │   ├── tests/seo_rules.rs       # SEO page rules on hand-made games: thresholds, ranking, rework cut-offs, escaping
│   │   ├── tests/sample_analytics_parity.rs # Scrim Analytics sample parity (241 cases, SHA-256 of canonical JSON)
│   │   ├── tests/scrim_parity.rs            # Scrim analytics vs the TS snapshot (tests/fixtures/scrim_parity_*.json); full lists kept, period-diff ties by name
│   │   ├── tests/common/mod.rs      # Shared JSON diff (one 0.01 rounding step allowed) and repo path
│   │   ├── tests/facts_parity.rs    # Skill mechanics and hero facts parity
│   │   ├── tests/game_plan_parity.rs # Game plan (260 drafts) and saved-game lanes (80) parity
│   │   ├── tests/game_plan_rules.rs # Early macro scoring and the macro knowledge file
│   │   ├── tests/predict_parity.rs  # Full /predict parity on 276 golden-board variants
│   │   ├── tests/ranked_parity.rs   # Ranked Assistant parity on 240 random boards
│   │   └── tests/ranked_rules.rs    # Ranked Assistant rules: safe picks, lane marginals, pools, insight floors, rework cut-offs
│   ├── rov-db/                      # SQLite accounts, sessions and per-user state (port of db.py + userdb/)
│   │   ├── src/lib.rs               # Constants, username/password/session helpers, AuthUser, DbError
│   │   ├── src/clock.rs             # Injectable Clock and TokenSource (system and deterministic test versions)
│   │   ├── src/conn.rs              # UserDatabase: connection reuse, Python-style transactions, ensure_schema
│   │   ├── src/schema.rs            # CREATE script and migrations (SQL copied from db.py and history_log.py)
│   │   ├── src/accounts.rs          # Registration, display names, OAuth users, login, sessions, user cap
│   │   ├── src/billing.rs           # Free Pro promo, PromptPay orders, pass status, history/practice limits
│   │   ├── src/inbox.rs             # Pricing survey, feedback, inbox, pass reminders, coach brief quota
│   │   ├── src/teams.rs             # Duo/Business teams, team history, hero pools, Ranked comfort pool
│   │   ├── src/history_log.rs       # Saved-game change log, deleted-game trash and restore
│   │   ├── src/user_state.rs        # Draft session, combat builds, practice history, tier lists
│   │   ├── src/telemetry.rs         # Admin feedback list, daily/page visits, site events, predict telemetry
│   │   ├── src/admin_stats.rs       # Owner dashboard statistics (users, survey, passes, retention)
│   │   ├── src/admin_reports.rs     # Growth report, per-user usage counters, users report
│   │   ├── src/analytics.rs         # Owner statistical analytics (retention, survival, willingness to pay, telemetry)
│   │   ├── src/analytics_stats.rs   # Wilson/Beta/Z-test, Spearman, Gini, Markov, Kaplan-Meier, BG/NBD, forecasts
│   │   ├── src/owner.rs             # SQL is_owner/is_owner_client functions that leave owner testing out
│   │   ├── src/util.rs              # Python value semantics (==, truthiness, casefold) and row-to-dict helpers
│   │   ├── src/dispatch.rs          # Calls a UserDatabase method by its Python name with JSON kwargs (tests, rov-cli)
│   │   ├── tests/accounts.rs        # Stale account pruned at the user cap (from test_security.py)
│   │   ├── tests/billing_rules.rs   # paid_until backfill, win-back list, prune, practice week and quota (settable clock)
│   │   └── tests/db_scenarios.rs    # Replays Python UserDatabase scenarios; compares results and every table
│   ├── rov-server/                  # axum HTTP server (port of api.py and routes/; in progress)
│   │   ├── src/main.rs              # Binary: .env, config, state, listener (ROV_BASE_DIR, ROV_HOST, ROV_PORT)
│   │   ├── src/lib.rs               # build_app: routes and middleware in api.py order
│   │   ├── src/config.rs            # Settings from the environment (config.py)
│   │   ├── src/state.rs             # AppState: config, database, shared predictor, /heroes bodies, rate limiters
│   │   ├── src/stripe.rs            # Stripe Checkout calls (form encoding, one retry, error classes) and webhook signatures
│   │   ├── src/security.rs          # Lockdown, origin checks, security headers, body size limit, client IP (api_security.py)
│   │   ├── src/ratelimit.rs         # Sliding-window RateLimiter (db.RateLimiter)
│   │   ├── src/request_log.rs       # Daily request log without IPs, cookies or bodies (request_log.py)
│   │   ├── src/ctx.rs               # Ctx extractor: headers, peer address, log slot
│   │   ├── src/auth.rs              # Session cookie, current-user helpers, AuthUserSchema
│   │   ├── src/error.rs             # PyJson (Starlette JSON bytes) and ApiError ({"detail": ...})
│   │   ├── src/static_files.rs      # Built UI and media folders as Starlette StaticFiles serves them
│   │   ├── src/validate.rs          # FastAPI 422 bodies: pydantic v2 errors, json.loads error messages
│   │   ├── src/schema.rs            # Response-model field picking with defaults
│   │   ├── src/model.rs             # Declarative pydantic stand-in: lax validation, v2 error formats, model_dump
│   │   ├── src/schemas/common.rs    # Shared field types (HeroStr, LaneKey, FinitePct, PickLaneAssignments, hero alias keys)
│   │   ├── src/schemas/history.rs   # Draft session, saved game, trash and Draft vs AI history models (schemas_history.py)
│   │   ├── src/schemas/sync.rs      # Ranked pool and custom tier list models
│   │   ├── src/schemas/billing.rs   # Checkout, billing summary, team and hero pool models, package prices (billing.py)
│   │   ├── src/schemas/admin.rs     # Telemetry, survey, feedback, admin inbox and owner dashboard models (schemas_admin.py)
│   │   ├── src/schemas/combat.rs    # Combat lab request/response models and synced combat builds (schemas_combat.py)
│   │   ├── src/schemas/spec_only.rs # Models only the OpenAPI spec needs (responses built inline, Fields-checked bodies)
│   │   ├── src/openapi.rs           # OpenAPI 3.1 spec built like FastAPI/pydantic; `rov-server --openapi` prints it
│   │   ├── src/openapi_ops.rs       # One entry per route (params, body, response) for the spec
│   │   ├── src/schemas/predict.rs   # Draft, Ranked Helper, game plan and saved-game lane requests with their validators
│   │   ├── src/routes/basic.rs      # /health, /heroes, /draft/steps, /privacy, /robots.txt
│   │   ├── src/routes/auth.rs       # /auth/me, profile, register, login, logout, /inbox, /inbox/read
│   │   ├── src/routes/sync.rs       # /draft/session (+ trash), /draft/practice-history, /draft/ranked-pool, /tier-lists
│   │   ├── src/routes/combat.rs     # Combat lab (dev only), /combat/builds, hero/item screenshots, /analytics/sample
│   │   ├── src/routes/predict.rs    # /predict, /predict/ranked (free-tier locking), /draft/game-plan, /draft/lanes
│   │   ├── src/routes/oauth.rs      # Google and Discord sign-in: PKCE redirects, signed state cookie, RS256 ID token checks
│   │   ├── src/routes/seo.rs        # /tier, /counter/{slug}, /sitemap.xml pages and /heroes/{hero}/counters, /tier/stats JSON
│   │   ├── src/routes/billing.rs    # /billing, promo claim, checkout, cancel, Stripe webhook, /practice/start
│   │   ├── src/routes/billing_team.rs # /billing/team/*, team history and /billing/hero-pools
│   │   ├── src/routes/admin.rs      # /telemetry/*, /survey/pricing, /feedback, /admin/* (owner only), Cloudflare stats
│   │   ├── src/routes/coach.rs      # /draft/coach-brief: fact bundle and cache key, quota admission, Gemini call, trimming
│   │   ├── tests/checkout.rs        # Checkout retry after a lost Stripe reply closes the stuck order (settable clock)
│   │   ├── tests/coach.rs           # Coach brief route: access, provider request, cache, cooldown, caps, timeout, midnight refund, dropped request
│   │   ├── tests/openapi.rs         # The spec equals FastAPI's recorded openapi.json (so gen:api is unchanged)
│   │   └── tests/http_scenarios.rs  # Replays http_scenarios.json through the app (status, headers, body bytes)
│   └── rov-cli/                     # `rov-cli db <path>` (UserDatabase calls as JSON lines for tests), `combat` (combat engine as JSON lines, combat.rs), `restore-games list|restore`, `subscription` (support tool for passes and orders, subscription.rs)
├── output/AIC2026/                  # Local rune and enchantment PNGs, manifest.json and per-hero heroes.csv
├── scripts/
│   ├── verify.py                    # Quiet verification: fast (lint, format, oxlint, tsc), test (pytest, vitest; or only the given files), all (+ vite build, docs drift)
│   ├── load_test.py                 # Requests per second and latency of rov-server (release build) on a temporary database, pinned to 2 cores
│   ├── outline.py                   # Symbols of a .py/.ts/.tsx/.md file with line ranges; -s NAME prints one symbol
│   ├── gen_changelog.py             # `latest` prints the 3 newest entries; `add` writes one in the right period & date group
│   ├── gen_i18n.py                  # add/find English UI copy in englishMessages.ts without opening it
│   ├── rust_parity/dump_model_io.py # Writes tests/fixtures/rust_parity/model_io.json from the Python predictor for the Rust parity tests
│   ├── rust_parity/dump_predict.py  # Writes tests/fixtures/rust_parity/predict_cases.json (requests + Python /predict responses)
│   ├── rust_parity/dump_facts.py    # Writes tests/fixtures/rust_parity/facts.json (skill mechanics + hero facts)
│   ├── rust_parity/dump_game_plan.py # Writes tests/fixtures/rust_parity/game_plan_cases.json (game plans + /draft/lanes)
│   ├── rust_parity/dump_ranked.py   # Writes tests/fixtures/rust_parity/ranked_cases.json (240 Ranked boards + responses)
│   ├── rust_parity/dump_combat.py   # Writes tests/fixtures/rust_parity/combat_cases.json (builds, duels, terrain, runes)
│   ├── rust_parity/dump_catalog.py  # Writes tests/fixtures/rust_parity/catalog.json (hero catalog, tier_for)
│   ├── rust_parity/dump_seo.py      # Writes tests/fixtures/rust_parity/seo.json (SEO facts, pages, payloads)
│   ├── rust_parity/dump_sample_analytics.py # Writes tests/fixtures/rust_parity/sample_analytics_cases.json (hashes; --full for debug)
│   ├── rust_parity/dump_db_scenarios.py # Writes tests/fixtures/rust_parity/db_scenarios.json (UserDatabase steps + table dumps)
│   ├── rust_parity/dump_db_signatures.py # Writes db_signatures.json (UserDatabase positional parameter names for RustDb)
│   ├── rust_parity/dump_openapi.py  # Writes tests/fixtures/rust_parity/openapi.json (FastAPI app.openapi())
│   ├── rust_parity/oauth_stand_in.py # Google/Discord stand-in for dump_http_scenarios.py (records token and profile calls)
│   ├── rust_parity/stripe_stand_in.py # Stripe stand-in for dump_http_scenarios.py (records the Python client's Checkout calls)
│   ├── rust_parity/dump_http_scenarios.py # Writes tests/fixtures/rust_parity/http_scenarios.json (TestClient requests; UI build in http_dist/)
│   ├── rust_parity/export_constants.py # Exports Python constant tables to server/rov-core/data/*.json
│   ├── sync_skills.py               # Mirrors .agents/skills/ into .claude/skills/
│   ├── deploy_prod.py               # Release preflight: dry run by default; --ssh/--post-deploy read-only VM & site checks, DB-backup and release-log drafts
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
│   ├── process_draft_screenshots.py # Hungarian-matching screenshot reader -> data/true_pick_order.json
│   ├── build_screenshots_manifest.py # Hero skill/status + item card screenshots -> data/screenshots_manifest.json
│   ├── normalize_team_names.py      # Team abbreviation normalization across datasets
│   ├── export_commercial_package.py # 2026 analytics bundle export
│   ├── sync_metadata.py             # SSOT dataset metadata generator & automatic documentation synchronizer
│   ├── start_public_15d.ps1         # Launches production uvicorn + Cloudflare Tunnel (minidraft.app) with auto-restart
│   ├── build_broadcast_templates.py # Hero card templates from verified pro draft screenshots
│   ├── build_macro_knowledge.py     # configs/macro_knowledge.json from match durations, map rules & macro profiles
│   ├── export_sample_package.py     # 2026 pro draft commercial sample package export
│   ├── extract_minimap_rotations.py # Minimap 10-hero rotation tracker (paused experiment)
│   ├── fetch_hero_cards.py          # Vertical hero portraits for the draft share card
│   ├── fetch_hero_skills.py         # Skill icons & Thai descriptions (rovmeta.com, Liquipedia)
│   ├── classify_items.py / make_item_groups.py # Item categories & screenshot groups -> scripts/item_categories.json, item_groups.json
│   ├── crop_all_item_panels.py / crop_enchantments_circle.py # Crop item card panels & circular enchantment icons
│   ├── merge_and_apply_items.py     # Merge extracted item cards into data/items.json (+ items_overrides.json)
│   ├── update_lv15_status.py        # Apply level-15 status panels -> data/hero_status_lv15.json
│   └── archive/                     # Archived one-off patch & migration scripts (21 scripts)
└── tests/
    ├── test_data_integrity.py       # Verifies 130 heroes, skills, 4,448 match mappings, and item catalog
    ├── test_manage_subscription.py  # `rov-cli subscription`: grants, revokes, dry runs, action log, Stripe reconciliation (local Stripe stand-in)
    ├── test_load_test.py            # scripts/load_test.py: local targets only, statistics, paced latency
    ├── test_model_pipeline.py       # Training code, the PyTorch checkpoint, the draft CLI, and the served predictor over HTTP
    ├── test_compare_candidates.py   # Rules for replacing the production hyperparameters; the HPO job never writes production files
    ├── test_onnx_inference.py       # The Rust server loads and serves the ONNX model (no PyTorch)
    ├── test_api.py                  # rov-server endpoints over HTTP (predict, auth, OAuth, sync, admin, production lockdown) and the served frontend build
    ├── test_billing.py              # Passes, Duo/Business groups, shared history, quotas (Rust server + Stripe stand-in)
    ├── test_bugfix_regressions.py   # One regression test per fixed backend/DB/schema bug (Rust server)
    ├── test_perf_optimizations.py   # /predict repeats, /heroes ETag, SQLite indexes and query plans, SPA routes (Rust server)
    ├── test_inbox_game_plan.py      # Inbox, pass reminders, Game Plan and coach quotas (Rust server)
    ├── test_history_log.py          # Saved-game change log, deleted-game restore, request log (Rust server)
    ├── test_ranked_assistant.py / test_ranked_telemetry.py # Ranked request checks and pool sync (Rust server) & telemetry
    ├── test_combat_calculator.py    # Combat engine via `rov-cli combat`: mitigation, stat stacking, CDR cap, arcana/enchantment rules, duels
    ├── test_combat_rework_mechanics.py # /combat/duel with a wall scenario on the Rust server
    ├── test_aic_runes.py            # AIC screenshot utility and its link to archived matches
    ├── test_predictor_golden.py     # Pins /predict output on 36 replayed pro-game states (fixtures/predict_golden.json; regenerate() runs the Rust server)
    ├── conftest.py                  # rust_backend fixture: start rov-server + rov-cli db with config overrides
    ├── rust_backend.py              # RustServer (rov-server on a free port) and RustDb (UserDatabase calls via rov-cli)
    ├── rust_combat.py               # RustCombat: the combat engine through `rov-cli combat` (Build, build_stats, skill_damage, duel)
    ├── stripe_stand_in.py           # Local Stripe Checkout Sessions stand-in (create, retrieve, expire, list) for billing tests
    ├── oauth_stand_in.py            # Local Google (real RS256 ID tokens + JWKS) and Discord sign-in stand-in
    ├── golden_scenarios.py          # The 4 pro games x 9 steps replayed by the golden test and regression-guard
    ├── test_deploy_prod.py          # scripts/deploy_prod.py: path filter, dry run, sparse check, SSH key, backup
    ├── test_architecture_boundaries.py # backend never imports ml; prod image ships backend only
    ├── test_hard_constraints.py     # AGENTS.md hard constraints: locked capacity, augment_factor <= 2, CLI --mode flag
    ├── test_repo_guardrails.py      # Business tier naming, English-only markdown, vod_analytics deny, gitignored data, file line budgets
    ├── test_seo_pages.py            # /tier and /counter pages on the Rust server: tags, aliases, 404, sitemap, counts vs match file
    ├── test_tier_lists_sync.py      # Subscriber-gated GET/PUT /tier-lists cross-device sync, 403/409/422 guards (Rust server)
    ├── test_security.py             # Path traversal, media containment, pickle safety, input bounds, secret leaks (security-audit) (Rust server)
    ├── test_docs_drift.py           # Living docs match the repo (docs-sync: paths, links, counts, skill registry)
    ├── test_helper_scripts.py       # outline, gen_changelog, gen_i18n and sync_skills
    └── test_skills_sync.py          # Fails if .claude/skills/ drifts from .agents/skills/
```
