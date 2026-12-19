# Changelog

Operational log for RoV Pro Draft Intelligence. The entries are grouped into consecutive 14-day periods in Bangkok time (UTC+7).

**Latest period:** [2026-12-20 to 2027-01-02](docs/changelog/2026-12-20.md)

## Previous periods

| Period |
| --- |
| [2026-12-06 to 2026-12-19](docs/changelog/2026-12-06.md) |
| [2026-11-22 to 2026-12-05](docs/changelog/2026-11-22.md) |
| [2026-11-08 to 2026-11-21](docs/changelog/2026-11-08.md) |
| [2026-10-25 to 2026-11-07](docs/changelog/2026-10-25.md) |
| [2026-10-11 to 2026-10-24](docs/changelog/2026-10-11.md) |

## Adding an entry

1. Find the period for the entry's Bangkok date. Each period starts on Sunday and ends on its second Saturday, inclusive. The cadence is anchored on 2026-12-06, with the following period starting on 2026-12-20.
2. Use `docs/changelog/YYYY-MM-DD.md`, with the period's starting date as its filename. Keep period links and entries newest first. At a rollover, add the new file, update the latest-period link, and move the prior period into the table.
3. Add the entry at the top of its date group. For a new date, add a link to the date list and an anchor such as `<a name="day-YYYY-MM-DD"></a>` above the date's first entry. Write new entries in English.

## Entry Format

```markdown
## 📅 YYYY-MM-DD HH:MM (UTC+7) — Task Title
**Agent:** Agent Name / Model

### ✅ Completed Work
- ...

### 📁 Modified Files
- `path/to/file`

### 🧪 Verification
- ...

### ⚠️ Open Issues / Important Notes
- ...
```
