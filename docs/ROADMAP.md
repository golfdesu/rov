# MiniDraft Product & Monetization Roadmap

> [!NOTE]
> **Status:** Pro, Duo, and Business (`business`) live PromptPay billing, Hero Pools, Scrim Analytics (+ A4 PDF Scouting Report), Draft History JSON Export/Import, and the Draft Board Assistant are **live in production on `minidraft.app`** (the time-limited Free Pro launch promo has ended). Remaining items below track unbuilt monetization controls, deep draft tools, and the 2026-11-27 product & growth backlog.

## Progress Overview

- [x] **Sections 1–3, 5:** Tier Packaging (Pro / Duo / Business), Prepaid Passes, Group Invites & Shared Team History, Live Stripe PromptPay Checkout & Webhooks
- [ ] **Section 4:** Simultaneous Pro Use (2 active paid-drafting slots per account with 5-minute inactivity timeout)
- [x] **Section 5.3:** Support CLI `server/rov-cli/src/subscription.rs` for passes and orders
- [x] **Section 7:** Draft History JSON Export & Import (`DraftHistoryModal.tsx`)
- [x] **Section 8:** Draft Board Assistant (Assistant active across all tiers)
- [ ] **Section 9:** Interactive Draft Comparison (side-by-side 2-candidate branching) *(shelved 2026-12-15; see Section 9)*
- [x] **Section 10:** Hero Pools & Team-Name Auto-Sync (personal & shared team pools)
- [x] **Section 11:** Scrim Analytics & A4 PDF Scouting Report (`ScrimDashboardView.tsx`)
- [ ] **Section 12:** Screenshot Draft Import *(on hold — awaiting in-game Ban/Pick screenshot dataset; see `docs/archive/screenshot_draft_import/`)*
- [ ] **Section 13:** Future Product & Growth Backlog (`10 / 24` done, one of them removed — see below)
- [ ] **Section 14:** Vietnam (AOG) & Taiwan (GCS) Expansion (International Stripe Payments & `vi` / `zh-TW` Localization)
- [ ] **Section 15:** Automated Pro VOD Telemetry & Macro Extraction (Top Scoreboard OCR, Early `0:00–2:30` Minimap Rotation & Synthetic Detector)
- [x] **Section 16:** Next SOTA Model Retrain Checklist (Tune Recency Half-Life `45–60d` vs `90d` & Recency-Weighted `lane_probs` — Release-masked refit: `60d` won, Val Loss `2.75513`, Top-5 `63.34%` + Stage-2 Full Refit)
- [ ] **Section 17:** Monetization & Conversion Optimization Backlog (Promo Win-Back, 7-Day Entry Pass, Core-Loop Soft Paywalls, Counter-Item Cheat Sheet)
- [ ] **Section 18:** Reworked-Hero Meta Reset (Preyta first; extend `src/ml/hero_releases.py` release-date masking to kit reworks)
- [x] **Section 19:** Move the Backend to Rust (done 2026-12-16: the Rust workspace in `server/` serves everything; the Python backend is removed)
- [ ] **Section 20:** Design 2.0 (site-wide frameless redesign on the `design-2.0` branch; one release planned for about mid-January 2027)
- [ ] **Section 21:** Usage-Limit Follow-Ups (2026-12-21 launch verified; 2026-12-28 audit completed & Free quotas updated in code for New Year deploy: `180` shared predicts / `15` practice games / `10` Game Plans per week; remove `team_pro` alias on 2027-01-01)
- [ ] **Section 22:** Draft Replay & Turn-by-Turn Review Overhaul (Chess.com-style move grades, clear Blue/Red win-rate framing, Top-3 alternatives with reasons, 18-step timeline, What-If branching)
- [ ] **Section 23:** Revenue & Monetization Strategy Roadmap (2026-12-28 Full-Stack Audit — New Year Free-Quota Update staged in code, Zero-Friction Phase 1, Creator Affiliates Phase 2, LINE OA & TW/VN Phase 3; Commercial Excel/CSV Sales parked in Future Backlog)

---

## 1. Tier Matrix & Feature Packaging [x]

Production remains focused on the **Draft Board** (`VITE_DRAFT_ONLY=true`; Meta Tier List, MetaLab, and Combat Lab stay dev-only unless explicitly opened later).

