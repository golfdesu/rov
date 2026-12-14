---
name: frontend-e2e-inspector
description: >-
  Browser audit of the React UI: touch targets, overflow, modals, i18n, console errors, mobile and desktop. Use after UI changes or when asked to check UX visually.
---

# RoV Frontend E2E, UX/UI & Visual Inspector Skill

Use this skill to autonomously test, verify, and audit the React 19 + Tailwind CSS 4 web interface served by FastAPI from `src/frontend/dist/` (or `src/frontend/dist-prod/` when `ROV_ENV=production`), enforcing all rules in [`DESIGN.md`](file:///C:/Users/chaya/Documents/Program/Project/ROV/DESIGN.md).

---

## 1. Quick Programmatic Verification

```bash
# 1. Lint & build production bundle
cd src/frontend && npm run lint && npm test && npm run build && cd ../..   # npm test = vitest + fast-check + TS scrim parity

# 2. Static UI copy, AI-slop, i18n coverage & nowrap-menu audit
python .agents/skills/frontend-e2e-inspector/scripts/audit_copy_i18n.py

# 3. Run fast E2E asset & static endpoint health audit
python .agents/skills/frontend-e2e-inspector/scripts/inspect_frontend_e2e.py

# 4. Run full Playwright UX/UI, open-menu overflow, EN-leak & side-lock gate
python .agents/skills/frontend-e2e-inspector/scripts/audit_ux_ui.py
```

What each script verifies:
- `audit_copy_i18n.py`:
  - **100% EN Dictionary Coverage**: Ensures every `t(...)`, `<StableButtonLabel>`, and localized map key exists in `src/frontend/src/i18n/englishMessages.ts` (`0` missing keys).
  - **Anti-Slop & Path Leak Check**: Flags banned statistical jargon (`Wilson (1927)`, `Empirical Bayes`, `Bradley-Terry`, `Linear Interpolation`), hype filler (`100% In-Game`, `(Excel Style)`), leaked asset paths (`heroes/`), and split `<StableButtonLabel>` fragments ending in `(` or `:`.
  - **Inherited Nowrap Menu Guard**: Verifies `role="menu"` and `top-full` popovers inside `whitespace-nowrap` containers reset `whitespace-normal`.
- `inspect_frontend_e2e.py`:
  - **Bundle Integrity**: Confirms `index.html` and compiled CSS/JS chunks exist and serve via FastAPI.
  - **Avatar Catalog**: Verifies all 130 hero square icons in `src/frontend/public/avatars/`.
  - **In-Game Media (dev mode)**: Validates hero skill/status and 114 item card screenshot endpoints.
- `audit_ux_ui.py`:
  - **Responsive Breakpoints & Overflow**: Zero horizontal scroll (`scrollWidth <= clientWidth`) across `375x667` (iPhone SE), `390x844` (iPhone), `768x1024` (iPad), and `1280x800` (Desktop).
  - **Touch Target Floor (WCAG 2.2 AA)**: Every visible button, link, and `<select>` maintains height/width `>= 24px`.
  - **Mobile Modal Ergonomics**: Opening `GlobalBanModal` on `375x667` never auto-focuses search inputs (`activeElement.tagName !== "INPUT"`) and keeps footer actions inside the viewport.
  - **Portal Confirmations**: Rejects native `window.confirm()`/`alert()` dialogs and confirms `ConfirmDialog` (`createPortal(..., document.body)`) is clickable above blurred headers and chamfered modals.
  - **Finish Game Actions**: Verify that choosing a winner leaves history untouched, Later preserves the completed board, and Save keeps the current game. Save & Next advances `gameNumber` without auto-swapping `blueSideTeam`.
  - **Two-Pick Comparison** (`audit_draft_compare.py`, called from here): paid dialog, chosen opponent pick, candidate swap and lock, plus the Free and Guest upgrade prompt, in TH/EN at `375x667` and `1280x800`. Set `ROV_AUDIT_SHOTS` to a folder to save screenshots.

---

## 2. Interactive Browser Testing Protocol (Playwright MCP)

When conducting live UI walkthroughs or checking layout regressions, use the **Playwright MCP tools**:

1. **Launch Server**:
   Ensure FastAPI is running on `http://127.0.0.1:8000`.
2. **Navigate & Snapshot**:
   Call `playwright_navigate("http://127.0.0.1:8000")`.
   Take a screenshot with `playwright_screenshot()`.
3. **Draft Board Verification**:
   - Verify Blue Side (left) and Red Side (right) team columns render with chamfered slots.
   - Verify hero search input filters the 130-hero grid responsively.
   - Click a hero card to lock a ban/pick and observe turn state progression.
4. **Combat Lab Modal Walkthrough**:
   - Navigate to the Combat Lab view.
   - Click "ดูสกิล" (HeroSkillsModal):
     - Click slot tabs (`สกิลติดตัว`, `สกิล 1`, `สกิล 2`, `อัลติเมท`).
     - Click status buttons (`สเตตัส Lv 1`, `สเตตัส Lv 15`).
     - For multi-form heroes (`Liliana`, `Yena`), verify stance tabs switch screenshots seamlessly.
   - Click "การ์ดไอเทม" (ItemCardModal):
     - Test single-card items (`Fenrir's Tooth`).
     - Test multi-card support/jungle items (`Aquaflame - Accelerate`) by clicking `หน้า 1`, `หน้า 2`, `หน้า 3`, `หน้า 4` or pressing arrow keys.
     - Click "ใส่ไอเทมนี้" (Equip Item) to verify state updates in the build panel.
5. **Console Log & Viewport Audit**:
   - Call `playwright_console_logs()` to verify 0 unhandled exceptions or React render warnings.
   - Call `playwright_resize(width=390, height=844)` to verify mobile layout responsiveness.

---

## 3. Critical UI & UX Invariants (NON-NEGOTIABLE)

1. **Deterministic Slot Identification**: Never rely on array index order when displaying hero skill screenshots. Canonical tokens (`passive`, `skill1`, `skill2`, `ultimate`) must bind directly to their matching slot.
2. **Item Card Page Ordering**: Multi-page items (Jungle/Support) must always start at Page 1 (`item_card_1.jpg`) as the top card view.
3. **Hero Name Localization**: Thai canonical server names (`Mortos`, `Celica`, `Riktor`) are the display default.
4. **WCAG 2.2 AA Contrast & Target Size**: Maintain `--color-dim: #7383a5` (`>= 4.5:1` on `panel-2`, `panel`, `bg`) and `--color-muted: #94a3c4`. Interactive buttons, links, and selects MUST be `>= 24x24px`.
5. **No Native Dialogs & Portal Layering**: Never call `window.confirm()`, `window.alert()`, or `window.prompt()`. Use [`ConfirmDialog`](file:///C:/Users/chaya/Documents/Program/Project/ROV/src/frontend/src/components/ConfirmDialog.tsx) via `createPortal(..., document.body)` so blurred headers or chamfered modals never trap pointer events.
6. **Mobile Modal & Compact Card Discipline**: Never auto-focus text inputs on touch open; use unified scroll bodies on `< sm` (`max-h-[92dvh]`) so footers stay on screen; keep `< sm` `variant="compact"` hero slots portrait-only (`hidden sm:block` on text/gradient overlays).
7. **Manual-Only Side Switching**: Never auto-swap `blueSideTeam` when recording winners, deleting games, switching series, or changing game numbers (`G1..G7`). Side swaps occur strictly via explicit user click on Swap Sides or when loading an existing historical game snapshot.
8. **Anti-Slop Copy, i18n & Popover Wrapping**: Keep 1 language per label (no `ไทย (English)` pairs), sync all keys to `src/frontend/src/i18n/englishMessages.ts`, never split `<StableButtonLabel>` mid-sentence, never put `line-clamp-1` on multi-stat cards, always add `min-w-0` on scrolling grid items, and always set `whitespace-normal` + viewport-safe bounds on `role="menu"` / `top-full` popovers inside `whitespace-nowrap` toolbars.

---

## 4. Related Skills

- [`rov-draft-serving`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/rov-draft-serving/SKILL.md): Serve FastAPI backend and web UI, execute builds, and run CLI scenarios.
- [`regression-guard`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/regression-guard/SKILL.md): Regression testing for 72 golden draft states and 3 combat duel simulations backing the UI.
- [`security-audit`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/security-audit/SKILL.md): Verifies static media containment, path traversal immunity, and input bounds.
- [`full-stack-bugfix-optimizer`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/full-stack-bugfix-optimizer/SKILL.md): End-to-end bug-hunting, fixing, and entry-bundle/API optimization workflow.
