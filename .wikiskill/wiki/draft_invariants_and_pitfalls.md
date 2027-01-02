# Draft Invariants, Traps & Pitfalls Catalog

Every rule below was learned from hard bugs or empirical training failures. Violating any of these invalidates model quality or corrupts dataset integrity.

---

## Live Ranked Pick Assistant

- The production route `/rank` uses fixed lane slots and reserves the player's position on the allied side. `RankAssistantView.tsx` requests eight recommendations from `POST /predict/ranked` and shows up to five. The order-independent scorer accepts up to five opponents and four allies, explicit lane assignments, excluded heroes, and an optional Ranked comfort pool. Unknown opponents contribute a risk estimate that falls as the enemy lineup fills.
- `RankedScorer` in `server/rov-core/src/ranked/` shrinks team-level counter edges by the number of opposing games for the hero pair, using `n / (n + 25)` from `matches_training.json`. The `strong_against` and `watch_out` lists require at least 20 opposing games. Allied synergy suggestions omit filled lanes and the player's position.
- `survives_lane` requires a likely same-lane opponent, positive lane evidence, at least 15 same-lane games, and a modeled edge above 0.045. That evidence describes team outcomes for those lineups. Kit-grounded reasons such as `anti_phys_burst` and `anti_cc` describe a specific defensive interaction. Preserve the distinction when translating or presenting matchup reasons.

## Tournament Draft Flex Picks

- The sequence-based `POST /predict` returns `primary_lane` and `flex_lanes` using a unified 3-tier flex classification (`server/rov-core/src/predictor/tables.rs`, `lanes.rs`):
  - **Established Flex** (`lane_prob >= 12%` and `>= 2.0` weighted pro picks, or Hero Pool): receives full `1.0` lane-filter weight, keeps both lanes open in `needed_lanes` (Feasible Lanes) when unlocked on an incomplete board, appears in `blue_pick_flex_lanes`/`red_pick_flex_lanes` (up to 2 lanes for the board badge, e.g. `JGL / DSL`), and is recognized by `choose_next_pick()` and `forecast_bans()`.
  - **Situational Flex** (`lane_prob` in `[4%, 12%)` and `>= 2.0` weighted pro picks) and **Emerging Dragon Lane Flex** (`>= 1.2%` with `>= 9.0` weighted picks): receives `0.50` lane-filter weight and qualifies in `hero_fits_needed()` (`1.5%` recommendation floor for emerging ADL), without keeping extra lanes open on the board.
  - **Noise / 0-pick Role Fallback** (`< 2.0` weighted pro picks, e.g. Lindis/Lauriel role fallbacks): excluded from `flex_lanes`, `hero_fits_needed()`, and `apply_lane_filter()` (`0.05` penalty).
- Evidence-supported emerging Dragon Lane picks qualify from Game 1 whenever ADL remains among the required lanes. An open-ADL board with no allied Marksman should still lead with available Carries.
- `matchingHeroLane`, `heroFitsLaneSet`, and `prioritizeMissingLanes` in `src/frontend/src/utils/draftLanes.ts` carry those lanes through the recommendation panel, lane tabs, and hero-grid ranks. Explicit Hero Pool lane assignments take precedence. Display the matched lane when the recommendation is filling a missing slot.
- **One lane per pick, from one place:** `/predict` returns `blue_pick_lanes` and `red_pick_lanes` (`assign_pick_lanes` in `server/rov-core/src/predictor/lanes.rs`). A pick keeps the lane its recommendation card named. It moves only when the team's missing lanes or a later pick require it, and a lane set by hand always wins. The board, the lane picker, the practice review and the game plan request all read `displayLanes` from `useDraft`. Do not work out a lane from `main_pro_lane` in a new view, or two places will name different lanes. A saved game stores the lanes the board showed in `shownLanes`, and `/analytics` reads them. An opened game keeps those lanes on the board (`openedLanes` in `useDraft`) until a pick or a manual lane changes, even if the Hero Pool changed or belongs to a teammate. The draft session stores them in its own `shownLanes` for a team history game. Games saved before that get theirs from `POST /draft/lanes` through `useGameLanes`. These lanes are never saved as `pickLanes`, which holds only lanes set by hand. `shownLanes` must stay unset (`null`) on older games, or sync treats every old game as edited. A hero in the team's Hero Pool keeps its pool lane unless the team cannot be filled otherwise, and that lane then counts as filled. `_assign_pick_lanes` and `matchingHeroLane` must use the same order: Hero Pool lanes, then main lane, then flex lanes.

See the [Ranked and ADL release trace](../traces/ranked_and_adl_flex_trace.md) for regression fixtures and release evidence.

---

## 1. Liquipedia Lane Order vs Chronological Pick Order (`t1h1..t1h5`)

