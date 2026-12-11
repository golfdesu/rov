# Frontend UI Copy, i18n & Overflow Rules

1. **RoV Player & Coach Tone (No AI Slop)**:
   - Write concise Thai UI copy that real RoV players/coaches use. Avoid statistical jargon (`Wilson`, `Bayes`, `Bradley-Terry`, `Shannon Entropy`, `Linear Interpolation`) and hype filler (`ระดับโลก`, `วิเคราะห์เชิงลึก`, `100%`, `GOD TIER`) inside visible labels/subtitles.
   - Keep **1 language per UI label**: omit mixed `ไทย (English)` pairs (`พร้อมจ่าย (Willing)`, `สายหลัก (Primary)`). Keep only natural esports/RoV terms (`Global Ban`, `Hero Pool`, `Phase 1`, `Win Rate`, `Flex`, `Kiting`, `CDR`, `DPS`).
   - Never repeat the parent heading/button text as filler subtitles, and never expose internal paths (`heroes/.../skill/`, filenames) or dev TODOs.
2. **Complete i18n Synchronization**:
   - Every `t(...)`, `<StableButtonLabel message="..." />`, and localized dictionary entry must have a matching entry in `src/i18n/englishMessages.ts`.
   - Never split `<StableButtonLabel>` mid-sentence (e.g., `<StableButtonLabel message="รูปแคปจริง (" />{n})`) or wrap it inside a parent `truncate` container; use `{t("Label ({0})", count)}` or `{t("Label")} ({count})`.
3. **Zero Clipping & Overflow Invariants**:
   - Menus/dropdowns (`role="menu"`, `absolute ... top-full`) placed inside `whitespace-nowrap` toolbars MUST declare `whitespace-normal` and mobile-safe horizontal anchoring (`left-1/2 -translate-x-1/2 sm:left-auto sm:right-0 sm:translate-x-0`).
   - Grid items hosting horizontal strips/tables MUST include `min-w-0`. Never clamp multi-attribute cards with `line-clamp-1`.
4. **Browser Storage & API Types**:
   - Never call `localStorage` directly; use `browserStorage` from `src/utils/storage.ts` (oxlint `no-restricted-globals` / `no-restricted-properties` enforce it).
   - `src/api/generated.ts` (about 160 KB) is generated from `src/backend/schemas.py`; never edit it by hand, and never read it whole (agents are denied Read). Grep it for one endpoint, or read `schemas.py`. Run `npm run gen:api` after schema changes (CI fails on drift).
   - Scrim stats in `src/utils/scrimStats.ts` / `scrimAdvancedStats.ts` have a Python twin in `src/backend/sample_analytics_core.py`, `sample_analytics_advanced.py` and `sample_analytics_period.py` (entry point `sample_analytics.py`). Change both, run `npm run gen:scrim-parity` only for intended output changes, and keep `tests/test_scrim_parity.py` green. Do not cap list lengths inside the stats; shorten lists in the card with a View All toggle.
5. **Verification Gate**: Before finishing frontend changes, run `npm --prefix src/frontend run lint && npm --prefix src/frontend test && npm --prefix src/frontend run build`, `python .agents/skills/frontend-e2e-inspector/scripts/audit_copy_i18n.py`, `inspect_frontend_e2e.py`, and `audit_ux_ui.py` (or the one-command `python .agents/skills/full-stack-bugfix-optimizer/scripts/run_all_audits.py`).
