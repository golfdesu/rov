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

- Use [Button](src/frontend/src/components/ui/Button.tsx) for labeled actions. Choose `primary` for the single solid gold action in the current view, `secondary` for gold text on a gold tint, `ghost` for everyday actions on a `bg-line` fill, and `danger` for red text on a red tint (`bg-red/10`, hover `bg-red/20`); solid red is kept for the confirm button in a destructive dialog.
- Use `size="md"` for standard actions (44px minimum), `size="sm"` for compact controls (32px minimum), and `size="toolbar"` for dense toolbars such as the Draft Board header (32px tall on phones, 28px from `sm`, tight padding). Pass an optional Lucide icon as `icon` and place localized labels in `StableButtonLabel`; widths follow the content, and `StableButtonLabel` with `alternatives` keeps them steady across Thai, English and states. Pass `bold` when a button switches to or from `primary`, so its width does not change. Do not force sizes with `!` overrides or fixed pixel widths.
- Use [MenuRow](src/frontend/src/components/ui/MenuRow.tsx) for borderless icon rows with optional trailing content. The active page has a gold marker and `aria-current="page"`. Destructive rows use `tone="danger"`.
- In the Draft Board toolbar, New Match is primary on an empty board and Save Result is primary when a result can be recorded. Keep toolbar widths stable in Thai and English. Keep team colors, draft status, ranks, and lane indicators readable as data.
- Use `ButtonLink` (same props, plus `href`) when the action navigates, so it stays a real link; `buttonClassName()` gives the same classes to any other element.

## Page Layout

Shared rules for every page and menu:

- **No decorative frames.** Separate things with fills and spacing, like the mobile menu: cards are `bg-panel` on the `bg` page, rows inside them are `bg-bg`, everyday buttons are a `bg-line` fill that turns `bg-line-strong` on hover (light enough to read as a button on any panel), and selected chips and tabs are a gold tint (`bg-gold/10`–`/15`, gold text). Keep a 1px `border-transparent` on controls that switch state, so sizes never jump. Borders stay only where they carry meaning: draft slots, the on-the-clock slot, team-colored Global Ban actions, the gold left marker, tab underlines, table and divider lines, dialogs, and popovers.
- **Depth without frames.** Dark surfaces read as flat unless each layer catches light, so depth comes from three utilities in `index.css`, never from colored borders. Top-level cards on the page (`bg-panel` sections, filter panels, admin and practice panels) add `surface-raised`; dense data pages such as Scrim Analytics stay flat, because a lit edge on every card reads as a wall of boxes: a faint top light, a white hairline edge at about 4.5% and a soft drop shadow. Dialogs, drawers, menus, popovers and toasts add `surface-overlay`, a stronger shadow that lifts them above the page. Solid gold actions add `glow-gold` (a light sheen and a gold glow); the `primary` button already has it. Rows nested inside a card stay flat, and the top navigation casts a soft shadow onto the page.
- **Gold marker:** a 3px gold bar on the left marks the selected or most important item in a vertical list or a notice (menu rows, notice banners). Horizontal tabs use a 2px gold underline instead.
- **Icons are `muted`** and turn gold only on hover or when their item is selected. Icons that carry meaning keep their color (green install, red danger, team colors).
- **Fonts:** labels, buttons and titles use the display font; JetBrains Mono is for numbers and stats.

Scrim Analytics (`src/frontend/src/components/ScrimDashboardView.tsx`) is the reference page. Copy its structure when restyling another page.

- **Page header:** back action (`Button size="sm"`, icon only on phones), title, a small plain `dim` tag (such as `Beta`) and a one-line `muted` description. No page icon. The page actions sit on the right. At most one of them is `primary`. Others are `ghost`.
- **One gold action per view:** when a banner offers the upgrade, its button is the primary action and the header action steps down to `secondary`.
- **Notice banners:** a faint gold wash (`bg-gold/[0.07]`), gold title, `muted` body. No icon and no colored side bar.
- **Filters:** one `bg-panel` panel, no frame. Controls are `bg-panel-2` fills. Each field is a label (display font, 11px, semibold, `muted`) above its control. Mono is for numbers only. Toggles use `role="switch"`. "Clear filters" is a small `ghost` button.
- **Tabs:** use [Tabs](src/frontend/src/components/ui/Tabs.tsx) to switch views inside a page. Underlined, gold text and underline on the selected tab, and arrow keys, Home and End move between tabs. On phones the row scrolls sideways instead of wrapping.
- **Lead with the number:** the team's headline figure (overall win rate) is large (`text-5xl`, display font) with its record beside it; the other facts sit next to it as smaller numbers with plain labels (`KpiStrip`). No boxes around numbers.
- **Highlights are a list, not cards:** strengths and weaknesses are rows with a small colored dot, the heroes involved, a bold line and a `muted` detail, separated by thin dividers.
- **Cards:** flat `bg-panel`, no frame, no hairline and no icon in the header: a plain bold title (display font, 15px), optional small hints on the right and a quiet chevron to fold (`CollapsibleCard` in `scrim/ScrimCardShell.tsx`). Never put boxes inside a card: lists and tables are rows on the card with thin dividers (`border-line/50`), side-by-side blocks (lanes, games, pick slots) are columns under a 2px top rule, and "View all" is a small text link.
- **Switching inside a card:** underlined tabs (a 2px colored underline on the selected one), never a filled segmented control.
- **Headings in plain words:** one language, short, no "X & Y" pairs and no English jargon in parentheses ("การแบน", not "สถิติการแบน (Target Ban vs แบนออกเอง)"). Labels use the body font; mono is for numbers only.
- **No badges that say nothing:** label only what needs attention (a risk, thin data); the normal case gets no badge.
- **Data colors stay:** win/loss green and red, highlight dots, blue and red sides and chart bars carry meaning and keep their colors. Decoration does not get color.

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