- **The Trap**: In scraped Liquipedia match records, `t1b1..t1b4` and `t2b1..t2b4` are chronological bans (`Phase 1 = b1, b2`; `Phase 2 = b3, b4`). However, **`t1h1..t1h5` are ordered strictly by the 5 in-game lanes** (`h1 = DS_Lane`, `h2 = Jungle`, `h3 = Mid`, `h4 = Dragon_Lane`, `h5 = Roam`), **NOT** chronological pick order.
- **Mitigation**:
  1. For all 2026 games (`<!-- meta:matches_2026 -->1,997<!-- /meta:matches_2026 -->` games), use screenshot-verified sequences in `data/true_pick_order.json`.
  2. When true pick order is unavailable (2025 games), always call `order_team_picks_by_draft_logic()` (defined in `src/ml/sota_data.py`, imported from `src/ml/train_sota_model.py`) to reconstruct Phase 1 (`P1..P3`) vs Phase 2 (`P4..P5`) order.

---

## 2. Broadcast Screenshot Pre-Swap Trap (`data/draft_screenshots/`)

- **The Trap**: Broadcast screenshots are captured at the exact moment the 10th pick locks, **before players swap heroes into their in-game lanes**.
  - On-screen slots represent **chronological pick sequence only** (`B1..B5` left -> right on Blue; `R1..R5` right -> left mirrored on Red).
  - Players routinely pick high-priority flex or power picks for teammates before swapping. **NEVER** bind the player name displayed under an on-screen slot to their Liquipedia `h1..h5` lane.
- **Side & Turn Rules**:
  - Pick turn sequence: `B1 | R1 R2 | B2 B3 | R3 | (Phase-2 Bans) | R4 | B4 B5 | R5`.
  - Match each game by its unique 10-hero set against `data/matches_draft_full.json` (`series_id` + `game_number`) to determine Blue vs Red side—never guess side from filenames.
  - Liquipedia ban order is already chronological; do not rewrite it from the mirrored Red side.

---

## 3. Screenshot Naming & Team Code Invariants

- **Canonical Match Naming**: `<teamA>_vs_<teamB>` in screenshot filenames for a BoX series MUST stay locked to Game 1's team ordering across all games (`G1–G7`). Never swap `<teamA>` and `<teamB>` when sides swap in Game 2+.
- **Canonical Team Codes**: Saigon Phantom is strictly `sgp` (never `sp`); Supernova is `spn`.

---

## 4. Data Augmentation Overfitting (`augment_factor`)

- **Empirical Failure**: Setting `augment_factor > 2` or permuting picks across Phase 1 (`P1..P3`) and Phase 2 (`P4..P5`) boundaries destroys temporal draft causality and causes severe overfitting (`Val Loss > 4.30`).
- **Rule**: Keep `augment_factor <= 2`. In the 80-trial H100 HPO, **`augment_factor = 1`** won all Top-5 rankings.

---

## 5. Transformer Depth Overparameterization (`num_layers`)

- **Architecture Guardrail**: A full RoV draft sequence is short (`<= 17` tokens before the final slot). A single Transformer layer (`num_layers = 1`, `d_model = 256`, `nhead = 4`) already achieves a 100% global receptive field across all prior bans and picks.
- **Empirical Finding**: Increasing depth to `num_layers >= 3` degrades validation generalization. Production capacity is locked at `d_model = 256, num_layers = 1, nhead = 4` (edge compact option: `d_model = 128, num_layers = 1, nhead = 4`).

---

## 6. 2024 Legacy Meta Exclusion (`data/matches_training.json`)

- **Rule**: **STRICTLY FORBIDDEN** to train production models on 2024 data. All <!-- meta:matches_2024 -->817<!-- /meta:matches_2024 --> games from 2024 contain obsolete hero reworks and outdated meta priorities (e.g., pre-rework Wonder Woman, 2024 Erin dynamics) that degrade current-meta predictions.
- **Production cutoff**: Use games dated 2025-08-01 or later in `data/matches_training.json`. The trainer requires this dataset and fails if it is missing. Keep `data/matches_draft_full.json` as the historical archive.
- **Command**: Rebuild the curated 2025–2026 dataset (`<!-- meta:training_matches -->2,807<!-- /meta:training_matches -->` games) only with:
  ```bash
  python src/ml/build_training_dataset.py --min-year 2025 --min-date 2025-08-01
  ```

---

## 7. Canonical Thai Server Hero Names & CLI Flags

- **Thai Server Default**: Canonical names across `data/`, `models/`, `src/`, and `src/frontend/` are `Mortos` (not Arthur), `Celica` (not Brunhilda), `Riktor` (not Richter), `Kaine`, `Stuart`, `Helen`. Legacy Liquipedia aliases are normalized in `src/ml/scrape_matches.py` and `server/rov-core/src/catalog.rs`.
- **CLI Action Flag**: `src/ml/predict_draft_cli.py` uses `--mode pick` or `--mode ban` (never `--action`).

