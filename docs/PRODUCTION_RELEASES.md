# Production Releases

Deploy and hotfix log for **MiniDraft (`https://minidraft.app/`)**. Entries are grouped into consecutive 14-day periods in Bangkok time (UTC+7), on the same cadence as [`CHANGELOG.md`](../CHANGELOG.md). The newest entry of the latest period is the live production state: there is no separate snapshot.

VM facts, sparse-checkout rules, diagnostics and safety rules live in Section 6 of the [production deployment wiki page](../.wikiskill/wiki/production_deployment_and_ui.md#6-production-vm-operations-rov-draft-vm). Read it and the newest entry before touching the production VM (`20.2.210.230`). Strictly English only.

**Latest period:** [2026-12-20 to 2027-01-02](releases/2026-12-20.md)

## Previous periods

| Period |
| --- |
| [2026-12-06 to 2026-12-19](releases/2026-12-06.md) |
| [2026-11-22 to 2026-12-05](releases/2026-11-22.md) |
| [2026-11-08 to 2026-11-21](releases/2026-11-08.md) |

## Adding an entry

1. Find the period for the entry's Bangkok date. Each period starts on Sunday and ends on its second Saturday, inclusive. The cadence is anchored on 2026-12-06, with the following period starting on 2026-12-20.
2. Use `docs/releases/YYYY-MM-DD.md`, with the period's starting date as its filename. Keep period links and entries newest first. At a rollover, add the new file, update the latest-period link, and move the prior period into the table.
3. Add the entry at the top of its date group. For a new date, add a link to the date list and an anchor such as `<a name="day-YYYY-MM-DD"></a>` above the date's first entry.
4. Every code deploy entry must state what is now live, so the newest entry always answers "what is in production": the deployed commit (and the commit it replaced), the served entry bundle, the DB backup taken (or why none was needed), the model checkpoint when it changes, the live verification, and the rollback path. Data-only operations state the commit that stays live. The served model is the one in the newest entry that records a model change (also listed in the `AGENTS.md` status table).

## Entry Format

```markdown
### 📅 YYYY-MM-DD HH:MM (UTC+7) — Title (`commit`)
- **Pulled & Rebuilt from `main` (`commit`, fast-forward from `previous`):**
  - Clean tree and `23` sparse-checkout paths verified; online SQLite backup `/app/db/rov_app.db.bak-...` (integrity `ok`), or why none was needed.
  - Rebuilt only `deploy-app-1`.
- **Changes:** ...
- **Model:** only when the served checkpoint changes (file, size, metrics quoted from the selector script).
- **Live Verification:** `/health` `200`, served bundle `index-XXXX.js`, ...
- **Rollback:** ...
- **VM Sync Policy Note:** Only release commit `commit` was pulled on the VM. This release-log commit stays off the VM.
```