| Capability | Guest (Not Logged In) | Free (Registered) | Pro | Duo | Business (`business`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Manual Draft Board (Single Game)** | Allowed | Allowed | Allowed | Allowed | Allowed |
| **Assistant Predictions (`/predict`)** | Allowed | Allowed | Allowed | Allowed per member | Allowed per member |
| **Interactive Draft Comparison** | — | — | Included | Included per member | Included per member |
| **Hero Pools (Auto-Sync by Team Name)** | — | **2 personal/team pools** | **50 personal pools** | **50 personal pools per member** | **50 personal + 50 shared team pools** |
| **Scrim Analytics (Planned)** | — | — | Personal (500 games) | Personal (500 games per member) | Personal + Team (500 games) |
| **Screenshot Draft Import (Planned)** | — | — | Included | Included per member | Included per member |
| **Global Ban (Bo3 / Bo5 / Bo7)** | Allowed | Allowed | Allowed | Allowed per member | Allowed per member |
| **Saved Draft History** | **3 games per browser** | **21 games per account** | **500 games per account** | **500 personal games per member** | **500 personal games per member + 500 shared games per team** |
| **Cloud Sync (`/draft/session`)** | Browser storage only | Synced across devices | Synced across devices | Synced across devices | Synced across devices |
| **Team Membership** | — | — | — | **Up to 2 accounts, including the owner** | **Up to 5 accounts, including the owner** |
| **Signed-In Sessions** | — | 2 per account | Multiple devices | Multiple devices per member | Multiple devices per member |
| **Simultaneous Pro Use** | — | — | **2 active sessions per account** | **2 active sessions per member account** | **2 active sessions per member account** |

### Prepaid Pass Pricing

| Tier | 7-day entry | 30-day pass | 90-day pass | Savings versus three 30-day passes | Price status |
| :--- | ---: | ---: | ---: | ---: | :--- |
| **Pro** | 19 THB | 59 THB | 139 THB | 38 THB (21.5%) | Confirmed |
| **Duo** | — | 109 THB | 259 THB | 68 THB (20.8%) | Sandbox proposal |
| **Business (`business`)** | — | 239 THB | 569 THB | 148 THB (20.6%) | Confirmed |

The 90-day passes target about 20% savings and use prices ending in 9. Both durations include the same tier benefits. After the pass expires, the user can renew with another one-time payment.

The 30-day Business price is designed for four or five active members. Four individual Pro passes cost 236 THB. Business includes shared history at 239 THB, and with all five seats filled it costs 47.80 THB per member.

---

## 2. Upgrade, Renewal & Edge-Case Rules [x]

1. **Same-Tier Renewal:** The profile offers another pass once the current pass expires. The server blocks both 30- and 90-day purchases of the current tier while it is active. The next term starts when payment is confirmed.
2. **Pro -> Business Upgrade:** Converts remaining full Pro days at a 1/3 ratio (`remaining_days // 3`) and adds the purchased Business duration (30 or 90 days) from `now` as `business`.
3. **Business -> Pro Downgrade Guard:** Blocks purchases of 30- and 90-day Pro passes while `business` is active so the owner retains team access through the end of the paid term.
4. The **Draft History Capacity** applies across all series within each history. When a history is full, users can keep drafting with the Assistant and can save another game after deleting an entry from that history. Preserve existing history if a plan change puts an account over its limit.
5. **Guest history** stays in the current browser (up to 3 games — enough for one full Bo3 series). **Free and paid accounts** sync their personal history across devices via `/draft/session` (up to 7 games for Free, 500 games for paid plans).

During Sandbox testing, accounts can buy Duo after their current paid pass expires. Duo owners can choose a different paid plan after expiry. Confirm early transition and credit rules before offering such transitions. Active group members receive paid access through the owner, and their existing personal pass continues on its original schedule.

---

## 3. Duo and Business Membership & Shared History [x]

1. The owner pays once for the group and occupies one member slot. Duo owners can invite one other account so both receive full personal Pro entitlements (500 personal games, 50 personal Hero Pools, personal Scrim Analytics). Business owners can invite up to four other accounts and unlock shared Team History + shared Team Hero Pools. Owners invite by username and manage removals. Each invitee accepts from their own account.
2. Personal History is private to each account and holds up to 500 games per member. Business additionally includes Shared Team History (500 games total for the group, visible to active members).
3. A Business member can use **Copy to Team History** on a saved personal game. A successful copy uses one slot in Team History and leaves the original in Personal History. If Team History is full, the copy is blocked and the original remains available.
4. If a member leaves or is removed, access to Team History (Business) and group-granted Pro entitlements ends. Their personal drafts remain available under the account's current plan, including the originals of games they copied to the team.

---

## 4. Simultaneous Pro Use [ ]

1. Pro subscribers and members of Duo or Business can stay signed in on multiple devices. A session occupies one of the account's two slots while it is actively using paid drafting features. Tabs that share the same signed-in session share a slot. Only user-initiated paid drafting activity renews the slot.
2. When both slots are occupied, a third session can sign in and receives a message when it tries to use a paid drafting feature. The two active sessions continue their drafts. The third session can retry once a slot is available.
3. A slot becomes available when the user stops active use on another device or when that session's inactivity timeout expires. The device can stay signed in. Five minutes is the initial timeout proposed for testing.

---

## 5. Payment via Stripe PromptPay (Thailand Market) [x]

1. **One-Time Checkout:** A signed-in user selects an eligible tier and a 30- or 90-day prepaid term. MiniDraft creates an order tied to the account and the server-side package price in THB. Hosted Stripe Checkout displays the order's PromptPay QR. [Stripe PromptPay](https://docs.stripe.com/payments/promptpay)
2. **Automatic Activation:** MiniDraft verifies the Stripe webhook signature and confirms the payment status, amount, currency, and order before granting access. Record the Stripe payment ID and extend access in the same database transaction. A unique payment ID prevents duplicate extensions when confirmation is delivered again. Activation works even if the customer closes Checkout after paying. [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment)
3. **Payment Status & Support:** Show order status and the new expiration date in MiniDraft. Handle exceptions in admin support. The `server/rov-cli/src/subscription.rs` CLI inspects orders, grants or revokes passes, and settles an order that Stripe reports as paid. It runs inside the app container.

### Local Stripe Sandbox

The profile page shows test Checkout in development when `STRIPE_SECRET_KEY` contains a Stripe Sandbox key and `STRIPE_WEBHOOK_SECRET` contains the local Stripe CLI signing secret. Keep both values in the ignored server-side `.env`. Production continues to offer open access.

With the local API running on port 8000, forward Sandbox events to it with the Stripe CLI. Use the same sandbox as the API key and restart `rov-server` after setting the signing secret.

```powershell
stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired --forward-to http://127.0.0.1:8000/billing/webhook
```

Sign in and open **Profile → Plan and payments → View plans** to open `#plans`. The page shows eligible Pro, Duo, and Business cards with a shared 30-day or 90-day selector, the one-time total in THB, and the savings for a 90-day pass. After simulating payment in Stripe Checkout, return to Profile to check the current pass, expiry, and recent orders. An active Pro pass offers the Business upgrade. Active Duo and Business passes offer another purchase after expiry.

The Sandbox stores orders in `billing_orders` and test entitlements in `billing_passes`. Duo and Business owners can invite accounts from **Profile → Manage team**. Invitees accept in their own Profile. Group members select **Team History** in Draft Board History to save a new draft or browse the team's games, and can copy existing games from **Personal History**. The current Sandbox still uses a 10-game Guest browser limit, a synced 50-game Free history, and separate 500-game limits for paid personal and group histories. The 3-game Guest browser limit and synced 7-game Free limit are planned, along with concurrent active-use limits.

---

## 6. Planned Implementation Touchpoints

1. **`server/rov-server/src/config.rs`** will expose `ROV_MAX_USERS` for the account limit and reuse the existing Stripe environment settings for Sandbox testing.
2. **`server/rov-db/`**:
   - Build feature entitlements on the existing `billing_passes` and `billing_orders` records.
   - Preserve the existing exclusion for users with billing history during stale-account pruning.
   - Reuse the Sandbox `team_invites`, `team_memberships`, and `team_history` tables. Enforce the two-account Duo and five-account Business limits when invitations are accepted.
   - Keep the Free sign-in session limit. Track active Pro usage separately from sign-in sessions and acquire usage slots atomically per account.
   - Enforce history capacity and purchase updates atomically.
   - Store per-account and shared-group Hero Pools keyed by normalized team name and the 5 RoV lanes.
3. **`server/rov-server/src/routes/billing.rs`**: Confirm Duo prices and any early plan transition rules before live rollout.
4. **`server/rov-server/src/schemas/` & `server/rov-server/src/lib.rs`**:
   - Extend `AuthUserSchema` with plan and expiry fields.
   - Keep `/draft/session` available to every signed-in tier and enforce per-tier personal history limits on synced saves (7 games for Free, 500 games for paid plans).
   - Check plan access for paid features such as team membership, Team History, and planned draft comparison. Require current membership for every Team History request and enforce shared capacity on saves and copies.
   - Require an available active-use slot when a paid drafting feature is used. Return a distinct response when both slots are occupied so the client can prompt the user to retry.
   - Reuse the Sandbox endpoints for invitations, memberships, shared history, Checkout, order status, and signed Stripe webhooks.
   - Add Hero Pool CRUD endpoints (personal and shared team pools) and accept optional ally/enemy pool hero hints in `/predict`.
   - Add a bounded, in-memory Screenshot Draft Import endpoint (size/type validated, no image persistence) and Scrim Analytics aggregation over Personal / Team History.
5. **`src/frontend/src/`**:
   - Show the plan and saved game usage. Use the existing plans page for price selection and Profile for payment status and expiry.
   - Keep Global Ban drafting available to all tiers, bounded by each tier's saved draft history capacity (3 browser games for Guest — enough for one full Bo3 series, and 7 synced games for Free — enough for one full Bo7 series).
   - Store up to 3 Guest games in the current browser and sync up to 7 Free games per account across devices. Show history usage and block new saves at capacity so users can choose which games to delete.
   - Reuse the Sandbox team controls, save destination selector, copy action, and history usage totals. Add the message for a third active session during the active-use rollout.
   - Use the Assistant toggle described in Section 8. At the Guest history limit, offer sign-in to unlock the Free 7-game limit and cross-device sync.
   - Add Hero Pool management (5 lanes per team), team-name autocomplete, automatic pool sync when Team A / Team B names match a saved team (following side swaps), AI filter/highlight integration, and remaining-pool counters during Global Ban series.
   - Add a Scrim Analytics view (overall/side/game-number win rates, hero pick/ban/win stats, opponent breakdown) and a Screenshot Draft Import review modal with confidence highlights and 1-click Top-3 slot correction.
6. **Tests & Rollout**:
   - Verify the 3-game Guest browser limit, synced 7-game Free and 500-game paid limits, and cross-device sync for signed-in accounts. Verify that new saves at capacity are blocked and existing games are preserved.
   - Verify that Guest and Free can continue drafting with the Assistant when their histories are full.
   - In Stripe test mode, verify the exact price and currency, duplicate webhook delivery, payment with the return page closed, blocking a repeat purchase while the same tier is active, purchases after expiry, and Pro-to-Business day conversion.
   - Verify Duo and Business invitations and member limits, independent history quotas, copy behavior at capacity, and loss of shared access when a member leaves or is removed.
   - Verify that idle sign-ins leave Pro usage slots available, a third active session leaves the first two running, and an expired slot allows a retry.
   - Verify that Assistant starts on for every tier. Turning it off should hide suggestions and estimates and leave manual drafting available.
   - Verify team-name auto-sync (case-insensitive), pool transfer on side swaps, Global Ban remaining-pool counts, and shared-pool access revocation when a group member leaves or is removed.
   - Verify Scrim Analytics calculations on Personal and Team History, Screenshot Draft Import file/size bounds and in-memory cleanup, and multi-aspect-ratio (iPhone/Android/iPad) ban/pick slot detection accuracy.

---

## 7. Draft History JSON Export & Import [x]

Add an **Export** button to Draft History so users can download their saved games as a `.json` file before deleting entries to free up space.

---

## 8. Draft Board Assistant [x]

Add the **Assistant** toggle from Draft vs AI to the Draft Board. Reuse its localized label and toggle design.

- Start with Assistant on for every tier. Assistant use has no turn allowance. History capacity applies to saved games.
- When Assistant is on, show ranked Pick/Ban suggestions, lane highlights, and the live estimated win chance.
- When Assistant is off, show draft progress, hide its recommendations and estimates, and skip background `/predict` calls for Assistant.

---

## 9. Interactive Draft Comparison [ ] (Shelved)

Free, Pro, Duo, and Business use the same draft recommendation model. Pro, Duo, and Business get a separate, on-demand tool for comparing two candidate picks side by side.

Built on 2026-12-14 as `POST /draft/compare` (`draft_compare.py`) and `DraftCompareModal.tsx`, opened with the "Compare 2 picks" button in the Assistant; **shelved on 2026-12-15** to `archive/draft-compare-2026-12-15/` while Tier List and core flows ship. One pick is called better only when it leads by at least 3 points after both the likely and the worst response, because the value head calls the winner right in under 60% of games.

### First Release

1. Let the player select two legal picks from the current draft and evaluate the possible responses to each on demand.
2. Follow the actual draft order through the opponent's next pick turn and the player's reply. For example, after a candidate blue first pick (B1), evaluate both red picks (R1–R2) and both blue replies (B2–B3).
3. For each candidate, show a likely opponent response, the most threatening response among the branches searched, and a legal reply the player can use. Explain the practical difference between the candidates, such as whether the opponent can take the preferred initiator and which roam pick remains available.

### Follow-up Improvements (included)

- Let the player replace the predicted opponent picks with legal picks to check a known opponent preference.
- For Global Ban series such as Bo5, show which heroes remain available to the player's team in the next game if they commit to either candidate.

---

## 10. Hero Pools & Team-Name Auto-Sync [x]

Pro, Duo, and Business share the same Hero Pool capabilities so solo coaches, duo partners, and full rosters get identical drafting depth.

1. **Team-Name Binding & Auto-Sync:** Users create and save Hero Pools by team name, organized across the 5 RoV lanes (`DS`, `Jungle`, `Mid`, `Dragon`, `Roam`). When entering or editing Team A or Team B names in `+ New Series` or on the Draft Board, an exact case-insensitive match automatically syncs that team's saved Hero Pool to that side (with autocomplete suggestions for saved teams). Swapping sides (`Blue <-> Red`) automatically transfers each team's Hero Pool along with its team name, matching Global Ban behavior.
2. **AI & Global Ban Integration:**
   - **Ally Pool (Pick Turns):** Supports **Filter mode** (restricting AI recommendations to heroes in the team's pool for remaining open lanes) and **Highlight mode** (showing standard meta recommendations with `POOL` badges so coaches can compare meta picks against comfort picks).
   - **Enemy Pool (Ban Turns & Scouting):** Syncing an opponent's saved team pool flags high-priority opponent signature picks during Ban phases and informs Interactive Draft Comparison.
   - **Global Ban Pool Tracker:** Displays the number of remaining unbanned pool heroes per lane across Bo3 / Bo5 / Bo7 games so teams can spot shallow lanes before pool exhaustion.
3. **Personal vs. Shared Team Pools:** Pro, Duo, and Business can store up to **50 personal/opponent team pools** per account. Business additionally supports up to **50 Shared Team Pools** visible and editable by active group members (following the same membership and access-revocation rules as Team History). Free accounts are limited to **1 own-team pool** (no opponent scouting pools).

---

## 11. Scrim Analytics & Scouting Report PDF [x]

1. **Zero-Friction Calculation:** Computes actionable team and individual analytics directly from saved draft records (`bluePicks`, `redPicks`, `blueBans`, `redBans`, `winner`, `pickLanes`, `gameNumber`, `seriesName`) with no external game-client integration required.
2. **Core Metrics & Filters:** Overall win rate, Blue vs. Red side win rate, Game 1–7 performance, most-picked heroes and per-lane win rates, most-banned heroes (by and against the team), lowest-win-rate enemy matchups, and opponent/series filters.
3. **Tier Scope:** Pro and Duo analyze Personal History (up to 500 games per member). Business analyzes both Personal History and Shared Team History (up to 500 games). Live multi-user scrim rooms are intentionally excluded because RoV drafts occur inside the mobile game client.

---

## 12. Screenshot Draft Import [ ]

1. **Automated Extraction at Zero Marginal Cost:** Lets coaches and players upload an in-game RoV Ban/Pick draft screenshot after a match so the server extracts all 8 Bans and 10 Picks in 1–2 seconds using local CPU computer vision matched against the 130 canonical hero icons (`src/frontend/public/avatars/`).
2. **Target Screen & Aspect-Ratio Tolerance:** Targets the in-game Ban/Pick screen (which renders default non-skin hero portraits and includes all 8 Bans + 10 Picks) rather than the skin-heavy Loading screen, using dynamic frame localization across Android, iPhone, and iPad aspect ratios.
3. **Human-in-the-Loop Review & Privacy:** Displays detected slots with confidence scores, highlights low-confidence slots with 1-click Top-3 candidate swaps before saving to Personal/Team History or Global Ban, enforces strict file-size/type limits, and discards uploaded images immediately in memory without persisting them to disk. (An optional 1–2 trial imports for Free may be tested at launch.)

---

## 13. Future Product & Growth Backlog (2026-11-27)

Selected from the post-launch data review of `minidraft.app` (1,082 users, 60%+ mobile visits, 2x Practice completions vs standard Draft Board, and 0 active team invite/pool sharing so far):

### Quick Wins & Growth
- [x] **Mobile PWA:** Add web app manifest, home-screen install prompt, icons, and offline-shell caching for the 60%+ mobile audience.
- [x] **Shareable Draft Image / Match Card:** *(done: `src/frontend/src/utils/draftShareCard.ts`)* 1-click PNG export of the completed 18-slot draft board, estimated win rate, and subtle `minidraft.app` watermark to drive organic discovery when shared in Discord, LINE, Facebook, or TikTok.
- [x] **Series Share Card (development):** Export up to seven saved games from Personal or Team Draft History as one PNG with per-game sides, drafts, and results. Team History exports hide identifying names by default.
- [ ] **Shareable Draft vs AI Score / Grade Card:** 1-click PNG summary card showing Draft vs AI grade/win-rate score with subtle MiniDraft attribution to turn high Practice-mode engagement (>2x Draft Board completions) into a social sharing loop.
- [x] **In-App Updates & Direct Message Inbox (dev):** The desktop bell and mobile menu show unread messages without opening Feedback at startup. The inbox loads once per active account or guest session and shows the latest 30 visible messages. Guests see broadcasts and keep read state in their browser. Members also receive private messages and sync read state across devices. The admin dashboard sends broadcasts or messages by username, lists recent sends, and replies to member feedback with a quote and reply status. The backend serves `GET /inbox`, `POST /inbox/read`, and owner-only `GET` and `POST /admin/inbox/messages`.
- [x] **Automated System Notifications (dev):** The inbox receives a private confirmation when PromptPay settles, a notice when a new team invite is created, and one reminder per pass expiry when the feed loads within 72 hours of expiry. The Free Pro promo follows the same reminder rule.
- [x] **Public SEO Meta & Counter-Pick Pages (dev):** Server-rendered `/meta` (tier list by lane) and `/counter/{slug}` for all 130 heroes, with a generated `/sitemap.xml`. Counters, good matchups and allies are ranked by real pro results since 2025 and show raw win counts. Pages with too little data stay reachable but carry `noindex` and stay out of the sitemap (82 of 130 are indexable now); they join automatically when the data passes the threshold. `/meta` shows tiers only, not the full rate table. After the deploy, submit the sitemap in Google Search Console.
- [x] **Business Setup Steps:** The owner of a Business team sees three steps on the profile page (invite teammates, set up the team Hero Pool, add the first game to Team History). They are ticked from server data, can be hidden, and go away when all are done.
- [ ] **1-Click Demo / Interactive Onboarding Tour:** Guided 3-step walkthrough for first-time visitors covering AI recommendations, saving games, and Scrim Analytics.
- [ ] **Referral Program:** Invite friends via referral links to grant +7 free Pro days to both the referrer and invitee upon signup/verification.

### Draft Intelligence & Coach Analytics
- [x] **Live Ranked Pick Assistant (live at `/rank`):** The `/rank` playmat displays three recommended hero cards above two rows with fixed lane slots. The player's chosen lane is reserved in the allied row. The preview reuses saved Hero Pools and supports local comfort picks by lane.
  - **Inputs:** Choose the lane you plan to play and enter up to five opponents and four allies already picked, in any order. Three options appear as soon as a lane is selected. Ally picks can surface combinations or help fill missing damage or engage. Both 6-ban and 10-ban lobbies can use the flow with zero ban entries.
  - **First and early picks:** Prioritize heroes with few unfavorable matchups and low risk of being heavily countered by plausible picks that the opponent can still make. With zero known opponents, rank entirely on early-pick safety for the selected lane.
  - **Later and last picks:** As more opponents are entered, give their known matchups more weight and recommend heroes that can handle the revealed lineup. Consider plausible lane assignments for flex picks. With all five opponents known, evaluate the full opposing lineup. Exclude entered enemy heroes from the recommendations.
  - **Unavailable hero:** Let the player tap a suggested hero to hide it for the current match if it was banned or picked. Surface the next option immediately.
  - **Recommendation details:** Show one short reason per hero, such as a safe early pick or a favorable matchup against a revealed opponent.
  - **Mobile test target:** Aim for about five seconds on the same phone, measured from switching out of RoV through reading the advice, returning to the game, and locking the pick. A physical-phone test remains pending. Measure zero, partial, and full entry separately. The previous full 10-ban prototype backup (`docs/archive/ranked_10_ban_mode/RANKED_MODE_BACKUP.md`) was removed from HEAD and remains in git history.
- [ ] **Ranked Pre-Queue Cheat Sheet:** Generate a personalized pre-queue cheat sheet with lane defaults, backup heroes, and matchups from the player's saved comfort picks (the open follow-up of the Ranked Pick Assistant).
- [x] **Post-Draft Game Plan, Phase 1:** When all 18 steps are filled, the hero grid stays and two tabs appear above it, "Heroes" and "Game Plan", next to "Save game". The Game Plan opens only when the user picks its tab and shows tempo by phase, lane-by-lane edges and things to watch out for, with separate Blue and Red views. A new game, or editing a slot, returns to the hero grid (`useDraftBoardSeries.ts`, `DraftGamePlanPanel.tsx`). Free for every tier.
- [x] ~~**Optional Pro Coach Brief, Phase 2 (dev):**~~ Removed on 2026-12-17: the UI stopped calling it, and the route, quota tables and Gemini settings are gone from the server.
- [ ] **Team Comp Radar / Win Condition Bar:** Side-by-side indicators on the Draft Board for early/mid/late power curve, engage, waveclear, physical vs magic damage split, and CC density.
- [ ] **Ban Priority & "If We Don't Pick Now" Alert:** Warn when high-contest or flex heroes are likely to be stolen in the opponent's immediate next turn.
- [ ] **Opponent Scouting Profile:** Automated per-opponent scouting summary built from saved scrim records (favorite B1 openings, frequent bans, and matchup weaknesses).
- [ ] **Compare Two Series / Patch Comparison:** Side-by-side comparison across two series ranges, before/after patch windows, or team stats vs pro-league benchmarks.
- [ ] **Export / Import CSV & Google Sheets Sync:** Spreadsheet-friendly CSV export/import and Google Sheets workflow support for coaches maintaining existing scrim sheets.

### Realtime & Ecosystem
- [ ] **Live Co-Draft Room (2–5 Users Realtime):** Shared WebSocket draft room where coach and players (or two scrimming coaches) see live picks/bans together.
- [ ] **OBS / Streamer Broadcast Overlay:** Transparent browser-source overlay URL displaying live MiniDraft picks/bans with corner `minidraft.app` attribution for amateur, university, and community tournament streams as a zero-ad-spend discovery loop.
- [ ] **Discord Bot Integration:** Slash commands (`/draft`, `/counter`, `/meta`) and automatic post-match scrim summary embeds pushed to team Discord channels.

### Planned — On Hold (Pending UX / Data Blockers)
- [ ] **Auto-Import Draft from In-Game Screenshot (OCR/Vision):** Auto-extract all 8 bans + 10 picks into saved scrim history. *Blocker: collecting in-game Ban/Pick screenshots across device aspect ratios.* Ref: Section 12 (the archived patch `docs/archive/screenshot_draft_import/SCREENSHOT_IMPORT_BACKUP.md` was removed from HEAD and remains in git history).

---

## 14. Vietnam (AOG / Liên Quân Mobile) & Taiwan (GCS / 傳說對決) Expansion [ ]

1. **Strategic Rationale:** MiniDraft's pro match archive and GNN-Transformer model already cover **AOG (Vietnam)** and **GCS (Taiwan)** drafts, allowing international expansion within the same core domain without learning or rebuilding pipelines for a separate MOBA title.
2. **Payment Phase 1 — International Stripe Checkout (`server/rov-server/src/routes/billing.rs`, `src/frontend/`):**
   - Enable `card` (Visa, Mastercard, JCB) and express wallets (Apple Pay / Google Pay) alongside `promptpay` in `checkout_session()`.
   - Support international pricing/currencies (e.g., `usd` / `twd` or Stripe Adaptive Pricing alongside `thb`) and relax the strict `currency == "thb"` and `payment_method_types == ["promptpay"]` assertions in `apply_checkout_result()`.
   - **Target Fit:** Covers **Taiwan (GCS)** B2C and team purchases immediately (high card and Apple/Google Pay adoption) as well as **Vietnam (AOG)** coaches/managers with international cards.
3. **Payment Phase 2 — Vietnam Local-Payment Bridge & Cross-Border Tax:**
   - Because general Vietnamese players rely heavily on local bank transfers and wallets (VietQR / Napas, MoMo, ZaloPay) rather than international cards, introduce redeemable **Pass Codes / Reseller Keys** (reusing `BillingPass.source = "manual"` in `server/rov-server/src/routes/billing.rs`) as a low-friction bridge before committing to a cross-border payment aggregator (e.g., 2C2P or Xendit).
   - Evaluate a **Merchant of Record (MoR)** such as Paddle or Lemon Squeezy if cross-border digital VAT/GST compliance (e.g., Taiwan e-service VAT thresholds) grows beyond direct Stripe Checkout management.
4. **Localization & Server Display Aliases (`src/frontend/src/i18n/language.ts`, display mapping):**
   - Extend `Language` in `src/frontend/src/i18n/language.ts` from `"th" | "en"` to support `"vi"` (Vietnamese) and `"zh-TW"` (Traditional Chinese).
   - Add a frontend-only display-name mapping layer per locale for heroes, items, and skills (e.g., mapping canonical Thai server names such as `Mortos`, `Celica`, `Riktor` to regional server equivalents like `Arthur`, `Brunhilda`, `Richter` plus localized Chinese/Vietnamese names) while keeping all backend, database, and ML model canonical IDs unchanged.

---

## 15. Automated Pro VOD Telemetry & Macro Extraction [ ]

1. **Strategic Rationale:** Because RoV does not provide a public match-timeline API, in-game macro signals (early gold leads, jungle clear speed, `2:00` Dragon vs. Dark Slayer choices, and rotation heatmaps) must be extracted automatically from broadcast VODs rather than logged manually. This replaces match-duration proxies (`<13m`, `13–18m`, `>=18m`) with true minute-by-minute game state telemetry.
2. **Phase 1 — Top Scoreboard OCR & Replay Filtering (Zero Bounding-Box Training):**
   - Crop fixed spectator HUD coordinates (`Top Scoreboard` for game clock, Blue/Red team gold, kills, and tower counts; `Sidebars` for alive/dead status and Ultimate readiness).
   - Enforce a monotonic game-clock check via OCR to filter out broadcast replays, pauses, and caster/player cutaways where the minimap disappears or timestamps jump backward.
   - Generate empirical **Gold Lead Curves (`2:00`, `4:00`, `8:00`, `12:00`, `15:00`)** and First Blood / First Tower timing stats to refine `configs/macro_knowledge.json` (`early_wr`, `mid_wr`, `late_wr`).
3. **Phase 2 — Early Minimap Tracking (`0:00–2:30`) via Draft-Constrained Matching:**
   - Extend the OpenCV minimap tracker (`scripts/extract_minimap_rotations.py`) by matching detected minimap icons against the 130 portraits in `src/frontend/public/avatars/`, constrained strictly to the 10 known drafted heroes of that match (and excluding `DEAD` heroes from sidebar checks, leaving at most 5 active candidates per side).
   - Prioritize `0:00–2:30` when heroes are largely separated to capture opening jungle buff choices, Lv.4 clear completion times, early mid/roam rotations, and `2:00` Dragon vs. Dark Slayer openings without heavy icon overlap.
4. **Phase 3 — Synthetic Minimap Dataset & Full-Game Overlap Detection:**
   - To separate overlapping hero icons during mid/late teamfights without manual bounding-box labeling, generate synthetic training frames by compositing circular hero portraits (`src/frontend/public/avatars/`) with Blue/Red rings, 2–5x icon overlaps, and broadcast compression noise onto blank minimap backgrounds.
   - Train a lightweight object detector (e.g., YOLOv8n / YOLOv11n) combined with draft/sidebar candidate filtering and objective-banner OCR to extract full-game rotation heatmaps, split-push pressure, and `8:00` Infinite Slayer / `15:00` God Slayer setups.

---

## 16. Next SOTA Model Retrain Checklist (Completed 2026-12-09) [x]

1. **Recency Decay Half-Life Ablation (`src/ml/train_sota_model.py`):**
   - A full pro competitive split in 2026 lasts **64–71 days** (RPL Summer/Winter `64d`, GCS `64–70d`, AOG `70–71d`, APL `31d`), so half a split is **32–35 days**.
   - **Completed (Job 88409 + Release-Masked Retrain):** Added `--ablate-half-life 45 60 90`, `--refit-full`, and `src/ml/hero_releases.py` release-date masking. Stage-1 chronological 85/15 validation selected **`60d` half-life** (`Val Loss = 2.75513`, `Gap = +0.17291`, `Top-1 = 24.97%`, `Top-5 = 63.34%`, `WinAcc = 57.04%`, `TermBrier = 0.2393`), and Stage-2 refit trained across 100% of `3,570` games (`6` epochs through `December 6, 2026`).
2. **Recency-Weighted `lane_probs` & Flex Priors:**
   - **Completed:** Stage-2 full refit computed `lane_probs` with the winning `60d` recency decay across all `3,570` games and exported them into `models/sota_draft_gnn_transformer.meta.npz`.

---

## 17. Monetization & Conversion Optimization Backlog (2026-12-08 Audit) [ ]

> **Baseline Context (2026-12-08 Admin DB & PostHog Audit, excluding owner accounts):** 1,280 external users (`579` MAU / `218` WAU), `68%` mobile/tablet traffic, `22.4%` pricing-survey willingness (`124 / 553`), `2` paid external orders (`628 THB` total), `5` closed/unpaid checkouts (`2` closed after claiming/holding the Free Pro promo and `3` closed without paying -> `40%` paid conversion among non-promo checkouts), `7.4%` monthly `tab_plans` reach (`58 / 785`), and `62` active users whose Free Pro promo expired on `2026-12-07`.

> **Update (2026-12-18 10:12, admin reports on an online copy of the live DB, excluding the three owner accounts):**
> - **Members:** `1,392` (up from `1,280`).
> - **Paid:** `10` paid orders from `10` users, `900 THB` in total; `569 THB` of it is one order from `2025-11-25`, so December brought about `330 THB`. `8` paid passes are active (`7` Pro, `1` Business).
> - **30-day funnel:** `2,591` devices -> `839` active members -> `19` checkout users -> `10` paid; `255` Plans views.
> - **Expired Free Pro promo:** `128` users; `38` came back after expiry, `27` were active in the last 7 days, `3` paid, `24` are win-back targets.
> - **What the numbers say:**
>   1. The `19 THB` 7-day pass is what sells: a `19 THB` order arrived almost every day since 2026-12-10.
>   2. Plans views halved: `47` in the last 7 days against `104` the week before (`22`–`26` a day on 2026-12-09..10, `5`–`11` a day since). The 2026-12-09..10 peak most likely came from the win-back message sent on 2026-12-09; since then views are back to the earlier `5`–`17` a day. Upgrade links already exist in Ranked (locked cards), full history, Hero Pool limits, the Draft vs AI quota and the Scrim Analytics sample; the finished Draft Board has none.
>   3. Daily devices are flat at about `66`–`90`; sign-ups slowed from `11`–`19` a day to `8`–`9` in the last three days.
>   4. Ranked (`/rank`) is the second most used page after the Draft Board: `135` devices and `333` games in 7 days, so it can carry a paywall.
> - The mobile share (`68%`) is from PostHog and was not re-measured. The last 7 days include the unfinished 2026-12-18.

1. **Promo Win-Back & Abandoned-Checkout Inbox Campaign:**
   - Send targeted in-app Inbox outreach to active post-promo users (`27` active in the last 7 days and `24` win-back targets as of 2026-12-18; `62` on 2026-12-08) and users with closed/unpaid PromptPay checkouts, highlighting newly locked Pro benefits and a direct renewal CTA.
2. **[x] Entry-Level Pass (`Pro 7-day = 19 THB`) & Stripe Checkout UX (local):**
   - Added a low-friction 7-day Pro entry pass (`19 THB`) alongside 30-day (`59 THB`) and 90-day (`139 THB`) passes to lower first-payment resistance for mobile and student players.
   - Polished Stripe PromptPay Checkout with `locale: "th"` and automatic `customer_email` prefill for OAuth accounts (while keeping manual email input for username/password accounts without a stored email).
3. **Core-Loop Soft Paywalls & Contextual Upgrade Triggers:**
   - Align paid value metrics with the highest-engagement loops rather than low-usage storage caps:
     - **[x] Ranked Helper (`/rank`) Pro Packaging (live, `server/rov-server/src/routes/predict.rs`):** Free accounts see the top 3 hero names without power curves, counter items or per-enemy matchups; the picks past the top 3 are locked cards that open an upgrade toast linking to Plans; free accounts keep 5 comfort picks per lane (Pro 10) and 2 hidden heroes before results lock. Still open: a daily free game allowance (e.g., 3–5 games/day).
     - **Draft Board & Draft vs AI Soft Paywalls:** Free keeps Top-3 AI recommendations and overall win probability; Pro unlocks Top 5–10 recommendations, Opponent Forecast and Practice Review error analysis. The current Draft Board uses count-based limits: Free gets 360 distinct active suggestions per Bangkok week and 20 full Game Plans; guests get 36 suggestions per day per client (270 per IP), shared with practice. Free practice gets 20 counted suggestions per game started plus 20 weekly slack. Pro, Duo and Business are unlimited.
     - **Contextual Upgrade Modals:** Trigger inline blurred-preview upgrade prompts directly when Free users tap locked high-intent features instead of relying on passive `#plans` navigation.
4. **Counter-Item & Lv.4/10/15 Matchup Cheat Sheet (Pro):**
   - Surface existing Combat Engine datasets (`data/counter_item_flips.csv` — 235 single-item 1v1 reversals; `data/mechanical_matchups_130x130.csv` — 16,770 Lv.4/10/15 matchups) as concise 3-second readable cards inside Ranked Helper (`/rank`) and Post-Draft Game Plan, directly addressing paying Business customer feedback (*"tell us how to play the matchup"*).

---

## 18. Reworked-Hero Meta Reset (Planned 2026-12-09) [ ]

> **Problem:** A full kit rework behaves like a new release: pre-rework games describe a different kit, so the model and Ranked Helper learn "pros skip this hero" from the old version. Unlike a new hero, the rework date cannot be inferred from the archive (the hero already has games), and pre-rework picks/bans must be dropped from the numerator too, not only the denominator.

1. **Evidence (2026-12-09 local scan):**
   - `data/hero_patch_history.json` (363 Garena TW changes, 101 heroes, fetched 2026-11-17) labels exactly one full rework: **Preyta**, all four skills marked `Hero Rework`, dated `2026-09-24` (`Beta 55`). Hayate's `Piercing rework` (2026-10-30) is a single-skill tweak, not a kit rework.
   - Preyta in `data/matches_draft_full.json`: 4 appearances in 2024–2025 (last `2025-07-13`), silent for 418 days, 1 AOG game on `2026-09-04` (likely the old kit), then 25 appearances across RPL/AOG/GCS on `2026-10-01..11`.
   - Dormant-then-surge scan (silent >= 180 days, then >= 8 appearances within 90 days): Annette, Astrid, D'Arcy, Ilumia, Preyta, Rourke, Thorne, Wisp, Xeniel. Only Preyta has rework patch notes; **D'Arcy** (silent 733 days, back `2026-09-03`, damage/cooldown buffs `2026-08-27` and a new effect `2026-09-24`) and **Rourke** (silent 309 days, back `2026-09-06`, no patch entries) are candidates pending owner confirmation. The rest look like meta shifts.
2. **Design (pending approval):**
   - `src/ml/hero_releases.py`: add `HERO_REWORKS` — auto from `hero_patch_history.json` entries whose field starts with `Hero Rework`, plus owner-confirmed manual entries (`name -> YYYY-MM-DD`). Never infer a rework from the dormancy pattern alone; use it only as a warning report.
   - `src/ml/train_sota_model.py`: mask a reworked hero in games before its rework date (same as unreleased heroes); compute its pick/ban/presence/win-rate features from post-rework games only (numerator and denominator), with the existing `NEW_HERO_MIN_ELIGIBLE_SHARE` floor.
   - `src/ml/build_draft_stats.py` / `server/rov-core/src/ranked/`: `eligible_presence_pct` for reworked heroes counts post-rework games only and shrinks toward the hero's lane average presence, not its old-kit archive presence.
   - Skills and mechanical matchups need no change: `data/hero_skills_full.json` already reflects the current kit from owner in-game screenshots.
   - Ordinary buffs/nerfs stay on the recency half-life; only kit-changing reworks belong in `HERO_REWORKS`.
3. **Open Questions for the Owner:**
   - Preyta's effective date: `2026-09-24` (Beta 55 notice) vs. live-server date (pro play suggests ~`2026-10-01`). Either choice masks the `2026-09-04` old-kit game.
   - Should D'Arcy and/or Rourke count as reworks, and with which live dates?
4. **After Implementation:** add tests (Preyta masked before the rework date, old-kit appearances excluded from its features), rebuild `data/hero_draft_stats.csv`, retrain on ERAWAN, export ONNX, regenerate golden snapshots, and re-quote metrics from the selector.

---

## 19. Move the Backend to Rust (Noted 2026-12-12, Done 2026-12-16) [x]

> [!NOTE]
> **Done 2026-12-16:** the whole backend moved to the Rust workspace in `server/` (`rov-server`, `rov-core`, `rov-db`, `rov-cli`), and the Python backend was removed. Training (`src/ml/`) stays in Python. The notes below are kept as the record of how the move was planned.

> **Decision:** The owner wants the backend in Rust in the future. No start date, scope or framework is chosen yet. Each step below needs its own approved plan.

1. **Baseline (2026-12-12, owner's PC, ONNX on one thread, median of 36 new boards, 50 candidates):**
   - The user waits about 12 ms for `/predict`: 3.3 ms in ONNX Runtime (already C++), 3.6 ms in Python ranking code and about 5 ms in the web layer, including test client overhead.
   - Rust could bring this to about 5 ms. That is an estimate, not a measurement, and network time is not included.
   - Size: about 20,500 lines in `server/` and 11,200 lines of Python tests.
2. **Suggested order:**
   - **Step 1, combat duel simulator:** port `combat_sim_setup.py` and `combat_sim.py` as a module that Python calls (for example PyO3). It is pure computation, does not touch billing or user data, and can be checked against the `regression-guard` duel benchmarks.
   - **Step 2, predictor ranking:** only if step 1 goes well; `tests/fixtures/predict_golden.json` must still match.
   - **Step 3, web layer, accounts and billing:** last, because mistakes here cost money or user data.
   - Training (`src/ml/`) stays in Python.
3. **Load test (2026-12-13, `python scripts/load_test.py --compare --rounds 3`, owner's PC, server limited to 2 cores; the production VM also has 2, but its speed was not measured):**
   - New boards on `/predict`: about 120-127 per second from 1 to 32 clients. More clients only wait longer (p50 8 ms with 1, 264 ms with 32).
   - Mixed traffic at 140 requests per second, half of them predictions: p50 3.3 ms, p95 14 ms, p99 50 ms. Saving a draft: p95 11 ms. No errors and no `database is locked`.
   - Production for comparison: the busiest second in the request log (from 2026-12-12 on) had 7 predictions, and the busiest day (2026-11-25) had 8,881.
   - **Telemetry writes are not batched, on purpose.** Without them the server handles 4-7% more predictions per second (about 0.5 ms each, not the 10 ms noted here before), and draft saves are not faster (p95 13 ms without, 11 ms with). Batching would add a background thread and lose counts in a crash. Look again if `database is locked` shows up in production.
   - Speed is no reason to move to Rust at today's traffic.

---

## 20. Design 2.0 (Planned Release about Mid-January 2027) [ ]

> **Decision (2026-12-17):** the site-wide redesign ships as one release, not piecemeal. It lives on the local `design-2.0` branch; `main` stays deployable for hotfixes, and `main` is merged into `design-2.0` from time to time. Rules live in `DESIGN.md`.

1. **Done on the branch (2026-12-17..18):**
   - Shared `ui/Button`, `ui/MenuRow` and `ui/Tabs`; one solid gold action per view.
   - Frameless pages: decorative borders removed across the Draft Board, Scrim Analytics, Rank Assistant, Tier List, Practice Draft, Profile, Plans, Hero Pools, admin and dialogs; slots, hero cards and focus rings keep their frames.
   - Scrim Analytics, Hero Counter and admin read like a stats site: the headline number leads, no boxes inside cards, underlined in-card tabs, plain one-language headings.
   - Flat cards and buttons (no gradient light or glow); only dialogs, menus, popovers and toasts cast a shadow. New `bg` `#060a12` and `panel` `#0d1526`.
2. **Before release:** merge `main`, run the full gate, check the live-site flows with the demo account, and pair the release with a reason to visit (for example a new Pro feature from Section 17).

---

## 21. Usage-Limit Follow-Ups (Noted 2026-12-19) [ ]

> **Context:** every Free and Guest limit starts on Monday 2026-12-21 00:00 Bangkok (`QUOTA_START_DATE`); Free gets 360 AI suggestions, 35 Draft vs AI games and 20 Game Plans a week, guests 36 AI suggestions a day. The Business tier was renamed to `business` on 2026-12-18 with a temporary `team_pro` input alias.

1. [x] **Monday 2026-12-21, after midnight:** confirm the limits are active in production (quota fields return on `/predict` and `/auth/me`, the counters show, the first locks appear) and that no paid account or admin is limited.
2. [x] **About 2026-12-28 (one full week):** re-ran quota & conversion statistics across SQLite, PostHog, and Cloudflare (see Section 23 baseline: only `2` Free users reached `360` predicts/wk, max Free practice `8/35`, avg Game Plan `1/20`). **Owner decision (2026-12-28):** updated Free weekly constants in code for the New Year deploy (`180` shared Draft + Practice AI predictions/wk, `15` Practice games/wk, `10` Game Plans/wk).
3. [ ] **2027-01-01:** remove the `team_pro` input alias (`normalize_tier`, marked `TODO(2027-01-01)`) and its tests, and update `AGENTS.md` rule 2. Keep the startup migration that converts stored `team_pro` values, so restoring an older backup still works.

---

## 22. Draft Replay & Turn-by-Turn Review Overhaul (Noted 2026-12-21) [ ]

> **Problem:** The current Draft Replay modal (`DraftReplayModal.tsx` + `POST /draft/replay-review` in `server/rov-server/src/routes/predict.rs`) plays back saved drafts and calls the predictor per step, but feels sparse and confusing compared to Chess.com Game Review and MOBA draft review tools (Draft Edge, iTero, ProComps, GAPLESS).

### Issues Found in the Current Implementation

1. **Empty pre-AI state & missing active-move highlight:** `buildReplayFrames()` (`src/frontend/src/utils/draftReplay.ts`) computes `actingHero`, but `DraftReplayModal.tsx` never renders or highlights which hero was picked/banned on the current frame. Games without a full `winHistory` show a blank/incomplete graph until AI review runs.
2. **Mixed win-rate perspectives:** The chart plots **Blue win rate**, while the step review box shows the acting side's `predicted_win_rate_pct` — so on Red's turn the graph and recommendation card contradict each other (e.g., `45%` vs `55%`). Turning points also print `-missed_edge_pct` in red even when `actor_delta_pct > 0` instead of separating "lost advantage" from "missed a stronger alternative".
3. **Backend discards explanation fields:** `predictor.predict()` already computes `synergy_edge_pct`, `counter_edge_pct`, `trigger_reason`, `primary_lane`, and `capabilities` (`server/rov-core/src/predictor/mod.rs`), yet `replay_review` drops them and keeps only `{hero_name, probability_pct, predicted_win_rate_pct}`.
4. **Single alternative & ungraded Bans:** The API returns top 3 candidates, but the UI shows only 1; `best_alternative` only searches inside `top_k: 3` (pro-priority picks, not necessarily highest win rate), and Bans are flagged with the same severe alert as Picks.
5. **Missing timeline, result context & What-If flow:** No 18-step Phase 1 / Phase 2 bar, no actual match winner vs draft winner check, and no jump-to-board sandbox action.

### Phase 1 — Clear Feedback & Visual Overhaul (Done 2026-12-21)

1. [x] **Render `actingHero` & 18-step timeline bar:** Split clearly into Phase 1 (steps 1–10) and Phase 2 (steps 11–18), color-coded by Blue/Red with markers for turning points and mistakes so users can click straight to key moments.
2. [x] **Upgrade momentum chart:** Add a labeled Y-axis (`40% / 50% / 60%`), Blue vs Red territory shading around `50%`, and a vertical Phase 1 / Phase 2 divider.
3. [x] **Fix perspective & wording:** Label every win-rate number explicitly (e.g. `Blue WR` vs acting side's `Predicted WR`), and distinguish *"lost edge (`-X%`)"* from *"stronger alternative available (`+X%`)"*.
4. [x] **Show actual vs AI Top 3 with 1-line reasons:** Forward `synergy_edge_pct`, `counter_edge_pct`, `trigger_reason`, `triggered_by`, and `primary_lane` from `replay_review`, and render side-by-side hero portraits for Actual vs AI Top 3.
5. [x] **Move grades & team summary:** Classify each move with plain labels (`Great / Best / Good / Inaccuracy / Mistake`) with softer thresholds for Bans vs Picks, plus a Blue vs Red summary bar (accuracy % and grade counts).

### Phase 2 — Coach Review & Interactive What-If

1. [x] **Draft result vs actual match winner:** Show whether the team that won the draft also won the recorded game (and flag upsets vs draft losses).
2. [ ] **"Try on board" (What-If sandbox):** Jump from any replay step directly into the Draft Board pre-filled up to that turn so coaches can test alternative picks/bans.
3. [ ] **Final-frame composition summary:** Reuse `rov-core::game_plan` to summarize tempo, frontline, damage split, and CC comparison at step 18.

---

## 23. Revenue & Monetization Strategy Roadmap (2026-12-28 Full-Stack Audit) [ ]

> **Baseline (2026-12-28 read-only audit across Production SQLite DB, PostHog 30d/60d, Cloudflare 30d, and Stripe PromptPay terms; owner/test accounts `@chayanin5392` and `@golfdesu` excluded):**
> - **Scale & Unit Economics:** `1,495` real accounts (`87.7%` Google OAuth, `6.0%` Discord), `3,002` unique clients, `~100–130` DAU, `17,220` pageviews/30d (`95.1%` Thailand, `62%` mobile/tablet). Google Organic Search is the `#1` external acquisition channel (`751` users/30d, `+87%` WoW; `/counter/*` `12x` WoW after SSR launch). Infra cost is `~$3.70/mo` (`~130 THB/mo` on Azure free-tier `Standard_B2ats_v2` + Static IP); Stripe PromptPay fee is `1.65% + 7% VAT` (`~1.77%`, `0` fixed fee, `10 THB` min, `0` chargebacks).
> - **Revenue & Conversion (43 days, Nov 15 – Dec 28):** `1,077 THB` total across `13` paid customers (`22` checkout starters -> `59.1%` overall completion; `0` USD card orders; `0` repeat buyers): `1x` Business 90d (`569 THB`, `0` teammates invited), `7x` Pro 7d (`19 THB`, `70%` completion), `4x` Pro 30d (`59 THB`, `33%` completion — `8` abandoned), `1x` Pro 90d (`139 THB`).
> - **Two Proven Buyer Personas:** (1) **Ranked Pushers (`7/13` = `54%`):** convert on Day 0 via `/rank` (`rank_upgrade_toast` CTR `31.3%` vs generic `plans_cta` `15.7%`, `28` users sitting at the `5/lane` cap). (2) **Coaches & Scrim Grinders (`6/13` = `46%`):** paid conversion reaches `7.5%` for `4–7d` users and `12.2%` for `8+d` users (`108` regular/power users total; `58/59` signed-in `willing` survey respondents remain unpaid).
> - **Critical Leaks Identified:** (a) `BillingSandbox.tsx` Pro tier bullets omit `/rank` (`10/lane` + unlimited hide), Draft Replay Review, and Unlimited AI/Game Plan/Practice, and default to `30d` (`59 THB`) even for `/rank` visitors. (b) `6` paid passes expired and `3/6` (`50%`) returned and kept using the app unpaid, yet `0` renewed because `BillingSandbox.tsx` only alerts `promo_free` expiry and PromptPay has no auto-debit. (c) `team_memberships = 0` despite a `569 THB` Business 90d buyer.

### Owner Scope Decisions (2026-12-28)
- **New Year Free-Quota Update (Staged in Code for New Year Deploy):** Lower Free weekly limits to **`180` AI predictions/wk (shared across Draft Board + Draft vs AI)**, **`15` Draft vs AI games/wk**, and **`10` Game Plans/wk**, while keeping Guest (`36/day`, `3` practice/wk), `/rank` (`5/lane`, `2` hides), `7` saved games, `2` Hero Pools, Free Bo7 Live Rooms, all SEO pages, and current prices (`19 / 59 / 139 THB` Pro, `109 / 259 THB` Duo, `239 / 569 THB` Business) unchanged.
- **Deferred to Future Backlog:** **Commercial Excel/CSV Dataset Sales** (`scripts/export_commercial_package.py`) and any further pricing/quota experiments remain in the Future Backlog below.
- **Explicit Traps to Avoid:**
  - **No Google AdSense at current volume:** At `17,220` PV/mo in Thailand (`$0.30–$0.50` gaming RPM), display ads would yield only `~180–300 THB/mo` while harming mobile UX (`62%` mobile) and paid pass conversion. Re-evaluate only above `300K+` PV/mo (always ad-free for paid tiers).
  - **No esports betting / gambling affiliates:** Illegal in Thailand and incompatible with Garena/RPL/TEPL/coach/university brand trust.

### Phase 1 — Zero-Friction Conversion, Renewal & SEO Bridges (Next)
1. [ ] **Fix `/plans` value proposition (`BillingSandbox.tsx`):** Update `tierCopy("pro")` bullets to lead with proven purchase drivers (`/rank` 10 heroes/lane + unlimited hide, Unlimited AI/Game Plan/Practice, Draft Replay Review, 500 saved games, 50 Hero Pools, Scrim Analytics).
2. [ ] **Contextual `/rank -> /plans?from=rank&days=7` funnel (`RankAssistantView.tsx`, `BillingSandbox.tsx`):** Pre-select the `19 THB` 7-day entry pass (`70%` completion) with Ranked benefits highlighted when users arrive from `/rank`, keeping `30d` and `90d` ("Season Pass") selectable alongside it.
3. [ ] **Paid Pass Renewal & Post-Expiry Win-Back (`BillingSandbox.tsx`, `Workspace.tsx`):**
   - Show a dismissible renewal strip for paid users within `<= 3 days` of expiry (reusing existing same-tier stacking in `server/rov-db/src/billing.rs`).
   - Show an in-page expiry alert (`<= 5 days`) and a 1-click **"Renew previous pass"** card on `/plans` & `/profile` for formerly paid users whose pass expired.
4. [ ] **Duo / Business Post-Purchase Team Invite Nudge (`BillingSandbox.tsx`):** Prompt active `duo` / `business` owners with `0` invited teammates to invite their group so they capture multi-seat value and renew.
5. [ ] **High-Intent SEO -> `/rank` Bridges & Share-Card Branding (`HeroCounterPage.tsx`, Share Modals):** Add a contextual CTA on `/counter/{slug}` pages (growing `12x` WoW from Google) routing visitors straight into `/rank`, and keep crisp `minidraft.app` attribution on shared PNG cards.

### Phase 2 — Creator / Streamer Affiliate Program
1. [ ] **Referral Attribution (`server/rov-db/`, `server/rov-server/src/routes/billing.rs`, `AdminDashboardView.tsx`):** Capture `?ref=<creator_code>` into `browserStorage` (30-day window) plus an optional creator code input on `/plans`, record `referral_code` on `billing_orders`, and add a creator payout summary (`20%–30%` revshare) in `/admin`.
2. [ ] **Viewer Incentive Without Price Discounting:** Grant optional bonus pass days (e.g., `+2d` on 30d / `+7d` on 90d) for valid creator codes so RoV YouTubers, TikTokers, and coaches promote MiniDraft with zero upfront CAC.

### Phase 3 — Automated Retention & International Expansion
1. [ ] **LINE OA Renewal & Patch-Meta Bot:** Optional LINE linking for Thai users to deliver 48-hour pre-expiry PromptPay QR renewal reminders and patch-day Tier List updates.
2. [ ] **Taiwan (`zh-TW` GCS) & Vietnam (`vi` AOG) Localization (links to Section 14):** Unlock USD Card ARPU (`$2.49–$18.99`) in Taiwan and high-volume mobile MOBA traffic in Vietnam using pro datasets already maintained in `data/`.

### Future Backlog (Deferred by Owner — Revisit at Higher Scale)
1. [x] **First-Pass Free-Quota Recalibration (Staged 2026-12-28 for New Year Deploy):** Unified Free AI predictions to `180/wk` shared across Draft Board + Draft vs AI (`predict_count + practice_predict_count`), lowered Free Practice games `35 -> 15/wk`, and lowered Free Game Plans `20 -> 10/wk`. Further tightening (e.g., `120/wk` or gating 3+ Pro Hero Pool imports) remains deferred until post-New-Year data.
2. [ ] **Commercial Pro Draft Data Package (`RoV_Pro_Draft_Intelligence_2026` Excel + CSV, Future):** Monetize the existing `scripts/export_commercial_package.py` bundle (`1,997` verified 2026 Tier-1 pro games with broadcast true pick order, post-swap 5-lane assignments, Bradley-Terry counters/synergies, and 207 pro player pools) via a free sample + paid seasonal pack (`490–1,490 THB`) or private B2B licensing to RPL/TEPL/university coaching staffs.
3. [ ] **Value-Anchored Pricing Experiment (Future):** Evaluate lifting Pro tiers (e.g., `19/59/139 -> 29/79/189 THB`, anchored against RoV's `299 THB` Valor Pass) only after Phase 1–2 lift overall paid conversion above `3%`.
4. [ ] **Endemic Gaming Affiliates (Future, `100K+` PV/mo only):** Consider supplemental top-up/gaming-gear affiliate links (Codashop/SEAGM/Shopee, `1%–5%` commission) on SEO content pages once monthly traffic exceeds `100K` pageviews.