---

## 8. New-Hero Meta Dilution (`src/ml/hero_releases.py`)

- **Trap:** before its release a new hero could not be picked, but training and presence stats treated those games as pros skipping it. Evita (pro debut 2026-10-23) had only 135 post-debut games of 3,570, so her presence feature was 6.6% (#58) and she sat outside the Ranked Helper Mid top 12.
- **Fix:** `src/ml/hero_releases.py` lists owner-confirmed new releases (`NEW_HERO_RELEASES`: Evita, Tamyn, Flowborn (Marksman), Flowborn (Mage)); each release date is the first pick/ban/global-ban in `data/matches_draft_full.json`, never typed by hand.
  - `build_tensor_dataset()` masks unreleased heroes (`mask_arr = True`) in pre-release games.
  - `load_sota_data_and_graphs()` divides new heroes' pick/ban/presence rates by post-release weight `eligible_w`, floored at `NEW_HERO_MIN_ELIGIBLE_SHARE = 0.08` of total weight (full refit: Evita 51.7%, #7).
  - `src/ml/build_draft_stats.py` writes `eligible_presence_pct` (post-release games, shrunk toward archive presence with a 20-game prior); `server/rov-core/src/ranked/` prefers it (Evita Mid #7).
- **Never** add legacy heroes that were merely unpicked for a while (Quillen, D'Arcy, Wukong, Allain): first appearance is not release.

## Decisions & experiments

### Three-tier flex classification, feasible open lanes, and board flex badges (2026-12-22)

- **Tried:** Keeping a single `4%` raw `lane_prob` flex threshold with a `0.50` lane-filter penalty for all secondary lanes, single-assignment `needed_lanes` (`open.difference(&covered)`), and primary-lane-only checks in `choose_next_pick()` / `forecast_bans()`.
- **Result:** 0-pick role fallbacks (`Lindis`, `Lauriel`, `Dextra`) passed `fits`, true flex picks (`Zanis`, `Edras`, `Maloch`, `Eland'orr`) lost 50% weight on secondary lanes, unlocked flex picks prematurely closed their primary lane, and forecasts skipped flex picks entirely.
- **Chosen:** Unified 3-tier flex rules (`Established >= 12% & >= 2.0w`, `Situational [4%, 12%) & >= 2.0w`, `Noise < 2.0w` dropped) with bipartite Feasible Lanes in `needed_lanes()`, shared `hero_fits_needed()` in `predict` + forecasts, and optional `blue_pick_flex_lanes`/`red_pick_flex_lanes` rendered as `L1 / L2` on unlocked board slots while preserving 1-lane `shownLanes`.
- **Why:** Data shows a natural gap between `12.1%` (`Maloch` ADL, `Marja`/`Tamyn`/`Ryoma` JG/DS) and `8.8%`; keeping Hero Pool overrides strict preserves pool-lane invariants while letting unlocked pro flex picks breathe naturally.
- **Sources:** `server/rov-core/src/predictor/{tables.rs,lanes.rs,predict.rs,forecast.rs}`, `src/frontend/src/components/{TeamColumn.tsx,TeamColumnSlotParts.tsx}`, `server/rov-server/tests/api/api_predict.rs`.

### Train production on games from August 2025 onward (2026-12-14)

- **Tried:** Tournament-aligned windows covering all of 2025, APL 2025 (May 20 onward), Winter 2025 and 2026 only, across three seeds with a fixed chronological validation window.
- **Result:** The December 14 rebuild and Trial #62 promotion adopted the Winter 2025 window. See [Section 2 of the HPO article](production_hyperparameters_and_hpo.md#2-served-checkpoint-and-hpo-selection) for checkpoint results.
- **Chosen:** The curated training input and rebuild command in [Section 6](#6-2024-legacy-meta-exclusion-datamatches_trainingjson), with serving draft statistics using the same post-cutoff games.
- **Why:** Excluding early-meta noise keeps production training and served statistics aligned with the curated period.
- **Sources:** `07cb084`; December 14 window ablation and dataset rebuild in the [changelog](../../docs/changelog/2026-12-06.md), [dataset builder](../../src/ml/build_training_dataset.py) and [integrity tests](../../tests/test_data_integrity.py).

---

## Related Wiki Articles

- [`system_architecture_and_data.md`](system_architecture_and_data.md)
- [`production_hyperparameters_and_hpo.md`](production_hyperparameters_and_hpo.md)
- [`../traces/h100_hpo_and_training_trace.md`](../traces/h100_hpo_and_training_trace.md)
