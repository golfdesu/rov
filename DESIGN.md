# RoV Draft UI — Design System

Dark esports broadcast style for the draft board in `src/frontend/`. Tokens live in `src/frontend/src/index.css` (`@theme`), so every Tailwind class like `bg-panel` or `text-gold` resolves to them.

## Principles

- **Esports broadcast.** A near-black stage keeps the team colors legible. Gold identifies the on-the-clock slot and the primary action.
- **Blue left, red right.** Blue side content is left-aligned and red side is mirrored, like the in-game draft.
- **Numbers are mono.** Win rates, pick probabilities and edges use JetBrains Mono with tabular figures, so values don't jump as they update.
- **Square portraits.** Every hero image is a 1:1 icon (160x160 source), in the grid, team slots, timeline, bans and AI panel.

## Color tokens

| Token | Value | Use |
| :--- | :--- | :--- |
| `bg` | `#070b14` | Page background (with faint blue/red corner glows) |
| `panel` / `panel-2` | `#0c1322` / `#111a2e` | Cards, slots / bars, chips |
| `line` / `line-strong` | `#1c2740` / `#2a3858` | Borders, dividers |
| `ink` / `muted` / `dim` | `#e8edf7` / `#94a3c4` / `#7383a5` | Primary, secondary, tertiary text (WCAG AA `>= 4.5:1`) |
| `blue` / `blue-deep` | `#3b9eff` / `#0b3a73` | Blue side |
| `red` / `red-deep` | `#ff4d5e` / `#6e1622` | Red side, ban strike, negative edges |
| `gold` | `#f5c451` | Active step, AI #1 pick, focus ring |
| `lane-missing` | `#b8a4ff` | Missing-lane markers and heroes that fill those lanes |
| `good` | `#34d399` | Win rate >= 50%, positive synergy/counter edge |

## Actions and Menus

- Use [Button](src/frontend/src/components/ui/Button.tsx) for labeled actions. Choose `primary` for the single solid gold action in the current view, `secondary` for an outlined gold action, `ghost` for everyday actions with a quiet frame, and `danger` for red action text on a transparent background.
- Use `size="md"` for standard actions (44px minimum), `size="sm"` for compact controls (32px minimum), and `size="toolbar"` for dense toolbars such as the Draft Board header (32px tall on phones, 28px from `sm`, tight padding). Pass an optional Lucide icon as `icon` and place localized labels in `StableButtonLabel`; widths follow the content, and `StableButtonLabel` with `alternatives` keeps them steady across Thai, English and states. Pass `bold` when a button switches to or from `primary`, so its width does not change. Do not force sizes with `!` overrides or fixed pixel widths.
- Use [MenuRow](src/frontend/src/components/ui/MenuRow.tsx) for borderless icon rows with optional trailing content. The active page has a gold marker and `aria-current="page"`. Destructive rows use `tone="danger"`.
- In the Draft Board toolbar, New Match is primary on an empty board and Save Result is primary when a result can be recorded. Keep toolbar widths stable in Thai and English. Keep team colors, draft status, ranks, and lane indicators readable as data.

## Typography

| Role | Family | Notes |
| :--- | :--- | :--- |
| Display (team names, hero names, labels) | Chakra Petch 500–700 | Uppercase with wide tracking for labels |
| Body (Thai + Latin) | IBM Plex Sans Thai 400–600 | Thai UI copy such as "Missing lanes" |
| Numbers | JetBrains Mono 500–700 | Tabular figures |

## Shape and motion

- Chamfered corners (`clip-chamfer`, `clip-chamfer-sm`) on panels and slots instead of border radius.
- `animate-slot-pulse`: gold glow on the slot or step currently being drafted.
- `animate-lock-in`, `animate-lock-sweep`, `animate-lock-info-left` / `animate-lock-info-right`: weighted slam, light sweep, and staggered info reveal when a hero locks into a pick slot (full and compact).
- `animate-ban-lock`, `animate-ban-slash`: monochrome grayscale snap with diagonal red slash reveal when a hero is banned.
- `animate-ghost-enter`: subtle fade-in when AI predicted pick/ban ghosts update.
- Bans are grayscale with a diagonal red strike.
- All motion is disabled under `prefers-reduced-motion`.

