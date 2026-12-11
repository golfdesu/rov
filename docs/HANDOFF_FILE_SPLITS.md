# Handoff: Split Oversized Source Files

> For the next agent (Claude, GPT or other). Written 2026-12-11 at commit `6777c5c` plus the size-advisory commit. Delete this file, and its mention in `AGENTS.md` rule 6, once every phase below is done or the owner drops the work.

## 1. Goal

Make the large files cheaper and safer to change, for people and for agents, **without changing behaviour**. Targets:

- React components: about 600–800 lines.
- Pure stats, schema and calculation modules: up to 1,500 lines.
- No source file over the hard 1,500-line cap except the exempt data files (`src/frontend/src/api/generated.ts`, `src/frontend/src/i18n/englishMessages.ts`).

`python .agents/skills/full-stack-bugfix-optimizer/scripts/run_all_audits.py` prints the current list under `[INFO] file size advisory`. At handoff, 24 files were over 800 lines:

| Lines | File | Phase |
| ---: | :--- | :--- |
| 4,191 | `src/backend/db.py` | B |
| 3,382 | `src/backend/combat_calculator.py` | B |
| 2,861 | `src/backend/api.py` | B |
| 2,631 | `src/ml/train_sota_model.py` | C |
| 2,523 | `src/frontend/src/components/DraftBoardView.tsx` | A |
| 2,158 | `src/frontend/src/hooks/useDraft.ts` | A |
| 1,941 | `src/frontend/src/components/DraftHistoryModal.tsx` | A |
| 1,896 | `src/backend/predictor.py` | B |
| 1,840 | `src/frontend/src/components/AdminDashboardView.tsx` | A |
| 1,640 | `src/backend/sample_analytics.py` | B |
| 1,536 | `src/frontend/src/App.tsx` | A |
| 1,429 | `src/frontend/src/components/scrim/ScrimDashboardResults.tsx` | A |
| 1,300 | `src/frontend/src/components/ScrimDashboardView.tsx` | A |
| 1,286 | `src/frontend/src/utils/scrimStats.ts` | (fine, pure stats) |
| 1,286 | `src/frontend/src/components/RankAssistantView.tsx` | A |
| 1,208 | `src/frontend/src/utils/scrimAdvancedStats.ts` | (fine, pure stats) |
| 1,109 | `src/frontend/src/components/scrim/ScrimAdvancedCards.tsx` | A (low priority) |
| 1,107 | `src/backend/schemas.py` | (fine, schemas) |
| 1,016 | `src/backend/game_plan.py` | (fine) |
| 996 | `src/frontend/src/components/PracticeDraftView.tsx` | A (low priority) |
| 981 | `src/backend/analytics.py` | (fine) |
| 925 | `src/frontend/src/utils/draft.ts` | (fine, pure reducer) |
| 922 | `src/frontend/src/components/TeamColumn.tsx` | A (low priority) |
| 807 | `src/frontend/src/components/BillingSandbox.tsx` | (leave) |

## 2. Owner Rules That Still Apply

- **Plan first.** Before editing, post a short plan (files, new module names, what moves) and wait for the owner to reply "approve". Approval of one phase does not cover the next.
- **No push or deploy** unless the owner asks. Phases A and B touch production paths (`src/frontend/**`, `src/backend/**`). Releasing them follows `.wikiskill/wiki/production_deployment_and_ui.md` Section 6 and `python scripts/deploy_prod.py --live <live commit>`.
- **Never** read or touch `data/vod_analytics/`. Never print or commit `.env` / `.secrets/` values. Never change hero, skill or item numbers.
- **Token budget:** the owner objects to heavy token use. Do not fan out parallel subagents; use at most one, scoped and at medium thoroughness, and only when needed. Read outlines (`grep -n "^def \|^class \|^export function"`) and targeted line ranges, never whole large files. Agents are denied Read of `generated.ts`; grep it if needed.
- Do not run Prettier on `ScrimAdvancedCards.tsx` (or other hand-formatted TSX). It reflows thousands of lines and hides the real diff.
- `src/backend` must never import `src/ml` (`tests/test_architecture_boundaries.py`).

## 3. Procedure for Every Split

1. **One file per commit**, titled `refactor(<area>): split <file> into <modules>`.
2. **Move code verbatim.** No renames, logic edits or "while I'm here" fixes in the same commit. If you spot a bug, note it for a separate commit.
3. **Keep import paths stable.** Re-export from the original module, or turn `db.py` into a package with `__init__.py` re-exports, so callers and tests need no changes. Then remove the re-exports in a later, separate commit if wanted.
4. **Ratchet the budget down.** In `tests/test_repo_guardrails.py` `existing_limits`, lower the file's number to its new length. Delete the entry once the file is at or under 1,500 lines.
5. **Docs:** add the new modules to `docs/ARCHITECTURE_MAP.md` (and `docs/FEATURE_MAP.md` links if a component moved). Run `python .agents/skills/docs-sync/scripts/audit_docs_drift.py --strict`.
6. **Changelog:** prepend an English entry to the current `docs/changelog/YYYY-MM-DD.md` period.
7. **Verify:** use `run_all_audits.py --fast` while iterating. Run the full `run_all_audits.py` (17 checks, about 3 minutes) before each commit, plus the phase-specific checks below.

