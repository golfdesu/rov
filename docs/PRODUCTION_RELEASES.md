# Production Releases & Hotfix Log (`minidraft.app`)

Dedicated operational record for the live production deployment of **MiniDraft (`https://minidraft.app/`)**, kept separate from `CHANGELOG.md` so agents and maintainers can see the exact live state, active hotfixes on the VM, and dev-only features at a glance.

> [!IMPORTANT]
> **For AI Agents:** Always read this file **before** inspecting, patching, syncing, or deploying to the production VM (`20.2.210.230`). **Log each production deploy/hotfix at the top of the current period file in [`docs/releases/`](releases/)** (see Release History below) and update the **Current Live Snapshot** below. Strictly English only.

---

## Current Live Snapshot

| Field | Value |
| :--- | :--- |
| **Live Domain** | `https://minidraft.app/` (`www.minidraft.app`) |
| **Host VM** | Azure VM `rov-draft-vm` (`20.2.210.230`, `azureuser`, `~/rov` via `git sparse-checkout --no-cone` production-only working tree) |
| **Container Stack** | `deploy-app-1` (`VITE_DRAFT_ONLY=true` serving **Draft Board + Draft vs AI + Live Ranked Pick Assistant (`/rank`) + Scrim Analytics + Live PromptPay Billing & Promo**, `ROV_ENV=production`), `deploy-caddy-1`, `rov-cloudflared` |
| **Git Base Commit on VM** | `a3decd3` (`main`: user guide becomes the YouTube tutorial video, CSP `frame-src` for `youtube-nocookie.com`, Inbox and guide icons, over `5d6d320`) |
| **Active Frontend Bundle** | `dist-prod/assets/index-C5kpuDB0.js` + `dist-prod/assets/BillingSandbox-Eu6A7aI9.js` (`26.13 kB`) + `dist-prod/assets/react-vendor-DpjQJ7Lb.js` (`218.79 kB`) + `dist-prod/assets/module-nirBTNJt.js` (`363.95 kB` lazy PostHog) + `dist-prod/assets/RankAssistantView-B77C4Y_4.js` (`60.59 kB`) + `dist-prod/assets/PracticeDraftView-D-0trAwW.js` (`30.06 kB`) + `dist-prod/assets/englishMessages-B5y_89kp.js` (`231.01 kB`) + `dist-prod/assets/index-DjbGNdbz.css` (`138.56 kB`), `favicon.svg?v=5`, `sw.js`, `icon-192.png`, `hero_cards.json`, 130 `/cards/*.jpg` |
| **Persistent Database** | Docker volume `deploy_rov_db_data` -> `/app/db/rov_app.db` (SQLite; **NEVER** delete or overwrite) |
| **Active Model Checkpoint** | `models/sota_draft_gnn_transformer.onnx` (`8.08 MB`) + `models/sota_draft_gnn_transformer.meta.npz` (`76.7 KB`), exported from `sota_draft_gnn_transformer.pt` (`val_loss = 2.75513`, `win_acc = 57.04%`, `Top-1 = 24.97%`, `Top-5 = 63.34%`, `60d` half-life + release-date masking + Stage-2 full refit on `3,570` games through `Dec 6, 2026`, Trial #41, Parsimonious SOTA v2) |
| **Last Updated** | `2026-12-10 13:25 (UTC+7)` |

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

Deploys and hotfixes are logged in consecutive 14-day periods in Bangkok time (UTC+7), on the same cadence as [`CHANGELOG.md`](../CHANGELOG.md).

**Latest period:** [2026-12-06 to 2026-12-19](releases/2026-12-06.md)

### Previous periods

| Period |
| --- |
| [2026-11-22 to 2026-12-05](releases/2026-11-22.md) |
| [2026-11-08 to 2026-11-21](releases/2026-11-08.md) |

### Adding an entry

1. Find the period for the entry's Bangkok date. Each period starts on Sunday and ends on its second Saturday, inclusive (anchored on `2026-12-06`; the next period starts on `2026-12-20`).
2. Use `docs/releases/YYYY-MM-DD.md`, named after the period's starting date. At a rollover, add the new file, update the latest-period link, and move the prior period into the table.
3. Add the entry at the top of its date group, newest first, with the heading `### 📅 YYYY-MM-DD HH:MM (UTC+7) — Title (`commit`)`. For a new date, add it to the file's date list and put `<a name="day-YYYY-MM-DD"></a>` above its first entry.
4. Update the **Current Live Snapshot** above in the same commit. Strictly English only.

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
