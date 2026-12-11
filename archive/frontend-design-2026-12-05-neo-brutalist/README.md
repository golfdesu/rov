# Archived Frontend Design — Warm Neo-Brutalist (flat, no gradients) + Dark Mode (2026-12-05)

This folder preserves an experimental frontend redesign that was reverted because the owner felt it looked too playful ("funny") for a competitive RoV/esports draft tool.

- **Base commit:** `f25d9ea`
- **Final archived state:** flat, gradient-free version with warm cream/butter panels, dark mode, and the reduced-white-fade fix.
- **Status:** Archived only, **not** applied to the current tree.

## What it contained
- Warm neo-brutalist light theme (cream/butter palette, 2px ink borders, hard offset shadows) and a switchable dark theme.
- Rebuilt `AuthLanding` (sidebar + hero + feature grid).
- `ThemeToggle` with `localStorage` persistence and a CSP-safe anti-FOUC `public/theme-init.js`.
- All decorative gradients removed: flat `bg-panel-2`/`bg-blue`/`bg-red` surfaces, a `.ban-slash` CSS utility for ban strikes, and no body dot texture.

## Files
- `design.patch` — unified diff of the tracked files at the time of archiving.
- `src/frontend/**` — full snapshots of every file the redesign touched (including new untracked files that the patch does not cover).

## How to restore (from repo root)
```powershell
Copy-Item -Recurse -Force archive/frontend-design-2026-12-05-neo-brutalist/frontend/* src/frontend/
```
Or apply the diff on top of base commit `f25d9ea`:
```powershell
git apply archive/frontend-design-2026-12-05-neo-brutalist/design.patch
```
`src/frontend/src/utils/theme.ts`, `src/frontend/src/components/ThemeToggle.tsx`, and `src/frontend/public/theme-init.js` are new files and must be copied from the snapshots.
