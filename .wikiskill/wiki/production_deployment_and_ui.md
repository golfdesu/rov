# Production Deployment (`minidraft.app`) & Frontend UI Invariants

Live production runs at **`https://minidraft.app/`** on Azure VM `rov-draft-vm` (`20.2.210.230`) and is tracked in [`docs/PRODUCTION_RELEASES.md`](../../docs/PRODUCTION_RELEASES.md) (period index; the newest entry in `docs/releases/` is the live state). Always read [Section 6](#6-production-vm-operations-rov-draft-vm) and the newest release entry before inspecting or deploying to the VM.

---

## 1. Production Runtime Stack & Database Safety

- **Native `systemd` Stack (live since `2026-12-24`, `21b4f65`; `deploy/systemd/rov-server.service`, `deploy/systemd/Caddyfile`)**:
  - `rov-server.service`: runs `/opt/rov/current/bin/rov-server` as user `rov` on `127.0.0.1:8000` (`ROV_ENV=production`, `ROV_BASE_DIR=/opt/rov/current`, `ROV_DB_PATH=/var/lib/rov/rov_app.db`, `ROV_LOG_DIR=/var/lib/rov/logs`, `ROV_TRUSTED_PROXIES=loopback`, `ROV_DOTENV_DISABLED=1`, `EnvironmentFile=/etc/rov/env`), with ONNX Runtime statically linked and `src/frontend/dist-prod` built with **`VITE_DRAFT_ONLY=true`**.
  - `caddy.service`: loopback-only reverse proxy (`:80` + `bind 127.0.0.1`, `auto_https off`, `admin off`) forwarding to `127.0.0.1:8000` with `zstd`/`gzip`, `1MB` body limit, security headers, and preserved `CF-Connecting-IP`.
  - `cloudflared.service`: Cloudflare Tunnel ingress (`/etc/cloudflared/config.yml`) routing `minidraft.app` and `www.minidraft.app` to `http://127.0.0.1:80`.
  - Docker Compose (`deploy/compose.yaml`, `deploy/Caddyfile`) remains in the repo as a legacy/local container fallback; on `rov-draft-vm`, `docker.service`/`docker.socket`/`containerd.service` are disabled to save ~350 MiB RAM on the 1 GiB free-tier VM.
- **Rust build profiles**: `Dockerfile` runs `cargo build --profile dist --locked -p rov-server -p rov-cli` and copies executables from `/server/target/dist/`. The `dist` profile retains ThinLTO and one codegen unit. CI runs `cargo test --profile dist --locked` and builds that profile, alongside the local `release` build used by pytest and API generation.
- **Production vs Dev Feature Scope**:
  - Production (`VITE_DRAFT_ONLY=true`) serves the Draft Board, Draft vs AI (`/practice`), Live Draft Room (`/room`), Pro Meta (`/meta`), Ranked Pick Assistant (`/rank`), Tier List (`/tier`), Scrim Analytics (`/analytics`), multi-currency billing (`/plans`), site announcements, profile, inbox, and the owner dashboard (`/admin`). The deployment ledger records the running commit and its verification.
  - **Dev-Only Exclusions**: `MetaLab.tsx` and `CombatLab.tsx` (`/combat/*`) stay hidden in production builds.
- **SQLite Persistence (`/var/lib/rov/rov_app.db`, owned by `rov:rov`, `0700`/`0600`)**:
  - **NEVER** delete, truncate, or overwrite `/var/lib/rov/rov_app.db` or `/etc/rov/env` (or the legacy Docker volume `deploy_rov_db_data`, which is stale after the 2026-12-24 systemd cutover).
  - Always create an online SQLite backup (`sudo -u rov /opt/rov/current/bin/rov-cli backup /var/lib/rov/rov_app.db /var/lib/rov`) before any schema migration.
  - **Lost or deleted games:** `history_events` (90 days) records every added, edited, replaced, removed, refused or restored saved game with its cause, client build and device. `removed` with cause `unknown` means a current client dropped a game without a delete button, so treat it as a bug. `old_client` means the tab ran a version from before the log. The browser names the button in `removedGames` on `PUT /draft/session`. A new way to remove a saved game must add itself to `removedGamesRef`, or it is logged as `unknown`. The owner sees the log on `/admin`.
  - `deleted_games` keeps a copy for 30 days (`server/rov-db/src/history_log.rs`, CLI `server/rov-cli/src/main.rs`). Users restore from Match History > Manage > Trash (`GET/PUT /draft/session/trash`). The server enforces the rules: an active pass is required, except for games lost with cause `unknown`, which are free for everyone; the history limit still applies; a game number that is in use again is skipped; team members see only games they saved and the team owner sees all. Games that were saved over are not listed. Support can restore for any account on the VM, only when the user asks: `sudo -u rov ROV_DB_PATH=/var/lib/rov/rov_app.db /opt/rov/current/bin/rov-cli restore-games list <username>`, then `restore <username> <row id> ...`. Other games are not touched. For team history, use the team owner's username.
  - **Passes and orders (`server/rov-cli/src/subscription.rs`):** run `sudo -u rov ROV_DB_PATH=/var/lib/rov/rov_app.db /opt/rov/current/bin/rov-cli subscription` on the VM: `inspect`, `orders`, `grant`, `revoke`, `reconcile-order`, `gift`. Take an online DB backup first and try `--dry-run`, which applies the change to a temporary copy. Grants follow the purchase stacking rules but never count as paid: free days on a bought tier keep its paid date, and a free upgrade clears it (orders and revenue stay). `reconcile-order` settles only what Stripe reports as paid for that order; a `closed` order stays closed, so use `grant`. Every change is added to `/var/lib/rov/admin_actions.jsonl` with its reason and the pass before and after.
  - **Request log (`server/rov-server/src/request_log.rs`):** `ROV_LOG_DIR=/var/lib/rov/logs` writes `requests.log` alongside the DB, so deploys keep it (14 daily files, 50 MB cap per day). It has the time, account id, client build, status and duration, and no IP address or query string. `systemd-journald` is bounded to `50M` (`/etc/systemd/journald.conf.d/rov.conf`).
  - The retention periods are stated in `src/frontend/public/privacy.html`. Change both together.
  - **Billing & Free Pro Promo**: Live PromptPay serves prepaid Pro, Duo, and Business passes. The Free Pro claim window is controlled by `ROV_FREE_PROMO_UNTIL`; use the server-reported eligibility and expiry when checking its status.
  - **Mobile PromptPay is not a conversion blocker (owner-confirmed 2026-12-10)**: Paying by PromptPay QR on mobile works fine. When a heavy mobile-only user has not bought, do not blame or propose reworking the mobile payment flow; look at pricing, feature value (e.g. Ranked Assistant), and reach of in-app notices instead.
- **Production-Only VM Checkout (`git sparse-checkout --no-cone`)**: `~/rov` on `rov-draft-vm` checks out only the `23` production paths (including the `15` serving `/data/*` files); the full list and guardrails are in [Section 6](#6-production-vm-operations-rov-draft-vm). Do not run `git pull` on the VM for docs-only commits.

---

## 2. Frontend UI/UX Invariants (`src/frontend/src/`)

1. **Responsive Hero Replacement (`DraftBoardView.tsx`, `DraftBoardModals.tsx`, `DraftBoardWorkspace.tsx`, `HeroGrid.tsx`, `TeamColumn.tsx`)**:
   - **Desktop/iPad (`>= 768px`)**: Uses inline **Spotlight Replace Mode** inside `HeroGrid` (`AiPanel` dimmed `opacity-30`, opposite team dimmed `opacity-45`, zero `HeroGrid` height shift, full-screen focus-lock backdrop `data-replace-backdrop`, `Tab`/`Shift+Tab` trap, two-step `Esc` cancel).
   - **Phone (`< 768px`)**: Uses the centered `HeroPickerModal` dialog without forcing tab switches.
2. **Draft Turn Timer (`useDraftTimer.ts`, `ScoreBar.tsx`)**:
   - Official RoV turn presets (`0:40`, `0:60`; `3s` test preset hidden off localhost), optional sound cues & auto-lock.
   - **Auto-Stop Lifecycle**: `localStorage` saves only `preset`, `soundEnabled`, `autoLock`. A running clock is kept in `sessionStorage` when the board closes (another tab of the app, another page or a reload) and continues from the same second on the same turn and game; it stands still meanwhile. The timer hides controls and turns `enabled = false` when `currentStep === null` (`18/18 COMPLETE`), on draft reset, or on game/series transition (`FinishGameModal`).
3. **Draft vs AI (`PracticeDraftView.tsx`, post-match `PracticeReview.tsx`, `practiceHistory.ts`)**:
   - With billing enabled, Free accounts receive 360 Draft Board AI suggestions and 20 distinct full Game Plans per Bangkok week (Monday midnight reset). Every Free and Guest limit (AI suggestions, Draft vs AI, Game Plan, guest daily and IP caps) starts on Monday 2026-12-21 (`QUOTA_START_DATE` in `rov-db`); before that nothing is charged or locked, usage before it never counts, and statistics are still recorded. Free practice predictions allow 20 per weekly game started, plus 20 for the next game and 20 slack; when blocked, the practice bot picks locally from tiers so a game always finishes. Guest Draft Board and practice suggestions share 36 daily calls per client (36 per IP for requests without a valid `X-Client-Id`) and a 270/day IP guard (IPv6 keyed by /64; fails open when its 50k map is full). The IP guard and the 30-minute per-board dedupe live in memory, so a restart or deploy resets them and a reload right after a deploy may charge one board again. Quota counting is stored separately from statistics (`predict_quota_daily`), so owner devices and guest practice stay out of the admin numbers. Pro, Duo, Business members and admins are unlimited.
   - The AI panel shows remaining estimated drafts and a sign-in or plans CTA upon quota exhaustion. Manual drafting, history saving and eligible Game Plans remain available.
   - **Mobile Sub-Header (`< 640px`)**: Fits in a single `39px` row (`BoX <select>`, `G1/7`, `BLUE/RED`, icon-first `>= 28px` buttons) with zero horizontal overflow.
   - **Visual Icon Distinction**: `"เริ่มรอบใหม่"` (new series) uses solid gold `PlusCircle`; current-game `RESET` uses red `RotateCcw`.
   - **Active round lifecycle**: Bo1, Bo3, Bo5, and Bo7 use browser-local draft state and round metadata for progression, side selection, Global Bans, and previous win estimates. `practice_started` and `practice_completed_18` measure actual play. Completion deduplication accepts older saved signatures. The app no longer creates or synchronizes a Practice history list. The legacy `/draft/practice-history` API and `user_practice_histories` table remain for compatibility.
4. **Assistant Toggle & Navigation (`Workspace.tsx`, `AppDock.tsx`, `AppBottomNav.tsx`, `MobileNavDrawer.tsx`)**:
   - Turning **`ตัวช่วย` (`Assistant`)** OFF skips `/predict` requests and shows Draft Progress in the center bar.
   - Desktop (`>= 1024px`) uses the floating bottom dock `AppDock` with a sliding active indicator; phones and tablets use `AppBottomNav` with a gold sliding pill. Both open the full menu (`≡` / "more").
   - The full menu (`MobileNavDrawer.tsx`, lazy-loaded from `App.tsx`) is a centered command sheet dialog (`role="dialog"`, `overlay-scrim`) with `LanguageSwitch`, `Stats`, `Feedback`, `Donate` and `Logout`, not a slide-out drawer.
   - Dialogs and the drawer share the `overlay-scrim` utility and a reference-counted body scroll lock. Close actions use `IconButton`; `ModalHeader` supports titles and additional actions, including the Scouting Report copy and print controls.
   - **Themes & Name Frame Colors (`utils/theme.ts`, `PUT /auth/appearance`)**: `violet` ("สนธยา", default), `onyx` ("ชาร์โคล"), `navy` ("กรมท่า") and `crimson` ("ทับทิม"), plus optional hex `name_frame_color` (`#rrggbb` or `null` for tier default) persisted per account on `users.theme` and `users.name_frame_color` and cached per user under `minidraft_theme_v1:user:<username>`. Only paid members and admins can customize (server enforces `403` when billing is enabled); everyone else gets defaults, and `ProfileView` shows theme swatches, frame presets, and custom color picker locked with a Pro badge. Active frame color renders on the desktop dock profile button (`AppDock`), mobile drawer profile card (`MobileNavDrawer`), and profile identity header (`ProfileView`).
   - **Page transitions (`Workspace.tsx`)**: Tab changes animate the panes with the Web Animations API instead of View Transitions, so no page snapshot is taken. Below `1024px` the pages slide fully sideways in `300ms`; on desktop the new page fades in with a `20px` nudge in `140ms`.
   - **Low-spec rendering**: No `backdrop-blur-*`; animations change only `transform` and `opacity`; cards and buttons stay flat (shadows only on dialogs, menus and toasts).
   - **Shared primitives (`components/ui/`)**: `Badge`, `Button`, `Card`, `EmptyState`, `FormField`, `HeroTile`, `IconButton`, `LaneBar`, `MenuRow`, `ModalHeader`, `SearchField`, `SegmentedControl`, `Select`, `Spinner`, `Tabs`, `TextInput`, `TierBadge`, `ToggleChip` and `tableStyles`. Use them before writing a one-off control.
   - **No top bar on phones**: Below `1024px` `Workspace.tsx` renders no header row (logo, page name, profile or sign-in, guide); those live in the bottom navigation's menu (`MobileNavDrawer`). Only an active free Pro promo or its expiry warning keeps a slim full-width row, because the menu has no promo entry.
   - **Draft Board toolbar on phones**: Below `640px` the Pool button in `ScoreBar` is icon-only (its colour carries the mode and the `role="status"` note names it after a tap), and below `375px` redo is hidden, so the toolbar fits with a hero pool at 360px and up (`tests/test_mobile_boards_e2e.py`). Windows Chrome renders the league `<select>` and Thai labels wider than iOS Safari, so a row that fits an iPhone can still overflow in desktop emulation.
   - **Phone bottom bar**: `AppBottomNav` is icon-only on every page (labels stay `sr-only`) and has a collapse chevron like the desktop dock; collapsing animates like the desktop dock (the fixed-width tab strip folds to `0fr` while the logo pill opens, 320ms, off under reduced motion); collapsed, it is a centred MiniDraft logo pill that stays put while boards scroll, and the choice is stored under its own key (`minidraft_bottom_nav_minimized_v1`). Page icons come from `components/tabIcons.ts`, shared with `AppDock` and `MobileNavDrawer`, after the three had drifted apart (Swords meant the Draft Board in the dock but Ranked in the menu). The Draft Board's phone Heroes view switch uses a person icon so it no longer repeats the board's grid icon.
   - **Fixed-height boards**: The Draft Board, Draft vs AI and the Live Room board keep a fixed height at every width, so only `HeroGrid` scrolls. Below `1024px` `AppBottomNav` floats over these board pages (`floating`, icon-only), slides away while any scroller moves down and returns on scroll up; the Draft Board's heroes/AI/board switch is a small icon group at the end of the win-rate row instead of its own tab row; `tests/test_mobile_boards_e2e.py` and `tests/test_live_room_e2e.py` hold the grid heights on `390x664` and `360x560`.
5. **Owner Analytics Dashboard (`/admin`, `AdminDashboardView.tsx`, `server/rov-db/src/analytics.rs`)**:
   - **Access & Navigation**: The Stats menu opens `/admin` in the same tab. The dashboard reads feedback from `GET /admin/feedback` and supports the owner inbox through `/admin/inbox/messages`. Owner-only API endpoints return HTTP `404` for guests and non-owner accounts. Demo accounts in `config.test_usernames` (`minidraft`) get no admin rights; their activity, passes and orders are left out of every report except the per-user list (`/admin/users`).
   - **Owner activity**: `exclude_owner_activity()` (`server/rov-db/src/analytics.rs`) defines SQL `is_owner()` and `is_owner_client()`, so accounts in `ROV_ADMIN_USERNAMES` and the browsers they signed in on stay out of every count. The user list and the feedback inbox still show their rows.
   - **Plain-Thai Translation Invariant**: While `server/rov-db/src/analytics.rs` computes rigorous models (BG/NBD `P(Alive)`, 3x3 Markov chain, right-censored Kaplan-Meier survival, Wilson/Katz 95% CIs, Kohavi statistical power, Sifa behavioral feature correlations), the main dashboard UI MUST translate every card title, column header, and status badge into everyday, self-explanatory Thai with a 1-sentence owner takeaway (`สรุปให้:`). Reserve academic citations and raw notation for the collapsed reference `<details>` drawer at the bottom.
   - **Growth Overview (`GET /admin/growth`, `UserDatabase.get_admin_growth_report()`, `components/admin/AdminGrowthSection.tsx`)**: The top of the dashboard shows the owner's action-oriented view, built only from first-party SQLite data with admin accounts excluded:
     - a 30-day daily trend (`daily_visits` new vs. returning devices, sign-ups, `site_events_daily` counters, `billing_orders` created/paid/revenue) with a table view;
     - daily guest browsers counted from Bangkok-day visit records, excluding owner activity;
     - Daily totals and charts use the Bangkok dates returned by the growth report. Changing the chart range does not re-window the separately labeled checkout, ranked or page reports. Practice formats count AI practice events, not competitive drafts. Event totals cannot identify a sequence of actions by the same user.
     - Browser telemetry splits queued keys at the API schema limit before sending. Each batch keeps the same client ID. Counters split into increments of up to 50, capped at 500 per key per flush. Account switches wait up to 1.5 seconds for queued and in-flight batches. Delivery remains best effort.
     - checkout conversion counts distinct accounts that paid for an order created in the selected period. Visitor browsers and active members appear as context. Revenue and daily paid orders use the payment date, including payments for older orders;
     - Ranked usage (`tab_rank`, `rank_hide_hero`, non-empty `user_ranked_pools`; `updated_at` is in milliseconds);
     - an expired Free Pro win-back list, parsed from the campaign claims in `pass_gifts` (kind `promo`, `campaign_key` `free_pro_<expiry_ts>`). Its "send message" button prefills `AdminInboxComposer` through the `preset` prop with a personal `promo` message.
     - Chart colors are the validated dark-surface pair `#3b9eff` (returning) / `#b8871a` (new); `--color-gold` is too light for chart fills. PostHog-only events (`rank_engaged`, `checkout_started`) are not on this page. The Markov/BTYD/Kaplan-Meier/WTP rows are collapsed under "advanced stats", and the operational AI cards come first.
   - **Per-User Draft vs AI & Per-Page Usage (since `2026-12-09`)**:
     - Synced practice history was retired on `2026-12-07`; `user_practice_histories` is frozen legacy data.
     - Admin `practice_games` = legacy history entries + `user_usage_daily.practice_complete_count`. `/telemetry/event` increments that counter when a signed-in user sends `practice_completed_18` (at most 3 per request and 100 per user per day, same for `rank_game_count`); guests stay aggregate-only. The client flushes queued events before sign-in and sign-out so they are credited to the account that produced them. Events from admin accounts, or from browsers an admin signed in on, are dropped before counting (`_is_admin_activity`, 10-minute cache), and the growth report also leaves those browsers out of visit and page counts.
     - Unique page usage lives in `page_visits_daily (client_id, visit_date, page, user_id, user_key)`, keyed per account (`user_key` = user id, `0` for guests) so members sharing a browser each count. Rows older than 90 days are pruned once a day; `/telemetry/page` is limited to 30 pings a minute and 600 a day per IP. `src/frontend/src/utils/pageUsage.ts` posts `/telemetry/page` once per day, account scope and page, after the first real interaction.
     - `/admin/growth` returns `pages_7d` (devices and members per page, admins excluded).
     - Tracked pages: `draft`, `practice`, `rank`, `analytics`, `plans`, `profile`; `admin` is rejected (`422`).
     - **Ranked games:** `RankAssistantView.tsx` emits `rank_game_started` once when the board goes from empty to its first hero; the flag resets when the board is empty again ("เริ่มเกมใหม่" or removing all heroes). It feeds `site_events_daily` (`trend[].rank_games`, `ranked.games_7d`) and, for signed-in users, `user_usage_daily.rank_game_count` (admin users column "Ranked (เกม)").
   - **Thai Typography Floor (`>= 12px` / `text-xs`)**: Never use `text-[9px]` or `text-[10px]` on Thai dashboard copy or tables (Thai vowels and tone marks become illegible below `12px`); use `text-xs sm:text-sm` (`12px–14px`) for body/table cells, `text-sm sm:text-base` for card titles, and `fontSize="11"` on SVG chart axes.
6. **Retired Controls, Telemetry Caveats & Owner Identity**:
   - **Owner / Admin Accounts (`@chayanin5392`, `@golfdesu`)**: `@chayanin5392` is the primary admin account and `@golfdesu` is the owner's secondary/test account. Their test orders, promo claims, and feedback rows in SQLite must be excluded from external customer counts.
   - **Ranked adoption in PostHog**: Use `tab_rank` or a production-domain `$pageview` on `/rank` for visits. The first explicit interaction emits `rank_engaged` once per account scope and browser page until 30 minutes of Ranked inactivity. `rank_results_shown` records visible cards following a user action, including cache hits. `rank_results_failed` records the failure of the current user-triggered request. Initial predictions, pool hydration, tab re-entry without a new action, and canceled requests are excluded from these result events. `rank_inspect_opened` and the existing `rank_hide_hero` capture distinct interactions. Use `cache_hit` when reading `latency_ms`; cache hits report zero API latency.
7. **Draft Result Dialog**:
   - The last live pick schedules `FinishGameModal` after 1.8 seconds. Opening the dialog manually cancels the pending timer.
   - Winner selection tracks the actual series team on the chosen side. Save records the result and keeps the board. Save & Next advances with Global Bans. Later leaves the completed draft available for saving. Game 7 offers Save and Later.
8. **PNG Share Cards**:
   - `DraftShareModal` and `draftShareCard.ts` render Draft Board, Draft vs AI, and history cards at 1200 × 1500. `hero_cards.json` maps pick artwork to `/cards/`, and `hero_images.json` supplies avatars while the hero catalog is loading.
   - `SeriesShareModal` and `seriesShareCard.ts` export up to seven games from Personal or Team Draft History into a 1200 px wide PNG. Rows use the single-game splash artwork loader, inline ban avatars, and a gold marker for each winner. Team A stays on the left through side swaps. Shared history masks team, series, tournament, and game names by default. The modal uses the same preview, copy, download, and native share controls as the single-game card.
   - `ScrimShareModal` and `scrimShareCard.ts` render the selected Analysis scope. Team cards include game-by-game win rates and opponent records. Tournament cards show blue-side rates and lane matchups.

---

## 3. Stripe PromptPay Billing Setup (Sandbox & Live Production)

1. **Stripe Thailand Dashboard Setup (`Individual` KYC)**:
   - **Account Type & KYC**: `Business type = Individual` (Thailand); Legal Name entered in **Thai script** matching the National ID card; ID photo upload must have **no signatures, notes, or watermarks**; Thailand THB bank payout account.
   - **Product & Descriptor Settings**:
     - Category: `Software as a service` (SaaS; avoid `Video Games` / `Virtual goods` MCCs).
     - Statement Descriptor / Shortened: `MINIDRAFT.APP` / `MINIDRAFT`; Support Contact Email + Website enabled; Fraud Protection set to **`Radar Lite (Included)`** (free — avoid per-transaction Radar Standard fees since only PromptPay is accepted).
     - **Payment Methods**: Confirm **PromptPay** is `Enabled` (`thb`). Keep **Adaptive Pricing** turned `Off` (additionally enforced per Checkout Session via `adaptive_pricing: {"enabled": False}` and `currency == "thb"` checks).
     - **Branding**: Background `#070B14`, Accent `#F5C451`, Logo [`src/frontend/public/logo.png`](../../src/frontend/public/logo.png). Enable Store `Refund and return policy` only after a public `/terms` or `/refund` page is deployed.
2. **Restricted API Key & Workbench Webhook**:
   - **API Key**: `Developers -> API keys -> Create key -> Building your own integration -> Custom permissions -> Checkout Sessions: Write` only (`rk_live_<...>` or `sk_live_<...>`).
   - **Webhook (Stripe Workbench -> Webhooks -> Add destination)**:
     - Scope: `Your account` | Payload style: **`Snapshot`** (never `Thin`, because the webhook in `server/rov-server/src/routes/billing.rs` reads `event.data.object` directly).
     - Endpoint URL: `https://minidraft.app/billing/webhook`
     - Subscribe to **4 events** (`BILLING_EVENT_TYPES` in `server/rov-server/src/routes/billing.rs`): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`.
   - **Secret Hygiene**: Keep live `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` (`whsec_<...>`) strictly inside gitignored VM `.env` (never in tracked repo files or chat logs; rotate immediately if exposed).
3. **Dual-Mode Architecture & Pricing (`server/rov-server/src/config.rs`, `server/rov-server/src/routes/billing.rs`, `server/rov-server/src/lib.rs`, `deploy/compose.yaml`)**:
   - **Strict Mode Isolation**:
     - Development Sandbox (`ROV_ENV=development` + `sk_test_`/`rk_test_` + `whsec_`): accepts `cs_test_`, `livemode=False`, loopback origins, and shows `"โหมดทดสอบ"` (`Test Mode`) badges.
     - Production Live (`ROV_ENV=production` + `ROV_STRIPE_LIVE_ENABLED!=false` + `sk_live_`/`rk_live_` + `whsec_`): accepts `cs_live_`, `livemode=True`, HTTPS `config.cors_origins` (`https://minidraft.app`), unblocks `/billing` & `/billing/*` in `security_and_lockdown_middleware`, and hides test badges. Cross-mode keys or test-vs-live webhook events are rejected fail-closed.
   - **Active Limits & Pass Catalog (`PRICE_SATANG`)**:
     - Guest has 3 browser-local Draft Board games. Free accounts have 7 synced personal Draft Board games and 2 personal Hero Pools. Accounts above the cap retain and can edit their existing games. New saves resume after the account drops below 7 or gains paid capacity.
     - Paid users have 500 synced personal Draft Board games and 50 personal Hero Pools. Duo has 2 seats and Business has 5 seats. The shared group workspace has its own 500-game limit and 50 Hero Pools. Check `PRICE_SATANG` in `server/rov-server/src/routes/billing.rs` or the active plan catalog for current prices.
   - **Draft Free Pro shortcut:** When the server reports eligibility, Personal History can show the offer after a completed draft or two saves. The history-limit dialog also provides a claim action. `src/frontend/src/api/billing.ts` shares the claim and pass refresh flow with the billing page. The server rejects expired or duplicate claims.
   - **Personal pass gifts:** The owner sends a gift with `rov-cli subscription gift <username> --tier pro|duo|business --days 1-90 --reason TEXT [--dry-run]` (logged to `admin_actions.jsonl` like `grant`). Creation sends a personal bilingual billing Inbox notification in the same transaction, with the claim deadline and internal reasons kept private. The gift appears on Profile and Plans for 30 days, even while blocked. The oldest claimable gift takes priority, otherwise the oldest pending gift carries `blocked_reason` (`group_member`, `higher_tier_active` or `paid_pass_active`) and `blocked_until` (the active pass expiry, or for `paid_pass_active` the end of the paid days). Both fields are null for claimable gifts. A gift of another tier than a pass still in its paid days waits for those days to end, so a gift never converts days a customer paid for. The card explains when the wait ends or when the gift expires first.

---

## 4. Performance, Caching & SQLite Invariants (`fa137ac`)

1. **Frontend Bundle & Load Architecture (`src/frontend/`):**
   - **Dynamic EN i18n (`language.ts`, `LanguageProvider.tsx`):** `englishMessages.ts` (`~202 KB`) is dynamic-imported only when `language === "en"`, shrinking `createLucideIcon-*.js` from `210.0 KB` to `5.34 KB` for default Thai users.
   - **Vendor & Modal Splitting:** `vite.config.ts` isolates `react-vendor` through `rolldownOptions.output.manualChunks`. Routes and rarely opened dialogs use `React.lazy()`. The deployment ledger records current bundle sizes.
   - **Zero Initial Waterfall & Low-Overhead UI:** `fetchHeroCatalogOnce()` runs in parallel with `GET /auth/me`; `document.body` `MutationObserver` mounts only when auto-survey is eligible; `HeroGrid` uses `useDeferredValue(query)`, targeted CSS transitions, stable props from `PracticeDraftView`, and `decoding="async"` on `HeroPortrait`.
   - **Draft Sync Serialization Guard (`useDraft.ts`, `da515c4`):** Cloud/local sync splits `serializedSyncIdentity` (`useMemo`, excluding `winHistory`/`blueWinRate`) from `serializedSyncState` and uses `lastProcessedSyncStateRef` so UI flags (`isLoading`, `predictError`) do not re-run `JSON.stringify` over up to 500 `seriesGames`. **Invariant:** Any new draft state field that must sync to the backend MUST be added to both `serializedSyncIdentity` and its `useMemo` dependency array, or changes to that field alone will not trigger a sync.
2. **Backend Inference & HTTP Caching (`server/rov-core/src/predictor/`, `src/shared/draft_mcts.py`, `src/shared/league_utils.py`, `server/rov-server/src/lib.rs`, `deploy/compose.yaml`):**
   - **ONNX Serving in Rust:** `rov-core` runs `models/sota_draft_gnn_transformer.onnx` through the `ort` crate with the pickle-free `.meta.npz` tables and a fixed thread count (`server/rov-core/src/model.rs`); there is no PyTorch or Python in the image. `src/shared/draft_mcts.py` and `src/shared/league_utils.py` are the Python twins used by training and the ONNX export. `rov-server` keeps no `/predict` answer cache (the Python server had an LRU); a repeated board costs one model call.
   - **Static `Cache-Control`:** `/heroes` and `/heroes/{hero}/counters` return `Cache-Control: public, no-cache` with a weak `ETag` (`304` when unchanged), so new tiers show right after a deploy, `/assets/*` returns `public, max-age=31536000, immutable`, `/avatars/*` + `/hero_images.json` return `public, max-age=86400`, and HTML serves `no-cache`.
3. **SQLite Pragmas, Read Concurrency & Query Consolidation (`server/rov-db/`, `server/rov-server/src/lib.rs`):**
   - Every connection (`server/rov-db/src/conn.rs`) sets `PRAGMA synchronous=NORMAL`, `temp_store=MEMORY`, `busy_timeout=5000` and `cache_size=-16000`; the schema and migrations are byte-for-byte the former Python ones, so the production database opens unchanged.
   - Seven missing indexes cover `billing_orders`, `billing_passes`, `daily_visits(user_id, visit_date)`, `users(created_at)`, `pricing_survey_responses`, and `team_invites`; redundant prefix `idx_hero_pools_owner` was dropped; `get_admin_users_report()` sorts over a CTE without duplicate `json_extract()`; `/auth/me` and `/billing` consolidate DB reads via `get_auth_user_context()` and `get_billing_snapshot()` (`<= 2` connections per request).
   - **Live Ranked Comfort Pool Isolation (`user_ranked_pools`, `GET/PUT /draft/ranked-pool`):** `user_ranked_pools` stores per-user Ranked Assistant comfort picks (`position`, `mode`, `lanes_json`, `updated_at`) isolated from tournament `hero_pools`, active in production and protected with `X-Expected-User` + `Cache-Control: no-store`.
- **Tier List and hero pages (`/tier`, `/counter/{slug}`, `/sitemap.xml`; live since 2026-12-15):**
  - People and search engines share one URL per page. `server/rov-server/src/routes/seo.rs` serves the app's own `index.html`; `server/rov-core/src/seo/pages.rs` replaces its title, description, canonical and Open Graph tags and adds the page content in `#prerender`; `server/rov-core/src/seo/mod.rs` computes the facts. The app removes `#prerender` once its own view is ready, so it must keep showing the same facts and the same `h1` and title. The HTML names the hashed bundles, so it is sent with `Cache-Control: no-cache`. No new sparse-checkout path. `/meta`, `/counter` and old hero names redirect with 301. `sw.js` never stores these pages as the offline shell (`PRERENDERED_PATH`).
  - Matchups are ranked by real results in `matches_training.json`, not the model's counter table, which puts heroes with a losing record on top. A pairing needs 10 games and a winning record. A page needs 5 opponents with 10 games each to be indexable; the others carry `noindex` and stay out of the sitemap.
  - In the app, `TierListView.tsx` shows `/tier` from `GET /heroes`, and `HeroCounterPage.tsx` shows `/counter/{slug}` from `GET /heroes/{hero}/counters`. Heroes and top bar tabs are real links. `_audit_seo_pages` and `_audit_tier_list` fail when the app and the server disagree.
  - In the Custom Tier List builder, `src/frontend/src/hooks/useTierListDrag.ts` starts a mouse drag after pointer movement and distinguishes a swipe from a held touch. Both inputs use the same edge scrolling and drop targets for the board and Hero Pool.
  - A hovering drag projects a gap in the target row without changing saved order. `src/frontend/src/hooks/useTierListCardMotion.ts` animates the cards between their measured grid positions and respects reduced motion. Tapping a hero shows the quick-placement controls directly below the mode switch.
  - `src/frontend/src/hooks/useTierListViewState.ts` restores the selected mode, Pro lane, and scroll positions after a reload in the same tab. The builder's active list is saved with its existing collection.
  - The server-rendered `/tier` loads `src/frontend/public/seo-tier-startup.js` before first paint. When the tab is resuming the Custom builder, it shows a loading state until React replaces the preview.
  - A lane on `/tier` lists every hero that pros play there in at least 15% of their recent games, from `data/hero_draft_stats.csv`. Tiers come from the same file: `eligible_presence_pct` (45-day half-life as in the model's training; new and reworked heroes count from that date) against `TIER_THRESHOLDS` in `server/rov-core/src/catalog.rs`. A lane besides the main one uses its share of the hero's picks. No tier is set by hand. `server/rov-core/src/catalog.rs` must not read `exports/`, which the VM does not have.
  - `/tier` shows tiers only. The public API does not send pick, ban and win rates, so do not publish the full rate table without the owner's decision.

---

## 5. External Services, APIs & Environment Variables Inventory

> [!NOTE]
> Never store raw secrets, API tokens, or `.pem` keys in tracked files. Keep credentials exclusively in gitignored local `.env`, VM `deploy/.env`, `~/.ssh/`, or GitHub Actions Settings.

| Service / Platform | Role in MiniDraft | Key Env Vars / Credentials | Where Stored |
| :--- | :--- | :--- | :--- |
| **Azure VM (`rov-draft-vm`, `20.2.210.230`)** | Production server (`rov-server.service`, `caddy.service`, `cloudflared.service`, persistent SQLite `/var/lib/rov/rov_app.db`) | SSH key (`rov-draft-vm_key.pem`) | `~/.ssh/` on owner workstation |
| **Cloudflare (DNS, Tunnel, Web Analytics & API)** | `minidraft.app` DNS, native `cloudflared` tunnel (`/etc/cloudflared/config.yml`), edge Web Analytics, and admin traffic GraphQL API | `ROV_CF_API_TOKEN`, `ROV_CF_ACCOUNT_ID`, `ROV_CF_ZONE_ID` | VM `/etc/rov/env` |
| **Google OAuth 2.0 (PKCE)** | User sign-in & account linking (`/auth/google/*`) | `ROV_GOOGLE_CLIENT_ID`, `ROV_GOOGLE_CLIENT_SECRET`, `ROV_GOOGLE_REDIRECT_URI` | Local `.env`, VM `/etc/rov/env` |
| **Discord OAuth 2.0 (PKCE)** | User sign-in & account linking (`/auth/discord/*`) | `ROV_DISCORD_CLIENT_ID`, `ROV_DISCORD_CLIENT_SECRET`, `ROV_DISCORD_REDIRECT_URI` | Local `.env`, VM `/etc/rov/env` |
| **Stripe Thailand (PromptPay + Card/Apple Pay/Google Pay USD + Webhooks)** | Live PromptPay THB & Card/Wallets USD Checkout (`Pro`, `Duo`, `Business`) & webhook fulfillment (`/billing/webhook`) | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `ROV_STRIPE_LIVE_ENABLED` | Local `.env` (test), VM `/etc/rov/env` (live) |
| **PostHog (US Cloud, Project ID `771611`)** | Client product events, page views, and feature flags (`src/frontend/src/utils/analytics.ts`) | Write token `VITE_POSTHOG_KEY`, host `VITE_POSTHOG_HOST` | Local `.env`, VM `/etc/rov/env`, optional GH Actions Vars |
| **PostHog Query API (Read-Only Analytics)** | Ad-hoc HogQL funnel, retention, and error diagnostics queried from workstation via `https://us.posthog.com/api/projects/771611/query/` | `POSTHOG_PERSONAL_API_KEY` (read-only scopes), `POSTHOG_PROJECT_ID=771611` | Local `.env` only (never VM or Git) |
| **GitHub & GHCR (`golfdesu/rov`)** | Source control, Actions CI (`ruff`, `pytest`, Vite builds, i18n audit), and GHCR image publishing (`.github/workflows/ci.yaml`) | `GITHUB_TOKEN` (automatic in Actions) | GitHub Actions (`ghcr.io/golfdesu/rov`) |
| **ERAWAN HPC (`compute4`, NVIDIA H100)** | Offline PyTorch SOTA training & Optuna HPO (produces `.pt`; converted locally to `.onnx` + `.meta.npz` via `scripts/export_onnx.py`) | Cluster SSH / SLURM (`gpu-h100`) | Owner workstation / HPC account |
| **Google Fonts** | Frontend web typography (`Chakra Petch`, `IBM Plex Sans Thai`, `JetBrains Mono` in `src/frontend/index.html`) | Public CSS CDN (permitted in CSP `style-src` / `font-src`) | Frontend static HTML |
| **Liquipedia (Offline Scraper Only)** | Pro tournament draft ingestion into `data/matches_draft_full.json` (`src/ml/scrape_matches.py`; never called by prod runtime) | Public HTTP (offline workstation scripts only) | Local dev/data pipeline |

## 6. Production VM Operations (`rov-draft-vm`)

What is deployed right now (commit, bundle, backup, model) is the newest entry in [`docs/releases/`](../../docs/releases/), indexed by [`docs/PRODUCTION_RELEASES.md`](../../docs/PRODUCTION_RELEASES.md). Read this section and that entry **before** inspecting, patching, syncing, or deploying to the production VM (`20.2.210.230`).

### Production Environment

| Field | Value |
| :--- | :--- |
| **Live Domain** | `https://minidraft.app/` (`www.minidraft.app`) |
| **Host VM** | Azure VM `rov-draft-vm` (`20.2.210.230`, `azureuser`, `~/rov` via `git sparse-checkout --no-cone` production-only working tree) |
| **Runtime Stack** | Native `systemd`: `rov-server.service` (`/opt/rov/current`, `127.0.0.1:8000`, `VITE_DRAFT_ONLY=true`, `ROV_ENV=production`), `caddy.service` (`:80` + `bind 127.0.0.1`), `cloudflared.service` (`/etc/cloudflared/config.yml` -> `http://127.0.0.1:80`) |
| **Persistent Database** | `/var/lib/rov/rov_app.db` (`rov:rov`, `0700`/`0600`; **NEVER** delete or overwrite) |
| **Subscription / RG** | Azure for Students (`~100 USD` credit, expires `2027-11-15`), Resource Group `rov-draft-rg`, Region `East Asia` |
| **VM Size & CPU** | `Standard_B2ats_v2` (`2` vCPU AMD, `1 GiB` RAM, 20% CPU baseline, **750 free hrs/mo** under Azure for Students) |
| **OS Disk & IP** | `64 GiB (P6)` (`61G` `/dev/root`, `Premium_LRS`, **free 64 GB x 2** tier), Static Public IP `20.2.210.230` (`rov-draft-vm-ip`, `~$3.70/mo`) |
| **Live Host Usage** (2026-12-24 13:15 UTC) | RAM `374 MiB` used / `462 MiB` available (`836 MiB` total; `Swap: 2.0 GiB`, `0 B` used, `vm.swappiness=15`) \| Disk `14G / 61G` (`22%`) |
| **Service Footprint** | `rov-server` (`140 MiB` RSS / `180 MiB` cgroup peak), `caddy` (`48 MiB`), `cloudflared` (`42 MiB`) |

### Production VM Sparse-Checkout Invariant (NEVER Pull Non-Production Files)

`~/rov` on `rov-draft-vm` (`20.2.210.230`) is locked with `git sparse-checkout --no-cone` to check out **ONLY** the 24 production paths required by `Dockerfile` and `deploy/`:
- `/Dockerfile`, `/.dockerignore`
- `/deploy/**`, `/configs/**`, `/server/**`, `/src/frontend/**` (training, HPO and scraper code in `src/ml/` never goes to the VM)
- `/models/sota_draft_gnn_transformer.onnx`, `/models/sota_draft_gnn_transformer.meta.npz`
- `/data/heroes_130_summary.csv`, `/data/hero_draft_stats.csv`, `/data/dataset_metadata.json`, `/data/matches_training.json`, `/data/heroes_130_full.json`, `/data/hero_level_stats.json`, `/data/hero_skills_full.json`, `/data/items.json`, `/data/arcana.json`, `/data/enchantments.json`, `/data/mechanical_matchups_130x130.csv`, `/data/counter_item_flips.csv`, `/data/pro_counter_matchups.csv`, `/data/pro_direct_lane_counters.csv`, `/data/pro_synergy_combos.csv`, `/data/pro_hero_pools_2026.json`

**One-time migration (done 2026-12-11, release `a927fb6`):** the VM moved from the pre-restructure list (`/src/**`, `/frontend/**`) to this list before that release's `git pull`. `scripts/deploy_prod.py` still checks the list on every release. `/data/hero_tier_overrides.json` left the list on 2026-12-14. The Rust cutover swaps `/src/backend/**`, `/src/__init__.py`, `/requirements.txt` and `/requirements-prod.txt` for `/server/**`; set the new list on the VM (`SPARSE_COMMAND` printed by `deploy_prod.py`) before that release's `git pull`, and take the backup with the old image's command, because `rov-cli backup` only exists in the new image. <!-- docs-sync: ignore -->

From a local checkout, run `python scripts/deploy_prod.py --live <live-commit> --runtime systemd` using the release ledger's current commit. It reviews the release diff offline and prints applicable migration, backup and release-log instructions. Use `--sparse-list <file>` to check a captured VM list offline. With separate owner authorization, `--ssh` reads the VM list, and `--ssh --post-deploy --runtime systemd --bundle index-<hash>.js` additionally checks the public service and reads recent `journalctl -u rov-server` logs.

**Deploying (`scripts/ship_release.py`, owner approval per release):** production uses `--build-on local --runtime systemd`. It builds a `linux/amd64` Docker image on the owner's PC from a `git archive` of only the 24 sparse-checkout paths (reading `VITE_POSTHOG_*` from `/etc/rov/env`, never printed), runs `rov-cli backup` if `server/rov-db/` changed, extracts `/usr/local/bin/{rov-server,rov-cli}` and `/app/{data,models,configs,src/frontend}` into `/opt/rov/releases/<short>/`, verifies `ldd` and `rov-server --openapi`, fast-forwards `~/rov`, atomically swaps `/opt/rov/current`, restarts `rov-server`, checks `/health`, `/` and the served bundle, and stops Docker Desktop and WSL afterwards (`--keep-docker` skips that). `--runtime systemd --build-on vm` is refused because a 1 GiB VM cannot compile Rust/Node. Legacy `--runtime docker` (`--build-on vm|local`) remains supported for Docker Compose hosts. `--dry-run` prints the plan after a read-only SSH preflight.

**Hard Guardrails for All Agents:**
1. **NEVER** run `git sparse-checkout disable` or widen the sparse-checkout list on the VM to include `tests/`, `scripts/`, `docs/`, `.wikiskill/`, `.agents/`, `.claude/`, `best_params/`, `models/archive/`, `models/*heuristic*`, `data/draft_screenshots/`, or non-serving `data/*` files.
2. **NEVER** `scp` or `rsync` non-production files onto the VM.
3. **NEVER** SSH to run `git pull` on the VM for commits that only touch `docs/`, `.wikiskill/`, `CHANGELOG.md`, `AGENTS.md`, `tests/`, or `scripts/`. Only pull on the VM when deploying changes to the 24 production paths above.

### Active Uncommitted Hotfixes on Production VM (`~/rov`)

None — all previous hotfixes over `4dbc614` were reconciled into `main` during the Dev -> Prod cutover on `2026-11-21`.

### Dev-Only Features (Not Yet Deployed to Production)

These features exist in the local workspace (`main`) and remain **excluded** from `minidraft.app` while `VITE_DRAFT_ONLY=true` (`vite.config.ts` defines `__DRAFT_ONLY__` from it, and `Dockerfile` / `ship_release.py` set it to `"true"`):

- **MetaLab & Combat Lab (`MetaLab.tsx`, `CombatLab.tsx`):** Hidden in production while `VITE_DRAFT_ONLY=true`.
- **Ranked 10-Ban Mode (`docs/archive/ranked_10_ban_mode/`):** Archived patch; not active in main Draft Board.

### VM Specs, Cost & Read-Only Diagnostic Commands

Reference runbook for checking `rov-draft-vm` sizing, live resource utilization, and Azure for Students credit burn (`100 USD` tier).

| Item | Observed Value (`2026-12-24 20:15 UTC+7`) |
| :--- | :--- |
| **Subscription / RG** | Azure for Students (`~100 USD` credit, expires `2027-11-15`), Resource Group `rov-draft-rg`, Region `East Asia` |
| **VM Size & CPU** | `Standard_B2ats_v2` (`2` vCPU AMD, `1 GiB` RAM, 20% baseline / 24 credits/hr / 576 max, **750 free hrs/mo**) |
| **OS Disk & IP** | `64 GiB (P6)` (`61G` `/dev/root`, `Premium_LRS`, **free 64 GB x 2** tier), Static Public IP `20.2.210.230` (`~$3.70/mo`) |
| **Live Host Usage** | RAM `374 MiB` used / `462 MiB` available (`Swap: 2.0 GiB`, `0 B` used) \| Disk `14G / 61G` (`22%`) |
| **Service Footprint** | `rov-server` (`140 MiB` RSS / `180 MiB` cgroup peak), `caddy` (`48 MiB`), `cloudflared` (`42 MiB`) |

#### PowerShell Read-Only VM Diagnostics (Run from Windows)

```powershell
# 1. Inspect CPU, RAM, swap, disk, and native systemd service status
ssh -i "$env:USERPROFILE\.ssh\rov-draft-vm_key.pem" -o BatchMode=yes -o ConnectTimeout=5 azureuser@20.2.210.230 "nproc; free -h; swapon --show; df -h /; uptime; systemctl is-active rov-server caddy cloudflared; systemctl show rov-server -p MemoryCurrent -p MemoryPeak"

# 2. Check recent app logs and read-only SQLite stats via rov-cli
ssh -i "$env:USERPROFILE\.ssh\rov-draft-vm_key.pem" -o BatchMode=yes -o ConnectTimeout=5 azureuser@20.2.210.230 "sudo journalctl -u rov-server -n 40 --no-pager"
```

#### Azure Portal Cost & Sizing Checklist

- **Check remaining 100 USD credit & expiry:** `Azure Portal` -> search `Education` (or `Cost Management + Billing` -> `Overview` / `Credits`).
- **Check daily burn & item breakdown:** `Cost Management + Billing` -> `Cost Management` -> `Cost analysis` -> set `Group by: Meter` or `Service name` (splits `Virtual Machines`, `Storage` disk, and `Public IP / Bandwidth`).
- **Set budget alerts:** `Cost Management` -> `Budgets` -> `Add` (email alerts at 50%, 80%, 90% of credit).
- **Check live CPU/RAM metrics:** `Virtual machines` -> `rov-draft-vm` -> `Monitoring` -> `Metrics` (`Percentage CPU`, `Available Memory Bytes`, `CPU Credits Remaining`).
- **Sizing guidance for this stack:** Running natively via `systemd` eliminates ~350 MiB of `dockerd`/`containerd` overhead so `rov-server` + `caddy` + `cloudflared` fit comfortably in `Standard_B2ats_v2` (1 GiB RAM, 750 free hrs/mo) with `2 GiB /swapfile` (`vm.swappiness=15`) and `journald` capped at `50M`. Always build releases locally via `ship_release.py --build-on local --runtime systemd` (never compile on the 1 GiB VM). Keep the Static Public IP (`~$3.70/mo`) for reliable SSH and Azure outbound egress. If CPU credits ever run low under heavy traffic, `Standard_B2ats_v2` -> `Standard_B2als_v2` (4 GiB) is a direct resize.
- **Full cleanup when retiring:** Delete the entire `rov-draft-rg` Resource Group (`az group delete --name rov-draft-rg --yes --no-wait`) so no orphaned Public IP or Disk keeps consuming credits.

### Production Safety & Cutover Rules

1. **Database Preservation:** Never delete, truncate, or overwrite `/var/lib/rov/rov_app.db` or `/etc/rov/env`. Always run `sudo -u rov /opt/rov/current/bin/rov-cli backup /var/lib/rov/rov_app.db /var/lib/rov` before any schema change. Note: the legacy Docker volume `deploy_rov_db_data` is stale after the 2026-12-24 cutover; never revert to Docker without copying the latest `/var/lib/rov/rov_app.db` back first.
2. **Release Cutover:** Use `python scripts/ship_release.py --build-on local --runtime systemd` so Caddy, Cloudflare Tunnel, `/var/lib/rov/`, and `/etc/rov/env` remain intact and rollback is a single symlink swap (`sudo ln -sfn <prev> /opt/rov/current && sudo systemctl restart rov-server`).
3. **Dev -> Prod Cutover Checklist:** Commit/push verified changes cleanly, run `deploy_prod.py --live <live> --runtime systemd`, deploy with `ship_release.py --build-on local --runtime systemd`, and verify `/health`, anonymous `/admin/users` (`404`), served bundle, security headers, and `journalctl -u rov-server`.
4. **Locked 1 GiB RAM Production Spec & Memory Budget:** `Standard_B2ats_v2` (2 vCPU, 1 GiB RAM / ~836 MiB usable + 2 GiB swap, 64 GiB P6, native `systemd`) is the standing production target going forward. Every new backend feature, in-memory cache, live-room/rate-limit structure, or ONNX model change must keep `rov-server` peak `<= 300 MiB` and total host RAM `<= 550 MiB` (`0 B` steady-state swap), with no extra resident daemons and no on-VM builds.

---

## Decisions & experiments

### Migrate production VM to native systemd on Azure free-tier B2ats_v2 + 64 GiB P6 (2026-12-24)

- **Tried / Considered:** Migrating to Oracle Cloud Always Free (`ap-singapore-1`) without Pay-As-You-Go hit persistent `Out of host capacity` on both `VM.Standard.A1.Flex` and `VM.Standard.E2.1.Micro`. Meanwhile, `rov-draft-vm` on Azure for Students (`Standard_B2als_v2` 4 GiB + `30 GiB P4` disk + Static IP) was burning `~$48.66/mo` (exhausting the remaining `$43` credit in ~1 month despite expiry on `2027-11-15`). Running Docker on a 1 GiB VM was ruled out because `dockerd` + `containerd` alone consumed `~352 MiB`.
- **Chosen:** In-place cutover on `rov-draft-vm` from Docker Compose to native `systemd` (`rov-server.service`, loopback-only `caddy.service`, `cloudflared.service`), plus resizing the OS disk from `30 GiB P4` (`~$5.80/mo`) to `64 GiB P6` (**free** 64 GB x 2 tier) and resizing the VM directly from `Standard_B2als_v2` (`~$39/mo`) to `Standard_B2ats_v2` (**free** 750 hrs/mo), while retaining the Static Public IP (`~$3.70/mo`) for SSH and outbound egress. `scripts/ship_release.py --build-on local --runtime systemd` extracts binaries + `/app` assets from the local Docker build into `/opt/rov/releases/<short>/` and swaps `/opt/rov/current` atomically.
- **Result:** Total host RAM dropped from `1.3 GiB` to `374 MiB / 836 MiB` (`462 MiB available`, `0 B` of `2 GiB` swap used), `/dev/root` auto-expanded to `61G` (`48G` free), all public/header checks passed, and projected Azure spend fell from `~$48.66/mo` to `~$3.70/mo` (stretching `$43` to the `2027-11-15` expiration).
- **Why:** Single-writer in-place migration avoids Cloudflare Tunnel SQLite split-brain, preserves `x86_64` local Docker builds (Ubuntu 24.04 `GLIBC 2.39` / `GLIBCXX 3.4.33` satisfies `rov-server`'s `GLIBC 2.38` / `GLIBCXX 3.4.31`), and leaves `B2als_v2` as a 2-minute direct resize fallback if CPU credits ever tighten.
- **Sources:** `0df6685`, `21b4f65`; December 24 [release](../../docs/releases/2026-12-20.md); `deploy/systemd/{rov-server.service,Caddyfile}`, `scripts/{deploy_prod.py,ship_release.py}`.

### Frontend native dialog, Keyline Sharp icons, and waiting Service Worker lifecycle (2027-01-02)

- **Decision:** Replaced custom portal/focus-trap/body-scroll-lock modal plumbing (`scrollLock.ts`) with the native HTML `<dialog>` top layer (`Modal.tsx` + `body:has(dialog[open])` in `index.css` + `utils/dialogRegistry.ts`, with `MobileNavDrawer` composed over `Modal`), unified icons onto `@keyline-icons/react/sharp` (uninstalling `lucide-react`), and consolidated repeated hook patterns into `usePolledFeed.ts`, `useVersionedSync.ts`, `BroadcastChannel("minidraft-auth")` (`useAuthSession.ts`), `IntersectionObserver` scrollspy (`SectionJumpNav.tsx`), `BroadcastBoardGrid.tsx`, and `WinRateBar.tsx`.
- **Service Worker & Safe Client Auto-Update:** Removed the custom Cache Storage `LEGACY_CLIENTS_KEY` tab registry, 2-minute `8 * 15000ms` sweep loop, and `/auth/me` fetch interception from `src/frontend/public/sw.js` in favor of the standard waiting Service Worker lifecycle (`SKIP_WAITING` via `utils/pwa.ts`, keeping `PRERENDERED_PATH` protection, caching `/` before 2-generation asset pruning on `activate`, and the throttled `/` entry check for JS-only deploys). Added a guarded client-side auto-update coordinator (`utils/pwa.ts`, `utils/navigation.ts`, `utils/chunkRecovery.ts`) that activates pending updates automatically on safe cross-route navigation, on one-shot idle tab return (`> 30 min` hidden, cancelled by user interaction), and on `vite:preloadError` stale-chunk recovery, while sharing a fail-closed `sessionStorage` 60s cooldown and blocking automatic reloads during live rooms, open dialogs, mid-draft steps (`1..17`), running timers, and dirty/in-flight sync saves.
- **Why:** Eliminates fragile cross-tab and focus-trap workarounds with standard browser primitives, keeps one icon library across the UI, and avoids forced mid-draft reloads without breaking first-visit offline shell activation.
- **Sources:** `src/frontend/public/sw.js`, `src/frontend/src/utils/{pwa,dialogRegistry,id}.ts`, `src/frontend/src/components/{Modal,MobileNavDrawer,WinRateBar,BroadcastBoardGrid}.tsx`, `src/frontend/src/hooks/{usePolledFeed,useVersionedSync,useAuthSession}.ts`.

### Bottom navigation floats over the draft boards on phones (2026-12-20)

- **Tried:** Kept the design-2.0 bottom navigation on every page and gave the Live Room grid a minimum height so the board scrolled first on short phones.
- **Result:** On a 390x664 phone the bottom navigation and the Draft Board tabs moved to the top left the hero grid 71 px tall on the Draft Board and 108 px in Draft vs AI, against 171 px and 197 px on production (`main`). Scrolling the board before the grid felt wrong to the owner.
- **Tried next:** Hiding `AppBottomNav` on these pages with a header menu button (as on `main`) matched main's grid height, but the owner wanted to keep the new bottom navigation.
- **Chosen:** On the Draft Board, Draft vs AI and the Live Room, `AppBottomNav` floats over the page (fixed, transform-only slide) and hides while the grid scrolls down, returning on scroll up; the hero grid has bottom padding so its last row clears the bar; only the hero grid scrolls.
- **Why:** The owner wants main's behaviour (only the hero grid scrolls, full height while picking) while keeping the floating design-2.0 bar; a docked, edge-to-edge bar was rejected.
- **Follow-up:** Owner screenshots from an iPhone in Safari (about 393x643 usable) still showed only one hero row before the bar. The floating bar became icon-only (50 px instead of 63 px) and the Draft Board view tabs moved into the win-rate row; at that size the grid area went from 142 px (main 149 px) to 187 px, with 136 px visible above the bar.
- **Sources:** December 20 [changelog](../../docs/changelog/2026-12-20.md).

### Shared league/tier lists, timezone, days_left, DAY_MS, and storage keys (2026-12-21)

- **Decision:** Finish Wave 2 of the SSOT audit: reuse `rov_core::draft_room::ROOM_LEAGUES` in `rov-db/src/analytics.rs` and `schemas/rooms.rs`, `rov_core::seo::TIERS` in `schemas/spec_only.rs`, `rov_db::thailand_tz()` in `config.rs` and `routes/admin.rs`, and move `days_left` into `rov-db/src/util.rs`. Export `LEAGUE_CODES` and `HERO_TIERS` from `src/frontend/src/types/draft.ts` (`DraftReplayModal`, `LiveRoomLobby`, `LiveRoomRulesPanel`, `draftSession`, `TierListView`, `usePracticeBotTurn`), reuse `DAY_MS` from `utils/bangkokTime.ts` (`BillingSandbox`, `Workspace`, `scrimPeriodDiff`), and deduplicate storage keys (`TELEMETRY_CLIENT_ID_KEY`, `CUSTOM_TIER_LIST_STORAGE_KEY`, `DRAFT_STORAGE_PREFIX`). `ProfileView` display-name/username cooldown copy (14/30 days) remains account-settings rules outside `plan_catalog`.
- **Sources:** Owner `/goal` thorough audit on 2026-12-21; `server/rov-db/src/{analytics,util,admin_reports,admin_stats}.rs`, `server/rov-server/src/{config,routes/admin,schemas/{rooms,spec_only}}.rs`, `src/frontend/src/{App,Workspace,types/draft,utils/{telemetry,appStorage,customTierList,draftSession,scrimPeriodDiff},hooks/usePracticeBotTurn,components/{BillingSandbox,DraftReplayModal,TierListView,room/{LiveRoomLobby,LiveRoomRulesPanel}}}.tsx`.

### Canonical lane list, remaining plan copy, shared frontend/Rust helpers, and ARCHITECTURE.md sync (2026-12-21)

- **Decision:** Move the last hardcoded `500` in `ScrimDashboardView.tsx` and `30` trash-retention days in `useDraftHistoryModal.ts` to `plan_catalog`. Point every Rust 5-lane constant and schema literal (`analytics::sample::CANONICAL_LANES`, `draft_room::ROOM_LANES`, `meta::CANONICAL_LANES`, `seo::LANES`, `rov_db::HERO_POOL_LANES`, `schemas/{common,predict,sync,spec_only}.rs`) to `rov_core::predictor::tables::LANE_KEYS`, reuse `FLEX_MIN_LANE_PROB` in `ranked/predict.rs`, and hoist `MAX_COLLECTION_ERRORS` in `model.rs`. Deduplicate frontend constants and helpers: `HERO_COLLATOR` (`utils/heroNames.ts`), `CANONICAL_LANES` (`utils/scrimPerspectives.ts` -> `LANE_CYCLE`), `DAY_MS` (`utils/bangkokTime.ts`), `ROLE_LABELS` (`utils/draft.ts`), `isRetryableApiError` (`api/client.ts`), `wrPct` (`scrim/scrimPresentation.ts`), `clamp` (`utils/scrimPerspectives.ts` re-exporting `scrimStatsMath.ts`), and `loadImage` (`utils/shareCardBase.ts`). Add `meta.rs` and `tests/meta_explorer.rs` to `docs/ARCHITECTURE.md` so docs drift audit reports 0 warnings.
- **Sources:** Owner `/goal` thorough audit on 2026-12-21; `server/rov-core/src/{analytics/sample/mod,draft_room,meta,seo/mod,ranked/predict}.rs`, `server/rov-db/src/lib.rs`, `server/rov-server/src/{model,schemas/{common,predict,sync,spec_only}}.rs`, `src/frontend/src/{api/client,utils/{heroNames,bangkokTime,draft,scrimPerspectives,scrimShareCard},hooks/{useDraftHistoryModal,useDraftSessionSync,useRankedPoolSync,useTierListSync},components/{ScrimDashboardView,GlobalBanModal,HeroGrid,RankedHeroPickerSheet,lab/HeroPickerModal,history/DraftHistoryTrash,scrim/ScoutingReportModal}}.tsx`, `docs/ARCHITECTURE.md`.

### Trash retention, import limit, form maxLength constants, and shared Rust helpers (2026-12-21)

- **Decision:** Expose `DELETED_GAME_RETENTION_DAYS` (30) as `plan_catalog.limits.trash_retention_days` (`BillingSandbox`, `PlanComparisonTable`, `DraftHistoryTrash`). Remove hardcoded `MAX_IMPORT_GAMES = 500` in `draftImport.ts` and read `Math.max(paid_history, team_history)` via `maxImportGames()` (also used in `useDraftHistoryModal.ts`). Export `MAX_TIER_ROWS` (12) from `customTierList.ts` for `tierShareLink.ts`. Export `TEAM_NAME_MAX_LENGTH` (32) and `HISTORY_NAME_MAX_LENGTH` (64) from `draftSeries.ts` (re-exported from `draft.ts`), reuse them across all team/history/tournament forms, and verify `HISTORY_NAME_MAX_LENGTH` against `TeamHistoryRename.name` and `TournamentRefSchema.name` in `rov-core/tests/frontend_mirrors.rs`. Consolidate duplicate Rust helpers: `b2f` (`rov_core::ranked::b2f`), `py_max` (`rov_core::pyfloat::py_max`, re-exported by `analytics::sample::stats`), `th` and `opt_str` (`rov_db::util`), and `respond` (`rov_server::model::respond`).
- **Sources:** Owner request on 2026-12-21; `server/rov-db/src/{lib,util,admin_reports,admin_stats}.rs`, `server/rov-core/src/{pyfloat,ranked/{mod,predict,scorer},analytics/sample/stats,seo/mod}.rs`, `server/rov-core/tests/frontend_mirrors.rs`, `server/rov-server/src/{model,routes/{auth,admin,billing_team,combat},schemas/spec_only}.rs`, `src/frontend/src/utils/{planCatalog,draftImport,customTierList,tierShareLink,draftSeries,draft}.ts`, `src/frontend/src/hooks/useDraftHistoryModal.ts`, `src/frontend/src/components/{BillingSandbox,PlanComparisonTable,GlobalBanModal,HeroPoolsModal,InlineTeamName,NewSeriesModal,RenameHistoryItemDialog,TournamentField,history/DraftHistoryTrash,room/LiveRoomLobby,room/LiveRoomRulesPanel}.tsx`.

### Remaining plan limits from catalog, input-limit mirrors, and shared Rust helpers (2026-12-21)

- **Decision:** Finish moving plan numbers in UI copy to `plan_catalog`, adding `guest_history` (`rov_db::GUEST_HISTORY_LIMIT = 3`) so `Workspace`, `HeroPoolsModal`, `PracticeQuotaBanner`, `PredictQuotaLock`, `DraftGamePlanPanel`, `DraftHistoryModal` and `DraftHistoryFooter` read limits and starter package days from `plan_catalog` (`proStarterPackage`). Name the unbilled saved-game cap `rov_db::UNBILLED_HISTORY_LIMIT = 100` (used by `routes/sync.rs`) and check it against `MAX_SERIES_GAMES` in `rov-db/tests/billing_rules.rs`. Add `frontend_input_limits_match_openapi` in `rov-core/tests/frontend_mirrors.rs` to verify 8 frontend input-limit constants (team name 32, game note 500, tag length 24 and max 8, series anchor 132, tier lists 30 and rows 12, ranked hidden 40) against `openapi.json`. Consolidate 5 duplicate `truthy` helpers into `rov_core::pyjson::{truthy, truthy_opt}`, consolidate 2 `clip` helpers into `rov_core::ranked::clip`, and export `MAX_EFFECTIVE_MASKED_BANS = 40` from `src/frontend/src/utils/draft.ts` for `GlobalBanModal.tsx`.
- **Sources:** Owner request on 2026-12-21; `server/rov-db/src/{lib,util}.rs`, `server/rov-core/src/{pyjson,catalog}.rs`, `server/rov-core/src/combat/`, `server/rov-core/src/game_plan/facts.rs`, `server/rov-core/src/ranked/`, `server/rov-server/src/routes/{auth,billing,sync}.rs`, `server/rov-core/tests/frontend_mirrors.rs`, `server/rov-db/tests/billing_rules.rs`, `src/frontend/src/Workspace.tsx`, `src/frontend/src/utils/{planCatalog,draft}.ts`, `src/frontend/src/components/{HeroPoolsModal,PracticeQuotaBanner,PredictQuotaLock,DraftGamePlanPanel,DraftHistoryModal,GlobalBanModal,history/DraftHistoryFooter}.tsx`.

### Guest Draft vs AI games counted on the server (2026-12-21)

- **Decision:** `POST /practice/start` also serves guests. A guest is counted per browser (`X-Client-Id`, else a hashed-address key) in `predict_quota_daily.practice_quota_count`, `rov_db::GUEST_WEEKLY_PRACTICE_LIMIT` (3) a quota week, and per address in a process-local counter, `GUEST_PRACTICE_IP_LIMIT` (30) a week, so clearing browser storage no longer resets the limit for good. Browser storage only keeps the display; the server answer wins. The limit reaches the UI through `plan_catalog.limits.guest_weekly_practice`, and a Rust test now checks every fallback limit in `planCatalog.ts` against `/auth/me`.
- **Rejected:** Counting guests per address only (people on one dorm or mobile network would share 3 games); leaving it browser-only (owner chose server counting).
- **Accepted risk:** The per-address counter resets when the server restarts, like the guest AI call counter.
- **Sources:** Owner request on 2026-12-21; `server/rov-db/src/{billing,schema,lib}.rs`, `server/rov-server/src/{predict_usage.rs,routes/billing.rs}`, `server/rov-server/tests/api/billing_admin.rs`, `src/frontend/src/components/PracticeDraftView.tsx`, `src/frontend/src/utils/{practiceHistory,planCatalog}.ts`.

### Plan numbers in UI copy come from the plan catalog; one billing flag (2026-12-21)

- **Decision:** No UI text types a plan limit or price. Upgrade, promo and plan-card copy (`BillingSandbox` tier cards, Draft Board promo and history-limit messages, saved-game toast, Ranked Helper and card upsells, Live Room lobby chip and the `paid_required_best_of` error, the owner's promo-expired message template) uses `{0}` placeholders filled from `plan_catalog` (`limits`, `group_seats`, `proStarterPackage`). The frontend reads one billing flag, `billingEnabled` from `useAuthSession` (was `sandboxBilling` mixed with `authUser.stripe_sandbox_enabled`); the API field name stays. Server side, `team_seat_pass_join!` in `rov-db` is the one join for a live Duo/Business seat (5 queries), the Ranked Helper free limits live in `rov-db/lib.rs` with the other plan limits, and `routes/admin.rs` uses `auth::admin_user`. `gen_i18n.py remove` deletes replaced copy and refuses keys a source still quotes.
- **Sources:** Owner request on 2026-12-21; `src/frontend/src/components/{BillingSandbox,DraftBoardModals,DraftBoardView,DraftSavedToast,RankAssistantView,RankedCardInspect,AdminDashboardView,PricingSurveyModal}.tsx`, `src/frontend/src/api/rooms.ts`, `src/frontend/src/utils/planCatalog.ts`, `server/rov-db/src/{lib,accounts,admin_reports,admin_stats,billing}.rs`, `scripts/gen_i18n.py`.

### One copy of shared tables: hero other names, Bangkok time, Free room rule (2026-12-21)

- **Decision:** A table the server and frontend both need lives once, and any frontend copy has a Rust test. Hero other names (`Arthur`, `Brunhilda`, `Richter`, plus the search-only `Batman`, `Joker`, `Payna`) are `rov-core` `catalog::HERO_OTHER_NAMES`; the predictor, SEO pages and hero screenshot route read it, and `heroNames.ts` mirrors it so the hero search finds Kaine, Stuart and Helen by their old English names. The 18 draft steps stay in `types/draft.ts` for the offline UI; `rov-core/tests/frontend_mirrors.rs` checks both copies. The Free room limit (`FREE_MAX_BEST_OF = 3`, private AI) is `draft_room::paid_feature_required`, used at room creation and lobby config updates, and is sent as `plan_catalog.limits.free_room_best_of` / `room_best_of` to the lobby, rules panel and plans table. Bangkok dates and weeks use `bangkokDate` (`rov-db`) on the server and `utils/bangkokTime.ts` on the frontend. Live Room page views are counted in owner page usage (`room`).
- **Kept as is:** The Live Room `timer_seconds` value only turns the timer on (bans 40 s, picks 60 s); the default is now 40 so it matches what the lobby sends. The guest Draft vs AI limit was first left in browser storage; superseded the same day by "Guest Draft vs AI games counted on the server".
- **Sources:** Owner request on 2026-12-21; `server/rov-core/src/{catalog,draft_room}.rs`, `server/rov-core/tests/frontend_mirrors.rs`, `server/rov-server/src/rooms/routes.rs`, `server/rov-server/src/routes/{auth,admin}.rs`, `src/frontend/src/utils/{bangkokTime,heroNames,pageUsage}.ts`, `src/frontend/src/components/room/{LiveRoomLobby,LiveRoomRulesPanel}.tsx`.

### One paid-access rule and server plan catalog (2026-12-21)

- **Decision:** Unify paid access on one rule across server, database and frontend: billing is off, OR the user is a configured admin username, OR the user has an active own or team pass (guests are paid only when billing is off). `rov-server` exposes `auth::paid_access(st, user)` backed by `user_pass_status` (avoiding full `get_auth_user_context` loads in `/predict`), and `UserDatabase::set_paid_usernames` passes `Config::admin_usernames` so `is_paid_user` covers history, Hero Pools, trash recovery, auth context limits and `consume_practice_weekly_quota` (removing its `is_admin` parameter). Free grants and gifts share `billing_purchase_block` to block Duo owners from switching tiers (`duo_transition` / `recipient_duo_transition`). `/auth/me` now returns `plan_catalog` (prices from `PRICE_SATANG` and all limits from Rust constants), consumed by `src/frontend/src/utils/planCatalog.ts`, `BillingSandbox`, `PlanComparisonTable` and quota UI. Live Room snapshots include `host_paid` directly from `room.is_paid`. `QUOTA_START_DATE` and `quota_week(now)` replace duplicate weekly window helpers, `PRACTICE_PREDICTS_PER_GAME` / `PRACTICE_PREDICT_SLACK` name the practice AI quota formula, and `active_team` explicitly orders `is_owner DESC`.
- **Sources:** `server/rov-db/src/{lib,conn,grants,gifts,billing,usage,admin_reports,history_log,teams,dispatch}.rs`, `server/rov-cli/src/subscription.rs`, `server/rov-server/src/{state,auth}.rs`, `server/rov-server/src/routes/{auth,billing,predict,sync}.rs`, `server/rov-server/src/rooms/{hub,routes}.rs`, `server/rov-server/src/schemas/{billing,spec_only}.rs`, `src/frontend/src/utils/{planCatalog,gamePlanQuota,practiceHistory}.ts`, `src/frontend/src/components/{PassGiftCard,BillingSandbox,PlanComparisonTable,PredictQuotaLock,PracticeQuotaBanner,DraftGamePlanPanel,PracticeDraftView,ProfileView,ProfileUsageCard,TierListBuilder,RankAssistantView,RankComfortPoolModal}.tsx`, `src/frontend/src/components/admin/AdminUsersTable.tsx`, `src/frontend/src/components/room/LiveRoomView.tsx`, `src/frontend/src/hooks/{useAuthSession,useLiveRoom}.ts`, `src/frontend/src/types/{auth,rooms}.ts`, `src/frontend/src/{App,Workspace}.tsx`.

### One grant ledger for gifts, support grants and Free Pro campaigns (2026-12-21)

- **Decision:** Every free pass goes through one ledger and one set of rules. `pass_gifts` gained `kind` (`gift`, `manual`, `promo`) and `campaign_key`; Free Pro campaign claims moved there from `promo_claims` (dropped by the migration, rows copied first) and support grants from `rov-cli subscription grant` are now recorded with their reason. `billing_passes.grant_source` stores how the free part of a pass was last added, so the pass source (`paid`, `promo_free`, `gift`, `manual`, `team_member`) is read from one function (`grants::pass_source`) instead of being guessed from a `free_pro_<expiry>` key in four places. Admin can filter gifts and manual grants. Gifts are created with `rov-cli subscription gift` (dry run, reason, action log) instead of raw `rov-cli db` calls.
- **Money rule:** A gift of a different tier than a pass still in its paid days waits (`paid_pass_active`) until those days end; before, claiming a Duo or Business gift converted a customer's paid Pro days at the upgrade ratio and dropped them from the paid count. Same-tier gifts still add days. Support grants (`grant`) keep the purchase conversion because the owner chooses them with a dry run.
- **Migration:** Runs in `ensure_schema`: the gifts table is rebuilt with the new columns (ids kept), campaign claims are copied (days 0, `claim_by` = campaign end), `grant_source` is backfilled (campaign whose end is the pass end, else a gift claimed after the last payment, else `manual` when the pass outlasts its paid days). Take the usual backup before deploying.
- **Sources:** Owner request on 2026-12-21; `server/rov-db/src/grants.rs`, `server/rov-db/src/gifts.rs`, `server/rov-db/src/schema.rs`, `server/rov-db/tests/billing_rules.rs` (`every_free_grant_is_in_the_ledger_with_its_source`, `gifts_of_another_tier_wait_until_the_paid_days_end`, `campaign_claims_move_into_the_grant_ledger`), `server/rov-cli/tests/subscription.rs`.

### Live Room private AI is paid by the room owner, not the players (2026-12-21)

- **Decision:** The "AI ส่วนตัว" strip in a Live Room no longer charges the players' weekly AI quota. Only a paid owner can turn the mode on, so the owner's plan covers it; a Free player seated in that room is not charged.
- **How:** Clients no longer call `POST /predict`. They send `{"type": "ai_request"}` on the room WebSocket; the server builds the request from the room's own state for the sender's seated side (or the side an unseated owner acts for), runs the predictor without quota or usage bookkeeping (`predict_unmetered`), and answers that socket only with `{"type": "ai", game_number, step_index, rev, prediction}`. Because the board comes from the room, the path cannot be reused for free predictions on other drafts. Spectators and rooms with AI off are refused. The server-built request also fixes the Global Ban fields, which the browser had sent under names `/predict` ignores.
- **Sources:** Owner request on 2026-12-21; `server/rov-server/src/rooms/ai.rs`, `server/rov-server/tests/api/live_rooms.rs` (`private_ai_answers_seated_players_from_the_room_without_quota`).

### Profile shows the account's own usage (2026-12-21)

- **Decision:** Profile has a "My usage" card: this week's AI suggestions, practice drafts and Game Plans against the Free quotas (counts only when there is no cap), all-time totals (AI suggestions, Draft Board saves, finished practice drafts, Ranked games), and a one-series bar chart of the last eight Bangkok weeks with a metric switch. Weeks were chosen over 30 daily bars because the quotas reset weekly.
- **Data and privacy:** `GET /auth/me/usage` (`server/rov-db/src/usage.rs`) reads `user_usage_daily` and `game_plan_quota` for the session's own user id only; it takes no user parameter, and guests get 401. These are the same counters the admin users report shows. Game Plan history is not kept past the current week (older rows are pruned), so it appears only under "This week".
- **Sources:** Owner request on 2026-12-21; `src/frontend/src/components/ProfileUsageCard.tsx`, `server/rov-server/tests/api/api_accounts.rs`.

### Live Room hovers preview in the slot and stay private by default (2026-12-21)

- **Decision:** The Live Room turn bar ("Your turn · Pick" with the hover preview and the confirm button) is gone. A tapped hero previews in the acting side's active pick or ban slot, and a floating "Confirm hero" button sits just above the bottom navigation, where a thumb rests, showing only on the player's own turn. Whose turn it is stays on the scoreboard, the pulsing slot and the "It's your turn" cue.
- **Privacy:** A new room rule `reveal_hover` (host-set in Room rules, default off) decides whether the other side and spectators see a side's hovered hero. The server still receives every hover, because the "lock hovered hero / pause" timeout needs it, and filters `blue_hover` / `red_hover` per recipient in `hover` and `snapshot` messages (`hide_hovers` in `server/rov-server/src/rooms/hub.rs`; the rule is `RoomState::hover_visible_to`: whoever can act for that side, or everyone when revealed). Hiding it only in the browser was rejected because the hover would still be readable from the WebSocket.
- **Alternatives:** A per-team reveal toggle was offered and not chosen; the owner picked a host-set rule that applies to both teams.
- **Sources:** Owner request on 2026-12-21; `src/frontend/src/components/room/LiveRoomBoard.tsx`, `src/frontend/src/components/TeamColumnSlotParts.tsx`, `server/rov-server/tests/api/live_rooms.rs` (`hovers_reach_the_other_side_only_when_the_room_reveals_them`).

### Live Room matches the Draft Board layout and drops repeats (2026-12-21)

- **Decision:** The Live Room board switches to three columns at the same breakpoints and widths as the Draft Board (`lg` 1024 px with 240 px team columns, 300 px at `xl`, 340 px at `2xl`), so iPad landscape gets side team columns instead of the stacked phone layout. Below 1024 px the "AI ส่วนตัว" strip is hidden because the hero grid already marks the AI's #1–#5. The turn bar shows only on the player's own turn or while the other side is hovering a hero; plain waiting is already named by the scoreboard.
- **Why:** Owner screenshots from a real iPad and phone showed the room as a stretched phone layout with large empty pick slots and repeated status rows.
- **Sources:** Owner request on 2026-12-21; `src/frontend/src/components/room/LiveRoomBoard.tsx`.

### Finished drafts show turning points, not the verdict (2026-12-21)

- **Decision:** Once a Draft Board draft ends, the full AI panel (desktop, tablet and the phone AI view) shows "Draft turning points": the three picks or bans that moved the predicted win rate most, each with the acting side and its gain or loss, plus the win-rate sparkline. The old "DRAFT COMPLETE · BLUE/RED FAVOURED" card repeated the score bar and is gone; the phone ribbon version was dropped the same day.
- **Data:** It reads the per-step win rates already stored in `winHistory` (no extra API calls or quota). Steps missing either estimate are skipped, and the card hides when none remain.
- **Rejected alternatives:** A next-game button (overlaps "Save game N"), a game-plan shortcut (auto-loading would spend Free quota), a role-composition comparison, and an empty space.
- **Sources:** Owner choice on 2026-12-21; `src/frontend/src/utils/draftTurningPoints.ts`.

### Larger phone pick slots by draft-phase rows (2026-12-21, rejected)

- **Tried:** On tall phones (under `640px` wide, at least `600px` high) the Draft Board's compact team cards laid picks out as P1-P3 over P4-P5 (a 6-column grid, each pick spanning 2), first at 48px slots and then 42px, against 31px in one row of five.
- **Result:** At 393x643 the cards grew from 113px to 170-182px and the hero grid shrank from 280px to 211-223px. The owner found it unattractive: the centred pick rows did not line up with the right-aligned ban row, the two-slot second row left empty space, and three slot sizes (28 / 42 / 69px) sat close together.
- **Also rejected:** Stacking the two team cards top and bottom (one full-width row per team) for about 44px slots, because it would not look good.
- **Chosen:** Keep five picks in one row per card. Untried options: portrait pick slots (about 31x41px) or one shared grid for bans and picks across the card.
- **Sources:** Owner review of `design-2.0` screenshots on 2026-12-21; not committed.

### The Live tab returns to the joined room (2026-12-20)

- **Tried:** The Live Room lives in the non-kept pane, so another page unmounts it and closes its WebSocket; its code and seat token lived only in the URL, and the Live tab always opened `/room`.
- **Result:** A coach who checked another page mid-draft landed in the room list. The host could rejoin from the stored room list, but a coach who joined from a link had to use the browser back button or reopen the link. The server kept the seat, hover and turn the whole time.
- **Chosen:** `utils/lastLiveRoom.ts` keeps the joined room path (with its token) in session storage once the socket connects; `tabPath("room")` returns it, so the Live tab reconnects to the same seat and turn. It is forgotten on the room header's Leave button (door icon; renamed from "All rooms" because it now leaves rather than browses), when the room closes or is forgotten, and on a fatal room error.
- **Why:** Switching pages must not leave a draft; the server already holds the seat by client ID, so only the way back was missing.
- **Not changed:** The socket still disconnects while another page is open, so a running turn timer keeps counting and can lock a hovered hero.
- **Sources:** December 20 [changelog](../../docs/changelog/2026-12-20.md).

### Persist application state in SQLite (2026-11-15)

- **Tried:** Retained a file-based fallback for unauthenticated API usage/tests while moving account-scoped state to SQLite. During the Rust port, the previous Python SQLite implementation was replaced.
- **Result:** The initial persistent WAL volume survived the December 16 persistence port and December 17 cutover, retaining the existing schema and sessions.
- **Chosen:** Persistence through rov-db's [UserDatabase API](system_architecture_and_data.md#4-backend-persistence--frontend) with the volume and backup rules in [Section 1](#1-production-container-stack--database-safety). The [port trace](../traces/rust_backend_port_trace.md#3-tests-and-tooling-after-the-cutover) records the integrity-checked online backup mechanism.
- **Why:** Accounts, sessions, billing and per-user state must survive container replacement.
- **Sources:** `4f230db`, `68940db`, `81cad92`; November 15 [changelog](../../docs/changelog/2026-11-08.md), December 16 [changelog](../../docs/changelog/2026-12-06.md), December 17 [release](../../docs/releases/2026-12-06.md), [Compose](../../deploy/compose.yaml) and [CLI entry](../../server/rov-cli/src/main.rs).

### Deploy to a single VM with a production-only checkout (2026-11-22)

- **Tried:** The November 15 Compose deployment used a broader checkout and the Python server. The November 22 migration restricted the working tree and the December 17 cutover transitioned serving to Rust.
- **Result:** Sparse checkout freed approximately 38 MB of development files while preserving the database volume. The Rust cutover retained Compose, Caddy and the persistent volume.
- **Chosen:** The single-VM stack and production-only checkout in [Sections 1](#1-production-container-stack--database-safety) and [6](#6-production-vm-operations-rov-draft-vm), enforced by deployment preflight.
- **Why:** Reduce disk usage, keep offline inputs out of the serving tree and preserve persistent application state.
- **Sources:** `4f230db`, `81cad92`; November 15 [changelog](../../docs/changelog/2026-11-08.md), November 22 [changelog](../../docs/changelog/2026-11-22.md), December 17 [release](../../docs/releases/2026-12-06.md) and [deployment preflight](../../scripts/deploy_prod.py).

### Separate local and distribution Rust build profiles (2026-12-19)

- **Tried:** A shared optimized build profile and default ort DLL copying. The profile split and Windows linker improved source-edit builds, but the missing DirectML.dll in Cargo's dependency output kept triggering ort rebuilds.
- **Result:** Core/DB test compilation fell from 410/319 s to 46/34 s at eight jobs. Unchanged-input compilation fell from 23–48 s to 0.4 s after disabling DLL copying. The statically linked runtime worked with system DirectML, and removing PDB output plus a clean rebuild reduced the target directory from 30 GB to 2.8 GB.
- **Chosen:** The [local and distribution profiles](system_architecture_and_data.md) and [CPU cap and slow-step reporting](../../AGENTS.md#quick-start), with eight Windows link threads, no PDB output and ort's `copy-dylibs` disabled.
- **Why:** Shorten local edit-to-test cycles while retaining distribution optimizations and leaving CPU capacity available for the owner.
- **Sources:** `5219dc5`; December 19 build entries in the [changelog](../../docs/changelog/2026-12-06.md), [Cargo profiles](../../server/Cargo.toml), [local Cargo configuration](../../server/.cargo/config.toml), [ort features](../../server/rov-core/Cargo.toml), [verification runner](../../scripts/verify.py) and [Dockerfile](../../Dockerfile).

---

## Related Wiki Articles

- [`system_architecture_and_data.md`](system_architecture_and_data.md)
- [`../traces/production_cutover_and_ux_trace.md`](../traces/production_cutover_and_ux_trace.md)
- [`../../docs/PRODUCTION_RELEASES.md`](../../docs/PRODUCTION_RELEASES.md) (period index; deploy history and the live state live in [`../../docs/releases/`](../../docs/releases/))