## Responsive

- `xl` and up: three columns (blue | AI panel + hero grid | red).
- Below `xl`: both teams side by side on top, AI panel and hero grid full width below.
- Hero grid: 4–5 columns on phones up to 7–8 on tablet/desktop, with no horizontal page scroll at 390px.

### Verified Device Viewport & Screenshot Reference

| Device / Orientation | Captured Resolution | Aspect Ratio | Observed Layout Mode |
| :--- | :--- | :--- | :--- |
| **iPad (Safari Landscape)** | `2048 x 1423` px | `~1.44 : 1` | Full 3-column `xl` broadcast layout (`Blue` \| `AI + 7-col Grid` \| `Red`) |
| **iPhone (Safari Portrait)** | `942 x 2048` px | `~0.46 : 1` (`1 : 2.17`) | Compact mobile layout (side-by-side mini team boards, compact AI strip, 5-col grid, bottom quick-action bar) |

## UX, Accessibility & Safety Guardrails

- **WCAG 2.2 AA Contrast & Target Size:** Keep `--color-dim: #7383a5` (`>= 4.5:1` on `panel-2`, `panel`, `bg`) and `--color-muted: #94a3c4`. Visible interactive controls (`button`, `a`, `select`) MUST maintain rendered height `>= 24px` (use `h-8` / `min-h-6` on compact controls, never unpadded `text-[10px]` links).
- **Portal Confirmations (No Native Dialogs):** Never call `window.confirm()`, `window.alert()`, or `window.prompt()`. Use [`ConfirmDialog`](file:///C:/Users/chaya/Documents/Program/Project/ROV/src/frontend/src/components/ConfirmDialog.tsx) rendered via `createPortal(..., document.body)` so confirmation overlays escape `<header backdrop-blur-md>` and `Modal clip-chamfer` containing blocks cleanly.
- **Mobile Modal Ergonomics:** Never auto-focus text inputs (`initialFocusRef` on search) when opening modals on touch devices; pin the `X` close button top-right on `< sm`; use a unified vertical scroll body on `< sm` (`max-h-[92dvh]`) so mobile toolbars never crush lists (`>= 200px`) or push footer actions off-screen.
- **Compact Cards & Zero Horizontal Overflow:** On `< sm` (`375px–639px`), hide picked/ghost hero text overlays inside `variant="compact"` slots (`hidden sm:block`) to preserve square portraits and lane badges, and keep `scrollWidth <= clientWidth` across `375x667`, `390x844`, `768x1024`, and `1280x800`.
- **Explicit Side Control:** Side switching (`blueSideTeam`) is strictly manual via the Swap Sides action (or loading an existing historical game recorded on the opposite side). Recording a game winner or advancing/switching games (`G1..G7`) MUST NEVER auto-swap sides behind the user's back.

## UI Copy, i18n & Text-Wrapping Standards

- **One-Language Natural Labels:** Default UI strings use idiomatic Thai without parenthetical English glosses (`ไทย (English)`), hype modifiers, academic stat labels, or internal asset paths; `src/i18n/englishMessages.ts` must cover 100% of active `t(...)` and `StableButtonLabel` keys (`0` missing keys).
- **Dropdown & Popover Wrapping (`whitespace-nowrap` Trap):** Any popover or `role="menu"` rendered inside a `whitespace-nowrap` toolbar must reset wrapping with `whitespace-normal`, constrain inner text with `max-w-full break-words`, and stay inside mobile (`375px`) bounds.
- **No Metric Truncation:** Use `min-w-0` on responsive grid/flex tracks hosting scrolling strips (`G1–G7`, hero tables) and wrap multi-stat cards (Arcana stats, duel assumptions) cleanly instead of `line-clamp-1`.
