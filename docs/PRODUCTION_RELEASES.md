# Production Releases & Hotfix Log (`minidraft.app`)

Dedicated operational record for the live production deployment of **MiniDraft (`https://minidraft.app/`)**, kept separate from `CHANGELOG.md` so agents and maintainers can see the exact live state, active hotfixes on the VM, and dev-only features at a glance.

> [!IMPORTANT]
> **For AI Agents:** Always read this file **before** inspecting, patching, syncing, or deploying to the production VM (`20.2.210.230`). **Append new production deploys/hotfixes at the TOP of Release History** and update the **Current Live Snapshot** below. Strictly English only.

---

## Current Live Snapshot

| Field | Value |
| :--- | :--- |
| **Live Domain** | `https://minidraft.app/` (`www.minidraft.app`) |
| **Host VM** | Azure VM `rov-draft-vm` (`20.2.210.230`, `azureuser`, `~/rov` via `git sparse-checkout --no-cone` production-only working tree) |
| **Container Stack** | `deploy-app-1` (`VITE_DRAFT_ONLY=true` serving **Draft Board + Draft vs AI + Live Ranked Pick Assistant (`/rank`) + Scrim Analytics + Live PromptPay Billing & Promo**, `ROV_ENV=production`), `deploy-caddy-1`, `rov-cloudflared` |
| **Git Base Commit on VM** | `5d6d320` (`main`: per-user Draft vs AI & Ranked game counters, unique users per page via `POST /telemetry/page`, over `131600b`) |
| **Active Frontend Bundle** | `dist-prod/assets/index-5HcdimUU.js` + `dist-prod/assets/BillingSandbox-Eu6A7aI9.js` (`26.13 kB`) + `dist-prod/assets/react-vendor-DpjQJ7Lb.js` (`218.79 kB`) + `dist-prod/assets/module-nirBTNJt.js` (`363.95 kB` lazy PostHog) + `dist-prod/assets/RankAssistantView-B77C4Y_4.js` (`60.59 kB`) + `dist-prod/assets/PracticeDraftView-D-0trAwW.js` (`30.06 kB`) + `dist-prod/assets/englishMessages-B5y_89kp.js` (`231.01 kB`) + `dist-prod/assets/index-DjbGNdbz.css` (`138.56 kB`), `favicon.svg?v=5`, `sw.js`, `icon-192.png`, `hero_cards.json`, 130 `/cards/*.jpg` |
| **Persistent Database** | Docker volume `deploy_rov_db_data` -> `/app/db/rov_app.db` (SQLite; **NEVER** delete or overwrite) |
| **Active Model Checkpoint** | `models/sota_draft_gnn_transformer.onnx` (`8.08 MB`) + `models/sota_draft_gnn_transformer.meta.npz` (`76.7 KB`), exported from `sota_draft_gnn_transformer.pt` (`val_loss = 2.75513`, `win_acc = 57.04%`, `Top-1 = 24.97%`, `Top-5 = 63.34%`, `60d` half-life + release-date masking + Stage-2 full refit on `3,570` games through `Dec 6, 2026`, Trial #41, Parsimonious SOTA v2) |
| **Last Updated** | `2026-12-09 19:13 (UTC+7)` |

---

## Production VM Sparse-Checkout Invariant (NEVER Pull Non-Production Files)

`~/rov` on `rov-draft-vm` (`20.2.210.230`) is locked with `git sparse-checkout --no-cone` to check out **ONLY** the 23 production paths required by `Dockerfile` and `deploy/`:
- `/Dockerfile`, `/.dockerignore`, `/requirements.txt`, `/requirements-prod.txt`
- `/deploy/**`, `/configs/**`, `/src/**`, `/frontend/**`
- `/models/sota_draft_gnn_transformer.onnx`, `/models/sota_draft_gnn_transformer.meta.npz`
- `/data/heroes_130_summary.csv`, `/data/hero_draft_stats.csv`, `/data/hero_tier_overrides.json`, `/data/dataset_metadata.json`, `/data/matches_training.json`, `/data/heroes_130_full.json`, `/data/hero_level_stats.json`, `/data/hero_skills_full.json`, `/data/items.json`, `/data/arcana.json`, `/data/enchantments.json`, `/data/mechanical_matchups_130x130.csv`, `/data/counter_item_flips.csv`

**Hard Guardrails for All Agents:**
1. **NEVER** run `git sparse-checkout disable` or widen the sparse-checkout list on the VM to include `tests/`, `scripts/`, `docs/`, `.wikiskill/`, `.agents/`, `.claude/`, `best_params/`, `models/archive/`, `models/*heuristic*`, `data/draft_screenshots/`, or non-serving `data/*` files.
2. **NEVER** `scp` or `rsync` non-production files onto the VM.
3. **NEVER** SSH to run `git pull` on the VM for commits that only touch `docs/`, `.wikiskill/`, `CHANGELOG.md`, `AGENTS.md`, `tests/`, or `scripts/`. Only pull on the VM when deploying changes to the 23 production paths above.

---

## Active Uncommitted Hotfixes on Production VM (`~/rov`)

None — all previous hotfixes over `4dbc614` were reconciled into `main` during the Dev -> Prod cutover on `2026-11-21`.

---

## Dev-Only Features (Not Yet Deployed to Production)

These features exist in the local workspace (`main`) and remain **excluded** from `minidraft.app` while `VITE_DRAFT_ONLY=true`:

- **Meta Tier List, MetaLab & Combat Lab (`TierListView.tsx`, `MetaLab.tsx`, `CombatLab.tsx`):** Hidden in production while `VITE_DRAFT_ONLY=true`.
- **Ranked 10-Ban Mode (`docs/archive/ranked_10_ban_mode/`):** Archived patch; not active in main Draft Board.

---

## Production Deploy & Hotfix History

### 📅 2026-12-09 19:13 (UTC+7) — Per-User Draft vs AI & Ranked Game Counters, Unique Users per Page (`5d6d320`)
- **Pulled & Rebuilt from `main` (`5d6d320`, fast-forward from `131600b`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261209-r25` (`7.6M`, integrity `ok`).
  - Verified a clean tree and `23` sparse-checkout paths.
  - Pulled `5d6d320` and rebuilt only `deploy-app-1`. `ROV_ADMIN_USERNAMES=chayanin5392,golfdesu` persisted.
  - **Schema (lazy `ensure_schema()` migration on first DB request):**
    - `user_usage_daily.practice_complete_count`
    - `user_usage_daily.rank_game_count`
    - new table `page_visits_daily`
  - **Telemetry and admin:**
    - `/telemetry/event` feeds per-user Draft vs AI and Ranked game counters for signed-in users.
    - New `POST /telemetry/page` (allow-listed pages) is sent from `frontend/src/utils/pageUsage.ts`.
    - `/admin/growth` adds `pages_7d`, `ranked.games_7d` and `trend[].rank_games`.
    - The admin users table gains a "Ranked (games)" column.
- **Live Verification:**
  - `/health` returns `200` with the model loaded, and `https://minidraft.app/` serves `index-5HcdimUU.js`.
  - Anonymous `/admin/growth` returns `404`; `POST /telemetry/page` with `page=admin` returns `422`.
  - Zero error lines in container logs.
  - The migration runs on the first real DB-touching request; it was not forced from a second process, to avoid racing the app.
- **VM Sync Policy Note:** Only release commit `5d6d320` was pulled on the VM. This release-log commit stays off the VM.

### 📅 2026-12-09 18:47 (UTC+7) — Data Op: Free Pro Win-Back Inbox Messages to 45 Users (no code change, still `131600b`)
- **Action:**
  - Owner-approved one-off script piped via `docker exec -i deploy-app-1 python -`. Nothing was copied onto the VM.
  - Sent one personal `promo` inbox message from `@chayanin5392` to each of the `45` users in the dashboard's "worth contacting" group: Free Pro expired, active within 7 days, not paid, and no active pass.
  - Recipients were selected via `get_admin_growth_report()`. Messages were sent with `create_inbox_message()`.
  - Title: `Pro ฟรีหมดแล้ว ใช้ต่อได้ในราคาเริ่มต้น 19 บาท`.
- **Verification:**
  - The dry run reported `targets=45`; the live run reported `sent=45`.
  - A post-run dry run reported `already_sent=45` and `to_send=0`. The script skips users who already received this title, so reruns do not duplicate.
- **Rollback:** individual messages can be deleted from `/admin` (`DELETE /admin/inbox/messages/{id}`).

### 📅 2026-12-09 18:41 (UTC+7) — Config: Add `@golfdesu` to `ROV_ADMIN_USERNAMES` (no code change, still `131600b`)
- **Change:**
  - Owner-approved: backed up `~/rov/deploy/.env` to `~/rov/deploy/.env.bak-20261209-admins` (gitignored; the VM tree stays clean).
  - Set `ROV_ADMIN_USERNAMES=chayanin5392,golfdesu`.
  - Recreated only `deploy-app-1` via `sudo docker compose up -d app` (no rebuild).
- **Effect:**
  - `@golfdesu` can open `/admin` and has admin Pro access.
  - Its orders, promo claim, and passes count as admin/test, not external customers.
- **Verification:**
  - In-container `printenv ROV_ADMIN_USERNAMES` returns `chayanin5392,golfdesu`.
  - `/health` returns `200` with the model loaded.
  - The `/admin/growth` report now shows `128` expired promos (`45` win-back targets) and `8` external checkout users, with `golfdesu` excluded.

### 📅 2026-12-09 18:31 (UTC+7) — Owner Dashboard Growth Trend, Purchase Funnel, Promo Win-Back & Ranked Usage (`131600b`)
- **Pulled & Rebuilt from `main` (`131600b`, fast-forward from `f271728`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261209-r24` (`7.6M`, `PRAGMA integrity_check = ok`) inside `deploy-app-1`.
  - Verified a clean VM tree, sparse-checkout locked at `23` paths, and no non-production directories.
  - Pulled `131600b` and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app`. `deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` were left untouched.
  - **Owner Dashboard (`src/db.py`, `src/api.py`, `src/schemas.py`, `frontend/src/components/admin/AdminGrowthSection.tsx`, `AdminDashboardView.tsx`, `AdminInboxComposer.tsx`):**
    - New owner-only `GET /admin/growth` adds a 30-day trend, member funnel, expired Free Pro win-back list (prefills the inbox composer), and Ranked usage.
    - Feature-usage bars replace the text wall; the advanced statistics are collapsed.
    - No schema, telemetry, or model changes.
- **Live Verification:**
  - `/health` returns `200 {"status":"healthy","model_loaded":true}`, and `https://minidraft.app/` serves `index-BN6Kiok9.js`.
  - Anonymous `/admin/growth` and `/admin/stats` return `404`; `/admin` (SPA shell) returns `200`.
  - Zero error lines in `deploy-app-1` logs.
  - `get_admin_growth_report()` on a `/tmp` snapshot of the live DB returned:
    - funnel: `2,256` devices -> `735` active members -> `8` checkout users -> `2` paid (`628 THB`);
    - promo: `129` expired, `46` win-back targets;
    - Ranked: `11` comfort pools.
- **Open Note (resolved 18:41):** `@golfdesu` was later added to `ROV_ADMIN_USERNAMES` (see the config entry above).
- **VM Sync Policy Note:** Only release commit `131600b` was pulled on the VM. This release-log commit stays off the VM.

### 📅 2026-12-09 13:30 (UTC+7) — `60d` Release-Masked Full-Refit Model, Ranked Comfort Limits, Board Pool Shortcuts & PWA Polish (`f271728`)
- **Pulled & Rebuilt from `main` (`f271728`, fast-forward from `80ed705`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261209-r23` (`7.3M`) inside `deploy-app-1`, verified a clean tree and VM sparse-checkout locked at `23` paths, pulled `f271728`, and rebuilt only `deploy-app-1` via `cd /home/azureuser/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **SOTA Model & Meta Data (`models/sota_draft_gnn_transformer.onnx`, `.meta.npz`, `data/hero_draft_stats.csv`, `data/matches_training.json`):** Shipped `60d` release-masked Stage-2 full-refit ONNX model (`3,570` games through `Dec 6, 2026`, `Val Loss = 2.75513`, `Top-5 = 63.34%`, Trial #41), normalized AIC `Dec` dates and `BOOM` team code, and `eligible_presence_pct` for Ranked Helper (`Evita` promoted to `#5` Mid).
  - **Ranked Helper, Hero Pools & UX/PWA (`src/api.py`, `src/db.py`, `src/ranked_assistant.py`, `src/schemas.py`, `frontend/`):** Added `RankComfortPoolModal.tsx` (`rankPoolLimits.ts`: Free `5`/lane, Pro `10`/lane), `POOL: LOW/HIGH/OFF` cycle button, free hide allowance (`FREE_RANK_HIDE_ALLOWANCE = 2`), board `Pool ✓` / `+ Pool` team shortcuts (`DraftBoardView.tsx`, `HeroPoolsModal.tsx`, `ScoreBar.tsx`), `ทางลัด` drawer section (`MobileNavDrawer.tsx`), and SW/PWA updates (`sw.js`, `pwa.ts`).
- **Live Verification:** `deploy-app-1` healthy (`200 {"status":"healthy","model_loaded":true}`), `https://minidraft.app/` (`200`) serves `index-Su5BrXz-.js` & `index-DjbGNdbz.css`; `POST /predict` (AIC Mid-open P1) returns `#1 Billow (14.06%)`, `#2 Evita (12.4%)`; anonymous `POST /predict/ranked` (Mid) returns `#1 Rouie`, `#2 Lorion`, `#3 Zata`, `#4–#6` locked (`__PRO_LOCKED_n__`) with zero `power_curve`/`enemy_matchups` leak, and hide allowance (`2` promotes `['Zata', 'Annette', 'Evita']`, `3` yields `__PRO_LOCKED_3__`).
- **VM Sync Policy Note:** Only production release commit `f271728` was pulled on the VM; this release-log/changelog commit stays off the VM.

### 📅 2026-12-09 00:28 (UTC+7) — Selectable Lv.4/10/15 Opponent, On-Board Counter Lists & Clearer `/rank` Labels (`80ed705`)
- **Pulled & Rebuilt from `main` (`80ed705`, fast-forward from `44a0d03`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261209-r22` inside `deploy-app-1`, verified a clean tree and VM sparse-checkout locked at `23` paths, pulled `80ed705`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Ranked Helper (`src/ranked_assistant.py`, `src/schemas.py`, `src/api.py`, `RankAssistantView.tsx`):** Pro users choose which enemy (or `ทั้งทีม`) to compare at Lv.4/10/15 via `enemy_matchups` / `team_power_curve` (default = lane opponent); counter/watch/synergy lists prefer heroes already on the board with explicit forecast labels; matchup section always visible with a hint before any enemy pick; redundant `Pro` badge removed; Thai name lists keep the space before the last name.
- **Smoke Test:** `GET /` 200; anonymous `POST /predict/ranked` keeps `#4–#5` locked with no `enemy_matchups` / `team_power_curve` / `power_curve` leak; `strong_against` reports on-board enemies with `strong_against_on_board = true`; hiding the visible top 3 reveals no locked picks; no errors in `deploy-app-1` logs.

### 📅 2026-12-09 00:01 (UTC+7) — Pro-Gated `/rank` #4–#5, Lv.4/10/15 Power Curve & Counter Items, Ship Matchup CSVs (`44a0d03`)
- **Pulled & Rebuilt from `main` (`44a0d03`, fast-forward from `edb7747`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261208-r21` (`7.5M`) inside `deploy-app-1`, **widened VM sparse-checkout from `21` to `23` paths** via `git sparse-checkout add /data/mechanical_matchups_130x130.csv /data/counter_item_flips.csv` (owner-approved; non-prod dirs verified absent), pulled `44a0d03`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Ranked Pro Gating (`src/api.py`, `src/ranked_assistant.py`, `src/schemas.py`, `RankAssistantView.tsx`):** Server-side redaction of `#4+` for free users (top 3 taken from the unfiltered ranking so `excluded_heroes` cannot reveal locked picks), billing-off/admin unlock, Pro-only Lv.4/10/15 power curve + counter items, portaled upgrade toast.
  - **Image Data (`Dockerfile`, `.dockerignore`):** Added `data/mechanical_matchups_130x130.csv` (`3.85 MB`) and `data/counter_item_flips.csv` (`50 KB`) to the serving image.
  - **Combat & Arcana:** Multi-hit/passive combat fixes and Thai canonical arcana names (`Flurry` -> `Stain`, with legacy aliases).
- **Smoke Test:** `GET /` 200; anonymous `POST /predict/ranked` returns `__PRO_LOCKED_4__/5__`, `has_pro_matchup_tips = true`, no `power_curve` leak; hiding the visible top 3 reveals no locked picks; no errors in `deploy-app-1` logs.

### 📅 2026-12-08 22:16 (UTC+7) — Add Pro 7-Day (19 THB) Pass & PromptPay Locale/Email Prefill (`edb7747`)
- **Pulled & Rebuilt from `main` (`edb7747`, fast-forward from `53c4f07`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261208-r20` (`7.2M`) inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `edb7747`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Pro 7-Day Entry Pass & PromptPay Prefill (`src/billing.py`, `src/db.py`, `src/api.py`, `frontend/src/components/BillingSandbox.tsx`):** Added `("pro", 7): 1900` (19 THB), `422` validation for unsupported `duo/7` and `team_pro/7`, automatic SQLite `billing_orders` CHECK constraint migration to `(7, 30, 90)`, 3-column duration selector (`7 | 30 | 90 days`), and `locale` + verified OAuth `customer_email` forwarding to Stripe PromptPay Checkout.
  - **Live Verification:** `deploy-app-1` `/health` returned `200 {"status":"healthy","model_loaded":true}`, `UserDatabase` verified `billing_orders` migrated (`7, 30, 90` in schema with `11` existing orders preserved) and `PRICE_SATANG[("pro", 7)] == 1900`, `https://minidraft.app/` returned `200 OK` referencing `index-CflVZxtO.js`, and `https://minidraft.app/assets/BillingSandbox-BVaRBp5U.js` returned `200 OK` containing `[7,30,90]` and `1900`.

### 📅 2026-12-08 11:32 (UTC+7) — Make Browser Favicon Transparent with Light/Dark Tab Adaptation (`53c4f07`)
- **Pulled & Rebuilt from `main` (`53c4f07`, fast-forward from `118a48d`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261208-r19` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `53c4f07`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Adaptive Transparent Favicon (`frontend/public/favicon.svg`, `frontend/index.html`, `frontend/public/sw.js`):** Removed the opaque `#070B14` background `<rect>`, tightened `viewBox` to `120 120 440 440`, added `@media (prefers-color-scheme: light)` color adaptation (`#070B14` / `#E5A91F` on light tabs; `#E8EDF7` / `#F5C451` on dark tabs), bumped `/favicon.svg?v=5` across HTML/manifest/privacy, and bumped `sw.js` cache to `minidraft-static-v3`.
  - **Live Verification:** `deploy-app-1` `/health` returned `200 {"status":"healthy","model_loaded":true}`, `https://minidraft.app/` returned `200 OK` referencing `/favicon.svg?v=5`, and `https://minidraft.app/favicon.svg?v=5` returned `200 OK` (`704` bytes, `viewBox="120 120 440 440"`, `prefers-color-scheme: light`, zero `<rect>`).

### 📅 2026-12-08 11:26 (UTC+7) — Make In-App `MiniDraftLogo` Transparent with Tightened `viewBox` (`118a48d`)
- **Pulled & Rebuilt from `main` (`118a48d`, fast-forward from `f4e9dd2`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261208-r18` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `118a48d`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Transparent In-App Mark (`frontend/src/components/MiniDraftLogo.tsx`):** Removed the opaque `#070B14` background `<rect>` and tightened `viewBox` from `0 0 680 680` to `120 120 440 440` so the 5 chamfered bars scale crisply inside UI headers, drawer, and auth modals without a dark box, while keeping solid `#070B14` on `favicon.svg`, `logo.png`, and `icon-192.png`.
  - **Live Verification:** `deploy-app-1` `/health` returned `200 {"status":"healthy","model_loaded":true}`, `https://minidraft.app/` returned `200 OK` referencing `index-DmE4VsBr.js` (`248.86 kB`), and `https://minidraft.app/assets/index-DmE4VsBr.js` returned `200 OK` containing `120 120 440 440`.

### 📅 2026-12-08 11:13 (UTC+7) — Replace MiniDraft Logo with Minimal 5-Bar Chamfered M (`f4e9dd2`)
- **Pulled & Rebuilt from `main` (`f4e9dd2`, fast-forward from `ea6159e`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261208-r17` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `f4e9dd2`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Minimalist Logo Rollout (`frontend/public/`, `frontend/src/components/MiniDraftLogo.tsx`, `frontend/index.html`):** Replaced the crossed-swords emblem with the 5-bar chamfered "M" mark (`viewBox="0 0 680 680"`) in `favicon.svg`, `MiniDraftLogo.tsx`, 4x supersampled `logo.png` (`512x512`, `4,455` bytes), and `icon-192.png` (`192x192`, `2,310` bytes); bumped `/favicon.svg?v=4` across `index.html`, `manifest.webmanifest`, and `privacy.html` and bumped `sw.js` cache to `minidraft-static-v2`.
  - **Live Verification:** `deploy-app-1` `/health` returned `200 {"status":"healthy","model_loaded":true}`, container `logo.png` (`4,455` bytes) / `icon-192.png` (`2,310` bytes) verified, `https://minidraft.app/` (`index-CZOHhU_Y.js`, `/favicon.svg?v=4`) and `https://minidraft.app/favicon.svg?v=4` (`580` bytes, `viewBox="0 0 680 680"`) returned `200 OK` (unversioned `/logo.png` and `/icon-192.png` remain on Cloudflare's `max-age=86400` edge cache until TTL/purge, while `?v=4` queries serve the new PNGs immediately).

### 📅 2026-12-07 21:18 (UTC+7) — Match Ranked Helper Desktop Controls Width to Opponent Playmat (`ea6159e`)
- **Pulled & Rebuilt from `main` (`ea6159e`, fast-forward from `68af7bb`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261207-r16` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `ea6159e`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Playmat-Aligned Controls (`frontend/src/components/RankAssistantView.tsx`):** Wrapped `data-rank-controls` inside a desktop 2-column grid matching `data-rank-arena`, used `lg:justify-between lg:gap-3` with bounded flex width (`lg:max-w-[460px] xl:max-w-[520px]`) and `hidden xl:inline` label so desktop controls match the opponent playmat edges cleanly and tighten down to `gap-3` next to `โรม` when constrained.
  - **Live Verification:** `RankAssistantView-Cw8ejB9e.js` (`39.85 kB`) contains `lg:max-w-[460px]`, `/health` returned `200 {"status":"healthy","model_loaded":true}`, and `https://minidraft.app/` + `https://minidraft.app/assets/RankAssistantView-Cw8ejB9e.js` returned `200 OK`.

### 📅 2026-12-07 21:07 (UTC+7) — Align Ranked Helper Desktop Utility Controls Next to Lane Buttons (`68af7bb`)
- **Pulled & Rebuilt from `main` (`68af7bb`, fast-forward from `2d0b9b4`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261207-r15` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `68af7bb`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Desktop Toolbar Alignment (`frontend/src/components/RankAssistantView.tsx`):** Switched `data-rank-controls` from `lg:justify-between` to `lg:justify-end` (preserving `lg:flex-row-reverse` and `gap-3`) so `ฮีโร่ถนัด`, `เลิกซ่อน`, and `เริ่มเกมใหม่` sit directly next to `โรม` on desktop (`>= lg`) without altering mobile layout.
  - **Live Verification:** `RankAssistantView-54s01aTx.js` (`39.67 kB`) contains `lg:justify-end`, `/health` returned `200 {"status":"healthy","model_loaded":true}`, and `https://minidraft.app/` + `https://minidraft.app/assets/RankAssistantView-54s01aTx.js` returned `200 OK`.

### 📅 2026-12-07 15:35 (UTC+7) — Standardize Top Navigation Tab Labels Across TH & EN (`2d0b9b4`)
- **Pulled & Rebuilt from `main` (`2d0b9b4`, fast-forward from `1b02d1b`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261207-r14` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `2d0b9b4`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Unified Navigation Labels (`frontend/src/`):** Renamed the four main tabs to `กระดานดราฟต์` (`Draft Board`), `ซ้อมดราฟต์บอท` (`Draft vs AI`), `ตัวช่วยลงแร้งก์` (`Ranked Helper`), and `วิเคราะห์ซ้อมทีม` (`Scrim Analytics`), updating page headings/landmarks, share cards, user guide, team setup, pricing comparison, and `englishMessages.ts`.
  - **Live Verification:** `index-CazNw-Jr.js` (`251.50 kB`) built inside `deploy-app-1` contains all 4 Thai tab labels, `/health` returned `{"status":"healthy","model_loaded":true}`, and `https://minidraft.app/` + `https://minidraft.app/assets/index-CazNw-Jr.js` returned `200 OK`.

### 📅 2026-12-07 12:17 (UTC+7) — Enable Supported `Dragon_Lane` Emerging Flex Picks from Game 1 (`1b02d1b`)
- **Pulled & Rebuilt from `main` (`1b02d1b`, fast-forward from `f23f9ea`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261207-r13` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `1b02d1b`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (frontend Docker stage cached; `deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Game-1 Emerging `Dragon_Lane` Flex Unlock (`src/predictor.py`):** Removed the `depleted_dragon_flex` Global-Ban gate so empirically supported emerging `Dragon_Lane` (`ADL`) candidates (`_supported_emerging_flex`, `>= 1.2%` share + `>= 9` weighted pro picks) qualify from Game 1 at a `1.5%` score floor (`EMERGING_FLEX_MIN_PROB = 0.015`) whenever `Dragon_Lane` is in `target_needed_lanes`, while keeping `STANDARD_FLEX_MIN_PROB = 0.025` for other flex picks and leaving ban/forecast paths untouched.
- **Verification:** Local `ruff`, `audit_regression_guard.py` (`72/72` golden snapshots + `3/3` combat duels), `preflight_check.py`, and full `pytest` (`249 passed`) passed. Live VM containers (`deploy-app-1`, `rov-cloudflared`, `deploy-caddy-1`), `/health` (`200`), and live `POST /predict` on the Game-1 `Eland'orr` Jungle board (`#3 Edras 9.99%`, `#6 Maloch 4.37%`, `#9 Ryoma 2.72%`, all with `"Dragon_Lane"` in `flex_lanes`, `LIVE_G1_FLEX_OK`) verified.
- **VM Sync Policy Note:** Only production commit `1b02d1b` was pulled on the VM; follow-up tests and release docs commit is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-07 12:04 (UTC+7) — Keep Pro Flex Picks (`ADL` Fighters) Visible in Draft Recommendations (`f23f9ea`)
- **Pulled & Rebuilt from `main` (`f23f9ea`, fast-forward from `75dd301`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261207-r12` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `f23f9ea`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Empirical `flex_lanes` & Depleted-Dragon-Lane Unlock (`src/schemas.py`, `src/predictor.py`):** Added `flex_lanes: list[str]` to `HeroRecommendation` backed by observed pro play (`>= 4%` or `>= 1.2%` with `>= 9` recency-weighted lane picks), and unlocked `1.2%` emerging flex picks (`Maloch`, `Ryoma`, etc.) when `Dragon_Lane` is the sole missing lane and at least half of its primary heroes are Global Banned without perturbing normal open-board drafts.
  - **Flex-Aware Filtering & Badges (`frontend/src/types/draft.ts`, `frontend/src/utils/draft.ts`, `AiPanel.tsx`, `DraftBoardView.tsx`):** Updated `heroFitsLaneSet()`, `prioritizeMissingLanes()`, and added `matchingHeroLane()` so `flex_lanes` are preserved ahead of low-probability primary Carries and shown in the `ADL` lane filter tab while respecting explicit Hero Pool assignments.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-CdvLruCK.js` (`251.36 kB`), `RankAssistantView-BqJYeZ8v.js` (`39.65 kB`), `PracticeDraftView-CM4Kj_xS.js` (`30.08 kB`), `englishMessages-C5B1vsIt.js` (`226.81 kB`), and `dist-prod/assets/index-CyDnYHNC.css` (`135.58 kB`).
- **Verification:** Local `ruff`, `oxlint` (`0` warnings/errors), `dist` + `dist-prod` builds, `audit_regression_guard.py` (`72/72` golden snapshots + `3/3` combat duels), `audit_copy_i18n.py`, `preflight_check.py`, and full `pytest` (`246 passed`) passed. Live VM containers (`deploy-app-1`, `rov-cloudflared`, `deploy-caddy-1`), `/health` (`200`), `/` (`index-CdvLruCK.js`), and `/predict` on a 18-Marksmen Global-Banned `Dragon_Lane` board (`#1 Taara 26.77%`, `#2 Marja 16.68%`, `#3 Maloch 8.20%`, `#4 Murad 7.76%`, `#5 Mina 7.13%`, `#6 Edras 4.30%`, `#7 Ryoma 3.49%`, `#8 Bolt Baron 3.23%` all with `"Dragon_Lane"` in `flex_lanes`) verified.
- **VM Sync Policy Note:** Only production commit `f23f9ea` was pulled on the VM; follow-up tests, roadmap (`docs/ROADMAP.md` Section 16), and release docs commit is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-07 11:25 (UTC+7) — Ranked PostHog Telemetry, Free History Quota (`7`), & Draft vs AI Cleanup (`75dd301`)
- **Pulled & Rebuilt from `main` (`75dd301`, fast-forward from `3fca636`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261207-r11` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `75dd301`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Ranked Engagement & Outcome Telemetry (`RankAssistantView.tsx`):** Added deduplicated `rank_engaged` (30-min idle session window scoped per account), explicit user-action attribution for `rank_results_shown` and `rank_results_failed` (excluding mount auto-load, `getRankedPool()` hydration, tab switches, and aborted requests), and `rank_inspect_opened`, while keeping `rank_hide_hero`.
  - **Free Quota Update (`src/db.py`, `BillingSandbox.tsx`, `DraftBoardView.tsx`, `UserGuideModal.tsx`, `englishMessages.ts`):** Lowered `FREE_HISTORY_LIMIT` from `14` to `7` games (preserving existing over-limit saved games cleanly and keeping `FREE_HERO_POOL_LIMIT = 2` unchanged), and synced TH/EN quota copy.
  - **Draft vs AI History Cleanup (`App.tsx`, `PracticeDraftView.tsx`, `practiceHistory.ts`, removed `PracticeHistoryModal.tsx`):** Removed Draft vs AI history recording, `/draft/practice-history` sync, modal UI, and pricing table row while leaving the legacy DB table/endpoints intact.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-7wwzFH8Z.js` (`251.25 kB`), `PracticeDraftView-CY3MHLOC.js` (`30.08 kB`), `RankAssistantView-BMImPQ9E.js` (`39.65 kB`), `englishMessages-C5B1vsIt.js` (`226.81 kB`), and `dist-prod/assets/index-CyDnYHNC.css` (`135.58 kB`).
- **Verification:** Local `ruff`, `oxlint` (`0` warnings/errors), `dist` + `dist-prod` builds, `audit_copy_i18n.py` (`0` missing keys), `preflight_check.py`, and full `pytest` (`245 passed`, including Playwright `test_ranked_telemetry.py` and `test_billing.py` over-limit preservation test) passed. Live `deploy-app-1` confirmed `FREE_HISTORY_LIMIT = 7` / `FREE_HERO_POOL_LIMIT = 2`, `/health` (`200`), `/rank` serving `index-7wwzFH8Z.js`, and `/predict/ranked` healthy.
- **VM Sync Policy Note:** Only production commit `75dd301` was pulled on the VM; follow-up tests/docs commit is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-07 00:26 (UTC+7) — Pair-Game Counter Grounding, Kit Reasons & Lane-Aware Card Wording (`3fca636`)
- **Pulled & Rebuilt from `main` (`3fca636`, fast-forward from `49cdf63`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261207-r10` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `3fca636`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Pairwise Counter Shrinkage & Kit Reasons (`src/schemas.py`, `src/ranked_assistant.py`):** Added pairwise pro match counting (`self.pair_games` from `data/matches_training.json`) to shrink `_enemy_matchups()` (`pair_games / (pair_games + 25)`) and filter `adv_mat` insights at `pair_games >= 20`. Replaced raw 5v5 `counter_enemy` labels with kit-grounded `anti_phys_burst` (`"กันเบิร์สกายภาพ {0}"`) and Roam `anti_cc` (`"ช่วยกัน CC จาก {0}"`), gated `survives_lane` on same-lane evidence (`lane_games >= 15`, `best_edge > 0.045`), and added `lane_strong_against` (`lanes[i, lane] >= 0.30`).
  - **Lane-Aware UI Wording & Dialog Unit Fix (`frontend/src/api/ranked.ts`, `RankAssistantView.tsx`, `englishMessages.ts`):** Differentiated same-lane highlights (`"ชนะ {0}"` / `"ชนะทาง {0}"`) from cross-lane highlights (`"รับมือ {0} ดี"` / `"รับมือ {0} ได้ดี"`), changed dialog label to `"รับมือได้ดีเมื่อเจอ"`, synced EN translations, and corrected Inspect dialog threshold units from `±0.05` to `±3.5` (`2.5` for synergy).
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-BDSGRxFy.js` (`251.32 kB`), `RankAssistantView-CyqA7ubY.js` (`38.02 kB`), `englishMessages-iWdUFqBV.js` (`227.12 kB`), and `dist-prod/assets/index-C8x4B642.css` (`136.13 kB`).
- **Verification:** Local `ruff`, `oxlint` (`0` warnings/errors), `dist` + `dist-prod` builds, `audit_copy_i18n.py` (`0` missing keys), `preflight_check.py`, and full `pytest` (`243 passed`) passed. Live VM containers (`deploy-app-1`, `rov-cloudflared`, `deploy-caddy-1`), `/health` (`200`), and `POST /predict/ranked` (`D'Arcy` zero false counters, `Aoi` -> `Stuart` `anti_phys_burst`, `Chaugnar` -> `Enzo` no false counter, `Grakk` -> `Y'bneth`/`Toro`/`Thane` `anti_cc`, `lane_strong_against` subset checks) verified.
- **VM Sync Policy Note:** Only production commit `3fca636` was pulled on the VM; follow-up tests/docs commit is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-06 23:16 (UTC+7) — Ally-Lane Synergy Filtering & Short `"เลือกตำแหน่ง"` Toolbar Label (`49cdf63`)
- **Pulled & Rebuilt from `main` (`49cdf63`, fast-forward from `524dbf3`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261206-r9` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `49cdf63`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Open-Ally-Lane Filtering (`src/schemas.py`, `src/predictor.py`, `src/ranked_assistant.py`, `frontend/src/api/ranked.ts`, `RankAssistantView.tsx`):** Added optional `ally_pick_lanes` to `RankedPredictRequest` and `_ranked_cache_key()`, refactored lane resolution into `_resolve_locked_lanes()`, computed `eff_ally_open` excluding both the user's `position` lane and all filled/locked ally lanes, and filtered `ally_meta_mask` so duplicate-lane carries like `Violet` no longer appear in `synergizes_with` once an ally ADC is picked.
  - **Toolbar Position Label (`RankAssistantView.tsx`, `englishMessages.ts`):** Added `"เลือกตำแหน่ง"` (`Choose position`) cleanly into the top bar on mobile (`< lg` beside `[ฮีโร่ถนัด]`/`[เริ่มเกมใหม่]`) and desktop (`lg:` directly before the 5-lane selector, height `44.0 px`).
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-BwB7_34m.js` (`251.32 kB`), `RankAssistantView-DEK27nhz.js` (`37.14 kB`), `englishMessages-DhJEmVHB.js` (`226.20 kB`), and `dist-prod/assets/index-C8x4B642.css` (`136.13 kB`).
- **Verification:** Local `ruff`, `oxlint` (`0` warnings/errors), `dist` + `dist-prod` builds, `audit_copy_i18n.py` (`0` missing keys), `pytest` (`35 passed`), and `audit_ux_ui.py` (`[PASS]`) passed. Live VM containers (`deploy-app-1`, `rov-cloudflared`, `deploy-caddy-1`), `/health` (`200`), `POST /predict/ranked` (`Roam` + `Hayate` in `Dragon_Lane` -> `Y'bneth` synergies `['Riktor', 'Airi', 'Taara']`, `SYNERGY_FILTER_OK`), and live Playwright (`360x740`: `label_visible=1`, `controls_h=84.0`, `ovf=False`, `errs=[]`; `1280x800`: `label_visible=1`, `controls_h=44.0`, `ovf=False`, `errs=[]`) all verified.
- **VM Sync Policy Note:** Only production commit `49cdf63` was pulled on the VM; follow-up docs/tests commit is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-06 23:01 (UTC+7) — Centered Mobile Modals, 3-Line Ranked Card Details & Fixed-Gap Scroller (`524dbf3`)
- **Pulled & Rebuilt from `main` (`524dbf3`, fast-forward from `5b543ac`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261206-r8` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `524dbf3`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Centered Mobile Popups (`frontend/src/components/Modal.tsx`):** Replaced mobile bottom-sheet `items-end` / `max-sm:rounded-b-none` overrides with centered `items-center p-3` and `clip-chamfer` across all viewports.
  - **Raised Card Header, 3-Line Details & Capped Gap (`frontend/src/components/RankAssistantView.tsx`, `frontend/src/i18n/englishMessages.ts`):** Added `cardDetailLines()` and `CARD_MATCHUP_REASONS` supporting every `reason_code` (`counter_enemy`, `survives_lane`, `comfort_pool`, `fits_position`, `comp_*`, `anti_threat`, `safe_first`), extended `h-[68%]` scrim and raised hero title for up to 3 compact detail lines (`พิกต้นได้ · ชนะ ...`, `ชนะทาง ...`, `เข้าขา ...`, `ระวัง ...`), and switched the Top-5 scroller to a `[container-type:size]` flex scroller capping inter-card gap at `6 px` mobile / `12 px` desktop across `1280px` and `1920px+`.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-B7fqw_gR.js` (`251.32 kB`), `RankAssistantView-CoDp_Zdv.js` (`36.73 kB`), `englishMessages-BMf7-K-h.js` (`226.14 kB`), and `dist-prod/assets/index-DTGtOOJy.css` (`136.13 kB`).
- **Verification:** Local `oxlint` (`0` warnings/errors), `dist` + `dist-prod` builds, `audit_copy_i18n.py` (`0` missing keys), and `audit_ux_ui.py` (`[PASS]`) passed. Live VM containers (`deploy-app-1`, `rov-cloudflared`, `deploy-caddy-1`), `/health` (`200`), and live Playwright measurements on `https://minidraft.app/rank` (`360x740`: `gap=6.0px`, `peek3=22.0px`, 3 detail lines, `center=378.0/370.0`; `1280x800`: `gap=12.0px`; `1920x1080`: `gap=12.0px`, `ovf=False`, `errs=[]`) all verified.
- **VM Sync Policy Note:** Only production commit `524dbf3` was pulled on the VM; follow-up docs commit is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-06 22:47 (UTC+7) — Cross-Lane Matchup & Synergy Insights on Ranked Cards and Inspect Dialog (`5b543ac`)
- **Pulled & Rebuilt from `main` (`5b543ac`, fast-forward from `3efc196`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261206-r7` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `5b543ac`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Backend & Schema (`src/schemas.py`, `src/ranked_assistant.py`):** Added `strong_against`, `watch_out`, and `synergizes_with` (up to 3 open-lane meta heroes each, derived from precomputed `adv_mat` and `synergy` matrices while excluding picked/excluded heroes and closed enemy lanes).
  - **UI & i18n (`frontend/src/api/ranked.ts`, `frontend/src/components/RankAssistantView.tsx`, `frontend/src/i18n/englishMessages.ts`):** Updated `safe_first` cards to highlight the top meta matchup (`พิกต้นได้ · ชนะ {0}`), expanded the Inspect dialog summary, and added `ชนะทางเมต้า`, `ระวังตัวแก้ทาง`, and `เล่นคู่เข้าขากับ` detail rows below the Early Pick Safety meter.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-ChAT_5k3.js` (`251.50 kB`), `RankAssistantView-DtCTsFe4.js` (`35.93 kB`), `englishMessages-C7x8JVG7.js` (`225.55 kB`), and `dist-prod/assets/index-DUrZn_XI.css` (`136.39 kB`).
- **Verification:** Local `ruff`, `oxlint` (`0` warnings/errors), `dist` + `dist-prod` builds, `audit_copy_i18n.py`, `pytest` (`36 passed`), and `audit_ux_ui.py` (`[PASS]`) passed. Live VM containers (`deploy-app-1`, `rov-cloudflared`, `deploy-caddy-1`), `/health` (`200`), `/predict/ranked` insight lists (`Marja`, `Qi`, `Florentino`), and live Playwright `360x740` (`CARD_TEXTS` + `Qi` dialog showing `strong_against`/`watch_out`/`synergizes_with`, `OVF: False`, `ERRS: []`) all verified.
- **VM Sync Policy Note:** Only production commit `5b543ac` was pulled on the VM; follow-up docs/tests commit is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-06 22:41 (UTC+7) — Ranked Top-5 Horizontal Scroller Peek Fix (`3efc196`)
- **Pulled & Rebuilt from `main` (`3efc196`, fast-forward from `619ccf1`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261206-r6` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `3efc196`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Updated `frontend/src/components/RankAssistantView.tsx` scroller track sizing to `auto-cols-[calc((100%_-_2.5rem)/3)] lg:auto-cols-[calc((100%_-_3rem)/3.25)]` so the 4th card's left edge clearly peeks inside the horizontal scroller on both mobile (`+22.0 px` at `360x740`) and desktop (`+41.1 px` at `1280x800`) without breaking `3:5` card geometry or introducing page overflow.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-B2m_-lsF.js` (`251.50 kB`), `RankAssistantView-DJloWwiF.js` (`34.52 kB`), `englishMessages-Ml5FwOW8.js` (`225.16 kB`), and `dist-prod/assets/index-bSGktgYz.css` (`136.33 kB`).
- **Verification:** Local `ruff`, `oxlint` (`0` warnings/errors), `vite build`, `test_skills_sync.py` (`2 passed`), and `audit_ux_ui.py` (`[PASS]` including `peek >= 10` assertion) passed before push. Live containers (`deploy-app-1`, `rov-cloudflared`, `deploy-caddy-1`), `/health` (`200 {"status":"healthy","model_loaded":true}`), and live Playwright measurements on `https://minidraft.app/rank` (`360x740`: `card3_peek=22.0px`, `1280x800`: `card3_peek=41.1px`, `count=5`, `page_ovf=False`, `errs=[]`) all verified.
- **VM Sync Policy Note:** Only production commit `3efc196` was pulled on the VM; follow-up docs/audit commit is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-06 22:34 (UTC+7) — Ranked Mode SOTA v2 Meta Scoring & Top-5 Horizontal Card Scroller (`619ccf1`)
- **Pulled & Rebuilt from `main` (`619ccf1`, fast-forward from `d1b508c`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261206-r5` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `619ccf1`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Ranked Meta Calibration (`src/ranked_assistant.py`):** Precomputed empty-board Phase-1 Pick prior (`sota_prior`) from `sota_draft_gnn_transformer.onnx`, reweighted `self.meta` toward real pro presence (`0.32 * pres^0.65`) and SOTA v2 prior (`0.14`) while shrinking win-rate inflation and penalizing `< 6%` presence off-meta picks, and shrank `_early_safety()` confidence on sparse `130x130` counter rows (`picks`, `presence`, `nz_counter`) toward neutral `0.52` so low-sample picks (`Teeri`, `Kaine`, `Aleister`, `Helen`, `Kriknak`, `Zanis`) no longer overtake meta staples.
  - **Top-5 Horizontal Scroller (`frontend/src/api/ranked.ts`, `frontend/src/components/RankAssistantView.tsx`):** Requested `top_k: 8` and converted the recommendation strip to a `grid-flow-col` horizontal scroller with `snap-x snap-mandatory`, showing Top 5 `aspect-[3/5]` TCG cards without changing card height or introducing page horizontal overflow.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-B-HLVp5C.js` (`251.50 kB`), `RankAssistantView-NHUPv54_.js` (`34.51 kB`), `englishMessages-Ml5FwOW8.js` (`225.16 kB`), and `dist-prod/assets/index-D7HjMdu8.css` (`136.33 kB`).
- **Verification:** Local `ruff`, `oxlint` (`0` warnings/errors), `VITE_DRAFT_ONLY=true` `vite build`, `audit_copy_i18n.py`, `audit_arch_perf.py --skip-bench`, `audit_security.py`, `pytest` (`68 passed`), and Playwright `audit_ux_ui.py` (`[PASS]`) all passed. Live VM `/health` (`200`), all 5 `/predict/ranked` lanes (Top-5 meta verified: DS `Marja`/`Qi`/`Florentino`, JG `Sinestrea`/`Billow`/`Eland'orr`, Mid `Rouie`/`Lorion`/`Zata`, ADC `Eland'orr`/`Valhein`/`Violet`, Roam `Y'bneth`/`Toro`/`TeeMee`), SQLite DB (`users: 1261`, `billing_orders: 7`, `billing_passes: 130`, `user_ranked_pools: 1`), and live Playwright `360x740` + `1280x800` on `https://minidraft.app/rank` (`count=5`, `can_scroll=True`, `page_ovf=False`, `errs=[]`) all passed.
- **VM Sync Policy Note:** Only production commit `619ccf1` was pulled on the VM; follow-up docs/tests/UX-audit commit is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-06 22:15 (UTC+7) — SOTA v2 (Trial #50), Live Ranked Mode (`/rank`) Launch & Full-Stack Optimization Release (`d1b508c`)
- **Pulled & Rebuilt from `main` (`d1b508c`, fast-forward from `0ae895a`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261206-r4` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `d1b508c`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - **Model & Meta Intelligence Upgrade:** Upgraded production checkpoint to Parsimonious SOTA v2 (`Trial #50`, `Val Loss = 2.78369`, `WinAcc = 58.21%`) trained on `3,570` 2025–2026 games (`100%` screenshot-verified 2026 pick order) plus empirical emerging Dragon Lane flex-Fighter support in `src/predictor.py`.
  - **Live Ranked Pick Assistant Launch (`/rank`, `/predict/ranked`, `/draft/ranked-pool`):** Enabled the interactive TCG-style Live Ranked Mode on production with pre-warmed `RankedScorer`, thread-safe order-independent LRU cache (`256` entries server-side, `64` entries client-side), survivorship-bias safety shrinkage, strict lane filtering, and isolated cross-device Ranked comfort pool sync (`user_ranked_pools` SQLite table with `X-Expected-User` and `Cache-Control: no-store`).
  - **Full-Stack Security, DB Atomicity & Frontend Perf Fixes:** Added `MAX_EPOCH_MS` and NaN/range bounds (`src/schemas.py`, `src/billing.py`), `BEGIN IMMEDIATE` + `SAVEPOINT` atomicity across OAuth/history/survey/visit writes (`src/db.py`), lock-free `.model_copy(deep=True)` (`src/predictor.py`), `PracticeDraftView` focus-sync race protection, `BillingSandbox` error clearing, `sw.js` offline `503` guard, `ScrimDashboardView` 375px `min-w-0`/`overflow-auto`, and `App.tsx` `pageshow` bfcache refresh.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-CEA_Fzoq.js` (`251.50 kB`), `RankAssistantView-C8SfTyqS.js` (`34.32 kB`), `englishMessages-Ml5FwOW8.js` (`225.16 kB`), and `dist-prod/assets/index-CUtZ_UPI.css` (`135.92 kB`).
- **Verification:** Local `ruff check/format`, `oxlint` (`0` warnings/errors), `VITE_DRAFT_ONLY=true` `vite build`, `audit_copy_i18n.py`, `audit_security.py`, and `pytest` (46 passed across ranked, security, regressions, golden snapshots) all passed before push. Live VM containers (`deploy-app-1`, `rov-cloudflared`, `deploy-caddy-1`), SQLite DB integrity (`users: 1261`, `billing_orders: 7`, `billing_passes: 130`, `user_ranked_pools: 0`), `https://minidraft.app/health` (`200`), `POST https://minidraft.app/predict/ranked` (`200`), `GET /draft/ranked-pool` (`401 no-store`), and live Playwright mobile `360x740` E2E on `https://minidraft.app/rank` (`h1=1`, `cards=3`, `overflow=False`, `errs=[]`) all passed.
- **VM Sync Policy Note:** Only production commit `d1b508c` was pulled on the VM; follow-up docs/tests/wiki/skills commit is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-06 11:27 (UTC+7) — Match Terminology Unification, Simplified History Manage Menu, Inline Team Rename & Combined Match Editor (`0ae895a`)
- **Pulled & Rebuilt from `main` (`0ae895a`, fast-forward from `5d8e04c`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261206-r3` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `0ae895a`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Unified all user-facing Thai/English terminology from `ซีรีส์` / `Series` to `แมตช์` / `Match` across `frontend/src/`.
  - Simplified `DraftHistoryModal.tsx` by moving JSON Import/Export, Tournament assignment, and Clear All into a `จัดการ` (`Manage`) menu, shortening match row buttons to Share + Edit, hiding tournament filter bars until tournaments exist, and replacing `TournamentField.tsx` with a single editable combobox.
  - Combined match/team/game renaming and tournament assignment into `RenameHistoryItemDialog.tsx`, backed by transactional tournament updates in `src/billing.py` (`HistorySeriesEdit.tournament`) and `src/db.py` (`edit_team_history_series`).
  - Added `InlineTeamName` click-to-edit on the Draft Board strip (`DraftBoardView.tsx`), placed `บันทึก → แมตช์ใหม่` (`Save → New Match`) in `FinishGameModal.tsx` strictly on Game 7 (keeping a 2-row 3-button footer across all Games 1–7), and fixed `< sm` `ConfirmDialog.tsx` 3-button stacking (`order-last col-span-2` on `discardAction`).
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-CAMBukNh.js` (`250.86 kB`), `DraftHistoryModal-B9wRzrSA.js` (`70.32 kB`), `FinishGameModal-BKV5RTBM.js` (`4.76 kB`), `englishMessages-B1kETUDn.js` (`221.03 kB`), and `dist-prod/assets/index-CvNpp7ld.css` (`122.50 kB`).
- **Verification:** Pre-deploy local checks (`oxlint` 0 errors/warnings, `tsc --noEmit` 0 errors, `npm run build`, `audit_copy_i18n.py` `[PASS]`, `audit_ux_ui.py` `[PASS]`, `pytest` 59 passed across billing/regressions/inbox/skills-sync, `inspect_frontend_e2e.py` `[PASS]`, plus 3 independent read-only QA subagents covering Mobile 320–390px, History/Tournament/Team 403, and Backend edge cases) all passed. Live VM `/health` (`200 {"status":"healthy","model_loaded":true}`), container status (`deploy-app-1`, `deploy-caddy-1`, `rov-cloudflared`), SQLite DB integrity (`users: 1249`, `billing_orders: 7`, `billing_passes: 126`), and live Playwright `360x740` verification (`index-CAMBukNh.js` loaded, `0` console/page errors, `0` overflow, inline team rename, and `จัดการ` menu verified) all passed.
- **VM Sync Policy Note:** Only production commit `0ae895a` was pulled on the VM; follow-up docs/tests/audit commit (`tests/test_billing.py`, `audit_ux_ui.py` + `.claude` mirror, `docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-06 09:43 (UTC+7) — Post-Draft Save CTA & Unsaved Draft Guard Prompts (`5d8e04c`)
- **Pulled & Rebuilt from `main` (`5d8e04c`, fast-forward from `aabb949`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261206-r2` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `5d8e04c`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Added an inline gold `บันทึกเกม {N}` CTA button beside the `ฮีโร่` / `แผนการเล่น` toggle when a draft is complete and unsaved (`frontend/src/components/DraftBoardView.tsx`).
  - Added smart `ConfirmDialog` prompts when clicking a locked next game (`G{N+1}`) or attempting to Reset / start a New Series with an unsaved completed draft, including an explicit `discardAction` (`ConfirmDialog.tsx`, `ScoreBar.tsx`, `useDraft.ts`, `englishMessages.ts`).
  - Replaced two split count labels in `DraftBoardView.tsx` and `GlobalBanModal.tsx` with parameterized `t(...)` messages, clearing the last `audit_copy_i18n.py` warnings.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-BDn6LvdN.js` (`248.99 kB`), `englishMessages-DkGwMPJj.js` (`221.34 kB`), and `dist-prod/assets/index-Bkfw7VgV.css` (`121.50 kB`).
- **Verification:** Local `oxlint` (`0` errors/warnings), `tsc --noEmit` (`0` errors), and `audit_copy_i18n.py` (`[PASS]`, `0` missing keys, `0` warnings) all passed. In-container `/health` (`200 {"status":"healthy","model_loaded":true}`), container status (`deploy-app-1`, `deploy-caddy-1`, `rov-cloudflared`), SQLite DB integrity (`users: 1249`, `billing_orders: 7`, `billing_passes: 126`), and live Playwright `360x740` E2E verification (`index-BDn6LvdN.js` loaded, `0` console/page errors, `0` horizontal overflow, inline `บันทึกเกม 1` CTA visible, locked `G2` prompt and `Reset draft` 3-button discard/save prompt verified) all passed.
- **VM Sync Policy Note:** Only production commit `5d8e04c` was pulled on the VM; follow-up docs commit (`docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-06 09:17 (UTC+7) — FinishGameModal Arrow Cleanup & Post-Draft Global Ban Symmetry (`aabb949`)
- **Pulled & Rebuilt from `main` (`aabb949`, fast-forward from `1c24359`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261206-r1` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `aabb949`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Updated `frontend/src/components/FinishGameModal.tsx` to remove the redundant `<ArrowRight />` icon from the Save & Next button since `{t("บันทึก → เริ่มเกม {0}", gameNumber + 1)}` already includes the arrow.
  - Updated `frontend/src/components/HeroGrid.tsx` so when `currentStep === null` (post-draft Hero Grid view), Global Ban state applies symmetrically to heroes used by either team (`inBlueUsed || inRedUsed`) instead of defaulting to Blue-side turn semantics.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-Drko4pXc.js` (`246.77 kB`), `FinishGameModal-BSaqE1yi.js` (`4.23 kB`), `englishMessages-DXrzyjlL.js` (`220.17 kB`), and `dist-prod/assets/index-Bk-GCiTd.css` (`121.47 kB`).
- **Verification:** Local `oxlint` (`0` errors/warnings), `tsc -b && vite build`, and `audit_copy_i18n.py` (`[PASS]`, 0 missing EN keys) all passed. In-container `/health` (`200 {"status":"healthy","model_loaded":true}`), container status (`deploy-app-1`, `deploy-caddy-1`, `rov-cloudflared`), SQLite DB integrity (`users: 1248`, `billing_orders: 7`, `billing_passes: 125`), and live Playwright `360x740` E2E verification (`index-Drko4pXc.js` loaded, `0` console/page errors, `0` horizontal overflow, `FinishGameModal` Save & Next button `svgs: 0`, Game 2 post-draft Global Ban `5` Blue + `5` Red) all verified.
- **VM Sync Policy Note:** Only production commit `aabb949` was pulled on the VM; follow-up docs commit (`docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-05 21:14 (UTC+7) — Fixed-Width Game Badge Without Game 7 Ult Suffix (`1c24359`)
- **Pulled & Rebuilt from `main` (`1c24359`, fast-forward from `73fbc33`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261205-r3` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `1c24359`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Updated `frontend/src/components/DraftBoardView.tsx` to remove the `Ult` suffix on Game 7 and wrap the current-game badge in an `inline-grid` with a hidden `{t("เกม {0}", 7)}` sizer so its width remains fixed across Games 1–7 in both Thai and English.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-C73AQ8ST.js` (`246.71 kB`), `englishMessages-DXrzyjlL.js` (`220.17 kB`), and `dist-prod/assets/index-Bk-GCiTd.css` (`121.47 kB`).
- **Verification:** Local `oxlint` (`0` errors/warnings), `npm run build`, and `audit_copy_i18n.py` (`[PASS]`, 0 missing EN keys) all passed. Live `https://minidraft.app/health` (`200 {"status":"healthy","model_loaded":true}`), live HTML bundle (`index-C73AQ8ST.js`), container status (`deploy-app-1`, `deploy-caddy-1`, `rov-cloudflared`), and SQLite DB integrity (`users: 1243`, `billing_orders: 7`, `billing_passes: 124`) all verified.
- **VM Sync Policy Note:** Only production commit `1c24359` was pulled on the VM; follow-up docs commit (`docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-05 21:08 (UTC+7) — Current Game Strip, Series Progress Bar, Explicit Save Labels & Compact Mobile History Button (`73fbc33`)
- **Pulled & Rebuilt from `main` (`73fbc33`, fast-forward from `59ec327`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261205-r2` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `73fbc33`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Replaced the separate mobile `<select>` and desktop `G1–G7` pill with a unified responsive Series Match & Progress Strip (`frontend/src/components/DraftBoardView.tsx`) displaying Blue/Red team names + series scores, a bold gold `เกม {N}` (`Ult` on G7) badge, a 7-slot `G1–G7` bar with sliding active highlight, neutral saved backgrounds with winner-colored checkmarks, lock indicators, and an amber dot for complete unsaved drafts.
  - Compacted the History (`ประวัติซีรีส์`) button on `< sm` mobile viewports by hiding the `/500` limit suffix and inner count box border while keeping `h-8` touch target and `sm+` layout intact.
  - Updated `frontend/src/components/FinishGameModal.tsx` and `frontend/src/i18n/englishMessages.ts` to show explicit game numbers on save buttons (`บันทึกเกม {N}` and `บันทึก → เริ่มเกม {N+1}`).
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-CUFXln0c.js` (`246.60 kB`), `FinishGameModal-Dm8nDlRZ.js` (`4.30 kB`), `englishMessages-DXrzyjlL.js` (`220.17 kB`), and `dist-prod/assets/index-Bk-GCiTd.css` (`121.47 kB`).
- **Verification:** Local `oxlint` (`0` errors/warnings), `npm run build`, and `audit_copy_i18n.py` (`[PASS]`, 0 missing EN keys) all passed. Live `https://minidraft.app/health` (`200 {"status":"healthy","model_loaded":true}`), live HTML bundle (`index-CUFXln0c.js`), container status (`deploy-app-1`, `deploy-caddy-1`, `rov-cloudflared`), and SQLite DB integrity (`users: 1243`, `billing_orders: 7`, `billing_passes: 124`) all verified.
- **VM Sync Policy Note:** Only production commit `73fbc33` was pulled on the VM; follow-up docs/audit commit (`.agents/skills/frontend-e2e-inspector/scripts/audit_ux_ui.py`, `.claude/skills/frontend-e2e-inspector/scripts/audit_ux_ui.py`, `docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-05 20:03 (UTC+7) — Restore Hero Grid After Draft Completion (`59ec327`)
- **Pulled & Rebuilt from `main` (`59ec327`, fast-forward from `e647857`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261205-r1` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `59ec327`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Updated `frontend/src/components/DraftBoardView.tsx` so the Hero Grid remains visible by default after all 18 draft steps, added a `ฮีโร่` / `แผนการเล่น` toggle when the draft is complete (resetting back to the Hero Grid on slot edit, game switch, incomplete draft, or Global Ban conflict), kept the mobile bottom tab on `ฮีโร่ (N)`, and hid the mobile AI ribbon only while the Game Plan is open.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-CIF_BOj2.js` (`245.08 kB`), `DraftGamePlanPanel-C3w9xtk6.js` (`11.08 kB`), `englishMessages-kHWOYUsQ.js` (`219.85 kB`), and `dist-prod/assets/index-DUFCMl5O.css` (`119.62 kB`).
- **Verification:** Local `oxlint` (`0` errors/warnings), `npm run build`, and `audit_copy_i18n.py` (`[PASS]`, 0 missing EN keys) all passed. Live `https://minidraft.app/health` (`200 {"status":"healthy","model_loaded":true}`), live HTML bundle (`index-CIF_BOj2.js`), container status (`deploy-app-1`, `deploy-caddy-1`, `rov-cloudflared`), and SQLite DB integrity (`users: 1243`, `billing_orders: 7`, `billing_passes: 124`) all verified.
- **VM Sync Policy Note:** Only production commit `59ec327` was pulled on the VM; follow-up docs commit (`docs/PRODUCTION_RELEASES.md`, `docs/ROADMAP.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-02 20:02 (UTC+7) — 130 Hero Macro Profiles, Early AP Scaling & Eland'orr Roar Exception (`e647857`)
- **Pulled & Rebuilt from `main` (`e647857`, fast-forward from `fb9417b`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261202-r3` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `e647857`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched; frontend layers cached cleanly).
  - Upgraded `configs/macro_knowledge.json` (`130/130` hero macro profiles, `47` pro comp playbooks) and `src/game_plan.py` (`EARLY_AP_LV1_2 = 45.0` early AP scaling for Mages and ranged Supports, plus `Eland'orr` Dragon Lane `Roar` early trade & `2:00` Dragon burn callouts preserving Blue/Red symmetry).
- **Verification:** Local `ruff check/format`, `pytest -q tests/test_inbox_game_plan.py tests/test_bugfix_regressions.py` (`35 passed`), and `audit_regression_guard.py` (`72/72` predictor + `3/3` combat) all passed. Live `https://minidraft.app/health` (`200 {"status":"healthy","model_loaded":true}`), live `POST /draft/game-plan` (`200`, `Eland'orr` `Dragon_Lane` Roar callout + `Aya + Eland'orr` playbook note), container status (`deploy-app-1`, `deploy-caddy-1`, `rov-cloudflared`), and SQLite DB integrity (`users: 1212`, `billing_orders: 7`, `billing_passes: 112`) all verified.
- **VM Sync Policy Note:** Only production commit `e647857` was pulled on the VM; follow-up docs/script/tests commit (`scripts/build_macro_knowledge.py`, `tests/test_inbox_game_plan.py`, `docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-02 18:51 (UTC+7) — Tower Shield 4:00 & Soul Scroll Hotfix (`fb9417b`)
- **Pulled & Rebuilt from `main` (`fb9417b`, fast-forward from `ee9024c`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261202-r2` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `fb9417b`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Updated `configs/macro_knowledge.json` (`tower_shield_end_min: "4:00"`, `83` profiles including `Evita`) and `src/game_plan.py` (`4:00` fallback + aligned `2:00` Dragon vs `4:00` tower armor drop copy), and updated `"Tome of the Reaper"` to `"Soul Scroll"` across `src/game_plan.py`, `DraftGamePlanPanel.tsx`, and `englishMessages.ts`.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-iPOJ0jX-.js` (`244.07 kB`), `DraftGamePlanPanel-ChrxO7pK.js` (`11.08 kB`), `englishMessages-kHWOYUsQ.js` (`219.85 kB`), and `dist-prod/assets/index-DUFCMl5O.css` (`119.62 kB`).
- **Verification:** Local `ruff check/format`, `pytest -q tests/test_inbox_game_plan.py tests/test_bugfix_regressions.py` (`35 passed`), `oxlint` (`0` errors/warnings), `tsc -b && vite build`, and `audit_copy_i18n.py` (`[PASS]`). Live `https://minidraft.app/health` (`200 {"status":"healthy","model_loaded":true}`), live `POST /draft/game-plan` (`200`, `4:00` armor drop), live HTML bundle (`index-iPOJ0jX-.js`), container status (`deploy-app-1`, `deploy-caddy-1`, `rov-cloudflared`), and SQLite DB integrity (`users: 1211`, `billing_orders: 7`, `billing_passes: 112`) all verified.
- **VM Sync Policy Note:** Only production commit `fb9417b` was pulled on the VM; follow-up docs/script/tests commit (`scripts/build_macro_knowledge.py`, `tests/test_inbox_game_plan.py`, `docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-02 12:27 (UTC+7) — Empirical Macro Signals (`ee9024c`)
- **Pulled & Rebuilt from `main` (`ee9024c`, fast-forward from `b852c3b`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261202-r1` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `ee9024c`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Upgraded `configs/macro_knowledge.json` (`265.6 KB`) and `src/game_plan.py` with empirical 5-lane pro matchups (`565` pairs with `>= 5` games from 2025-2026 pro data), duo tempo curves (`1,483` pairs with `>= 12` games), and exact Lv.4 hero combat power (`130` heroes from `hero_level_stats.json` + `hero_skills_full.json`), powering `lanes` edges, `tempo`, and 2:00 `first_objective` calls symmetrically across Blue/Red.
- **Verification:** Local `ruff check/format`, `pytest -q tests/test_inbox_game_plan.py tests/test_bugfix_regressions.py` (`35 passed`), and `audit_regression_guard.py` (`72/72` predictor + `3/3` combat) all passed. In-container `/health` (`200 {"status":"healthy","model_loaded":true}`), live `POST /draft/game-plan`, container uptime (`deploy-app-1`, `deploy-caddy-1`, `rov-cloudflared`), and SQLite DB integrity (`users: 1201`, `billing_orders: 7`, `billing_passes: 109`) all verified.
- **VM Sync Policy Note:** Only production commit `ee9024c` was pulled on the VM; follow-up docs/script/tests commit (`scripts/build_macro_knowledge.py`, `tests/test_inbox_game_plan.py`, `docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-01 19:36 (UTC+7) — One-Time Announcement Popup (`b852c3b`)
- **Pulled & Rebuilt from `main` (`b852c3b`, fast-forward from `180d608`):**
  - Added lazy-loaded `AnnouncementPopupModal` (`frontend/src/components/InboxModal.tsx`, `frontend/src/App.tsx`, `frontend/src/i18n/englishMessages.ts`) that shows once per new unread broadcast (`minidraft_announcement_popped_v1:<scope>`) when entering the workspace with no blocking modal open, marking it read on dismiss/open-inbox.
  - Preserved server-side 1-broadcast unread capping for Guests in `frontend/src/hooks/useInbox.ts`.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-D1qkk8Xh.js` (`244.07 kB`), `InboxModal-CVucjyfa.js` (`7.62 kB`), and `englishMessages-CsggX4Jv.js` (`219.86 kB`).
- **Verification:** Local `oxlint`, `tsc -b && vite build`, and `audit_copy_i18n.py` passed (`0` errors/warnings); live `https://minidraft.app/` Playwright `390x844` smoke verified `index-D1qkk8Xh.js` loaded (`page_status: 200`, `overflow: False`, `errors: []`, `/health` `200`), and Playwright route verification confirmed the one-time popup opens once, persists `999` on dismiss, and stays suppressed on reload.
- **VM Sync Policy Note:** Only `b852c3b` was pulled on the VM; this docs update (`docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-01 19:28 (UTC+7) — Inbox Tab Latch & Red Unread Tab Badge (`180d608`)
- **Pulled & Rebuilt from `main` (`180d608`, fast-forward from `d88e4cf`):**
  - Latched the initial tab selection once on `InboxModal` load so marking Direct Messages as read does not snap the active tab back to Announcements (`frontend/src/components/InboxModal.tsx`), and changed the per-tab unread count badge from `bg-gold` to `bg-red text-white`.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-Da5vGEP7.js` (`243.15 kB`), and `InboxModal-CIeFKJti.js` (`5.41 kB`).
- **Verification:** Local `oxlint` and `tsc -b && vite build` passed; live `https://minidraft.app/` Playwright `390x844` smoke verified `index-Da5vGEP7.js` loaded (`page_status: 200`, `overflow: False`, `errors: []`, `/health` `200`).
- **VM Sync Policy Note:** Only `180d608` was pulled on the VM; this docs update (`docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-01 19:14 (UTC+7) — 2-Tab Inbox (Announcements vs Direct Messages), Admin Delete & Pre-Signup Unread Cap (`d88e4cf`)
- **Pulled & Rebuilt from `main` (`d88e4cf`, fast-forward from `ec289d1`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261201-r3` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `d88e4cf`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Split `InboxModal` into **`ประกาศ` (Announcements)** and **`ข้อความส่วนตัว` (Direct Messages)** tabs with per-tab unread badges, tab-scoped read marking, and automatic focus on unread Direct Messages (`src/schemas.py`, `src/db.py`, `frontend/src/components/InboxModal.tsx`, `frontend/src/types/inbox.ts`).
  - Added `DELETE /admin/inbox/messages/{message_id}` (`src/api.py`, `src/db.py`) and inline 2-step delete controls in `AdminDashboardView.tsx`, and capped pre-signup/Guest unread broadcast notifications at 1 latest message while keeping all announcements visible until deleted.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-vetIY6Pr.js` (`243.15 kB`), `InboxModal-BYfx9Rfv.js` (`5.27 kB`), `AdminDashboardView-BpTzJ6cI.js` (`70.60 kB`), `englishMessages-DCy4jJ37.js` (`219.74 kB`), and `dist-prod/assets/index-DUFCMl5O.css` (`119.62 kB`).
- **Verification:** Local `oxlint`, `tsc -b && vite build`, `audit_copy_i18n.py`, and `pytest -q tests/test_inbox_game_plan.py tests/test_bugfix_regressions.py` (`34 passed`) all passed. Live `https://minidraft.app/health` (`200 {"status":"healthy","model_loaded":true}`), `/inbox` (`200`), and Playwright `390x844` live smoke (`page_status: 200`, `has_new_bundle: True`, `overflow: False`, `errors: []`) all passed; SQLite DB intact (`users: 1194`, `billing_orders: 7`, `billing_passes: 109`, `inbox_messages: 0`).
- **VM Sync Policy Note:** Only production commit `d88e4cf` was pulled on the VM; follow-up docs/tests commit (`tests/test_inbox_game_plan.py`, `docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-01 18:57 (UTC+7) — Pro Macro Knowledge, Mid–Late Macro, Optional Winner Save & Nov 26 Skill Patch (`ec289d1`)
- **Pulled & Rebuilt from `main` (`ec289d1`, fast-forward from `fc159c7`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261201-r2` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `ec289d1`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched).
  - Shipped **Pro Macro Knowledge Base (`configs/macro_knowledge.json`)** (130 Bayesian-smoothed Early/Mid/Late tempo curves from 3,535 pro games, `2:00`/`3:00`/`8:00`/`15:00` patch timers, `82` hero macro profiles with `start_buff`/`mid_clear_tier`, and `33` pro comp playbooks), **Mid–Late Macro** (`split_push`, `objective_setup`, `global_pressure`), **`hyper_sustain` & `anti_heal` false-positive fix**, **`BETA` Game Plan badge & 1-click PostHog feedback bar (`game_plan_feedback`)**, **Optional Winner Save** in `FinishGameModal`, **Nov 26 2026 9-skill balance patch update** (`data/hero_skills_full.json`), and **Refreshed `UPDATE_HIGHLIGHTS`** in `PricingSurveyModal.tsx` (opened via Inbox).
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-DqZOpXkU.js` (`243.15 kB`), `DraftGamePlanPanel-BihyxRYm.js` (`11.08 kB`), `PricingSurveyModal-DXsUehG4.js` (`9.37 kB`), `englishMessages-BscU_6UM.js` (`219.37 kB`), and `dist-prod/assets/index-DUFCMl5O.css` (`119.62 kB`).
- **Verification:** Local `oxlint`, `tsc -b && vite build`, `audit_copy_i18n.py`, and `pytest -q tests/test_inbox_game_plan.py tests/test_bugfix_regressions.py tests/test_skills_sync.py` (`35 passed`) all passed. Live `https://minidraft.app/health` (`200 {"status":"healthy","model_loaded":true}`), live `POST /draft/game-plan` (`200`, `enemy_archetype: wombo_combo`, `anti_heal: ["Florentino"]`, `mid_late_macro` 3 calls, `Rouie + Valhein` playbook note), and Playwright `390x844` live smoke (`status: 200`, `has_new_bundle: True`, `overflow: False`, `errors: []`) all passed; SQLite DB intact (`users: 1194`, `billing_orders: 7`, `billing_passes: 109`, `inbox_messages: 0`).
- **VM Sync Policy Note:** Only production commit `ec289d1` was pulled on the VM; follow-up docs/scripts/tests commit (`scripts/build_macro_knowledge.py`, `tests/test_inbox_game_plan.py`, `audit_ux_ui.py`, `docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without another VM pull.

---

### 📅 2026-12-01 18:10 (UTC+7) — Game Plan + Early Macro, Series Share Cards, Inbox, Tournaments & Pre-Release Hardening (`fc159c7`)
- **Pulled & Rebuilt from `main` (`fc159c7`, fast-forward from `1c2d147`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261201-predeploy` inside `deploy-app-1`, verified VM sparse-checkout remained locked at `21` paths, pulled `fc159c7`, and rebuilt only `deploy-app-1` via `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` left untouched; `ROV_GEMINI_API_KEY` intentionally unset with the AI Coach Brief UI button removed).
  - Shipped **Post-Draft Game Plan Phase 1 + Early Macro Lv 1–4**, **Single & Bo1–Bo7 Series Share Cards** (`/cards/*.jpg` + `hero_cards.json` + in-memory decoded cache + iOS/WebKit `decode()` & deferred export revocation), **In-App Updates/DM Inbox & Admin Reply**, **Multi-Series Tournament Assignment & Duplicate Guard**, **Draft Save Funnel PostHog Tracking & Red-Side Practice Fix**, **Free Pro History/Cap Shortcut & Guest Login Redirect**, and **Auth/Billing/Backend Hardening**.
- **Bundles Built:** `dist-prod/index.html` (`3.54 kB`), `dist-prod/assets/index-CdRSmGXw.js` (`243.15 kB`), `DraftGamePlanPanel-BAzmpKYk.js` (`9.39 kB`), `SeriesShareModal-DRjDUMjn.js` (`7.37 kB`), and `dist-prod/assets/index-D8KAgNIn.css` (`119.40 kB`).
- **Verification:** Pre-release `run_all_audits.py` passed `14 / 14` checks; interactive localhost Playwright QA confirmed `0` bugs across 5 flows; live `https://minidraft.app/health`, `/hero_cards.json`, `/cards/Florentino.jpg`, and `/inbox` returned HTTP `200`; Playwright `390x844` live smoke test verified `index-CdRSmGXw.js` loaded (`has_new_bundle=True`, `overflow=False`, `errors=[]`); SQLite remained intact (`users: 1194`, `billing_orders: 7`, `billing_passes: 109`, `inbox_messages: 0`).
- **VM Sync Policy Note:** Only production commit `fc159c7` was pulled on the VM; follow-up docs/tests commits (`docs/PRODUCTION_RELEASES.md`, `tests/test_bugfix_regressions.py`, `CHANGELOG.md`) are pushed to `origin/main` without another VM pull.

---

### 📅 2026-11-28 18:49 (UTC+7) — Route Admin Stats Directly to the Admin Dashboard (`1c2d147`)
- **Pulled & Rebuilt from `main` (`1c2d147`, fast-forward from `82da23f`):**
  - Preserved the VM production-only sparse-checkout at `21` paths and rebuilt only `deploy-app-1` with `cd ~/rov/deploy && sudo docker compose up -d --build app`.
  - Removed the separate Admin Stats modal and changed the mobile drawer's Admin stats action to close the drawer and navigate to `/admin` through the existing SPA router in the same tab.
  - Kept `deploy-caddy-1`, `rov-cloudflared`, and persistent volume `deploy_rov_db_data` untouched.
- **Bundle Built:** `dist-prod/index.html` (`3.46 kB`), `dist-prod/assets/index-xHU1oPMo.js` (`231.53 kB`), and `dist-prod/assets/index-C9i2iZ6d.css` (`116.03 kB`).
- **Verification:** Local `oxlint` and `tsc -b && vite build` passed; `audit_copy_i18n.py` passed with two non-blocking legacy notices, `inspect_frontend_e2e.py` passed, and `audit_ux_ui.py` passed. Live `/health`, `/admin`, `/`, `MobileNavDrawer-Cuuzp29e.js`, and `AdminDashboardView-H75l1OpU.js` returned HTTP `200`; the drawer bundle includes the new Admin dashboard callback and no old stats-modal callback. `/app/db/rov_app.db` remained intact (`users: 1109`, `billing_orders: 6`, `billing_passes: 69`).
- **VM Sync Policy Note:** This release contains production frontend changes, so the VM was fast-forwarded to `1c2d147`; the follow-up release documentation will be pushed without another VM pull.

---

### 📅 2026-11-28 07:22 (UTC+7) — Stale Lazy-Chunk Auto-Reload Recovery (`82da23f`)
- **Pulled & Rebuilt from `main` (`82da23f`, fast-forward from `a00e221`)**:
  - Kept VM `git sparse-checkout` locked at `21` paths; rebuilt `deploy-app-1` cleanly via `sudo docker compose -f deploy/compose.yaml up -d --build app` (`dist-prod/assets/index-B4vWeHJK.js` `231.93 kB`, `index-Dg6RL5if.css` `116.37 kB`).
  - **`frontend/src/utils/chunkRecovery.ts`, `frontend/src/main.tsx`, `frontend/src/components/ErrorBoundary.tsx`**:
    - Added `initChunkErrorRecovery()` listening for `vite:preloadError` and `ErrorBoundary` catching stale dynamic-import chunk errors after a deploy.
    - Checks `navigator.onLine` and enforces a `60s` `sessionStorage` cooldown (`minidraft_chunk_reload_at`) before triggering `window.location.reload()` once so open tabs recover seamlessly without reload loops.
    - Updated `ErrorBoundary` fallback retry button to call `window.location.reload()` when a stale chunk error reaches the boundary (e.g. offline or within cooldown).
- **Verification**:
  - Local `oxlint` (`0` warnings/errors) and `tsc -b && vite build` passed; uncommitted Share Card dev files remained excluded and intact.
  - Live `https://minidraft.app/health` returned `200` (`{"status":"healthy","model_loaded":true}`), live `/` served `index-B4vWeHJK.js`, and Playwright verified `vite:preloadError` triggers 1 reload (`defaultPrevented: true`, `navs: 1 -> 2`) and skips an immediate 2nd dispatch (`defaultPrevented: false`, `navs: 2`, `0` console/page errors).
- **VM Sync Policy Note**: The subsequent docs-only commit (`docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-28 07:09 (UTC+7) — Compact Mobile Global Ban Single-Row Button (`a00e221`)
- **Pulled & Rebuilt from `main` (`a00e221`, fast-forward from `d0f4857`)**:
  - Kept VM `git sparse-checkout` locked at `21` paths; rebuilt `deploy-app-1` cleanly via `sudo docker compose -f deploy/compose.yaml up -d --build app` (`dist-prod/assets/index-82mCf4S0.js` `231.06 kB`, `index-Dg6RL5if.css` `116.37 kB`).
  - **`frontend/src/components/TeamColumn.tsx`**:
    - Collapsed the on-board Global Ban section on mobile (`md:hidden`) into a compact single-row tappable button (`46px` tall) showing `GLOBAL BAN` + count badge (`0` / `N` / `ULT`) + chevron/plus icon that opens `GlobalBanModal` on tap.
    - Preserved the full header + scrollable hero chip list (`hidden md:flex`) on tablet/desktop viewports (`md+`).
- **Verification**:
  - Local `oxlint` (`0` warnings/errors) and `tsc -b && vite build` passed; uncommitted Share Card dev work remained excluded and intact.
  - Live `https://minidraft.app/health` returned `200` (`{"status":"healthy","model_loaded":true}`), and live `/` served `index-82mCf4S0.js`.
  - Live Playwright verification with `20` Global Ban heroes: mobile `390x844` Teams tab remained `46px` tall (`"GLOBAL BAN 20"`, `visibleChipContainers: 0`, `gapPx: 8`, `overlap: false`, `overflowX: false`, `0` errors) and desktop `1366x768` rendered all `20` scrollable chips (`chipsScrollable: true`, `gapPx: 8`, `overlap: false`, `0` errors).
- **VM Sync Policy Note**: The subsequent docs-only commit (`docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-28 07:03 (UTC+7) — Prevent Global Ban Card from Overlapping Pick #5 (`d0f4857`)
- **Pulled & Rebuilt from `main` (`d0f4857`, fast-forward from `da515c4`)**:
  - Kept VM `git sparse-checkout` locked at `21` paths; rebuilt `deploy-app-1` cleanly via `sudo docker compose -f deploy/compose.yaml up -d --build app` (`dist-prod/assets/index-ByTWREAH.js` `229.18 kB`, `index-Dg6RL5if.css` `116.37 kB`).
  - **`frontend/src/components/TeamColumn.tsx`**:
    - Set `min-h-[234px]` on the 5-pick stack wrapper (`gap-1.5 xl:gap-2`) with `min-h-[42px]` per pick card so Pick #5 cannot overflow downward into the Global Ban section.
    - Replaced `shrink-0` on the on-board Global Ban / Hero Pool card with `min-h-0 max-h-[132px] shrink xl:max-h-[168px]` and converted the used-hero chips container to `min-h-0 flex-1 flex-wrap content-start overflow-y-auto` so long Global Ban lists scroll internally.
    - Switched the `variant="full"` `<section>` container from `overflow-hidden` to `overflow-y-auto` for ultra-short viewports.
- **Verification**:
  - Local `oxlint` (`0` warnings/errors) and `tsc -b && vite build` passed; uncommitted local Share Card dev work remained excluded and intact.
  - Live `https://minidraft.app/health` returned `200` (`{"status":"healthy","model_loaded":true}`), and live `/` served `index-ByTWREAH.js` + `index-Dg6RL5if.css`.
  - Live Playwright verification with `20` Global Ban heroes added via UI across `1366x768`, `1440x900`, and `390x844` (Mobile -> Teams tab) confirmed `overlap: false`, `gapPx: 8`, `chipsScrollable: true`, and `0` console/page errors.
- **VM Sync Policy Note**: The subsequent docs-only commit (`docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-28 00:08 (UTC+7) — Draft Reset Cache Fix & Retention/Combat/Sync Optimization (`da515c4`)
- **Pulled & Rebuilt from `main` (`da515c4`, fast-forward from `eb52a2b`)**:
  - Kept the VM `git sparse-checkout` locked at `21` paths (`deploy-app-1` rebuilt cleanly with `docker compose -f deploy/compose.yaml up -d --build app`, `deploy-caddy-1` unchanged).
  - **`frontend/src/hooks/useDraft.ts`**:
    - Fixed cached AI prediction restoration on `startNewSeries` from step 0, fast Undo-to-Redo, and same-board hydration (`hasPrediction = state.prediction !== EMPTY_PREDICTION` guard).
    - Added `previous?.locked` and `isSameRecordedDraft(previous, draftToRecord)` guard in `switchSeries` so locked or unchanged recorded games are not overwritten or parked into `unsavedDraftsRef`.
    - Split `serializedSyncIdentity` (`useMemo` excluding `winHistory`/`blueWinRate`) + `lastProcessedSyncStateRef` so UI loading/error flags do not re-run `JSON.stringify` over up to 500 `seriesGames`.
  - **`frontend/src/components/GlobalBanModal.tsx`**: Derived `maxUnlockedGame` directly from `gameUnlockStatuses`, eliminating a duplicate `getMaxUnlockedGame()` scan.
  - **`src/combat_calculator.py`**: Guarded skill casting against self-stasis (`me["stasis_until"] <= t`), added `include_summary: bool = True` to `duel()`, eliminated duplicate `candidates[0]` evaluation, and skipped 30-iteration level sweeps in `recommend_matchup_runes()` (~4x faster).
  - **`src/analytics.py`**: Optimized `_compute_markov_retention()` with pre-parsed per-client integer day offsets (`client_parsed`) instead of daily `isoformat()` formatting (~114x faster at scale with identical outputs).
- **Verification**:
  - Local `14/14` full-stack audit suite passed prior to commit (`ruff`, `oxlint`, `vite build`, entry bundle budget, `i18n`, `wikiskill preflight`, `pytest` including `tests/test_bugfix_regressions.py` + `test_skills_sync.py`, security, arch-perf, regression guard `72/72` + `3/3`, data guardian, E2E, Playwright UX/UI).
  - Live `https://minidraft.app/health` returned `{"status":"healthy","model_loaded":true}`; Playwright live check across `/`, `/practice`, and `/analytics` returned HTTP `200` with `0` console errors and `0` page errors.
- **VM Sync Policy Note**: The subsequent non-production commit (adding `tests/test_bugfix_regressions.py`, the `full-stack-bugfix-optimizer` skill, `AGENTS.md`, `docs/PRODUCTION_RELEASES.md`, and `CHANGELOG.md`) was pushed to `origin/main` and intentionally **NOT** pulled onto the VM (`21` sparse-checkout paths preserved).

### 📅 2026-11-27 23:36 (UTC+7) — Bug-Fix Hardening & Performance Optimization (`eb52a2b`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `b58a0b6` to `eb52a2b` (`main`, 21-path sparse-checkout intact). Uncommitted local dev Share Card work remained strictly excluded.
- **Performance Optimization (`frontend/src/utils/analytics.ts`, `src/api.py`):**
  - Switched `posthog-js` from top-level static import to lazy `import("posthog-js")` scheduled via `requestIdleCallback` (`timeout: 1500`) with bounded event queueing, shrinking `dist-prod` entry bundle `index-D_w9GAo2.js` from `592.88 kB` down to **`228.80 kB`** (`-364.08 kB`, `-61.4%`, zero >500 kB Vite chunk warning).
  - Pre-serialized `GET /heroes` JSON bytes at FastAPI startup (`_public_heroes_json_bytes` / `_dev_heroes_json_bytes`) and added `public, max-age=86400` `Cache-Control` for `/logo.png`, `/icon-192.png`, `/favicon.svg`, `/cards/`, and `/hero_cards.json`.
- **Backend Bug Fixes (`src/schemas.py`, `src/db.py`, `src/api.py`):** Capped `updatedAt`/`clearedAt` to `MAX_EPOCH_MS = 32_503_680_000_000` (year 3000) and wrapped `_fmt_epoch` against overflow in `/admin/users`; fixed team-member pass precedence vs personal `pro` pass + added `"source": "promo_free"` to `claim_free_pro_promo`; fixed `record_predict_telemetry` vs `record_daily_visit` race preserving `first_seen_date` and `device_*` counts; made `clear_user_practice_history` use `BEGIN IMMEDIATE` monotonic tombstones.
- **Frontend & SW Bug Fixes (`sw.js`, `analytics.ts`, `pwa.ts`, `LanguageProvider.tsx`, `BillingSandbox.tsx`, `ProfileView.tsx`, `PracticeDraftView.tsx`, `ScrimDashboardView.tsx`, `App.tsx`):** Disabled PostHog external script injection (`surveys.js`/`web-vitals`) fixing CSP console errors; bypassed SW navigation handling for `/auth/*`, `/privacy`, and network-only paths while guarding `"/"` HTML caching; preserved `deletedIds` and `pushSeqRef` in `PracticeDraftView` + added ConfirmDialog guard for active-game side switches; added `pageshow` `bfcache` recovery in `BillingSandbox`; fixed Scrim 422 default-team fallback and invalid `sortBy` resets; queued `force=true` auth refreshes across in-flight calls and added `pwa.ts` in-memory dismiss + promise `.catch` guards.
- **Live Verification (`20.2.210.230`):** Rebuilt `deploy-app-1` (`index-D_w9GAo2.js` `228.80 kB`, `module-nirBTNJt.js` `363.95 kB` lazy); verified `https://minidraft.app/health` (`200`, `{"status":"healthy","model_loaded":true}`), `GET https://minidraft.app/heroes` (`200`, `Cache-Control: public, max-age=3600`, `19,948` bytes), and Playwright across `/`, `/practice`, `/analytics` with **zero console/CSP errors** and **zero page errors**.
- **VM Sync Note:** Docs, tests, and auditor commit (`tests/test_bugfix_regressions.py`, `audit_ux_ui.py`, `PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-27 22:45 (UTC+7) — Direct 1-Click Draft Save Flow (`FinishGameModal`) on 18-Step Completion (`b58a0b6`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `85f06bf` to `b58a0b6` (`main`, 21-path sparse-checkout intact). Uncommitted local dev Share Card work remained strictly excluded.
- **Draft Save UX (`frontend/src/components/DraftBoardView.tsx`, `frontend/src/components/FinishGameModal.tsx`, `frontend/src/i18n/englishMessages.ts`):** Removed the intermediate `ConfirmDialog` step so completing all 18 draft steps opens `FinishGameModal` directly after `1,800 ms` (with a guard cancelling the timer if `confirmState !== null`). Updated modal copy to `"Save Game {N}"`, highlighted the gold-accented `"Save Without Winner"` button for saving drafts before a live match ends, changed the secondary close button to inspect-board wording, and added 2 synced EN translations.
- **Live Verification (`20.2.210.230`):** Rebuilt `deploy-app-1` (`dist-prod/assets/index-DiHgNR39.js` `592.88 kB`, `FinishGameModal-B0Rw8byW.js` `5.59 kB`, `englishMessages-D5GI6MRi.js` `208.11 kB`); verified `https://minidraft.app/health` (`200`, `{"status":"healthy","model_loaded":true}`), and ran a live Playwright 18-step completion E2E on `https://minidraft.app/` confirming `FinishGameModal` opens automatically after `1.8 s` with both the Save Without Winner and board-inspection actions and zero JS page errors.
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-27 22:16 (UTC+7) — EN `StableButtonLabel` Hotfix (`55c132c`) & iOS/iPadOS Safari PWA Install Guide (`85f06bf`)
- **Base Commits:** Fast-forwarded `~/rov` cleanly from `6e9434e` through `55c132c` and `85f06bf` (`main`, 21-path sparse-checkout intact). Uncommitted local dev Share Card work was strictly excluded from both commits.
- **EN Button Translation Hotfix (`55c132c`, `frontend/src/i18n/language.ts`, `frontend/src/components/StableButtonLabel.tsx`):** Updated `createTranslator()` to resolve `cachedEnglishMessages` dynamically at call time when `messages` is omitted (fixing the module-init `null` capture after lazy-loading `englishMessages.ts` in `fa137ac`), and added a defensive fallback in `StableButtonLabel` ensuring active `label` is always rendered visibly instead of leaving all stacked spans `invisible` when switching to English.
- **iOS / iPadOS Safari PWA Install Support (`85f06bf`, `frontend/src/utils/pwa.ts`, `frontend/src/components/MobileNavDrawer.tsx`, `frontend/src/i18n/englishMessages.ts`):** Because iOS/iPadOS Safari does not fire `beforeinstallprompt`, added `isIosDevice()` (covering `iPhone|iPad|iPod` plus iPadOS desktop-mode `MacIntel` with `maxTouchPoints > 1`) returning `canInstallIos` from `usePwaInstall()`. Clicking the install-app button on iOS/iPadOS expands a 2-step Safari Share -> Add to Home Screen guide inside the mobile drawer with synced EN translations.
- **Live Verification (`20.2.210.230`):** Rebuilt `deploy-app-1` (`dist-prod/assets/index-B20XqNtj.js` `593.30 kB`, `englishMessages-YyaWe75M.js` `207.95 kB`, `MobileNavDrawer-4d6nXBfK.js` `11.63 kB`, `index-CPVI40NI.css` `116.29 kB`); verified `https://minidraft.app/health` (`200`, `{"status":"healthy","model_loaded":true}`), Playwright live EN mode across `/`, `/practice`, `/analytics` (`0` invisible `StableButtonLabel` buttons), and Playwright iPhone Safari mobile viewport (`390x844`) confirming the install button expands the guide and switches cleanly to `"Install App"` + EN instructions.
- **VM Sync Note:** Docs-only commit recording these releases is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-27 15:37 (UTC+7) — Pure ONNX Runtime Production Container (PyTorch Removed) (`6e9434e`)
- **Base Commit:** Fast-forwarded `~/rov` from `48e4c99` through `c5673aa`, `c4eccf5`, and `6e9434e` (`main`, updated VM `git sparse-checkout` cleanly to `21` production paths replacing `.pt` with `.onnx` + `.meta.npz` + `requirements-prod.txt`).
- **Zero-Torch Serving (`src/league_utils.py`, `src/predictor.py`, `src/search/draft_mcts.py`, `src/api.py`, `scripts/export_onnx.py`):** Separated league encoding from training modules, exported pickle-safe `models/sota_draft_gnn_transformer.meta.npz` (`74.0 KB`), converted `run_model()` / `DraftMinimaxSearch` to pure NumPy, lazy-loaded PyTorch only for dev/HPC fallback, and updated `/health` in `src/api.py` to check `predictor.inference_model`.
- **Slim Docker Stack (`requirements-prod.txt`, `.dockerignore`, `Dockerfile`, `deploy/compose.yaml`):** Removed `torch` and training/HPO libraries from production Docker builds (`deploy-app:latest` image size `666MB`, pip install `18.0s`), defaulting `ROV_INFERENCE_BACKEND=onnx`.
- **Live Verification (`20.2.210.230`):** Verified `TORCH_ABSENT: OK` (`import torch` raises `ModuleNotFoundError`), `API_BACKEND: onnx`, `TORCH_IN_SYS: False`, `https://minidraft.app/health` (`200`, `{"status":"healthy","model_loaded":true}`), and `POST https://minidraft.app/predict` (`200`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-27 15:20 (UTC+7) — Mobile PWA, PostHog Analytics, ONNX Inference Support & CI/CD (`48e4c99`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `a6eccb8` to `48e4c99` (`main`, 19-path sparse-checkout intact).
- **Mobile PWA (`frontend/` & `src/api.py`):** Shipped `manifest.webmanifest`, `icon-192.png`, `sw.js` (caching hero avatars/assets while keeping API paths network-only), `usePwaInstall()` prompt in `MobileNavDrawer.tsx`, and `Cache-Control: no-cache` for `/sw.js` on FastAPI origin.
- **PostHog Analytics (`frontend/`, `deploy/.env`, `src/api.py`):** Configured `VITE_POSTHOG_KEY` + `VITE_POSTHOG_HOST` (`https://us.i.posthog.com`) in `deploy/.env` on VM, baked `phc_...` token into `dist-prod/assets/index-CVBi7Tl4.js`, and permitted PostHog `connect-src` origins in CSP.
- **ONNX Runtime (`src/predictor.py`, `src/search/draft_mcts.py`, `requirements.txt`):** Added `onnxruntime>=1.20.0` + `ROV_INFERENCE_BACKEND=auto|onnx|torch` support in backend (`models/sota_draft_gnn_transformer.pt` remains the active VM sparse-checkout model path for now).
- **Live Verification (`20.2.210.230`):** Rebuilt & started `deploy-app-1`; verified `https://minidraft.app/health` (`200`, `model_loaded: true`, PostHog CSP header), `https://minidraft.app/sw.js` (`200`, origin `Cache-Control: no-cache`), `https://minidraft.app/manifest.webmanifest` (`200`, contains `icon-192.png`), `https://minidraft.app/icon-192.png` (`200`, `42120` bytes), and confirmed PostHog project key presence inside `dist-prod/assets/index-CVBi7Tl4.js`.
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-27 11:59 (UTC+7) — Ignore Stale-Tab `/telemetry/visit` Ghost Pings & Clean `@eakkasit.k` DB Noise (`a6eccb8`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `286a1f0` to `a6eccb8` (`main`, 19-path sparse-checkout intact).
- **Backend Fix (`src/api.py`):** `record_daily_visit()` now returns `{"recorded": false, "visit_date": <today_th>}` without inserting into `daily_visits` whenever `device_type` is omitted (`None`, i.e., stale cached JS tabs waking from browser sleep).
- **Live Verification & DB Hygiene (`20.2.210.230`):** Rebuilt `deploy-app-1` via `deploy/compose.yaml`, verified `https://minidraft.app/health` (`200`), and confirmed live `POST /telemetry/visit` without `device_type` returns `{"recorded":false,"visit_date":"2026-11-27"}`. Removed `@eakkasit.k` (`user_id = 6`) ghost-ping rows from `/app/db/rov_app.db` (`3` rows from `daily_visits` on Nov 23/25/26, `2` rows from `user_usage_daily` on Nov 23/25; real activity on Nov 20, 21, 22, and 24 preserved).

### 📅 2026-11-27 11:14 (UTC+7) — Plain Coach-Friendly Scrim Analytics Copy (`286a1f0`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `b6641de` to `286a1f0` (`main`, 19-path sparse-checkout intact).
- **Analytics Terminology (`frontend/src/components/ScrimDashboardView.tsx`, `frontend/src/i18n/englishMessages.ts`):** Rewrote `MethodsReferenceCard`, `CiRangeBar`, statistical tooltips, and table/card labels (`WR ถ่วงน้ำหนัก`, `สถิติเจอแต่ละทีม`, removing `Wilson 95% CI`, `p=`, `Z=`, `Empirical Bayes`, `Bradley-Terry`, `Shannon Entropy`, `EWMA`, `Head-to-Head` jargon and unused `fmtPValue`), plus added 25 synced EN translations.
- **Live Verification (`20.2.210.230`):** Rebuilt & started `deploy-app-1` (`dist-prod/assets/index-8m0RJQkO.js` `226.38 kB`, `react-vendor-DpjQJ7Lb.js` `218.79 kB`, `createLucideIcon-FqRLNzYq.js` `5.34 kB`, `ScrimDashboardView-BvDf0Xt_.js` `157.10 kB`, `englishMessages-Co47WdZF.js` `207.45 kB`, `index-WR-kJNtJ.css` `116.25 kB`, `dist-prod/index.html` `3.13 kB`); verified `https://minidraft.app/health` (`200`), `https://minidraft.app/analytics` (`200`), and `/app/db/rov_app.db` (`users: 1078`, `promo_claims: 50`, `billing_orders: 6`, `billing_passes: 51`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-27 10:53 (UTC+7) — Clean Path Routing (`/analytics`, `/practice`, `/plans`, `/profile`, `/admin`) (`b6641de`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `774467a` to `b6641de` (`main`, 19-path sparse-checkout intact).
- **Frontend History API Routing (`frontend/src/utils/navigation.ts`, `App.tsx`, `vite.config.ts`, 7 UI components):** Replaced all hash-based routes (`#practice`, `#analytics`, `#plans`, `#profile`, `#admin`, `href="#"`) with `history.pushState` / `popstate` path navigation (`/`, `/practice`, `/analytics`, `/plans`, `/profile`, `/admin`) via `navigateTo` + `handleSpaLinkClick`, keeping same-page `#team-setup` anchor scrolling intact and refining Vite dev proxy regex so `/admin` and `/analytics` SPA pages stay on Vite while `/admin/*` and `/analytics/*` API calls proxy to FastAPI.
- **Backend SPA Routes & Billing Redirect (`src/api.py`, `src/billing.py`):** Registered `GET`/`HEAD` SPA routes for `/practice`, `/analytics`, `/plans`, `/profile`, `/admin` returning `FRONTEND_DIST/index.html` with `Cache-Control: no-cache` without colliding with `/analytics/*` or `/admin/*` endpoints, and updated Stripe `success_url` / `cancel_url` to `/profile`.
- **Live Verification (`20.2.210.230`):** Rebuilt & started `deploy-app-1` (`dist-prod/assets/index-JFMszWUU.js` `226.38 kB`, `react-vendor-DpjQJ7Lb.js` `218.79 kB`, `createLucideIcon-Bjkpe-ll.js` `5.34 kB`, `index-WR-kJNtJ.css` `116.25 kB`, `dist-prod/index.html` `3.13 kB`); verified `https://minidraft.app/health` (`200`), all 5 SPA URLs (`/analytics`, `/practice`, `/plans`, `/profile`, `/admin` -> `200 OK`, `Cache-Control: no-cache`), and `/app/db/rov_app.db` (`users: 1078`, `promo_claims: 50`, `billing_orders: 6`, `billing_passes: 51`).
- **VM Sync Note:** Tests & docs commit recording this release (`tests/test_billing.py`, `tests/test_perf_optimizations.py`, `docs/PRODUCTION_RELEASES.md`, `CHANGELOG.md`) is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-27 10:40 (UTC+7) — Unified Collapsible Analytics Cards & Sample Refetch Scroll-Jump Fix (`774467a`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `24918b6` to `774467a` (`main`, 19-path sparse-checkout intact).
- **Scrim Analytics UI (`frontend/src/components/scrim/ScrimAdvancedCards.tsx`, `frontend/src/components/ScrimDashboardView.tsx`):** Exported an enhanced `CollapsibleCard` (supporting `id`, `as`, `className`, `icon`, `badge`, `headerRight`) and wrapped all 14 main tournament/team analysis cards in `ScrimDashboardView.tsx` so every analytics card shares the same collapse toggle (`พับเก็บ / กางดู`), shrinking `ScrimDashboardView` chunk from `158.30 kB` to `155.43 kB`. Fixed sample-mode scroll jumps when toggling `PeriodDiffCard` period buttons (`ครึ่งแรก vs ครึ่งหลัง` / `7 วันล่าสุด vs ก่อนหน้า`) or filters by keeping the dashboard mounted during `sampleLoading` (unmounting only when `!sampleData`) with an `aria-busy` / `opacity-75` transition wrapper.
- **Live Verification (`20.2.210.230`):** Rebuilt & started `deploy-app-1` (`dist-prod/assets/index-CJhDewGW.js` `226.04 kB`, `react-vendor-DpjQJ7Lb.js` `218.79 kB`, `createLucideIcon-Bjkpe-ll.js` `5.34 kB`, `ScrimDashboardView-5lTuARk3.js` `155.43 kB`, `index-WR-kJNtJ.css` `116.25 kB`, `dist-prod/index.html` `3.13 kB`); verified `https://minidraft.app/health` (`200`), live HTML bundle references, and `/app/db/rov_app.db` (`users: 1077`, `promo_claims: 50`, `billing_orders: 6`, `billing_passes: 51`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-27 10:05 (UTC+7) — Delayed Draft Completion Save Prompts & Mobile Action Labels (`24918b6`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `668cc63` to `24918b6` (`main`, 19-path sparse-checkout intact).
- **Completion Prompts & Mobile Sub-Header (`frontend/src/components/DraftBoardView.tsx`, `frontend/src/i18n/englishMessages.ts`):** Added a `1,800 ms` delayed confirmation prompt when a draft transitions to 18 steps complete (if unsaved, conflict-free, unlocked, and not loaded from team history) offering direct save (`FinishGameModal` or upgrade modal) or board review, a `900 ms` delay before `promptNewMatchAfterGame7()` after recording Game 7 (with timer guards/cleanup on undo, modal opens, series changes, and unmount), and compact mobile labels (`ใหม่`, `บันทึก`/`บันทึกแล้ว`, `ล็อก`) in the Draft Board sub-header with 3 new EN i18n keys.
- **Live Verification (`20.2.210.230`):** Rebuilt & started `deploy-app-1` (`dist-prod/assets/index-44toL8zw.js` `226.04 kB`, `react-vendor-DpjQJ7Lb.js` `218.79 kB`, `createLucideIcon-Bjkpe-ll.js` `5.34 kB`, `index-DgKXZFWX.css` `116.22 kB`, `dist-prod/index.html` `3.13 kB`); verified `https://minidraft.app/health` (`200`), live HTML bundle references, and `/app/db/rov_app.db` (`users: 1076`, `promo_claims: 50`, `billing_orders: 6`, `billing_passes: 51`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-27 09:35 (UTC+7) — Hide `MiniDraft Home` Navbar Logo on Mobile Screens (`668cc63`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `fa137ac` to `668cc63` (`main`, 19-path sparse-checkout intact).
- **Mobile Navbar UI (`frontend/src/App.tsx`):** Updated the `MiniDraft Home` logo button (`aria-label="MiniDraft Home"`) from `inline-flex` to `hidden sm:inline-flex`, hiding it on viewports below `640px` (`sm`) while keeping it rendered on tablet/desktop screens (`MobileNavDrawer` retains the mobile drawer logo).
- **Live Verification (`20.2.210.230`):** Rebuilt & started `deploy-app-1` (`dist-prod/assets/index-vyhFz7zv.js` `224.55 kB`, `react-vendor-DpjQJ7Lb.js` `218.79 kB`, `createLucideIcon-CpX25kZH.js` `5.34 kB`, `index-3Q07jOHG.css` `116.22 kB`, `dist-prod/index.html` `3.13 kB`); verified `https://minidraft.app/health` (`200`), live HTML bundle references, and `/app/db/rov_app.db` (`users: 1076`, `promo_claims: 50`, `billing_orders: 6`, `billing_passes: 51`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-26 22:26 (UTC+7) — Full-Stack Performance Optimization (`fa137ac`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `ff7f2ec` to `fa137ac` (`main`, 19-path sparse-checkout intact).
- **Frontend Bundle & Initial Load (`frontend/`):** Dynamic-imported `englishMessages.ts` into a separate `201.92 kB` EN-only chunk (`createLucideIcon` dropped from `210.0 kB` to `5.34 kB`), split `react-vendor` (`218.79 kB`), lazy-loaded rare modals + `ScoutingReportModal` (`42.81 kB`) + `PracticeHistoryModal` (`9.80 kB`), prefetched `/heroes` in parallel with `/auth/me`, gated the `document.body` `MutationObserver`, stabilized `PracticeDraftView` callbacks/arrays for `HeroGrid`, and added `useDeferredValue` + `decoding="async"`.
- **Backend Inference, Lazy Init & HTTP Caching (`src/predictor.py`, `src/search/draft_mcts.py`, `src/api.py`, `deploy/compose.yaml`):** Added thread-safe LRU cache (`maxsize=512`, `0.069 ms` avg hit vs `5.87 ms` cold), switched `run_model()` to `torch.inference_mode()` without redundant `unavail` tensor creation, pinned `OMP_NUM_THREADS=1` / `MKL_NUM_THREADS=1` / `ROV_TORCH_NUM_THREADS=1`, lazy-loaded `CombatEngine`, and added `Cache-Control` headers (`immutable` for `/assets/*`, `max-age=86400` for `/avatars/*`, `max-age=3600` for `/heroes`).
- **SQLite Tuning, Indexes & Query Consolidation (`src/db.py`, `src/api.py`):** Enabled `PRAGMA synchronous=NORMAL` + `temp_store=MEMORY` + `cache_size=-16000`, added 7 missing indexes, dropped redundant `idx_hero_pools_owner`, removed `self._lock` from WAL-safe reads, and consolidated `GET /auth/me` and `GET /billing` via `get_auth_user_context()` and `get_billing_snapshot()`.
- **Live Verification (`20.2.210.230`):** Built & started `deploy-app-1` (`index-DZ579WS6.js` `224.54 kB`, `react-vendor-DpjQJ7Lb.js` `218.79 kB`, `index-3Q07jOHG.css` `116.22 kB`); verified `https://minidraft.app/health` (`200`), `/assets/index-DZ579WS6.js` (`immutable`), `/heroes` (`public, max-age=3600`), `/avatars/Valhein.jpg` (`public, max-age=86400`), and `/app/db/rov_app.db` (`PRAGMA synchronous = 1`, new indexes active, `users: 1067`, `promo_claims: 47`, `billing_orders: 5`, `billing_passes: 48`).
- **VM Sync Note:** Docs/tests commit recording this release (`CHANGELOG.md`, `docs/PRODUCTION_RELEASES.md`, `tests/test_perf_optimizations.py`) is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-26 21:49 (UTC+7) — Translucent Purple Owner Accents (`ff7f2ec`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `a29e4fe` to `ff7f2ec` (`main`, 19-path sparse-checkout intact).
- **Theme Alignment (`frontend/src/App.tsx`, `frontend/src/components/BillingSandbox.tsx`):** Replaced the maroon (`rose-*`) Owner `#profile` navbar button, `#plans` Owner preview notice, and `#profile` plans link with translucent purple styling (`purple-400/500/300/200`) matching the existing tier palette.
- **Live Verification (`20.2.210.230`):** Built & started `deploy-app-1` (`dist-prod/assets/index-CbKosdoR.js` `487.73 kB`, `index-Bh3zIg3X.css` `115.96 kB`), verified `https://minidraft.app/health` (`200`), and verified SQLite DB counts intact (`users: 1066`, `promo_claims: 47`, `billing_orders: 5`, `billing_passes: 48`).

### 📅 2026-11-26 21:44 (UTC+7) — Owner Read-Only `#plans` Preview (`a29e4fe`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `63b0930` to `a29e4fe` (`main`, 19-path sparse-checkout intact).
- **Owner Plans View (`frontend/src/components/BillingSandbox.tsx`, `frontend/src/i18n/englishMessages.ts`):** Added `catalogDisplayPackages` so owner accounts see the exact `#plans` layout regular users see (Pro, Duo, and Business cards, 30/90-day duration toggle, savings badges, comparison table, and standard tier CTA labels) with an Owner preview banner, checkout buttons disabled, and a `#plans` link on `#profile`.
- **Live Verification (`20.2.210.230`):** Built & started `deploy-app-1` (`dist-prod/assets/index-BYT79WHc.js` `487.73 kB`, `index-CFfhrfw3.css` `116.53 kB`), verified `https://minidraft.app/health` (`200`), and verified SQLite DB counts intact (`users: 1066`, `promo_claims: 47`, `billing_orders: 5`, `billing_passes: 48`).

### 📅 2026-11-26 21:39 (UTC+7) — Tier-Colored `#profile` Navbar Button & Maroon Owner Badge (`63b0930`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `0d6c73c` to `63b0930` (`main`, 19-path sparse-checkout intact).
- **Navbar Tier Styling (`frontend/src/App.tsx`):** Styled the `#profile` navbar button by active pass tier (`Owner` = maroon `border-rose-800 bg-rose-950/90 text-rose-200` + `Crown` icon, `Business` = `blue`, `Duo` = `good`, `Pro` = `gold`, `Free` = neutral).
- **Live Verification (`20.2.210.230`):** Deployed `dist-prod/assets/index-mHEU1SNF.js` (`487.73 kB`) + `index-ByPqdtLZ.css` (`115.76 kB`) and verified `https://minidraft.app/health` (`200`) and SQLite row counts (`users: 1066`, `promo_claims: 47`, `billing_orders: 5`, `billing_passes: 48`).

### 📅 2026-11-26 21:24 (UTC+7) — Funnel/Feature Telemetry & `#admin` Billing Orders History (`0d6c73c`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `5aec988` to `0d6c73c` (`main`, 19-path sparse-checkout intact).
- **Telemetry Keys & Analytics (`src/schemas.py`, `src/analytics.py`, `frontend/src/utils/telemetry.ts`, `App.tsx`, `DraftBoardView.tsx`, `PracticeDraftView.tsx`, `ScrimDashboardView.tsx`):** Added 12 lightweight aggregate telemetry counters (`tab_practice`, `tab_analytics`, `tab_plans`, `tab_profile`, `feat_scouting_pdf`, `feat_hero_pools`, `feat_global_ban`, `feat_practice_history`, `feat_practice_review`, `draft_started`, `practice_started`, `auth_skip_guest`) to `site_events_daily` and exposed them under `feature_usage` in `/admin/analytics` and `#admin`.
- **Billing Orders Table in `#admin` (`src/db.py`, `frontend/src/types/auth.ts`, `AdminDashboardView.tsx`):** Added `recent_orders` (latest `50` `billing_orders` rows across `paid`, `pending`, `closed` with `is_admin` badge) under a collapsible section in the `#admin` billing panel.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-0Er8RcO9.js` (`487.07 kB`), `dist-prod/assets/index-TJjZCR0r.css` (`114.20 kB`).
- **Verification:** `ruff check/format` clean, `pytest -q --tb=short tests/test_billing.py tests/test_api.py` (`72 passed`), `oxlint` (`0` warnings/errors), `vite build` & `build:prod`, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage), `preflight_check.py` (`[OK]`); live `https://minidraft.app/health` -> `200`, live HTML serving `assets/index-0Er8RcO9.js` and `assets/index-TJjZCR0r.css`; `/app/db/rov_app.db` intact (`users: 1064`, `promo_claims: 44`, `billing_orders: 5`, `billing_passes: 45`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-26 21:16 (UTC+7) — Team Onboarding, Free Pro Conversion & Expiry Nudges, Owner Pass, and Admin Revenue Separation (`5aec988`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `a821939` to `5aec988` (`main`, 19-path sparse-checkout intact).
- **Live DB Owner Pass Update (`/app/db/rov_app.db`):** Created online SQLite backup `/app/db/rov_app.db.bak-20261126-ownerpass` (`5,259,264` bytes) and updated `@chayanin5392` (`user_id = 3`) in `billing_passes` to `tier = 'team_pro'`, `expires_at = 4070908800` (`2099-01-01`).
- **Team Onboarding (`TeamSandbox.tsx`, `BillingSandbox.tsx`, `ScrimDashboardView.tsx`):** Added `#team-setup` anchor and a 3-step quick-start guide when a Duo/Business owner still has `members.length === 1`, plus actionable empty-state links in `#analytics` team history.
- **Free Pro Expiry & Willing Nudges (`src/db.py`, `src/schemas.py`, `src/billing.py`, `src/api.py`, `App.tsx`, `BillingSandbox.tsx`, `ScrimDashboardView.tsx`):** Exposed `pass_tier`, `pass_source`, `pass_expires_at` (`BillingPass.source`, `is_owner_account`), added `<= 4`-day navbar/mobile/profile expiry alerts for `promo_free` holders, added a dismissible navbar-strip Free Pro nudge for returning `willing` survey respondents, and surfaced the Free Pro CTA inside `#analytics` demo mode. Displayed `Owner` pass label on `#profile` for admin `team_pro` accounts.
- **Admin Revenue Separation (`src/db.py`, `src/api.py`, `AdminDashboardView.tsx`, `tests/test_billing.py`):** Passed `config.admin_usernames` into `get_admin_stats()`, separated admin test orders/passes (`is_admin`, `active_admin_passes`, `admin_test_orders`, `admin_test_revenue_thb`) from commercial metrics, and added the `แอดมิน / Owner` filter pill in `#admin`.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-31ipnxx8.js` (`486.66 kB`), `dist-prod/assets/index-C4BQQffz.css` (`114.16 kB`).
- **Verification:** `ruff check/format` clean, `pytest -q --tb=short tests/test_billing.py tests/test_api.py` (`72 passed`), `oxlint` (`0` warnings/errors), `vite build` & `build:prod`, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage), `preflight_check.py` (`[OK]`); live `https://minidraft.app/health` -> `200`, live HTML serving `assets/index-31ipnxx8.js` and `assets/index-C4BQQffz.css`; `/app/db/rov_app.db` intact (`users: 1063`, `promo_claims: 44`, `billing_orders: 5`, `billing_passes: 45`).
- **VM Sync Note:** Docs-only commit recording this release (plus `.wikiskill/wiki/production_deployment_and_ui.md` and `AGENTS.md` updates) is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-26 14:04 (UTC+7) — Real RPL 2026 Winter & Summer Sample Analytics Datasets (`a821939`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `3805788` to `a821939` (`main`, 19-path sparse-checkout intact).
- **Datasets (`configs/sample_scrim_rpl_2026_summer.json`, `configs/sample_scrim_rpl_2026_winter.json`):** Replaced the anonymized team aliases in the 291-game RPL 2026 Summer sample with authentic team codes (`BRU`, `FS`, `KOG`, `SLX`, `EA`, `TEN`, `BAC`, `GJC`, `HD`), and generated the 307-game (`76` series) RPL 2026 Winter server-side sample dataset with verified true pick order and 10-slot lane assignments.
- **Backend (`src/sample_analytics.py`, `src/api.py`, `tests/test_api.py`):** Added multi-dataset selection via `dataset` on `GET /analytics/sample` (`rpl-2026-winter` default `307` games, `rpl-2026-summer` `291` games, and legacy `sample-league-2026` alias) returning `availableTournaments` while keeping all raw match records strictly server-side.
- **Frontend (`frontend/src/api/sampleAnalytics.ts`, `frontend/src/components/ScrimDashboardView.tsx`):** Exposed both `RPL 2026 Winter (307)` and `RPL 2026 Summer (291)` in the Scrim Analytics tournament selector across sample/demo and paid modes, defaulting to `RPL 2026 Winter` + `BRU` with graceful fallback from cached legacy filters.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-8QUWNewd.js` (`483.64 kB`), `dist-prod/assets/index-C4BQQffz.css` (`114.16 kB`).
- **Verification:** `ruff check/format` clean, `pytest -q --tb=short tests/test_api.py` (`52 passed`), `oxlint` (`0` warnings/errors), `vite build` & `build:prod`, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage); live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-8QUWNewd.js` and `assets/index-C4BQQffz.css`, live `/analytics/sample` returning `RPL 2026 Winter` (`307` games) and `RPL 2026 Summer` (`291` games); `/app/db/rov_app.db` intact (`users: 1045`, `promo_claims: 36`, `billing_orders: 5`, `billing_passes: 37`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-26 08:38 (UTC+7) — Tiered Draft vs AI Practice History Limits (100 Free / 1,000 Pro) (`3805788`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `a4eaa1c` to `3805788` (`main`, 19-path sparse-checkout intact).
- **Backend (`src/db.py`, `src/schemas.py`, `src/api.py`, `tests/test_billing.py`):** Added `FREE_PRACTICE_HISTORY_LIMIT = 100` and `PAID_PRACTICE_HISTORY_LIMIT = 1000`, enforced per-user limit in `save_user_practice_history()`, raised `PracticeHistorySyncSchema.entries` `max_length` to `1000`, raised production `_MaxBodySizeMiddleware` cap on `PUT /draft/practice-history` to `2 MiB`, and exposed `practice_history_limit` on `/auth/me`.
- **Frontend (`types/auth.ts`, `utils/practiceHistory.ts`, `PracticeDraftView.tsx`, `PracticeHistoryModal.tsx`, `App.tsx`, `BillingSandbox.tsx`, `englishMessages.ts`):** Propagated `authUser.practice_history_limit` into practice history sanitization/merge/storage and `PracticeHistoryModal` cap indicator (`entries.length / maxHistory`), and added the `"ประวัติดราฟต์ vs AI"` (`100` Free / `1,000` Pro, Duo, Business) comparison row on `#plans`.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-BsjAkmLf.js` (`483.64 kB`), `dist-prod/assets/index-C4BQQffz.css` (`114.16 kB`).
- **Verification:** `ruff check/format` clean, `pytest -q --tb=short tests/test_billing.py tests/test_api.py` (`71 passed`), `oxlint` (`0` warnings/errors), `vite build` & `build:prod`, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage); live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-BsjAkmLf.js` and `assets/index-C4BQQffz.css`; `/app/db/rov_app.db` intact (`users: 1035`, `promo_claims: 31`, `billing_orders: 5`, `billing_passes: 32`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-26 07:03 (UTC+7) — Ghost-Tab Telemetry DB Cleanup & `#admin` `"ใช้งานจริง"` Filter Pill (`a4eaa1c`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `cb6ba65` to `a4eaa1c` (`main`, 19-path sparse-checkout intact).
- **Targeted Live DB Cleanup (`/app/db/rov_app.db`):**
  - Created online SQLite backup `/app/db/rov_app.db.bak-20261126-ghostcleanup` (`4,792,320` bytes) via `sqlite3.Connection.backup()`.
  - Verified zero draft, practice, promo, or billing rows for suspended-tab-only accounts `@kaisertz` (`id=273`) and `@nicee2925` (`id=349`), then removed `9` `daily_visits` rows and `7` `user_usage_daily` rows (`0` remaining for both accounts; `users: 1034` intact).
- **Frontend (`AdminDashboardView.tsx`):** Added the `"ใช้งานจริง"` (`engaged`: `saved_series_games >= 1 || practice_games >= 1 || draft_step_index >= 1 || predict_calls >= 2`) filter pill in the `#admin` user activity table.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-DHp6DXP3.js` (`483.54 kB`), `dist-prod/assets/index-C4BQQffz.css` (`114.16 kB`).
- **Verification:** `oxlint` (`0` warnings/errors), `vite build` & `build:prod`; live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-DHp6DXP3.js` and `assets/index-C4BQQffz.css`; `/app/db/rov_app.db` intact (`users: 1034`, `promo_claims: 31`, `billing_orders: 5`, `billing_passes: 32`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-26 06:53 (UTC+7) — Interaction-Gated Daily Visit & Active-Board Predict Telemetry (`cb6ba65`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `b8cd831` to `cb6ba65` (`main`, 19-path sparse-checkout intact).
- **Summary (`frontend/src/App.tsx`, `src/api.py`, `tests/test_api.py`):** Gated the once-per-day `POST /telemetry/visit` ping on `document.visibilityState === "visible"` plus a real `pointerdown`/`keydown` user interaction, and skipped `record_predict_telemetry` on empty `0/18` preload `/predict` calls (`ally_bans`, `enemy_bans`, `ally_picks`, `enemy_picks`, and global bans all empty) so background/suspended mobile tab reloads no longer inflate DAU or `predict_count`.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-BrZ7xUyP.js` (`483.54 kB`), `dist-prod/assets/index-C4BQQffz.css` (`114.16 kB`).
- **Verification:** `ruff` clean, `pytest -q --tb=short tests/test_api.py` (`52 passed`), `oxlint` (`0` warnings/errors), `vite build` & `build:prod`; live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-BrZ7xUyP.js` and `assets/index-C4BQQffz.css`; `/app/db/rov_app.db` intact (`users: 1034`, `promo_claims: 31`, `billing_orders: 5`, `billing_passes: 32`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-26 06:41 (UTC+7) — Show Purchase & Claim Timestamps in `#admin` Active Passes Table (`b8cd831`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `76d6aa4` to `b8cd831` (`main`, 19-path sparse-checkout intact).
- **Summary (`src/db.py`, `auth.ts`, `AdminDashboardView.tsx`, `tests/test_billing.py`):** Added `acquired_at` / `acquired_at_th` (`MAX(paid_at)` for paid orders and `MAX(claimed_at)` for Free Pro claims) to `GET /admin/stats` (`billing.active_passes`), sorted newest acquisitions first per source tier, and rendered the `"ซื้อ / รับสิทธิ์ (เวลาไทย)"` column in `#admin`.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-CC7FvFCS.js` (`483.17 kB`), `dist-prod/assets/index-C4BQQffz.css` (`114.16 kB`).
- **Verification:** `ruff` clean, `pytest -q --tb=short tests/test_billing.py` (`18 passed`), `oxlint` (`0` warnings/errors), `vite build` & `build:prod`; live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-CC7FvFCS.js` and `assets/index-C4BQQffz.css`; `/app/db/rov_app.db` intact (`users: 1034`, `promo_claims: 31`, `billing_orders: 5`, `billing_passes: 32`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-25 22:37 (UTC+7) — Display Disabled Current Pro Card on `#plans` (`76d6aa4`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `a05845b` to `76d6aa4` (`main`, 19-path sparse-checkout intact).
- **Summary (`BillingSandbox.tsx`, `englishMessages.ts`):** When `activePass.tier === "pro"`, prepends a read-only Pro tier card (`59` / `139` THB with `38` THB 90-day savings indicator) alongside Duo and Business so all 3 plans remain visible for comparison, with a disabled `"แพ็กเกจปัจจุบัน"` (`Current Plan`) button while keeping backend `409 pass_active` protection intact.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-CTznpWeT.js` (`483.17 kB`), `dist-prod/assets/index-DrPQ72Op.css` (`114.16 kB`).
- **Verification:** `oxlint` (`0` warnings/errors), `vite build` & `build:prod`, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage); live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-CTznpWeT.js` and `assets/index-DrPQ72Op.css`; `/app/db/rov_app.db` intact (`users: 1027`, `promo_claims: 25`, `billing_orders: 5`, `billing_passes: 26`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-25 22:32 (UTC+7) — Block Repeat Pro Purchases While Active, Keep Duo & Business Upgrades (`a05845b`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `a045e93` to `a05845b` (`main`, 19-path sparse-checkout intact).
- **Summary (`src/db.py`, `BillingSandbox.tsx`, `englishMessages.ts`, `tests/test_billing.py`):** Restored the same-tier `pass_active` guard so active `pro` users cannot repurchase `pro` until expiry (`409 pass_active`), while still displaying and enabling `pro -> duo` (`remaining_days // 2` bonus) and `pro -> team_pro` (`remaining_days // 3` bonus) upgrades on `#plans`.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-CLeU6ehA.js` (`483.17 kB`), `dist-prod/assets/index-DrPQ72Op.css` (`114.16 kB`).
- **Verification:** `ruff` clean, `pytest -q --tb=short tests/test_billing.py` (`18 passed`), `oxlint` (`0` warnings/errors), `vite build` & `build:prod`, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage); live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-CLeU6ehA.js` and `assets/index-DrPQ72Op.css`; `/app/db/rov_app.db` intact (`users: 1026`, `promo_claims: 24`, `billing_orders: 5`, `billing_passes: 25`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-25 22:19 (UTC+7) — Allow Pro Users to Extend Pro & Upgrade to Duo on `#plans` (`a045e93`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `a321a9d` to `a045e93` (`main`, 19-path sparse-checkout intact).
- **Summary (`src/db.py`, `BillingSandbox.tsx`, `englishMessages.ts`, `tests/test_billing.py`):** Enabled active `pro` users (including Free Pro promo users) to see all 3 tiers (`pro`, `duo`, `team_pro`) on `#plans`, extend `pro` by stacking days onto their existing expiry, or upgrade `pro -> duo` with `remaining_days // 2` bonus days (`pro -> team_pro` retains `remaining_days // 3` bonus days; `duo`/`team_pro` and `team_memberships` blocks remain unchanged).
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-DAsMzu-l.js` (`483.17 kB`), `dist-prod/assets/index-DrPQ72Op.css` (`114.16 kB`).
- **Verification:** `ruff` clean, `pytest -q --tb=short tests/test_billing.py` (`18 passed`), `oxlint` (`0` warnings/errors), `vite build` & `build:prod`, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage); live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-DAsMzu-l.js` and `assets/index-DrPQ72Op.css`; `/app/db/rov_app.db` intact (`users: 1026`, `promo_claims: 24`, `billing_orders: 4`, `billing_passes: 25`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-25 22:05 (UTC+7) — Direct `PickLaneModal` on Pick Click with Inline Replace Hero (`a321a9d`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `93b5ce0` to `a321a9d` (`main`, 19-path sparse-checkout intact).
- **Summary (`PickLaneModal.tsx`, `DraftBoardView.tsx`):** Clicking an existing Pick slot now opens `PickLaneModal` directly instead of showing the two-button `DraftPickActions` chooser; added a `"เปลี่ยนฮีโร่"` (`Replace Hero`) footer button inside `PickLaneModal` to launch Spotlight/Mobile hero replacement directly (Ban clicks continue opening hero replacement directly).
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-u27y8avV.js` (`483.17 kB`), `dist-prod/assets/index-DrPQ72Op.css` (`114.16 kB`).
- **Verification:** `oxlint` (`0` warnings/errors), `vite build` & `build:prod`, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage); live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-u27y8avV.js` and `assets/index-DrPQ72Op.css`; `/app/db/rov_app.db` intact (`users: 1025`, `promo_claims: 23`, `billing_orders: 4`, `billing_passes: 24`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-25 21:33 (UTC+7) — Free Pro Promo Badge in Navbar & `#plans` View (`93b5ce0`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `5d66a76` to `93b5ce0` (`main`, 19-path sparse-checkout intact).
- **Summary (`App.tsx`, `BillingSandbox.tsx`, `englishMessages.ts`):** Added a visible Free Pro promo pill (`Free Pro until <date>`) in the Desktop navbar and a slim clickable strip below the Mobile `< sm` navbar linking directly to `#profile` (or Sign-In for guests), plus a 1-click Free Pro claim banner at the top of `#plans` (automatically hidden once `authUser.is_paid` or expired).
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-CW-NmP1u.js` (`483.50 kB`), `dist-prod/assets/index-DrPQ72Op.css` (`114.16 kB`).
- **Verification:** `oxlint` (`0` warnings/errors), `vite build` & `build:prod`, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage); live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-CW-NmP1u.js` and `assets/index-DrPQ72Op.css`; `/app/db/rov_app.db` intact (`users: 1024`, `promo_claims: 22`, `billing_orders: 4`, `billing_passes: 23`).
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-25 19:37 (UTC+7) — Non-Blocking Cloudflare Cache & Progressive Admin Dashboard (`5d66a76`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `867bdaa` to `5d66a76` (`main`, 19-path sparse-checkout intact).
- **Summary (`src/api.py`, `AdminDashboardView.tsx`):** Eliminated the 4.2s `/admin/stats` stall with a 5-minute (`300s`) stale-while-revalidate Cloudflare cache + single-flight background thread and switched the admin dashboard from blocking `Promise.all` to progressive per-endpoint rendering (`Promise.allSettled`).
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-C5yl2h2h.js` (`482.19 kB`), `dist-prod/assets/index-DrPQ72Op.css` (`114.16 kB`).

### 📅 2026-11-25 19:19 (UTC+7) — Display Active Duo/Business Team Members in Admin Dashboard (`867bdaa`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `7c27b2d` to `867bdaa` (`main`, 19-path sparse-checkout intact).
- **Summary (`db.py`, `schemas.py`, `auth.ts`, `AdminDashboardView.tsx`):** Included active Duo and Business `team_memberships` in `/admin/stats`, `/admin/users`, and the `#admin` dashboard (`Team Member (@owner)` badges, expiry dates, and filters) without double-counting paying buyers or revenue.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-Cw53souk.js` (`482.19 kB`), `dist-prod/assets/index-DrPQ72Op.css` (`114.16 kB`).

### 📅 2026-11-25 15:58 (UTC+7) — Remove Keyboard Shortcuts from User Guide (`7c27b2d`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `eb65d1f` to `7c27b2d` (`main`, 19-path sparse-checkout intact).
- **Summary (`UserGuideModal.tsx`, `englishMessages.ts`):** Removed the keyboard shortcuts card from the User Guide modal and focused Tab 4 on `Accounts & Tiers` (`Guest`, `Free`, `Pro / Duo / Business`).
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-BsWEyMW4.js` (`482.19 kB`), `dist-prod/assets/index-DrPQ72Op.css` (`114.16 kB`).

### 📅 2026-11-25 15:53 (UTC+7) — Clarify 10-Hero Draft Wording in User Guide (`eb65d1f`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `19b890d` to `eb65d1f` (`main`, 19-path sparse-checkout intact).
- **Summary (`UserGuideModal.tsx`, `englishMessages.ts`):** Updated the Save Match Guide copy from `18 steps` to `10 heroes` so players clearly see they can save once all 10 heroes are drafted.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-USZYtqjX.js` (`484.58 kB`), `dist-prod/assets/index-DTk0A1yx.css` (`114.24 kB`).

### 📅 2026-11-25 15:38 (UTC+7) — User Guide Modal & Admin Paid/Promo Pass Tracker (`19b890d`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `27167b8` to `19b890d` (`main`, 19-path sparse-checkout intact).
- **Summary:**
  - Added the 4-tab `UserGuideModal` (`Draft Board & Series`, `AI & Draft Practice`, `Stats, Pools & Teams`, `Shortcuts & Accounts`) with a top-nav `?` help button and Drawer entry point, highlighting `New Series` for starting a new series.
  - Added live active pass tracking (`Paid` by tier + THB revenue vs `Free Pro` promo claims + expiry dates/days left) to `GET /admin/stats`, `GET /admin/users`, and `AdminDashboardView`.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-DYeWCBhA.js` (`484.58 kB`), `dist-prod/assets/index-DTk0A1yx.css` (`114.24 kB`).

### 📅 2026-11-25 14:21 (UTC+7) — Keep Swap Sides Button Width Constant (`27167b8`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `252f881` to `27167b8` (`main`).
- **Summary (`DraftBoardView.tsx`):** Always render the Swap Sides `<ChevronDown>` icon (`invisible` when `!canSwapBoardAndTeams`) so the button width never jumps when the first pick or ban is placed.
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-gbAOGplt.js` (`470.44 kB`), `dist-prod/assets/index-lnmJj0ei.css` (`113.97 kB`).
- **Verification:** Local `oxlint` (`0` warnings/errors), `vite build` + `build:prod`; live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-gbAOGplt.js` and `assets/index-lnmJj0ei.css`.
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-25 13:30 (UTC+7) — Update Announcement PromptPay Copy Polish (`252f881`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `947cfd9` to `252f881` (`main`).
- **Summary (`PricingSurveyModal.tsx`, `englishMessages.ts`):** Replaced `"แพ็กเติมวันผ่าน PromptPay"` (`"PromptPay day passes"`) with `"แพ็ก Pro / Duo / Business จ่ายผ่าน PromptPay"` (`"Pro / Duo / Business PromptPay passes"`).
- **Bundle Built:** `dist-prod/index.html` (`3.12 kB`), `dist-prod/assets/index-D63M18OL.js` (`470.41 kB`), `dist-prod/assets/index-lnmJj0ei.css` (`113.97 kB`).
- **Verification:** Local `oxlint` (`0` warnings/errors), `vite build` + `build:prod`, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage); live `https://minidraft.app/health` -> `200 {"status":"healthy","model_loaded":true}`, live HTML serving `assets/index-D63M18OL.js` and `assets/index-lnmJj0ei.css`.
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-25 13:24 (UTC+7) — Live PromptPay Billing, Free Pro Promo (until `2026-12-07`), Scrim Analytics, Hero Pools & Feedback Inbox (`947cfd9`)
- **Base Commit:** Fast-forwarded `~/rov` (sparse-checkout intact across all 19 paths) cleanly from `4252991` to `947cfd9` (`main`).
- **Live Config (`~/rov/deploy/.env` & `deploy/compose.yaml`):** Configured live `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `ROV_STRIPE_LIVE_ENABLED=true`, and `ROV_FREE_PROMO_UNTIL=2026-12-07T00:00:00+07:00`.
- **Deployed Delta:**
  - **Claimable Free Pro Promo until Dec 7, 2026 (`src/config.py`, `src/db.py`, `src/billing.py`, `src/api.py`, `PricingSurveyModal.tsx`, `BillingSandbox.tsx`):** Added `promo_claims` table, `POST /billing/promo/claim`, profile claim card with dynamic expiry formatting, and promo banner inside the Update Announcement modal (auto-hidden once claimed or paid).
  - **Live PromptPay Billing, Teams, Hero Pools & Free 14-Game Cap (`BillingSandbox.tsx`, `TeamSandbox.tsx`, `HeroPoolsModal.tsx`, `src/db.py`):** Enabled live prepaid passes (`Pro` 59/139, `Duo` 109/259, `Business` 239/569 THB), Guest (3) / Free (14) / Paid (500) personal history caps, 5-lane Hero Pools (Free 2 / Paid 50 + Team 50), team invite `"User not found"` feedback, mobile Hero Pools sheet layout, and streamlined `#plans` copy.
  - **Scrim Analytics Top Tab, Sample League & PDF (`ScrimDashboardView.tsx`, `src/sample_analytics.py`, `App.tsx`, `MobileNavDrawer.tsx`):** Promoted `สถิติซ้อมทีม` (`#analytics`) into the top nav bar next to `ฝึกดราฟต์ vs AI`, right-aligned category tabs on `sm+`, unified Guest/Free sample dataset (`SAMPLE LEAGUE 2026` / `VGD`), and added explicit `Profile` button above `Plans` in `MobileNavDrawer`.
  - **Update Announcement + Text Feedback + Admin Inbox (`PricingSurveyModal.tsx`, `AdminDashboardView.tsx`, `AdminStatsModal.tsx`, `src/api.py`, `src/db.py`):** Added rate-limited `POST /feedback` -> `user_feedback` table and fail-closed owner-only `GET /admin/feedback`; archived deferred Screenshot Import (`docs/archive/screenshot_draft_import/`) and unused Meta/Combat Lab UI (`docs/archive/meta_and_combat_labs/`).
  - **Catch-Up DB Timestamp Backfill:** Created online SQLite backup `/app/db/rov_app.db.bak-20261125-1323` (`4,243,456` bytes) via `sqlite3.Connection.backup()`; updated `26` remaining undated games across `14` `user_draft_states` rows (`517` total games across `939` rows; `0` undated left, `bad_len=0`, `mismatched=0`).
- **Bundle Built:** `dist-prod/index.html`, `dist-prod/assets/index-5Swasnsa.js`, `dist-prod/assets/index-lnmJj0ei.css`.
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data`, `deploy-caddy-1`, `rov-cloudflared` untouched).
- **Verification:**
  - Pre-deploy: 3 parallel Playwright QA agents (`0` P0/P1 bugs), `pytest -q --tb=short` (`163 passed`), `ruff` clean, `oxlint` (`0` warnings / `0` errors across `64` files), `vite build` & `build:prod` clean, `audit_copy_i18n.py` (`[PASS]`, 100% EN coverage), `audit_ux_ui.py` (`[PASS]`), `preflight_check.py` (`[OK]`).
  - Live (`https://minidraft.app/`): `/health` -> `200 {"status":"healthy","model_loaded":true}`, `/auth/me` -> `stripe_sandbox_enabled: true`, `stripe_livemode: true`, `free_promo_until: 1796576400` (`2026-12-07 00:00:00+07:00`), `/admin/feedback` unauthenticated -> `404`; Playwright live smoke check passed with `0` console/page errors and `0` horizontal overflow on Desktop (`1280x800`) & Mobile (`375x667`).
  - Persistent DB (`/app/db/rov_app.db`) intact: `users: 987`, `user_oauth_accounts: 937`, `user_draft_states: 939`, `user_practice_histories: 43`, `team_history: 0`, `promo_claims: 0`, `user_feedback: 0`, `daily_visits: 1488`.
- **VM Sync Note:** Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-24 10:38 (UTC+7) — Production DB-Only One-off Timestamp Backfill (`"2026-11-24 10:00"`, Base Commit Unchanged `4252991`)
- **Action**: Executed DB-only in-place timestamp backfill on live `/app/db/rov_app.db` via `docker exec -i deploy-app-1 python -` stdin (no `git push`, no `git pull` on VM, no container rebuild; sparse-checkout intact).
- **Backup**: `/app/db/rov_app.db.bak-20261124-1036` (`3,911,680` bytes) created via `sqlite3.Connection.backup()`.
- **Summary**:
  - Updated all `504` existing games across `220` modified `user_draft_states` rows (`903` total state rows, `949` users; `team_history` not yet present on live `4252991`) to `timestamp = "2026-11-24 10:00"`.
  - Bumped `user_draft_states.updated_at` and `payload.updatedAt` (preserving ms/sec units) on modified rows so logged-in clients automatically pull the updated timestamps on refresh.
- **Verification**:
  - Post-update read-only SQLite check (`ALL_PROD_VERIFY_PASSED`): `users=949`, `user_draft_states=903`, `total_games=504`, `matched=504`, `mismatched=0`, `bad_len=0`.
  - Live `https://minidraft.app/health`: HTTP `200` (`{"status":"healthy","model_loaded":true}`).

### 📅 2026-11-22 21:33 (UTC+7) — Remove Full `TeamColumn` Turn Badge & Auto-Reset `HeroGrid` Lane Filter to `ALL` (`4252991`)
- **Commit**: `4252991` (`feat(ui): remove full TeamColumn turn badge and auto-reset lane filter to ALL`)
- **Summary**:
  - Removed the redundant `NOW` / `ON THE CLOCK` turn badge from `TeamColumn` (`variant="full"`), keeping `ScoreBar` and pulsing gold slot borders uncluttered.
  - Updated `HeroGrid` (`laneResetKey` + `lockHeroAndResetLane`) and callers (`DraftBoardView`, `PracticeDraftView`, `MetaLab`) so selecting/replacing a hero via `HeroGrid`, `AiPanel`, or ghost slots resets the active lane filter back to `ALL`.
- **Built Assets (`dist-prod/`)**: `index.html` (`2.96 kB`), `assets/index-7UEaMoXV.css` (`129.60 kB`), `assets/index-B-WaLS7p.js` (`714.67 kB`).
- **Verification**:
  - Local: `npm run lint` (`0` warnings, `0` errors across `67` files), `npm run build` (`tsc -b && vite build`), `ruff check --fix .` & `ruff format .`, and Playwright `1440x900` against `http://127.0.0.1:8000` (`UI_VERIFY_OK`, `errors: 0`).
  - Live (`https://minidraft.app/`): `/health` returned `200 {"status":"healthy","model_loaded":true}`; Playwright `1440x900` verified `UI_VERIFY_OK` on both Draft Board and Practice vs AI (`mid_activated: true`, `all_reset: true`, `no_turn_badge: true`, `errors: 0`).
  - Persistent DB (`/app/db/rov_app.db`): preserved intact (`users: 906`, `user_oauth_accounts: 860`, `user_draft_states: 865`, `user_practice_histories: 13`, `auth_sessions: 948`, `pricing_survey_responses: 379`, `daily_visits: 849`).
- **VM Sync Note**: Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-22 21:05 (UTC+7) — Place Ban Slots Above Pick Slots in Full `TeamColumn` (`af45b80`)
- **Commit**: `af45b80` (`feat(ui): place Ban slots above Pick slots in full TeamColumn`)
- **Summary**: Reordered `frontend/src/components/TeamColumn.tsx` (`variant="full"`) so the 4-slot Ban row (`B1..B4`) renders at the top above the 5-slot Pick stack (`1..5`) across both Draft Board and Practice vs AI desktop views.
- **Built Assets (`dist-prod/`)**: `index.html` (`2.96 kB`), `assets/index-7UEaMoXV.css` (`129.60 kB`), `assets/index-BzpQ5bH6.js` (`714.72 kB`).
- **Verification**:
  - Local: `npm run lint` (`0` warnings/errors), `npm run build` (`tsc -b && vite build`), `ruff check --fix .` & `ruff format .`, and local Playwright `1440x900` layout check (`BAN_ABOVE_PICK_OK`, `0` errors).
  - Live (`https://minidraft.app/`): `/health` returned `200 {"status":"healthy","model_loaded":true}`; Playwright `1440x900` verified `BAN_ABOVE_PICK_OK` on both Draft Board and Practice vs AI (`blue: ban1_y=179 < pick1_y=267`, `red: ban1_y=179 < pick1_y=267`, `0` console/page errors).
  - Persistent DB (`/app/db/rov_app.db`): preserved intact (`users: 906`, `user_oauth_accounts: 860`, `user_draft_states: 865`, `user_practice_histories: 13`, `auth_sessions: 948`, `pricing_survey_responses: 377`, `daily_visits: 836`).
- **VM Sync Note**: Docs-only commit recording this release is pushed to `origin/main` without running `git pull` on the VM (sparse-checkout guardrail).

### 📅 2026-11-22 15:55 (UTC+7) — Stratify 7-Day Active Returning Users into Regulars vs One-Time Returnees (`fc06c96`)
- **Base Commit:** Fast-forwarded `~/rov` (sparse-checkout) cleanly from `86dc150` to `fc06c96` (`main`).
- **Delta:**
  - `src/db.py` (`get_admin_stats()["retention"]`): Added 7-day rolling active returning cohort stratification (`active_returning_7d`, `active_returning_7d_pct`, `active_repeat_3plus_7d` for `>= 3` visit days, `active_returned_once_7d` for `2` visit days, and `dormant_returning` for inactive `> 7` days) while keeping `returning_clients` cumulative count for historical comparison.
  - `frontend/src/types/auth.ts`, `frontend/src/components/AdminDashboardView.tsx`, `frontend/src/components/AdminStatsModal.tsx`, `frontend/src/i18n/englishMessages.ts`: Updated Returning Users KPI cards to surface 7-day active returning clients and separate regulars (`3+` days) from 1-time returnees (`2` days) and churned (`> 7` days).
  - `tests/test_api.py`: Expanded `test_daily_visit_telemetry_and_retention_stats` for `3+`-day active, `2`-day active, and `>7d` dormant returning cohorts.
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-CAYnP3Ja.js` (`714.72 kB`), `dist-prod/assets/index-7UEaMoXV.css` (`129.60 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data`, `deploy-caddy-1`, `rov-cloudflared`, and `deploy/.env` untouched).
- **Verification:**
  - Pre-deploy: `oxlint` `0` warnings / `0` errors across 66 files; `vite build` `1.75s`; `ruff` clean; `pytest -q --tb=short` `139 passed` (`46.46s`).
  - `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`), `https://minidraft.app/admin/stats` (unauthenticated) -> `404`.
  - Live `deploy-app-1` `get_admin_stats()["retention"]`: `active_returning_7d = 70` (`active_repeat_3plus_7d = 12`, `active_returned_once_7d = 58`, `dormant_returning = 0`, `today_dau = 156`).
  - `/app/db/rov_app.db` intact (`users: 896`, `user_oauth_accounts: 851`, `user_draft_states: 855`, `user_practice_histories: 8`, `auth_sessions: 938`, `pricing_survey_responses: 362`, `daily_visits: 768`).

### 📅 2026-11-22 15:24 (UTC+7) — Align Feedback Survey Button Label & Single-Line Status in `MobileNavDrawer` (`86dc150`)
- **Base Commit:** Fast-forwarded `~/rov` (sparse-checkout) cleanly from `6f41a4f` to `86dc150` (`main`).
- **Delta:**
  - `frontend/src/components/MobileNavDrawer.tsx`: Shortened survey action label from `"แบบสอบถาม / Feedback"` to `"แบบสอบถาม"` (`"Feedback Survey"`), shortened visible right status pill to `"ตอบแล้ว"` / `"ยังไม่ได้ตอบ"`, and moved the full choice breakdown (`"ตอบแล้ว: พร้อมจ่าย"` / `"ตอบแล้ว: ไม่พร้อม"`) into the button `title` tooltip.
  - `frontend/src/components/StableButtonLabel.tsx` & `frontend/src/i18n/englishMessages.ts`: Added `self-center` vertical centering inside the dual-language grid and `"แบบสอบถาม": "Feedback Survey"` translation key.
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-CmB764jK.js` (`713.70 kB`), `dist-prod/assets/index-BNeNphRr.css` (`129.45 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data`, `deploy-caddy-1`, `rov-cloudflared`, and `deploy/.env` untouched).
- **Verification:**
  - `oxlint`: `0` warnings / `0` errors across 66 files; `vite build`: `1.94s`; `ruff`: clean (`136` files unchanged).
  - `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`).
  - Live Playwright E2E (`verify_feedback_btn_alignment.py` on `https://minidraft.app/`, `360x800` & `1440x900`): confirmed single-line `16px` height, `0.0px` icon-to-label and `0.01px` icon-to-status vertical midpoint delta in both Thai & English, and `0` console/page errors.
  - `/app/db/rov_app.db` intact (`users: 895`, `user_oauth_accounts: 850`, `user_draft_states: 854`, `user_practice_histories: 8`, `auth_sessions: 937`, `pricing_survey_responses: 360`, `daily_visits: 761`).

### 📅 2026-11-22 13:36 (UTC+7) — Production-Only VM Working Tree (`git sparse-checkout --no-cone`) & `.dockerignore` Hardening
- **VM Working Tree (`~/rov` on `rov-draft-vm`)**: Enabled `git sparse-checkout --no-cone` restricted strictly to production build/runtime files (`/Dockerfile`, `/.dockerignore`, `/requirements.txt`, `/deploy/**`, `/configs/**`, `/src/**`, `/frontend/**`, `/models/sota_draft_gnn_transformer.pt`, and the 11 serving `/data/*` files), removing dev/training/archive/doc clutter (`~38 MB` working-tree files) from VM disk while preserving `deploy/.env` and `deploy_rov_db_data`.
- **Docker Context (`.dockerignore`)**: Explicitly excluded `.wikiskill/`, `.agents/`, `.claude/`, and `.github/` from Docker build contexts.

### 📅 2026-11-22 13:23 (UTC+7) — Increase Owner Dashboard Typography Scale (`6fec71a`)
- **Frontend UI Typography (`frontend/src/components/AdminDashboardView.tsx`)**: Eliminated micro `9px`/`10px` fonts across all analytics cards, badges, tables, and SVG survival plot axes (`fontSize="11"`, `text-xs sm:text-sm` body/tables, `text-sm sm:text-base` card headings).
- **Verification & Live Rollout**: Passed `oxlint` (`0 warnings, 0 errors`), `tsc -b && vite build`, Playwright E2E (`min table/strong fontSize=12px, 0 errors`), and `preflight_check.py`. Deployed via `sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched), live HTML serving `index-CIqebms0.js` / `index-BxP94eC5.css`.

### 📅 2026-11-22 13:17 (UTC+7) — Plain-Thai Owner-Friendly Copy Localization (`25d680d`)
- **Frontend UI Copy (`frontend/src/components/AdminDashboardView.tsx`)**: Replaced academic jargon across all analytics cards, interval bars, behavioral signal tables, and user retention badges with plain-Thai labels and 1-sentence owner takeaways (`สรุปให้`), keeping citations collapsed at the bottom drawer.
- **Verification & Live Rollout**: Passed `oxlint` (`0 warnings, 0 errors`), `tsc -b && vite build`, Playwright E2E (`/#admin` desktop + mobile + SVG + zero console errors), and `preflight_check.py`. Deployed via `sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched), live HTML serving `index-Bmz-m1vZ.js` / `index-BswwniSY.css`.

### 📅 2026-11-22 13:10 (UTC+7) — Research-Grade Dashboard Visualizations & Literature Models (`3fec0dc`)
- **Backend Research Models (`src/analytics.py`, `src/schemas.py`)**: Implemented Fader-Hardie BG/NBD `P(Alive)` segmentation & per-user `user_btyd_scores`, Pfeifer-Carraway 3x3 Markov Transition Matrix + 14-day finite-horizon expectation + steady-state equilibrium, nonparametric right-censored Kaplan-Meier survival curves (`member` vs `guest` + Greenwood 95% CI), Kohavi Statistical Power / MDE=10pp guardrails & `p95 <= 500ms` SLA, and Sifa et al. (2015) behavioral feature-to-WTP signal matrix.
- **Dashboard UI (`frontend/src/components/AdminDashboardView.tsx`, `frontend/src/types/auth.ts`)**: Added responsive SVG Kaplan-Meier survival curve, 3x3 Markov migration heatmap, BTYD `P(Alive)` stacked cohort health bar, Wilson/Bayes 95% CI interval bars with Kohavi Power guardrail badges, Sifa behavioral signal table, sortable `BTYD P(Alive)` user column, and collapsible academic citations drawer.
- **Verification & Live Rollout**: Passed `pytest` (`139 passed`), `ruff check/format`, `oxlint` (`0 warnings, 0 errors`), `tsc -b && vite build`, Playwright research dashboard E2E (`/#admin` desktop + mobile + SVG + zero console errors), `audit_arch_perf.py --skip-bench`, `preflight_check.py`, and `validate_gating.py`. Deployed via `sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched); `/health` healthy (`model_loaded: true`), `/admin/analytics` unauthenticated `404`, live HTML serving `index-_zWybZtk.js` / `index-BswwniSY.css`.

### 📅 2026-11-22 12:55 (UTC+7) — Expanded Telemetry & Stochastic / Statistical Inference Engine (`15ce12a`)
- **Pure-Python Stochastic & Statistical Engine (`src/analytics.py`)**: Added `build_statistical_analytics(conn, today_str)` computing Markov retention transitions, absorbing streak `E[L]`, survival curve, Bayesian `Beta(1, 3)` WTP segmentation + 95% Wilson CIs + Two-Proportion Z-tests + Spearman `rho`, Member-vs-Guest retention Relative Risk (`RR`), usage overdispersion (`Var/Mean`) + Gini + Pareto concentration, Gamma-Poisson next-day DAU/AI load forecast, Binomial AI Top-5 Trust Z-test, and piecewise-linear latency quantiles (`p50`/`p95`).
- **Telemetry Schema & Endpoints (`src/db.py`, `src/schemas.py`, `src/api.py`)**: Added `site_events_daily`, migrated `daily_visits` (`predict_count`, `device_type`), added `POST /telemetry/event`, `X-Client-Id` CORS header + guest predict attribution on `POST /predict`, latency buckets, and owner-only `GET /admin/analytics` (`404` for guests/non-admins).
- **Frontend Telemetry & Dashboard (`frontend/src/`)**: Wired `device_type`, `X-Client-Id` on `/predict`, fire-and-forget `/telemetry/event` tracking (`draft_complete`, `practice_complete`, `ai_pick`, feature usage), and full stochastic inference visualizations in `AdminDashboardView.tsx`.
- **Verification & Live Rollout**: Passed `pytest` (`139 passed`), `ruff check/format`, `oxlint` (`0 warnings, 0 errors`), `tsc -b && vite build`, Playwright E2E, `audit_arch_perf.py`, and `validate_gating.py`. Deployed via `sudo docker compose up -d --build app` (`deploy_rov_db_data` preserved); `/health` healthy (`model_loaded: true`), `/admin/analytics` unauthenticated `404`, live HTML serving `index-CG-lnUfb.js` / `index-DKEIpV1d.css`.

### 📅 2026-11-22 12:01 (UTC+7) — Owner Full-Screen Analytics Dashboard (`/#admin`), `GET /admin/users` & Per-User Usage Tracking (`8767742`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `3292617` to `8767742` (`main`).
- **Delta:**
  - **Backend (`src/db.py`, `src/schemas.py`, `src/api.py`):** Added `user_usage_daily` table (`predict_count`, `draft_save_count`), `record_user_usage()`, SQL-aggregated `get_admin_users_report()`, and owner-only `GET /admin/users` (`404` for guests and non-admins).
  - **Frontend (`AdminStatsModal.tsx`, `AdminDashboardView.tsx`, `App.tsx`, `types/auth.ts`):** Kept existing `AdminStatsModal` layout unchanged with a new `Dashboard` (`ExternalLink`) header link opening `/#admin` in a new tab; built full-screen `AdminDashboardView` with KPI summary, searchable/filterable/sortable Power Users leaderboard, unlinked Guest device leaderboard, and Cloudflare referer breakdown.
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-D1d9Azcg.js` (`683.62 kB`), `dist-prod/assets/index-Ds-wpNa7.css` (`128.58 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).
- **Verification:**
  - Local gates prior to push: `pytest -q --tb=short` (`139 passed`), `oxlint` (`0` warnings / `0` errors), `validate_gating.py` (`72/72` Golden Draft States, `3/3` Duel Benchmarks), and Playwright E2E verifying `Stats` modal -> new-tab `/#admin` popup with `0` runtime errors and no horizontal overflow.
  - Live `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`), `/admin/stats` & `/admin/users` (unauthenticated) -> `404`, live HTML references `index-D1d9Azcg.js` & `index-Ds-wpNa7.css`, `get_admin_users_report()` returns `total_users: 893` and `top_guests: 50`.

### 📅 2026-11-22 11:39 (UTC+7) — Mobile UX Density, GNN Serving Cache, Multi-Device Sync Hardening & SQLite Indexing (`13758c4`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `113bde2` to `13758c4` (`main`), migrating `deploy/docker-compose.yml` -> `deploy/compose.yaml`.
- **Delta:**
  - **Mobile UX & Hero Grid (`frontend/src/App.tsx`, `DraftBoardView.tsx`, `HeroGrid.tsx`, `index.css`):** Removed duplicate mobile AI PICK/BAN strip during active drafts (retaining `#1–#10` grid badges, mobile AI tab, and 18/18 summary), removed shared role dropdown from `HeroGrid`, moved free-access banner to mobile menu, compacted bottom nav to one line, and fit search + lane filters on one row on short phones (`>= 3` hero rows visible).
  - **Multi-Device Sync Hardening (`src/schemas.py`, `src/db.py`, `src/api.py`, `frontend/src/components/PracticeDraftView.tsx`, `frontend/src/utils/practiceHistory.ts`, `frontend/src/hooks/useDraft.ts`):** Added server-side entry merge (`id`/`signature`), `deletedIds` & `clearedAt` tombstones, monotonic server-issued `updatedAt` revision bump on merge, client `pushSeqRef` sequence guard, and authoritative DB echo reconciliation on `PUT /draft/session`.
  - **Serving & SQLite Performance (`src/train_sota_model.py`, `src/predictor.py`, `src/db.py`):** Precomputed static `H_gnn` embeddings during `eval()` (`precompute_gnn_embeddings()`), added composite index `idx_auth_sessions_user_created ON auth_sessions(user_id, created_at)`, and moved `daily_visits` retention analytics to SQLite CTEs.
  - **Security & Trainer Hygiene (`src/config.py`, `deploy/compose.yaml`, `src/train_sota_model.py`, `scripts/fetch_hero_icons.py`):** Fail-closed `ROV_ADMIN_USERNAMES` (`deploy/.env` explicitly defines `chayanin5392`), strict `FileNotFoundError` when curated training dataset is missing, series-boundary 85/15 split (`series_overlap=0`), and manifest completeness guard on icon fetches.
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-OYcteBXS.js` (`665.66 kB`), `dist-prod/assets/index-DyAYAAUJ.css` (`128.26 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data`, `deploy-caddy-1`, `rov-cloudflared`, and `deploy/.env` untouched).
- **Verification:**
  - Local gates prior to push: `pytest -q --tb=short` (`139 passed`), `audit_arch_perf.py` (`direct median=8.0 ms, depth-2 median=13.6 ms`, `series_overlap=0`), `validate_gating.py` (`72/72` Golden Draft States in `1.35s`, `3/3` Duel Benchmarks), `oxlint` (`0` warnings / `0` errors), `ruff` clean, plus dual-agent Playwright QA across Draft Board & Draft vs AI on Desktop (`1280x800`) and Mobile (`375x667`, `360x640`).
  - Live `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`), `/admin/stats` (unauthenticated) -> `404`, live HTML references `index-OYcteBXS.js` & `index-DyAYAAUJ.css`.
  - `/app/db/rov_app.db` intact (`users: 892`, `user_draft_states: 850`, `user_practice_histories: 8`, `daily_visits: 715`, `idx_auth_sessions_user_created` migrated cleanly).

### 📅 2026-11-21 22:47 (UTC+7) — Auto-Stop Draft Turn Timer on Draft Completion, Reset, & Game Transition (`a248e7c`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `f34fc15` to `a248e7c` (`main`).
- **Delta:**
  - `frontend/src/hooks/useDraftTimer.ts`: Disabled `enabled` persistence across page reloads (`localStorage` retains only `preset`, `soundEnabled`, and `autoLock`), and auto-disabled `enabled` whenever `currentStep === null` (`18/18 COMPLETE`) or `resetSignal` (`gameNumber` / `seriesName`) changes.
  - `frontend/src/components/ScoreBar.tsx` & `frontend/src/components/DraftBoardView.tsx`: Hid timer entry/countdown controls when `currentStep === null` (`COMPLETE`) and called `timer.setEnabled(false)` on draft `Reset` and `FinishGameModal` `onConfirmWinner`.
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-CXX5ped2.js` (`664.60 kB`), `dist-prod/assets/index-sNaMQu7-.css` (`128.19 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data`, `deploy-caddy-1`, `rov-cloudflared`, and `deploy/.env` untouched).
- **Verification:**
  - `oxlint`: `0` warnings / `0` errors across 64 files; `vite build`: `1.35s`; `ruff`: clean (`119` files unchanged).
  - `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`).
  - Live Playwright E2E (`verify_timer_autostop.py` on `https://minidraft.app/`): verified timer enables on Step 1, auto-stops and hides controls/clock at `18/18 COMPLETE`, stays OFF when advancing to `Game 2`, turns OFF on `Reset draft`, and emitted `0` console/page errors.
  - `/app/db/rov_app.db` intact (`users: 869`, `user_oauth_accounts: 826`, `user_draft_states: 828`, `user_practice_histories: 1`, `auth_sessions: 911`, `pricing_survey_responses: 313`, `daily_visits: 599`).

### 📅 2026-11-21 22:18 (UTC+7) — Deploy Responsive Spotlight Hero Replace (Focus Lock) & Single-Row Practice Mobile Bar (`6253177`)
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `10600a8` to `6253177` (`main`).
- **Delta:**
  - **Responsive Hero Replacement (`DraftBoardView.tsx`, `HeroGrid.tsx`, `TeamColumn.tsx`, `englishMessages.ts`):**
    - On Desktop/iPad (`>= 768px`), replaced `HeroPickerModal` popup with **Spotlight Replace Mode (Option A)** inline inside `HeroGrid` (`AiPanel` dimmed `opacity-30 pointer-events-none` with zero height shift, opposite team column dimmed `opacity-45`, golden grid frame with `[Old Hero] -> [?]` header, `"ตัวเดิม"`/`"เปลี่ยน"` badges, Desktop search auto-focus, two-step `Esc` handling, and single pulsing **`กำลังแก้`** slot) guarded by a full-screen focus-lock scrim (`data-replace-backdrop`, `z-30`), trapped `Tab`/`Shift+Tab`, and locked Undo/Redo & `TeamColumn` actions until resolved or canceled.
    - On Phone (`< 768px`), kept `<HeroPickerModal mobileSheet />` bottom-sheet popup cleanly without switching away from the active tab (`banOpensDialog` + `aria-haspopup` synced to viewport).
  - **Compact Practice Sub-Header (`PracticeDraftView.tsx`):** Compressed the `< 640px` mobile bar into a single `39px` row (`BoX` `<select>`, `G1/7`, `BLUE`/`RED` + shuffle, icon-first action buttons) and changed **"เริ่มรอบใหม่"** to solid gold `PlusCircle` so it is clearly distinct from red **`RESET`** (`RotateCcw`).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-C2grrDgg.js` (`664.41 kB`), `dist-prod/assets/index-sNaMQu7-.css` (`128.19 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data`, `deploy-caddy-1`, `rov-cloudflared`, and `deploy/.env` untouched).
- **Verification:**
  - Pre-deploy `pytest -q --tb=short`: `135 passed` (`22.90s` / `36.10s`), `oxlint`: `0` warnings/`0` errors, `vite build`: `1.32s`, `ruff`: clean (`119` files unchanged).
  - `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`).
  - Live Playwright E2E on `https://minidraft.app/`: verified Desktop (`1440x900`) Focus Lock backdrop + `HeroGrid` height (`472.8 -> 472.8`) + Ban replace, Phone (`390x844`) popup sheet Ban replace, `#practice` (`360x800`) single `39px` sub-header + `PlusCircle` vs `RotateCcw` + zero horizontal overflow, and `0` console/page errors.
  - `/app/db/rov_app.db` intact (`users: 867`, `user_oauth_accounts: 824`, `user_draft_states: 826`, `user_practice_histories: 1`, `auth_sessions: 909`, `pricing_survey_responses: 309`, `daily_visits: 588`).

### 📅 2026-11-21 21:11 (UTC+7) — Deploy Cross-Device Sync for Draft vs AI History (`/draft/practice-history`, `user_practice_histories`)
- **Database Backup:** Created online SQLite backup `/app/db/rov_app.db.bak_20261121_sync` inside `deploy_rov_db_data` prior to schema update adding `user_practice_histories`.
- **Delta:** Added isolated `user_practice_histories` SQLite table + `GET/PUT/DELETE /draft/practice-history` endpoints (`src/db.py`, `src/schemas.py`, `src/api.py`), frontend cross-device sync (`PracticeDraftView.tsx`, `practiceHistory.ts`, `client.ts`, `App.tsx`) with `meta.recordedSignatures` delete non-resurrection guard, and `tests/test_api.py` isolation tests.
- **Bundle Built:** `dist-prod/index.html` (`3.01 kB`), `dist-prod/assets/index-CKQbz309.js` (`655.20 kB`), `dist-prod/assets/index-BKHs1Fu2.css` (`125.16 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).

### 📅 2026-11-21 20:56 (UTC+7) — Unified Slide-Out Menu Drawer Across All Viewports (`minidraft.app`)
- **Delta:** Updated `frontend/src/App.tsx` and `frontend/src/components/MobileNavDrawer.tsx` so the `≡` menu trigger renders across all screen sizes, moving secondary desktop actions (`LanguageSwitch`, `Stats`, `Feedback`, `Donate`, `Logout`) into the slide-out drawer and removing `min-width: 1024px` auto-close (keeping Mode Navigation `lg:hidden` in the drawer).
- **Bundle Built:** `dist-prod/index.html` (`3.01 kB`), `dist-prod/assets/index-BHFXkT_p.js` (`652.03 kB`), `dist-prod/assets/index-BKHs1Fu2.css` (`125.16 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).

### 📅 2026-11-21 20:47 (UTC+7) — Enable Bilingual Language Switch (`ไทย` / `EN`) on Production (`minidraft.app`)
- **Delta:** Updated `frontend/src/i18n/language.ts` (`languageSwitchEnabled = true`) so the smooth sliding `ไทย` / `EN` language switch renders in production (`VITE_DRAFT_ONLY=true`) across `AuthLanding`, Desktop Navbar, and `MobileNavDrawer` with full 966-key English localization (`englishMessages.ts`).
- **Bundle Built:** `dist-prod/index.html` (`3.01 kB`), `dist-prod/assets/index-DfrnWxNW.js` (`654.75 kB`), `dist-prod/assets/index-CdOMJcVs.css` (`125.17 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).

### 📅 2026-11-21 20:28 (UTC+7) — Dev-to-Prod Cutover: Deploy Draft Board + Draft vs AI, Assistant Toggle, Practice History & Draft Turn Timer (`981b773`)
- **Database Backup:** Created online SQLite backup `/app/db/rov_app.db.bak_20261121` inside `deploy_rov_db_data` prior to container rebuild (`users: 856`, `user_oauth_accounts: 813`, `user_draft_states: 816`, `auth_sessions: 896`, `pricing_survey_responses: 290`, `daily_visits: 519`).
- **Base Commit:** Fast-forwarded `~/rov` cleanly from `4dbc614` to `981b773` (`main`) after reconciling VM hotfixes (`deploy/.env` untouched).
- **Key Features Shipped:**
  - Enabled **Draft vs AI** (`#practice`, `PracticeDraftView.tsx`) alongside **Draft Board** under `VITE_DRAFT_ONLY=true`, keeping `Meta Tier List`, `MetaLab`, and `Combat Lab` hidden.
  - Added isolated local **Practice History** (`PracticeHistoryModal.tsx`, `practiceHistory.ts`) with Review/Pick replay loading and summary stats.
  - Replaced the standalone Lookahead button on `DraftBoardView`/`ScoreBar` with the **`ตัวช่วย` (`Assistant`)** toggle (defaults ON on both Draft Board and Draft vs AI; turning OFF skips `/predict` calls and switches the center bar to Draft Progress).
  - Shipped **Draft Turn Timer** (`useDraftTimer.ts` with `0:40`/`0:60` official RoV clock, pause/reset, audio cues, auto-lock; `3s` test preset hidden off localhost), bilingual i18n copy, individual slot editing (`DraftPickActions`), and `ProfileView` (`/auth/profile`).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-CP_XwVbT.js` (`565.26 kB`), `dist-prod/assets/index-DO23SNI6.css` (`125.16 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy-caddy-1`, `rov-cloudflared`, and `deploy_rov_db_data` untouched).
- **Verification:**
  - `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`).
  - Live Playwright E2E on `https://minidraft.app/`: verified `Draft Board` + `ฝึกดราฟต์ vs AI` tabs visible (`Meta Tier List` / `MetaLab` / `Combat Lab` hidden), Draft Turn Timer (`0:40`), Assistant toggle OFF -> `0` `/predict` calls, `#practice` Assistant ON + History button visible, `0` overflow on Desktop (`1440x900`) & Mobile (`390x844`), and `0` console/CSP/page errors.
  - `/app/db/rov_app.db` intact (`users: 856`, `user_oauth_accounts: 813`, `user_draft_states: 816`, `auth_sessions: 896`, `pricing_survey_responses: 292`, `daily_visits: 523`).

### 📅 2026-11-20 23:43 (UTC+7) — Deploy 90-Day Half-Life SOTA Checkpoint (Trial #31) & Updated 4,352-Game Dataset
- **Base + Delta:** `4dbc614` + existing hotfixes + synced `models/sota_draft_gnn_transformer.pt` (`90d` half-life Trial #31, `val_loss = 2.81796`, `win_acc = 51.69%`), `configs/selected_production_params.json`, `best_params/sota_rov_best_params.json`, `best_params/sota_rov_top5_trials.json`, `data/` (`4,352` total matches, `3,535` training games, `1,833` true pick order, rebuilt synergy/counter/draft stats CSVs), and `frontend/public/dataset_metadata.json` (`frontend/dist-prod/dataset_metadata.json`). Dev-only features (Draft Turn Timer, Ranked 10-Ban) remain excluded.
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-Cq1516Ka.js` (`473.72 kB`), `dist-prod/assets/index-koghUP00.css` (`113.81 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).
- **Verification:**
  - `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`).
  - `https://minidraft.app/predict` -> `200` returning live recommendations.
  - Inside `deploy-app-1`: verified `ckpt['val_loss'] = 2.81796`, `win_acc = 51.69%`, `total_matches = 4352`, `training_matches = 3535`, and `/app/db/rov_app.db` intact (`803` users).

### 📅 2026-11-20 20:02 (UTC+7) — Add First-Party Returning Users & D1+ Retention Tracking (`daily_visits` & `POST /telemetry/visit`)
- **Base + Delta:** `4dbc614` + existing hotfixes + updated `src/db.py` (`daily_visits` table, `record_daily_visit`, `retention` metrics in `get_admin_stats`), `src/schemas.py` (`DailyVisitRequest`, `DailyVisitResponse`, `retention`), `src/api.py` (`POST /telemetry/visit`), `frontend/src/types/auth.ts`, `frontend/src/App.tsx` (once-per-day UTC+7 telemetry ping), and `frontend/src/components/AdminStatsModal.tsx` (Retention & Returning Users section).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-Cq1516Ka.js` (`473.72 kB`), `dist-prod/assets/index-koghUP00.css` (`113.81 kB`).
- **Verification:**
  - Local dev E2E (`127.0.0.1:8011`) via Playwright verified once-per-day ping, reload deduplication, login `user_id` linking, `AdminStatsModal` rendering, `0` console/page errors.
  - Live production: `https://minidraft.app/health` -> `200`, `https://minidraft.app/admin/stats` (unauth) -> `404`, and `deploy-app-1` `get_user_db().get_admin_stats()["retention"]` initialized cleanly.

### 📅 2026-11-20 19:50 (UTC+7) — Add Cloudflare RUM Top Traffic Sources / Referrers Breakdown to `AdminStatsModal` (`@chayanin5392`)
- **Base + Delta:** `4dbc614` + existing hotfixes + updated `src/api.py` (`_normalize_referer_host`, `_aggregate_referers`, `referers_today`, `referers_7d` in `_fetch_cloudflare_stats()`), `frontend/src/types/auth.ts`, and `frontend/src/components/AdminStatsModal.tsx` (Top Sources card with `วันนี้` / `7 วัน` toggle and share bars).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-D5fHzaxf.js` (`470.07 kB`), `dist-prod/assets/index-koghUP00.css` (`113.81 kB`).
- **Verification:**
  - `https://minidraft.app/health` -> `200`, `https://minidraft.app/admin/stats` (unauthenticated) -> `404`.
  - Live `deploy-app-1` `_fetch_cloudflare_stats()` returned `today_uniques=1006` along with `referers_today` and `referers_7d` (grouped into `Direct / แอปแชต`, `Google Search`, `Facebook`, `Instagram`, `Google OAuth`, `Bing`, `Discord`, etc.).

### 📅 2026-11-20 16:10 (UTC+7) — Isolate Unsaved Draft Scratchpad (`unsavedDraftsRef`) When Switching Games (`G2 -> G1 -> G2`)
- **Base + Delta:** `4dbc614` + existing hotfixes + patched `frontend/src/hooks/useDraft.ts` (`unsavedDraftsRef` preserves in-progress unsaved drafts when peeking at another game without auto-saving into `seriesGames`).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-BndtgRZC.js` (`468.12 kB`), `dist-prod/assets/index-exoc_w53.css` (`113.55 kB`).
- **Verification:**
  - Live Playwright E2E on `https://minidraft.app/`: `[LIVE PROD PASS] Unsaved G2 -> G1 -> G2 preserves 18-step draft without auto-saving into seriesGames, errors=0`.

### 📅 2026-11-20 15:58 (UTC+7) — Prevent Redundant Re-Save on Already-Saved Games (`"บันทึกแล้ว"` / `"อัปเดตผล"` State in `DraftBoardView` & `useDraft`)
- **Base + Delta:** `4dbc614` + existing hotfixes + patched `frontend/src/components/DraftBoardView.tsx` and `frontend/src/hooks/useDraft.ts` (`isCurrentGameSavedUnchanged` & `isSameRecordedDraft`).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-DlzcyPBB.js` (`467.66 kB`), `dist-prod/assets/index-exoc_w53.css` (`113.55 kB`).
- **Verification:**
  - Live Playwright E2E on `https://minidraft.app/`: `[LIVE PROD PASS] G1 save -> return to G1 disabled ('บันทึกแล้ว') -> edit enables ('อัปเดตผล'), errors=0`.

### 📅 2026-11-20 15:25 (UTC+7) — Deploy Stale-While-Revalidate Cache in `AdminStatsModal` (`@chayanin5392`)
- **Base + Delta:** `4dbc614` + existing hotfixes + updated `frontend/src/components/AdminStatsModal.tsx` (`cachedAdminStats` in-memory SWR cache so re-opening `Stats` renders immediately without flashing `"กำลังโหลดข้อมูลสถิติล่าสุด..."` while silently refreshing in the background).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-VdGN9PE9.js` (`466.46 kB`), `dist-prod/assets/index-DLGFuMhI.css` (`113.51 kB`).

### 📅 2026-11-20 15:13 (UTC+7) — Deploy Owner-Only Analytics Dashboard (`GET /admin/stats` & Filterable `AdminStatsModal` for `@chayanin5392`)
- **Base + Delta:** `4dbc614` + existing hotfixes + `src/config.py`, `src/db.py`, `src/api.py`, isolated `AdminStatsResponse` / `is_admin` patch in `src/schemas.py`, `deploy/docker-compose.yml` (`ROV_ADMIN_USERNAMES`, `ROV_CF_*`), `frontend/src/types/auth.ts`, `frontend/src/components/AdminStatsModal.tsx` (with clickable `พร้อมจ่าย` / `ไม่พร้อม` / `เฉพาะสมาชิก (@)` voter filters up to 500 records), `frontend/src/components/AuthModal.tsx`, `frontend/src/components/MobileNavDrawer.tsx`, and `frontend/src/App.tsx`.
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-CjXawFci.js` (`466.28 kB`), `dist-prod/assets/index-DLGFuMhI.css` (`113.51 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).
- **Verification:**
  - `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`).
  - `https://minidraft.app/admin/stats` (unauthenticated / non-admin) -> `404 Not Found`.
  - Live Playwright E2E on `https://minidraft.app/`: verified Guest sees `0` `Stats` buttons (`errors=0`), while `deploy-app-1` `get_admin_stats()` + `_fetch_cloudflare_stats()` returns live SQLite + Cloudflare metrics for `@chayanin5392`.

### 📅 2026-11-20 12:44 (UTC+7) — Deploy Smooth Pop-In & Scale/Fade-Out Transitions Across All Modals (`Modal`, `DraftHistoryModal`, `PricingSurveyModal`, etc.)
- **Base + Delta:** `4dbc614` + existing hotfixes + updated `frontend/src/components/Modal.tsx`, `PricingSurveyModal.tsx`, `DraftHistoryModal.tsx` (with `draftMode === "ranked"` stripped for `4dbc614` type compatibility), `GlobalBanModal.tsx`, `NewSeriesModal.tsx`, `FinishGameModal.tsx`, `DonateModal.tsx`, `AuthModal.tsx`, `ConfirmDialog.tsx`, `PickLaneModal.tsx`, and `frontend/src/App.tsx`.
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-DiP7N08-.js` (`451.35 kB`), `dist-prod/assets/index-Co9GPYUm.css` (`112.53 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).
- **Verification:**
  - `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`).
  - Live Playwright E2E on `https://minidraft.app/`: `[LIVE PROD PASS] PricingSurveyModal & DraftHistoryModal smooth enter/exit verified, errors=0`.

### 📅 2026-11-20 12:11 (UTC+7) — Deploy Daily Willingness-to-Pay Survey (`PricingSurveyModal`), `POST /survey/pricing`, & Smooth 3-Bar `MobileNavDrawer`
- **Database Backup:** Created online SQLite backup `/app/db/rov_app.db.bak_20261120` inside `deploy_rov_db_data` prior to schema update (`users: 727`, `user_oauth_accounts: 688`, `user_draft_states: 696`, `auth_sessions: 752`).
- **Base + Delta:** `4dbc614` + existing hotfixes + `src/db.py`, `src/api.py`, isolated survey schema patch in `src/schemas.py`, `frontend/src/types/auth.ts`, `frontend/src/components/AuthModal.tsx`, `frontend/src/components/PricingSurveyModal.tsx`, `frontend/src/components/MobileNavDrawer.tsx`, and `frontend/src/App.tsx` (Draft Turn Timer and Ranked 10-Ban strictly excluded).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-K5es1ZtC.js` (`448.93 kB`), `dist-prod/assets/index-BmC5DGWd.css` (`111.64 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).
- **Verification:**
  - `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`).
  - Live Playwright E2E on `https://minidraft.app/`:
    - `mobile_375`: `[LIVE PROD PASS] mobile_375: survey+drawer/feedback verified, overflow=False, errors=0`
    - `desktop_1280`: `[LIVE PROD PASS] desktop_1280: survey+drawer/feedback verified, overflow=False, errors=0`
  - `/app/db/rov_app.db` intact (`users: 727`, `user_oauth_accounts: 688`, `user_draft_states: 696`, `auth_sessions: 752`, `pricing_survey_responses: 0`).

### 📅 2026-11-19 20:48 (UTC+7) — Deploy `"ให้บริการฟรีถึง 30/11/2026"` Notice on Mobile & Desktop Navbar + Landing Header
- **Base + Delta:** `4dbc614` + existing hotfixes + updated `frontend/src/App.tsx` and `frontend/src/components/AuthModal.tsx` (`ให้บริการฟรีถึง 30/11/2026` badge on `>= sm` Navbar & `AuthLanding` header, plus `22px` slim strip on `< sm` mobile Navbar).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-DsO8l_xd.js` (`432.96 kB`), `dist-prod/assets/index-DyyKE2jt.css` (`110.39 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).
- **Verification:**
  - Live Playwright E2E on `https://minidraft.app/`:
    - `mobile_375`: `visible={'w': 375, 'h': 22, 'tag': 'DIV'}`, `errors=0`
    - `desktop_1280`: `visible={'w': 168, 'h': 28, 'tag': 'SPAN'}`, `errors=0`
  - `/app/db/rov_app.db` intact (`db_users: 628`).

### 📅 2026-11-19 20:36 (UTC+7) — Deploy PromptPay `Donate` Modal, Desktop Typography Scaling & WCAG 2.2 AA Touch Targets
- **Base + Delta:** `4dbc614` + existing hotfixes + `frontend/public/donate-qr.jpg` (`590x685`, `82,437` bytes), `frontend/src/components/DonateModal.tsx`, `frontend/src/App.tsx`, `frontend/src/components/AuthModal.tsx`, `frontend/src/components/NewSeriesModal.tsx`, and `frontend/src/components/DraftHistoryModal.tsx` (with `draftMode === "ranked"` stripped for `4dbc614` type compatibility; Draft Turn Timer and Ranked 10-Ban strictly excluded).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-CdxUCi8P.js` (`432.45 kB`), `dist-prod/assets/index-DyyKE2jt.css` (`110.39 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).
- **Verification:**
  - `https://minidraft.app/health` -> `200` (`40` bytes).
  - `https://minidraft.app/donate-qr.jpg` -> `200 image/jpeg` (`82,437` bytes).
  - Live Playwright E2E on `https://minidraft.app/`: `[LIVE PROD PASS] DonateModal open, QR 590x685 loaded, copy verified, errors=0`.
  - `/app/db/rov_app.db` intact (`db_users: 625`).

### 📅 2026-11-19 17:29 (UTC+7) — Deploy Open Graph & SEO Assets (Frontend-Only, No API Changes)
- **Base + Delta:** `4dbc614` + existing hotfixes + `frontend/index.html`, `frontend/public/robots.txt`, and `frontend/public/sitemap.xml` (copied to VM without touching `src/api.py`, Draft Turn Timer, or Ranked 10-Ban).
- **Bundle Built:** `dist-prod/index.html` (`2.96 kB`), `dist-prod/assets/index-CqOf-r1j.js` (`427.42 kB`), `dist-prod/assets/index-B0gxNj4c.css` (`108.87 kB`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (Python/`src/` layers cached; `deploy_rov_db_data` untouched).
- **Verification:**
  - `https://minidraft.app/health` -> `200` (`{"status":"healthy","model_loaded":true}`).
  - `https://minidraft.app/` (`facebookexternalhit/1.1`): `200`, verified `<title>`, `og:title`, `og:description`, `og:image`, `twitter:card`, `canonical`, and strict CSP with `static.cloudflareinsights.com`.
  - `https://minidraft.app/robots.txt` (`200 text/plain`), `https://minidraft.app/sitemap.xml` (`200 text/xml`), and `https://minidraft.app/logo.png` (`200 image/png`, `162,414` bytes for `facebookexternalhit/1.1`, `Twitterbot/1.0`, `Mozilla/5.0`).
  - `/app/db/rov_app.db` intact (`users: 521`).

### 📅 2026-11-19 08:42 (UTC+7) — Enable Cloudflare Web Analytics in Strict CSP
- **Base + Delta:** `4dbc614` + existing hotfixes + 2-line CSP update in `src/api.py` (`script-src 'self' https://static.cloudflareinsights.com;`, `connect-src 'self' https://cloudflareinsights.com;`).
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).
- **Verification:**
  - `https://minidraft.app/` response header verified with updated `Content-Security-Policy`.
  - Live Guest Playwright smoke check (`verify_live_prod_guest.py`): `[LIVE PROD PASS] Swap1_extra=0, GB_after_close=1, Swap2_extra=0, errors=0` (0 CSP console errors).
  - `/app/db/rov_app.db` intact (`users: 195` at 08:42; `users: 206` at 09:06).

### 📅 2026-11-19 08:27 (UTC+7) — Redundant-Fetch Elimination & Session Sync Coalescing Hotfix
- **Base + Delta:** `4dbc614` + isolated 5-file patch (`src/api.py`, `frontend/src/utils/draft.ts`, `frontend/src/hooks/useDraft.ts`, `frontend/src/components/DraftBoardView.tsx`, `frontend/src/App.tsx`).
- **Bundle Built:** `dist-prod/assets/index-CqOf-r1j.js`.
- **Deploy Method:** `cd ~/rov/deploy && sudo docker compose up -d --build app` (`deploy_rov_db_data` untouched).
- **Verification:**
  - `https://minidraft.app/health` -> `{"status":"healthy","model_loaded":true}`.
  - Live Guest Playwright smoke check: Game 1 10x Swap Sides -> `0` extra `POST /predict`; `GlobalBanModal` -> `0` while open, `1` on close; Game 2 asymmetric 10x Swap Sides -> `0` extra `POST /predict` on repeat swaps.
  - `/app/db/rov_app.db` intact (`users: 180`, `user_oauth_accounts: 168`, `user_draft_states: 179`, `auth_sessions: 181`).

### 📅 2026-11-18 18:39 (UTC+7) — Initial Azure Container Stack Deploy (`4dbc614`)
- **Base:** Commit `4dbc614` (`index-Cjm4hN5j.js`) running inside Docker Compose (`deploy-app-1`, `deploy-caddy-1`) fronted by `rov-cloudflared` tunnel (`minidraft.app`).
- **Database:** Migrated/persisted user accounts in Docker volume `deploy_rov_db_data` (`/app/db/rov_app.db`).

---

## VM Specs, Cost & Read-Only Diagnostic Commands

Reference runbook for checking `rov-draft-vm` sizing, live resource utilization, and Azure for Students credit burn (`100 USD` tier).

| Item | Observed Value (`2026-11-19 21:02 UTC+7`) |
| :--- | :--- |
| **Subscription / RG** | Azure for Students (`~100 USD` credit), Resource Group `rov-draft-rg`, Region `East Asia` |
| **VM Size & CPU** | `Standard_B2als_v2` (`2` vCPU `AMD EPYC 7763`, `3,856 MiB` / `4 GiB` RAM, ~`0.0526 USD/hr`) |
| **OS Disk & IP** | `30 GB` (`29G` `/dev/root`, `Premium_LRS`), Static Public IP `20.2.210.230` (`rov-draft-vm-ip`) |
| **Live Host Usage** | Load `0.23, 0.18, 0.18` \| RAM `1,117 MiB` used / `2,739 MiB` available (`Swap: 0`) \| Disk `9.0G / 29G` (`33%`) |
| **Container Footprint** | `deploy-app-1` (`1.83%` CPU, `379.3 MiB`), `deploy-caddy-1` (`0.00%` CPU, `60.36 MiB`), `rov-cloudflared` (`1.02%` CPU, `26.16 MiB`) |

### PowerShell Read-Only VM Diagnostics (Run from Windows)

```powershell
# 1. Inspect CPU, RAM, Disk, load average, and live Docker container usage
ssh -i "$env:USERPROFILE\.ssh\rov-draft-vm_key.pem" -o BatchMode=yes -o ConnectTimeout=5 azureuser@20.2.210.230 "nproc; lscpu | grep -E 'Model name|Architecture|CPU\(s\)'; free -m; df -h /; uptime; sudo docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}'"

# 2. Check container logs and SQLite DB row counts (read-only)
ssh -i "$env:USERPROFILE\.ssh\rov-draft-vm_key.pem" -o BatchMode=yes -o ConnectTimeout=5 azureuser@20.2.210.230 "sudo docker ps --format 'table {{.Names}}\t{{.Status}}'; sudo docker exec deploy-app-1 python -c 'import sqlite3; c=sqlite3.connect(\"/app/db/rov_app.db\"); print({t:c.execute(f\"SELECT COUNT(*) FROM {t}\").fetchone()[0] for t in (\"users\",\"user_oauth_accounts\",\"user_draft_states\",\"auth_sessions\")})'"
```

### Azure Portal Cost & Sizing Checklist

- **Check remaining 100 USD credit & expiry:** `Azure Portal` -> search `Education` (or `Cost Management + Billing` -> `Overview` / `Credits`).
- **Check daily burn & item breakdown:** `Cost Management + Billing` -> `Cost Management` -> `Cost analysis` -> set `Group by: Meter` or `Service name` (splits `Virtual Machines`, `Storage` disk, and `Public IP / Bandwidth`).
- **Set budget alerts:** `Cost Management` -> `Budgets` -> `Add` (email alerts at 50%, 80%, 90% of credit).
- **Check live CPU/RAM metrics:** `Virtual machines` -> `rov-draft-vm` -> `Monitoring` -> `Metrics` (`Percentage CPU`, `Available Memory Bytes`, `CPU Credits Remaining`).
- **Sizing guidance for this stack:** Keep at least `2 GiB` RAM (avoid `1 GiB` SKUs because `docker compose build` + PyTorch CPU can OOM); `Standard_B2als_v2` (`4 GiB`) leaves `~2.7 GiB` headroom. If cutting disk cost, `Premium_LRS` can be switched to `StandardSSD_LRS` while VM is deallocated.
- **Full cleanup when retiring:** Delete the entire `rov-draft-rg` Resource Group (`az group delete --name rov-draft-rg --yes --no-wait`) so no orphaned Public IP or Disk keeps consuming credits.

---

## Production Safety & Cutover Rules

1. **Database Preservation:** Never run `docker compose down -v`, remove `deploy_rov_db_data`, or overwrite `/app/db/rov_app.db`. Always back up `/app/db/rov_app.db` before any schema change.
2. **Container Rebuild:** Use `cd ~/rov/deploy && sudo docker compose up -d --build app` so Caddy, Cloudflare Tunnel, and `deploy_rov_db_data` remain intact.
3. **Dev -> Prod Cutover Checklist:** When ready to ship Dev to Production, commit/push verified Dev changes cleanly, reconcile any VM hotfixes on `~/rov` (all current hotfixes are already in Dev), pull, rebuild `app`, and verify `/health`, CSP headers, `0` console errors, and DB row counts.