## 4. Phase A — Frontend (lowest risk, start here)

Checks for every Phase A split:

- `npm run lint && npm test && npm run build` in `src/frontend`.
- The Playwright UX audit inside the full runner. It exercises `/analytics`, mobile overflow and the pinned tab bar.
- The entry bundle stays at or below 260 KiB. Keep `lazy()` imports lazy, and do not pull lazy modals into the entry chunk.

Suggested order and seams:

1. **`useDraft.ts` (2,158).** Lines 240–690 hold pure helpers (`parseImportedDraftGames`, `normalizeSessionPayload`, `mergeGuestIntoAccountSession` and their helpers). Move them to `src/frontend/src/utils/draftSession.ts`. They are pure, so add a small vitest file there. The hook (`useDraft`, line 691 onward) stays.
2. **`scrim/ScrimDashboardResults.tsx` (1,429).** Split by tab section into `scrim/` modules, for example an all-teams overview and a team view, or per tab: overview, draft, matchups, heroes.
   - Keep the section ids `scrim-form`, `scrim-draft`, `scrim-matchups`, `scrim-heroes` and their `lg:scroll-mt-16`. Insight links and the Playwright audit depend on them.
   - `ScrimDashboardView.tsx` renders this component with a `key` (source | tournament | team | opponent) so View All state resets per scope. Keep that behaviour.
   - Do not wrap the two result modes in new keyed elements unless you mean to reset state. React matches unkeyed children by position.
3. **`DraftBoardView.tsx` (2,523).** Move `InlineTeamName` and `TeamPoolButton` (lines 110–245) to their own files. Then extract modal open/close state into a `useDraftBoardModals` hook, and the toolbar/header JSX into a component. Keep the lazy modal imports where they are.
4. **`AdminDashboardView.tsx` (1,840).** Move panels into `components/admin/`, which already exists.
5. **`DraftHistoryModal.tsx` (1,941), `App.tsx` (1,536), `RankAssistantView.tsx` (1,286), `ScrimDashboardView.tsx` (1,300).** Same pattern: presentational sub-components first, then state hooks.

## 5. Phase B — Backend (production-critical; one module per commit)

1. **`api.py` (2,861).** Move routes into `APIRouter` modules under `src/backend/routes/` (`billing.py` with 18 routes, `draft.py` 11, `auth.py` 9, `combat.py` 9, `admin.py` 8, then telemetry, inbox and the small public routes). Keep the app factory, middleware (`_MaxBodySizeMiddleware`), CSP and cache headers, and `_FrontendStaticFiles` in `api.py`.
   - **Extra check:** dump `json.dumps(app.openapi(), sort_keys=True)` before and after. It must be byte-identical, and `npm run gen:api` must show no diff.
   - Route order matters for the static-files catch-all: include the routers before mounting the frontend.
   - The rate limiters and the owner-only fail-closed `404` checks must stay on the same routes (`tests/test_api.py`, `tests/test_security.py`).
2. **`db.py` (4,191).** `UserDatabase` (about 123 methods) becomes per-domain mixins (auth/sessions/OAuth, billing/passes/promo, teams/history/pools, draft/practice/combat state, telemetry/usage, inbox/feedback/coach brief).
   - Compose them in `src/backend/db/__init__.py`, which re-exports `UserDatabase`, `AuthUser`, `RateLimiter` and the exceptions so `from src.backend.db import ...` keeps working.
   - Keep schema creation and migrations together in one module.
   - **Extra check:** create a fresh database with the old and the new code and compare `SELECT sql FROM sqlite_master ORDER BY name`. It must be identical, which proves no schema change, so no VM backup is strictly required. Still take the release backup the runbook asks for.
   - Do not change any SQL or transaction boundary (`BEGIN IMMEDIATE` blocks) in the move.
3. **`combat_calculator.py` (3,382), `predictor.py` (1,896).** Split by concern: stat building, damage, duel simulation; model I/O vs search glue. `tests/test_combat_calculator.py`, `tests/test_predictor_golden.py` (72 golden states) and the `regression-guard` audit must stay green with identical numbers.
4. **`sample_analytics.py` (1,640).** It is the Python twin of `scrimStats.ts` / `scrimAdvancedStats.ts`. Split it along the same seams as the TS files (core stats, advanced stats, period diff) so the two stay easy to compare. `tests/test_scrim_parity.py` and `npm test` (TS parity snapshot) must pass without regenerating the snapshot.

## 6. Phase C — Offline ML (optional, last)

`src/ml/train_sota_model.py` (2,631) runs on ERAWAN and is not served. Only split it if the owner asks. Keep `order_team_picks_by_draft_logic()` and every name imported by `scripts/`, `tests/` and the `.sbatch` jobs importable from the same module. Follow the `erawan-hpc-ops` skill, and never introduce `torch.compile()`.

## 7. Done When

- No source file exceeds 1,500 lines apart from the exempt data files, and `existing_limits` in `tests/test_repo_guardrails.py` is empty or holds only files the owner chose to keep.
- React components listed in Phase A are at or near 800 lines.
- The full `run_all_audits.py` passes, docs-sync passes strict, and each split has its own changelog entry.
- This handoff file and its `AGENTS.md` mention are deleted.
