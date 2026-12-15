# Archived Feature — Two-Pick Draft Comparison (2026-12-15)

This folder preserves the two-pick Draft Comparison feature (`POST /draft/compare`) shelved on 2026-12-15 while keeping `PlanComparisonTable` and the solid lane-filter button styling from `d76ac2e`.

- **Origin commits:** `cfd09e5` (Merge branch `feat/draft-compare`, `840d9a7`) and `d76ac2e` (`feat(draft): choose any two suggestion cards to compare`).
- **Status:** Shelved from `main` into this archive; **not** active in the live app or routes.

## What it contained
- `src/backend/draft_compare.py` & `src/backend/schemas_draft_compare.py`: Side-by-side simulation along `DRAFT_STEPS` via batched `evaluate_batch` calls (`POST /draft/compare`, gated to Pro/Duo/Business).
- `src/frontend/src/api/draftCompare.ts` & `src/frontend/src/components/DraftCompareModal.tsx`: Side-by-side modal, opponent override picker, Global Ban remaining pool badge, and Free/Guest upgrade prompt.
- `AiPanel.tsx`, `DraftBoardWorkspace.tsx`, `DraftBoardView.tsx`, `DraftBoardModals.tsx`, `useDraftBoardTurn.ts`, `useDraft.ts`, `PlanComparisonTable.tsx`: Header `"เทียบ 2 ตัว"` button, card compare toggle buttons, modal wiring, and comparison table row.
- `tests/test_draft_compare.py` & `.agents/skills/frontend-e2e-inspector/scripts/audit_draft_compare.py`.
- `src/backend/search/draft_search.py` (added 2026-12-15): `DraftSearchState` and the batch evaluator (`DraftMinimaxSearch.evaluate_batch`), kept here after the lookahead search was removed from `src/backend/search/draft_mcts.py`.

## Files
- `draft-compare.patch` — unified diff (restores both modified files and deleted standalone files on top of the post-shelving tree).
- `files/` — full snapshots of the standalone removed files.

## How to restore (from repo root)
```powershell
git apply archive/draft-compare-2026-12-15/draft-compare.patch
python scripts/sync_skills.py
cd src/frontend && npm run gen:api && cd ../..
```
The lookahead search was removed after this archive was made, so the patch alone no longer runs:
- Copy `files/src/backend/search/draft_search.py` to `src/backend/search/draft_search.py`.
- In `src/backend/draft_compare.py`, import `DraftSearchState` and `DraftMinimaxSearch` from `src.backend.search.draft_search` instead of `draft_mcts`.
- `predictor.search_engine` no longer exists: replace `self.search = predictor.search_engine` with `self.search = DraftMinimaxSearch(predictor)`.

Then re-add the `Draft Compare` entries in `docs/ARCHITECTURE_MAP.md`, `docs/FEATURE_MAP.md`, `.wikiskill/wiki/system_architecture_and_data.md`, and mark Section 9 `[x]` in `docs/ROADMAP.md`.
