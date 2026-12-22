# Frontend UI Copy, i18n & Overflow Rules

1. **RoV Player & Coach Tone (No AI Slop)**:
   - Write concise Thai UI copy that real RoV players/coaches use. Avoid statistical jargon (`Wilson`, `Bayes`, `Bradley-Terry`, `Shannon Entropy`, `Linear Interpolation`) and hype filler (`ระดับโลก`, `วิเคราะห์เชิงลึก`, `100%`, `GOD TIER`) inside visible labels/subtitles.
   - Keep **1 language per UI label**: omit mixed `ไทย (English)` pairs (`พร้อมจ่าย (Willing)`, `สายหลัก (Primary)`). Keep only natural esports/RoV terms (`Global Ban`, `Hero Pool`, `Phase 1`, `Win Rate`, `Flex`, `Kiting`, `CDR`, `DPS`).
   - Never repeat the parent heading/button text as filler subtitles, and never expose internal paths (`heroes/.../skill/`, filenames) or dev TODOs.
2. **Complete i18n Synchronization**:
   - Every `t(...)`, `<StableButtonLabel message="..." />`, and localized dictionary entry must have a matching entry in `src/i18n/englishMessages.ts`. Use `python scripts/gen_i18n.py add "<Thai>" "<English>"` (and `remove "<Thai>"` for copy you replaced); do not open the 235 KB file. Numbers that are plan limits or prices go in as `{0}` placeholders filled from `utils/planCatalog.ts`, never typed into the copy.
   - Never split `<StableButtonLabel>` mid-sentence (e.g., `<StableButtonLabel message="รูปแคปจริง (" />{n})`) or wrap it inside a parent `truncate` container; use `{t("Label ({0})", count)}` or `{t("Label")} ({count})`.
3. **Zero Clipping, Overflow & Click Layout-Shift Invariants**:
   - Menus/dropdowns (`role="menu"`, `absolute ... top-full`) placed inside `whitespace-nowrap` toolbars MUST declare `whitespace-normal` and mobile-safe horizontal anchoring (`left-1/2 -translate-x-1/2 sm:left-auto sm:right-0 sm:translate-x-0`).
   - Grid items hosting horizontal strips/tables MUST include `min-w-0`. Never clamp multi-attribute cards with `line-clamp-1`.
   - **No button/control layout shift on click**: mode switchers, segmented controls, tabs, and action buttons MUST stay at the exact same x/y position when clicked. Keep shared switchers mounted in a single parent header with consistent `max-w-*`, padding, and alignment across views instead of rendering separate headers per mode, and never change button width/wrapping on active state.
4. **Browser Storage & API Types**:
   - Never call `localStorage` directly; use `browserStorage` from `src/utils/storage.ts` (oxlint `no-restricted-globals` / `no-restricted-properties` enforce it).
   - `src/api/generated.ts` (about 160 KB) is generated from `server/rov-server/src/schemas/`; never edit it by hand, and never read it whole (agents are denied Read). Grep it for one endpoint, or read the Rust types in `server/rov-server/src/schemas/`. Run `npm run gen:api` after schema changes (CI fails on drift).
   - Scrim stats in `src/utils/scrimStats.ts` / `scrimAdvancedStats.ts` have a Rust twin in `server/rov-core/src/analytics/sample/`. Change both, run `npm run gen:scrim-parity` only for intended output changes, and keep `server/rov-core/tests/scrim_parity.rs` green. Do not cap list lengths inside the stats; shorten lists in the card with a View All toggle.
5. **Verification Gate**: Before finishing frontend changes, run `python .agents/skills/full-stack-bugfix-optimizer/scripts/run_all_audits.py` (lint, tests, build, i18n and Playwright audits). Use `python scripts/verify.py fast` while iterating.
